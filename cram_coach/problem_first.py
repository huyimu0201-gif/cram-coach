"""Problem-first lesson plans, committed by the tutor alongside their public turns."""

import json
import re

from . import cards, engine, priority, retrieval, rubric, stepwise, teaching_blocks

V5_SCHEMA = """
CREATE TABLE practice_details(
    attempt_id INTEGER PRIMARY KEY REFERENCES attempts(id),
    media_id INTEGER REFERENCES media(id), lines_json TEXT NOT NULL);
"""

GUIDE = """请把学生的第一眼判断与原题对照，按原式、代入、核验的顺序给出逐行推导。
每一步只在首次用到时解释相应讲义知识。每行都必须逐字摘录给定 page_id 中一处依据。
有合适条件时给出一道同风格变式，before 必须是题干内唯一的一处短条件，after 为新条件。
不得改动其它字句。不要在条件、推导里透露变式答案。只输出 JSON
{"steps":[{"page_id":1,"quote":"原文","reason":"本步如何使用该依据"}],
"variant":{"before":"原条件","after":"新条件","answer":"新答案","analysis":"验算"}}。"""

OPS_GUIDE = GUIDE.replace("原式、代入、核验", "核心流程、片段中的可见特征、防护依据")


def representative(db, node, selected=None, *, timezone=None):
    """Resolve within the selected concept; lexical recall cannot pull in another course."""
    work = priority.ranked(db, node["course"], cid=node["id"], timezone=timezone)
    rows = db.execute(
        """SELECT q.*,p.filename,p.num,p.anchor,p.title,pi.number,pi.points
        FROM json_each(?) j JOIN active_questions q ON q.id=j.value
        JOIN active_pages p ON p.id=q.page_id
        LEFT JOIN paper_items pi ON pi.question_id=q.id
        WHERE q.course=? AND length(trim(q.stem))>0
          AND NOT(q.label=? AND (q.stem LIKE '%请复述本页的核心要点'
             OR q.stem LIKE '%Recall the core statement'))
        ORDER BY j.key""",
        (json.dumps([t.question_id for t in work]), node["course"], engine.GENERATED),
    )
    first = None
    for row in rows:
        if first is None:
            first = row
        if not selected or row["page_id"] in selected:
            return dict(row)
    return dict(first) if first else None


def _initial_rule(db, node, q, pages):
    """Prefer the actual formula sheet for the same equation, not a nearby exercise."""
    anchor = q["anchor"] or node["title"]
    candidates = {}
    for p in pages:
        candidates[p["id"]] = p
    for row in db.execute(
        """SELECT id,filename,num,title,anchor,substr(body,1,1200) body FROM active_pages
        WHERE course=? AND (filename LIKE '%公式%' OR lower(filename) LIKE '%formula%'
                            OR title LIKE '%公式%') ORDER BY id LIMIT 100""",
        (node["course"],),
    ):
        candidates.setdefault(row["id"], dict(row))
    choices = []

    def norm(value):
        return engine.norm(value).replace("*", "×").replace("＝", "=")

    words = set(re.findall("[A-Za-z]+|[一-鿿]{2,4}", q["stem"]))
    calc = engine.arithmetic(q["stem"])
    by_operator = {}
    linked = {
        r[0]
        for r in db.execute(
            "SELECT page_id FROM concept_pages WHERE concept_id=?", (node["id"],)
        )
    }
    for page in candidates.values():
        sheet = bool(
            re.search(
                "公式|formula", (page["filename"] or "") + (page["title"] or ""), re.I
            )
        )
        for raw in [page["anchor"] or "", *(page["body"] or "").splitlines()]:
            line = re.sub(
                r"^(?:Anchor|锚点|公式)[:：]\s*", "", raw.strip(), flags=re.I
            ).strip("$ ")
            if (
                not 3 <= len(line) <= 160
                or not re.search(r"[=＝≈∑→]|\\frac", line)
                or re.search(r"[?？|]|^(?:Q|A|解析|Answer|Analysis)[:：]", line, re.I)
            ):
                continue
            same = norm(anchor) in norm(line) and len(norm(anchor)) > 2
            related = any(w in line for w in words)
            if (
                sheet
                and calc
                and re.fullmatch(
                    r"[a-z一-鿿]+=[a-z一-鿿]+"
                    + re.escape(norm(calc[0][2]))
                    + r"[a-z一-鿿]+",
                    norm(line),
                )
            ):
                by_operator.setdefault(norm(line), (line, page))
            if not same and page["id"] not in linked and not related:
                continue
            if not same and "=" in anchor and not related:
                continue
            choices.append(
                (
                    (
                        page.get("tier") == "T0",
                        same,
                        sheet,
                        related,
                        page["id"] == q["page_id"],
                    ),
                    line,
                    page,
                )
            )
    if choices:
        _, rule, page = max(choices, key=lambda item: item[0])
        return rule, page
    if len(by_operator) == 1:
        return next(iter(by_operator.values()))
    return anchor, dict(id=q["page_id"], filename=q["filename"], num=q["num"])


def prepare(db, node, q, pages, truncated, *, template=None):
    ops = None
    if template == "cybersec_ops":
        rule = q["anchor"] or node["title"]
        source = dict(id=q["page_id"], filename=q["filename"], num=q["num"])
        page = next((p for p in pages if p["id"] == q["page_id"]), None)
        if (
            page
            and not db.execute(
                """SELECT 1 FROM active_questions
               WHERE page_id=? AND id!=? AND parent IS NULL LIMIT 1""",
                (q["page_id"], q["id"]),
            ).fetchone()
        ):
            source["body"] = page["body"]
        else:
            source["body"] = q["stem"]
        ops = teaching_blocks.operations(
            source, rule, node["chapter"], stem=q["stem"], analysis=q["analysis"] or ""
        )
    else:
        rule, source = _initial_rule(db, node, q, pages)
    cite = engine.citation(q)
    problem = "\n".join(filter(None, [q["label"], q["stem"], q["options"], cite]))
    if ops and (snippet := ops.get("snippet")) and snippet["text"] not in q["stem"]:
        problem += "\n" + teaching_blocks.snippet_text(snippet)
    reason = (
        "paper"
        if q["number"] is not None
        else "example"
        if not q["label"]
        else "generated"
    )
    # Feed only bounded, attributed evidence to the optional reasoning model.
    refs = {
        source["id"]: dict(
            page_id=source["id"], quote=rule, cite=engine.citation(source)
        )
    }
    for p in pages[:8]:
        if p["id"] in refs or p["id"] == q["page_id"]:
            continue
        if p.get("hop") == 2:
            refs[p["id"]] = dict(
                page_id=p["id"],
                quote=p["body"],
                cite=engine.citation(p),
                tier=p["tier"],
                hop=2,
            )
            continue
        if not db.execute(
            "SELECT 1 FROM concept_pages WHERE page_id=? AND concept_id=?",
            (p["id"], node["id"]),
        ).fetchone():
            continue
        excerpt = retrieval.window(p["body"], retrieval._terms(node["title"]), 750)
        if db.execute(
            "SELECT 1 FROM active_questions WHERE page_id=?", (p["id"],)
        ).fetchone():
            # Another exercise's key must not enter a lesson as a lecture quote.
            excerpt = p["anchor"] or ""
        elif ops and not ops.get("snippet") and not ops.get("related_snippet"):
            # A separately imported log or source file can be attached to the
            # same concept. Reveal the lecture only after the prediction.
            related = teaching_blocks.operations(
                p, p["anchor"] or rule, node["chapter"]
            )
            if "snippet" in related:
                ops["related_snippet"] = related["snippet"]
        if not excerpt:
            continue
        refs[p["id"]] = dict(page_id=p["id"], quote=excerpt, cite=engine.citation(p))
    if q["analysis"]:
        existing = refs.setdefault(
            q["page_id"], dict(page_id=q["page_id"], quote="", cite=cite)
        )
        existing["quote"] += "\n" + q["analysis"][:1000]
    for page in pages:
        if page["id"] in refs:
            refs[page["id"]].update(retrieval.tier_metadata(page.get("tier")))
    lesson = dict(
        flow="problem_first",
        question=q,
        question_id=q["id"],
        question_page=q["page_id"],
        reason=reason,
        problem=problem,
        keywords=engine.keywords(q | dict(stem=q["stem"].split("```")[0]))
        if ops
        else engine.keywords(q),
        rule=rule,
        rule_page=source["id"],
        source_ref=engine.citation(source),
        evidence=list(refs.values()),
        pages=list(dict.fromkeys([q["page_id"], *refs, *(p["id"] for p in pages)])),
        truncated=truncated,
        solution="",
        card=dict(intuition="先预测改变哪个条件会影响目标量。", definition=rule),
    )
    if ops:
        lesson["ops"] = ops
        lesson["card"]["intuition"] = "先定位可见线索，再判断它属于流程中的哪一环。"
    return lesson


def _worked_pair(q, rule):
    """Only generalize a two-input word problem after replaying its official key."""
    if q["options"] or engine.arithmetic(q["stem"]):
        return None
    match = re.fullmatch(
        r"[A-Za-z一-鿿]+[=＝]([A-Za-z一-鿿]+)([+×*/÷-])([A-Za-z一-鿿]+)",
        re.sub(r"\s+", "", rule),
    )
    nums = list(re.finditer(r"\d+", q["stem"]))
    key = re.fullmatch(r"(\d{1,18})(\s*[A-Za-z一-鿿²³]*)", q["answer"] or "")
    if (
        not match
        or not key
        or len(nums) != 2
        or any(len(n[0]) > 8 for n in nums)
        or re.search(r"[-−.]\d|[%％]", q["stem"])
    ):
        return None
    op = match[2]
    a, b = (int(n[0]) for n in nums)
    if match[1] == match[3] or a == 0 or b == 0:
        return None
    original = engine.arithmetic(f"{a}{op}{b}")
    if not original or original[1] != key[1]:
        return None
    next_a = a + (b if op in "÷/" else 1)
    changed = engine.arithmetic(f"{next_a}{op}{b}")
    if not changed:
        return None
    first = nums[0]
    return dict(
        stem=q["stem"][: first.start()] + str(next_a) + q["stem"][first.end() :],
        answer=changed[1] + key[2],
        options="",
        verified=True,
        analysis=f"{next_a} {op} {b} = {changed[1]}",
        change=dict(before=first[0], after=str(next_a)),
    )


def _model_steps(result, refs):
    lines = result.get("steps")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 12:
        raise ValueError("Invalid number of lines")
    steps = []
    for line in lines:
        if not isinstance(line, dict) or type(line.get("page_id")) is not int:
            raise ValueError("Invalid evidence")
        ref = refs.get(line["page_id"])
        quote = engine.required(line.get("quote"))
        if not ref or len(quote) > 180 or quote not in ref["quote"]:
            raise ValueError("Unattributed step")
        reason = cards._field(line, "reason", {ref["cite"]})
        if len(reason) > 600:
            raise ValueError("Unbounded step")
        steps.append((line["page_id"], f"⚠️「{quote}」\n{reason} {ref['cite']}"))
    return steps


def _model_variant(q, item):
    if not isinstance(item, dict):
        raise ValueError("Missing variant")
    a, b, answer, analysis = [
        engine.required(item.get(k)) for k in ("before", "after", "answer", "analysis")
    ]
    if (
        q["stem"].count(a) != 1
        or a == b
        or max(len(a), len(b)) > 40
        or re.search(r"[\n。！？?;；]", a + b)
        or len(answer) > 500
        or len(analysis) > 1200
        or q["options"]
        or engine.arithmetic(q["stem"])
    ):
        raise ValueError("Unverified change")
    if engine.norm(answer) and engine.norm(answer) in engine.norm(b):
        raise ValueError("Answer in changed condition")
    return dict(
        stem=q["stem"].replace(a, b),
        options="",
        answer=answer,
        analysis=analysis,
        change=dict(before=a, after=b),
        verified=False,
    )


def _variant(db, q, rule, item, route, *, ops=False):
    if pair := _worked_pair(q, rule):
        return pair
    answer = engine.reference(q)[0]
    # For a multi-part case, supply one known requirement and keep all remaining
    # weights. A single cloze would erase most of the grading criteria.
    if answer and not q["options"]:
        parts = engine.points(answer)
        plan = rubric.exam_points(parts)
        if len(parts) >= 2 and (ops or rubric.annotated(plan, parts)):
            if len(parts) == 2:
                condition = "改填双项核查单。分两行列出结论，保留题目要求的两个要件。"
            else:
                known = plan[-1]["reference"]
                condition = (
                    f"最后一项「{known}」已登记。逐条补齐其余 {len(parts) - 1} 项。"
                )
                parts = parts[:-1]
            return dict(
                stem=q["stem"] + "\n" + condition,
                options="",
                answer="；".join(parts),
                verified=True,
                change=dict(before="", after=condition),
            )
        if len(parts) == 1:
            answer = plan[0]["reference"]
    try:
        return engine.change_condition(db, q | dict(answer=answer), False, {}) | dict(
            verified=True
        )
    except ValueError:
        pass
    if item:
        try:
            return _model_variant(q, item)
        except ValueError:
            route["warning"] = "模型变式无法确认只改变一项条件，已改用本地核验。"
    # A missing or inconsistent key must never result in an invented numeric solution.
    basis = rule if not answer or engine.arithmetic(q["stem"]) else answer
    basis = basis.strip(" 。")
    if not basis:
        raise ValueError("Missing basis")
    change = "只填依据中的空缺，保持原文写法。"
    cut = max(0, len(basis) - min(10, (len(basis) + 1) // 2))
    stem = f"{q['stem']}\n{change}\n{basis[:cut]}____"
    route["warning"] = (
        route.get("warning") or "缺少可验算的条件变式，已改为原题限填练习。"
    )
    return dict(
        stem=stem,
        options="",
        answer=basis[cut:],
        verified=True,
        change=dict(before="", after=change),
    )


def derive(db, lesson, message, ask, route, add):
    q = lesson["question"]
    pid, qpid = lesson["rule_page"], q["page_id"]
    refs = {r["page_id"]: r for r in lesson["evidence"]}
    rule = lesson["rule"]
    steps = []
    generated = None
    try:
        result = ask(
            OPS_GUIDE if lesson.get("ops") else GUIDE,
            dict(
                problem=lesson["problem"],
                intuition=message,
                evidence=lesson["evidence"],
                reference=q["answer"],
            ),
        )
        if result:
            steps = _model_steps(result, refs)
            generated = result.get("variant")
    except ValueError:
        route.update(
            provider="offline", warning="推导缺少可核对的逐行出处，已改用原页依据。"
        )
    ops = lesson.get("ops")
    text = (
        f"核心流程 · {' → '.join(ops['chain'])} {lesson['source_ref']}"
        if ops
        else f"从「{rule}」出发。{lesson['source_ref']}"
    )
    written = [text]
    add(
        "teach",
        text,
        phase="formula",
        page_id=pid,
        illustration="formula" if not ops and "=" in rule else "lecture",
    )
    if not steps:
        cite = engine.citation(q)
        for page, ref in refs.items():
            if page in (pid, qpid):
                continue
            fact = next(
                (
                    line.strip()
                    for line in ref["quote"].splitlines()
                    if line.strip()
                    and not line.startswith(("#", "|", "Anchor:", "锚点："))
                ),
                "",
            )
            if fact:
                steps.append(
                    (page, f"这里要用到讲义中的「{fact[:150]}」。{ref['cite']}")
                )
                break
        for point in engine.points(q["analysis"] or ""):
            if point:
                steps.append((qpid, f"{point} {cite}"))
        if calc := engine.arithmetic(q["stem"]):
            m = calc[0]
            steps.append(
                (
                    qpid,
                    f"代入题设的两个数，按题中的运算得到 {m[1]} {m[2]} {m[3]} = {calc[1]} {cite}",
                )
            )
        elif _worked_pair(q, rule):
            a, b = re.findall(r"\d+", q["stem"])
            op = re.search(r"[+×*/÷-]", rule)[0]
            steps.append(
                (qpid, f"依次代入两个已知量，{a} {op} {b} = {q['answer']} {cite}")
            )
        elif q["options"]:
            steps.append(
                (qpid, f"逐项检验选项是否同时满足「{rule}」和题干中的限制。{cite}")
            )
        elif not steps:
            steps.append(
                (
                    qpid,
                    f"将「{lesson['keywords'][0]}」与原页依据逐项对照，再回看你的判断「{message[:100]}」。{cite}",
                )
            )
    if ops and (snippet := ops.get("related_snippet")):
        text = f"原页片段 · {snippet['cite']}\n{teaching_blocks.snippet_text(snippet)}"
        steps.insert(0, (snippet["page_id"], text))
    illustrated = {pid}
    for i, (page, text) in enumerate(steps, 1):
        written.append(text)
        add(
            "teach",
            text,
            phase="derivation",
            number=i,
            page_id=page,
            illustration=None if page in illustrated else "lecture",
        )
        illustrated.add(page)
    answer, label = engine.reference(q)
    answer = answer or "未提供标准答案，请对照原页人工核验。"
    text = f"{label} 原题核验 · {answer} {engine.citation(q)}".strip()
    written.append(text)
    add("reveal", text, phase="worked_answer", page_id=qpid, illustration="answer")
    lesson["solution"] = "\n".join(written)
    variant = lesson["variant"] = _variant(db, q, rule, generated, route, ops=bool(ops))
    body = "\n".join(filter(None, [variant["stem"], variant["options"]]))
    add(
        "check_prompt",
        f"{engine.ADAPTED} · 只改一个条件，逐行写出你的解法。\n{body}",
        phase="variant",
        page_id=qpid,
    )


def _visible_keywords(lesson):
    q = lesson["question"]
    if "variant" not in lesson and engine.arithmetic(q["stem"]):
        return engine.keywords(q, guided=True)
    return lesson["keywords"]


def transition(db, session, lesson, action, args, add, ask, route):
    """The example, prediction, reveal and variant share a single resumable session."""
    pid = lesson["question_page"]
    if action == "tutor_start":
        add(
            "teach",
            lesson["problem"],
            phase="question",
            page_id=pid,
            illustration="question",
        )
        add(
            "teach",
            "关键词\n" + "\n".join(_visible_keywords(lesson)),
            phase="keywords",
            page_id=pid,
        )
        if args.get("tutor_mode") != "speedrun":
            add("check_prompt", stepwise.prompt(lesson), phase="intuition", page_id=pid)
            return
    if session["current_step"] == 1:
        if args.get("tutor_mode") == "speedrun":
            lesson.update(
                tutor_mode="speedrun", assisted=True, _peek=not lesson.get("attempted")
            )
        elif not stepwise.advance(lesson, session, action, args, add):
            return
        session.update(current_step=2, hint_tier=0)
        message = "\n".join(lesson.pop("initial_steps", [])) or "本步未作答"
        derive(db, lesson, message, ask, route, add)
        return
    if session["current_step"] != 2:
        raise ValueError("Predict first")
    if action == "tutor_hint" and session["hint_tier"] < 2:
        lesson["variant_assisted"] = True
        session["hint_tier"] += 1
        hint = (
            "圈出唯一改变的条件，其他已知量保持不变。"
            if session["hint_tier"] == 1
            else f"从原式「{lesson['rule']}」重新代入，只替换变化的那一项。"
        )
        if lesson.get("ops"):
            hint = (
                "先圈出题干要求的要件，再核对变式改变的条件。"
                if session["hint_tier"] == 1
                else "沿核心流程复查，每个结论都要在原页或片段中找到依据。"
            )
        add("hint", hint, tier=session["hint_tier"], page_id=lesson["rule_page"])
        return
    if action not in ("tutor_reply", "tutor_reveal"):
        raise ValueError("Submit a variant answer")
    message = (
        engine.required(args.get("message")) if action == "tutor_reply" else "（跳过）"
    )
    item = lesson["variant"]
    target = (
        lesson["question"] | item | dict(label=engine.ADAPTED, anchor=lesson["rule"])
    )
    marked = engine.mark_lines(target, message if action == "tutor_reply" else "")
    marked["passed"] = action == "tutor_reply" and rubric.passed(marked)
    if action == "tutor_reply":
        add("student_reply", message, phase="variant", media_id=args.get("media_id"))
    lesson["grading"] = marked | dict(
        response=message,
        media_id=args.get("media_id"),
        used_hint=bool(lesson.get("variant_assisted")),
        peeked_answer=action == "tutor_reveal",
    )
    session.update(current_step=5, hint_tier=0, status="completed")
    feedback = [
        f"{r['mark']} 第 {r['number']} 行 · {r['reason']}" for r in marked["lines"]
    ]
    if marked.get("rubric"):
        feedback.extend(
            f"{r['mark']} 要件 {r['number']} · {r['reference']} · 权重 {r['weight']} · {r['earned_points']:g}/{r['points']:g}"
            for r in marked["rubric"]
        )
    feedback.extend(
        [
            *([] if marked.get("rubric") else marked["feedback"]),
            f"变式参考答案 · {item['answer']}",
            item.get("analysis", ""),
        ]
    )
    add(
        "reveal",
        "\n".join(filter(None, feedback)),
        phase="grading",
        page_id=pid,
        line_grades=marked["lines"],
        score=marked["score"],
        passed=marked["passed"],
    )


def commit(db, session, lesson, args):
    """Called inside the tutor compare-and-swap. A stale submission rolls back everything."""
    q = lesson["question"]
    current = db.execute(
        """SELECT q.stem,q.options,q.answer,q.analysis FROM active_questions q
        JOIN concept_pages cp ON cp.page_id=q.page_id WHERE q.id=? AND q.course=?
          AND cp.concept_id=? AND q.page_id=?""",
        (q["id"], q["course"], session["concept_id"], q["page_id"]),
    ).fetchone()
    if not current or any(current[k] != q[k] for k in current.keys()):
        raise ValueError("Refresh stale question")
    stepwise.commit(db, session, lesson, args)
    if not lesson.get("grading") or "attempt_id" in lesson["grading"]:
        return
    marked = lesson["grading"]
    qid = engine.insert_variant(db, q, lesson["variant"])
    item = q | lesson["variant"] | dict(id=qid, parent=q["id"], label=engine.ADAPTED)
    uncertain = args.get("uncertain", args.get("mastery_level") in (2, 3))
    if type(uncertain) is not bool:
        raise ValueError("Invalid confidence")
    closed = (
        db.execute("SELECT mode FROM courses WHERE name=?", (q["course"],)).fetchone()[
            0
        ]
        == "closed"
    )
    options = dict(
        args,
        closed_book=args.get("closed_book", closed),
        used_hint=marked["used_hint"] or args.get("used_hint", False),
        peeked_answer=marked["peeked_answer"] or args.get("peeked_answer", False),
    )
    aid = engine.save_attempt(
        db,
        item,
        marked["response"],
        marked,
        marked["media_id"],
        uncertain,
        flags=options,
    )
    owner = engine.sync_mastery(db, item, session["concept_id"], [])
    engine.record_attempt(db, item, owner, options)
    marked.update(attempt_id=aid, question_id=qid, answer=item["answer"])
    if not marked["passed"]:
        return
    db.execute(
        "INSERT OR IGNORE INTO taught(course,anchor) VALUES(?,?)",
        (q["course"], lesson["rule"]),
    )


def public(lesson):
    if lesson.get("flow") != "problem_first":
        return dict(flow="concept") | (
            {"template": "cybersec_ops"} if lesson.get("ops") else {}
        )
    q = lesson["question"]
    phase = (
        "graded"
        if "grading" in lesson
        else "variant"
        if "variant" in lesson
        else lesson.get("gate", "intuition")
    )
    out = dict(
        flow="problem_first",
        phase=phase,
        step_name=phase,
        problem=dict(
            question_id=q["id"],
            page_id=q["page_id"],
            source=lesson["reason"],
            number=q["number"],
            points=q["points"],
            stem=q["stem"],
            options=q["options"],
            keywords=_visible_keywords(lesson),
            cite=engine.citation(q),
        ),
    )
    if ops := lesson.get("ops"):
        out["template"] = "cybersec_ops"
        if "snippet" in ops:
            out["problem"]["snippet"] = ops["snippet"]
    if "variant" in lesson:
        out["variant"] = {
            k: lesson["variant"][k] for k in ("stem", "options", "change", "verified")
        }
    if "grading" in lesson:
        grading = lesson["grading"]
        # Pre-fix v5 sessions only stored the score.
        out["passed"] = rubric.passed(grading)
        out["grading"] = grading | dict(passed=out["passed"])
    return out
