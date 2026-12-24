"""Local lesson transitions. The caller owns the write transaction."""

from collections import Counter
from datetime import date
from decimal import Decimal, InvalidOperation
from html import escape
import json
import operator
import re
import unicodedata

GENERATED = "⚠️ AI-generated"
ADAPTED = "⚠️ AI-adapted"
RUBRIC = "⚠️ AI-inferred rubric"
OPS = {
    "+": operator.add,
    "-": operator.sub,
    "×": operator.mul,
    "*": operator.mul,
    "/": operator.truediv,
    "÷": operator.truediv,
}
EXPR = re.compile(r"^\s*(\d{1,9})\s*([+×*/÷-])\s*(\d{1,9})\s*(?:[=＝]\s*)?[?？]?\s*$")
FIELDS = """q.*,p.title,p.filename,p.num,p.body,p.anchor"""
JOIN = """questions q join pages p on p.id=q.page_id and p.course=q.course"""


def norm(x):
    return re.sub(
        r"[\s,，。、.;；!！]+", "", unicodedata.normalize("NFKC", x).casefold()
    )


def points(answer):
    return [
        x.strip() for x in re.split(r"[；;。\n]|(?<=[a-zA-Z])\.\s+", answer) if norm(x)
    ] or [answer]


def citation(q):
    return f"({q['filename']} p.{q['num']})"


def arithmetic(stem):
    m = EXPR.fullmatch(stem)
    if not m or (m[2] in "/÷" and (not int(m[3]) or int(m[1]) % int(m[3]))):
        return None
    a, b = int(m[1]), int(m[3])
    result = int(OPS[m[2]](a, b))
    return m, str(result)


def matches(response, answer):
    try:
        return Decimal(response) == Decimal(answer)
    except InvalidOperation:
        return norm(response) == norm(answer)


def required(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 12000:
        raise ValueError("Enter a non-empty response (max 12000 characters)")
    return value.strip()


def seed(db, course, en):
    rows = db.execute(
        """select p.id,p.title,p.anchor,p.body,p.num from pages p where course=? and length(trim(body))>0
        order by (p.anchor!=p.title) desc,length(body) desc,p.id limit 25""",
        (course,),
    )
    for p in rows:
        text = p["anchor"]
        if not text or text == p["title"]:
            text = next(
                (
                    x.strip()
                    for x in p["body"].splitlines()
                    if x.strip() and not x.startswith("#")
                ),
                "",
            )
        if not text:
            continue
        instruction = "Recall the core statement" if en else "请复述本页的核心要点"
        stem = f"{p['title']} · p.{p['num']} — {instruction}"
        db.execute(
            "insert into questions(course,page_id,stem,answer,label) values (?,?,?,?,?)",
            (course, p["id"], stem, text[:240], GENERATED),
        )


def choose(db, course, sprint, en):
    if not db.execute("select 1 from questions where course=?", (course,)).fetchone():
        seed(db, course, en)
    # Prioritize frequent exam items and repeat mistakes. Rotate once before retesting.
    rows = db.execute(
        f"""with history as (
        select qid,max(id) as seen,sum(case when mistake_tag!='' then 1 else 0 end) as missed
        from attempts where course=? group by qid)
        select q.id,q.frequency,q.label,q.anchor_core,h.seen,coalesce(h.missed,0) as missed
        from (select q.*,p.anchor!=p.title as anchor_core from {JOIN} where q.course=? and q.parent is null) q
        left join history h on q.id=h.qid
        order by (q.label='') desc,q.frequency desc,q.id""",
        (course, course),
    ).fetchall()
    if not rows:
        raise LookupError("未覆盖 / No material")
    maxfreq = rows[0]["frequency"]
    if sprint:
        rows = [
            r
            for r in rows
            if r["frequency"] >= maxfreq or r["missed"] or r["anchor_core"]
        ]
    # Keep a high-priority question from permanently starving other review items.
    if len(rows) > 1 and all(r["seen"] for r in rows):
        latest = max(r["seen"] for r in rows)
        rows = [r for r in rows if r["seen"] != latest]
    candidate = min(
        rows,
        key=lambda r: (
            bool(r["seen"]),
            -int(not r["label"]),
            -(r["frequency"] + r["missed"] * 3 + r["anchor_core"]),
            r["seen"] or 0,
            r["id"],
        ),
    )
    return candidate["id"]


def variant(db, q, en, heat):
    if not q["answer"]:
        raise ValueError("A verified reference is required")
    # Choose a single operand, or a single recall position in a reference sequence.
    focus = heat.most_common(1)[0][0] if heat else ""
    calc = arithmetic(q["stem"])
    if calc and matches(q["answer"], calc[1]):
        m = calc[0]
        idx = 3 if focus in ("units", "factor", "乘数") and m[2] not in "÷/" else 1
        delta = int(m[3]) if m[2] in "÷/" else 1
        replacement = str(int(m[idx]) + delta)
        stem = q["stem"][: m.start(idx)] + replacement + q["stem"][m.end(idx) :]
        revised = arithmetic(stem)
        if not revised:
            raise ValueError("Cannot verify this variant")
        answer = revised[1]
        if not matches(answer, str(OPS[m[2]](int(revised[0][1]), int(revised[0][3])))):
            raise ValueError("Unverified result")
    elif q["options"] and re.fullmatch("[A-H]{1,8}", q["answer"], re.I):
        rows = q["options"].splitlines()
        labels = [re.match(r"^([A-H])\s*[.、．)）:：]?\s*(.+)$", x) for x in rows]
        choices = {m[1]: m[2] for m in labels if m}
        keys = set(q["answer"].upper())
        if (
            not keys.issubset(choices)
            or len(choices) != len(rows)
            or len(keys) >= len(choices)
            or len(choices) < 2
            or len(set(choices.values())) != len(choices)
        ):
            raise ValueError("Cannot verify this choice set")
        # Invert the selection condition, keeping the evidence and options intact.
        stem = (
            q["stem"]
            + "\n"
            + (
                "Instead, select every option that does NOT answer the original question."
                if en
                else "变式条件：改选所有不符合原题要求的选项。"
            )
        )
        answer = "".join(sorted(set(choices) - keys))
    else:
        parts = points(q["answer"])
        if len(parts) < 2:
            raise ValueError("No verified single-condition variant is available")
        last = db.execute(
            "select response from attempts where course=? and qid=? order by id desc limit 1",
            (q["course"], q["id"]),
        ).fetchone()
        missed = next(
            (
                i
                for i, item in enumerate(parts)
                if last and norm(item) not in norm(last[0])
            ),
            len(parts) - 1,
        )
        number = next((n for n, x in enumerate(parts) if focus and focus in x), missed)
        condition = (
            f"Give only point {number + 1} of the reference."
            if en
            else f"仅写出参考答案的第 {number + 1} 个要点。"
        )
        stem = q["stem"] + "\n" + condition
        answer = parts[number]
        if not norm(answer):
            raise ValueError("Cannot verify this point")
    return db.execute(
        """insert into questions(course,page_id,stem,options,answer,label,parent,concept_id)
        values (?,?,?,?,?,?,?,?)""",
        (
            q["course"],
            q["page_id"],
            stem,
            q["options"],
            answer,
            ADAPTED,
            q["id"],
            q["concept_id"],
        ),
    ).lastrowid


def reference(q):
    if q["answer"]:
        return q["answer"], q["label"]
    calc = arithmetic(q["stem"])
    return (calc[1] if calc else ""), "⚠️ AI-generated · 无标准答案 / No reference"


def grade(q, response, en):
    answer, label = reference(q)
    proof = citation(q)
    if not answer:
        return (
            None,
            "",
            [
                "⚠️ No reference. Review manually."
                if en
                else "⚠️ 资料未覆盖标准答案，请人工核对。"
            ],
        )
    objective = bool(
        re.fullmatch(
            r"(?:[A-Ha-h]{1,8}|正确|错误|对|错|true|false|[-+]?\d+(?:\.\d+)?)",
            answer,
            re.I,
        )
    ) or bool(q["options"])
    items = [answer] if objective else points(answer)
    lines = [] if objective else [RUBRIC]
    if label:
        lines.insert(0, label)
    hits = 0
    for item in items:
        if objective:
            ok = matches(response, item)
            if re.fullmatch("[A-H]{2,8}", item) and re.fullmatch(
                "[a-h]+", norm(response)
            ):
                ok = sorted(norm(response)) == sorted(norm(item))
        else:
            ok = any(
                norm(item) in norm(part)
                and not re.search(
                    r"(?:不要|无需|不能|不应|不必|禁止|不得|没有|不|never|not)"
                    + re.escape(norm(item)),
                    norm(part),
                )
                for part in re.split(r"[,，;；。\n]", response)
            ) or norm(item) == norm(response)
        hits += int(ok)
        correction = "Use " if en else "修正为 "
        lines.append(("✓ " if ok else "✗ " + correction) + item + " " + proof)
    score = round(100 * hits / len(items))
    tag = (
        ""
        if score == 100
        else (
            "calculation"
            if arithmetic(q["stem"])
            else "choice"
            if objective
            else "omission"
        )
    )
    return score, tag, lines


def sheet(db, course, mode, fmt, heat, en):
    from .mock_exam import cheatsheet_lines

    if mode not in ("open", "closed") or fmt not in ("html", "md"):
        raise ValueError("Unknown sheet format")
    heading = (
        ("Page index" if en else "开卷速查")
        if mode == "open"
        else ("Mistakes & recall" if en else "闭卷速背")
    )
    lines = []
    if mode == "closed":
        lines.extend(f"{k} × {n}" for k, n in heat.most_common())
    lines.extend(cheatsheet_lines(db, course, en))
    for row in db.execute(
        f"""select p.filename,p.num,p.anchor,count(*) n
        from {JOIN} join attempts a on a.course=q.course and a.qid=q.id
        where q.course=? and a.uncertain=1 group by p.id order by n desc,p.id""",
        (course,),
    ):
        label = "Uncertain" if en else "蒙对/不确定"
        lines.append(f"{label} × {row['n']} · {row['anchor']} {citation(row)}")
    for p in db.execute(
        """select p.*,coalesce(miss.n,0) as misses from pages p left join
        (select q.page_id,count(*) n from questions q join attempts a on a.qid=q.id
        where q.course=? and a.mistake_tag!='' group by q.page_id) miss on miss.page_id=p.id
        where p.course=? order by case when ?='closed' then coalesce(miss.n,0) end desc,p.filename,p.num""",
        (course, course, mode),
    ):
        text = p["title"] if mode == "open" else p["anchor"]
        lines.append(f"{text} {citation(p)}")
    if fmt == "html":
        return (
            '<!doctype html><meta charset="utf-8"><style>body{font:12pt/1.55 system-ui}li{break-inside:avoid;overflow-wrap:anywhere}@page{margin:14mm}</style><h1>'
            + escape(heading)
            + "</h1><ol>"
            + "".join("<li>" + escape(x) + "</li>" for x in lines)
            + "</ol>"
        )
    return (
        "# "
        + heading
        + "\n\n"
        + "\n".join(
            "- " + re.sub(r"([\\*_`\[\]])", r"\\\1", escape(" ".join(x.splitlines())))
            for x in lines
        )
    )


def lesson(q, intuition, en, seen):
    cite = citation(q)
    first = ("Reuse" if en else "复用") if seen else ("Start" if en else "起点")
    steps = [f"{first} · {q['anchor']} {cite}"]
    if calc := arithmetic(q["stem"]):
        m = calc[0]
        steps += [f"🟡 a ← {m[1]} · b ← {m[3]}", f"🟡 {m[1]} {m[2]} {m[3]} = □"]
    elif q["analysis"] and not seen:
        steps += [f"{x} {cite}" for x in points(q["analysis"])]
    elif q["options"]:
        steps += [
            "🟡 "
            + (
                "Test each choice against the anchor."
                if en
                else "用锚点逐一核对各选项，排除与条件冲突的项。"
            )
        ]
    else:
        steps += [
            "🟡 "
            + (
                "Write the conditions, then the conclusion."
                if en
                else "按条件、依据、结论的顺序写出关键步骤。"
            )
        ]
    steps += [
        "🟡 "
        + ("Compare with your prediction" if en else "回看预判")
        + " · "
        + intuition
    ]
    return steps


def sync_mastery(db, q, concept, remaining):
    """A guessed answer is a review signal, even at a perfect score."""
    # An older batch or generated question may still name an archived topic.
    for candidate in (concept, q["concept_id"]):
        if (
            candidate is not None
            and db.execute(
                """SELECT 1 FROM concepts c JOIN concept_pages m ON m.concept_id=c.id
            WHERE c.id=? AND c.course=? AND c.active AND m.page_id=?""",
                (candidate, q["course"], q["page_id"]),
            ).fetchone()
        ):
            concept = candidate
            break
    else:
        concept = None
    if concept is None:
        # A page shared by multiple concepts does not identify a single skill.
        if not db.execute(
            "select 1 from concept_pages where page_id=?", (q["page_id"],)
        ).fetchone():
            # Practice-only clients may never have requested the outline.
            from .outline import index

            index(db, q["course"])
        links = db.execute(
            """select c.id from concepts c join concept_pages cp on cp.concept_id=c.id
            where c.course=? and c.active=1 and cp.page_id=? limit 2""",
            (q["course"], q["page_id"]),
        ).fetchall()
        if len(links) != 1:
            return
        concept = links[0][0]
        if q["concept_id"] is not None:
            db.execute(
                "UPDATE questions SET concept_id=? WHERE id=?", (concept, q["id"])
            )
    # A later easy item cannot erase an unresolved mistake. Retrying the
    # original or its single-condition variant can clear the same mistake.
    unresolved = db.execute(
        """select 1 from attempts where (uncertain or score<100) and id in (
          select max(a.id) from concept_pages cp join questions q on q.page_id=cp.page_id
          join attempts a on a.course=q.course and a.qid=q.id
          where cp.concept_id=? and q.course=? and (q.concept_id is null or q.concept_id=?)
          group by coalesce(q.parent,q.id)
        ) limit 1""",
        (concept, q["course"], concept),
    ).fetchone()
    level = 1 if unresolved else 2 if remaining or not reference(q)[0] else 3
    db.execute(
        "update concepts set mastery=? where id=? and course=? and active=1",
        (level, concept, q["course"]),
    )
    return concept


def record_attempt(db, q, concept, options):
    from . import srs

    course = q["course"]
    attempt = db.execute(
        "SELECT * FROM attempts WHERE course=? AND qid=? ORDER BY id DESC LIMIT 1",
        (course, q["id"]),
    ).fetchone()
    score = attempt["score"]
    if score is None and "mastery_level" not in options:
        return
    previous = db.execute(
        "SELECT mistake_tag,note FROM review_logs WHERE attempt_id=?", (attempt["id"],)
    ).fetchone()
    default = 1 if score != 100 else 2 if attempt["uncertain"] else 4
    level = options.get("mastery_level", default)
    if score is not None and type(level) is int and (level >= 2) != (score == 100):
        raise ValueError("Mastery level contradicts grade")
    tag = options.get("mistake_tag")
    if tag is None and score != 100 and level == 1:
        if previous:
            tag = previous["mistake_tag"]
        elif attempt["mistake_tag"] == "calculation":
            tag = "calc_error"
    srs.record(
        db,
        course,
        concept,
        q["id"],
        level,
        attempt_id=attempt["id"],
        mistake_tag=tag,
        note=options.get("note", previous["note"] if previous else ""),
        **{
            k: options[k]
            for k in ("duration_ms", "day_start", "timezone")
            if k in options
        },
    )


def study(db, course, action, **kw):
    en = kw.get("lang") == "en"
    c = db.execute("select * from courses where name=?", (course,)).fetchone()
    if not c:
        raise LookupError("未覆盖 / No course")
    days = (date.fromisoformat(c["exam"]) - date.today()).days if c["exam"] else None
    sprint = days is not None and days <= 1
    current = c["current"]
    step = c["step"] if current else 0
    intuition = c["intuition"]
    concept = c["practice_concept"]
    queue = json.loads(c["practice_queue"])

    def question():
        return db.execute(
            f"select {FIELDS} from {JOIN} where q.course=? and q.id=?",
            (course, current),
        ).fetchone()

    q = question()

    def mistakes():
        return Counter(
            {
                r[0]: r[1]
                for r in db.execute(
                    "select mistake_tag,count(*) from attempts where course=? and mistake_tag!='' group by mistake_tag",
                    (course,),
                )
            }
        )

    heat = mistakes()
    content = None
    if action == "practice":
        concept = kw["concept_id"]
        qids = kw["qids"]
        if not 1 <= len(qids) <= 3 or len(set(qids)) != len(qids):
            raise ValueError("Choose one to three questions")
        current, *queue = qids
        step, intuition = 1, ""
    elif action == "next":
        if step in (0, 6):
            if queue:
                current = queue.pop(0)
            else:
                concept = None
                current = choose(db, course, sprint, en)
            step, intuition = 1, ""
        elif step in (1, 2, 5):
            step += 1
        else:
            raise ValueError(
                "Submit intuition first" if step == 3 else "Submit an answer first"
            )
    elif action == "submit-intuition":
        if step != 3:
            raise ValueError("Reach step 3 first")
        intuition = required(kw.get("intuition"))
        if re.search(
            r"[=×÷*/^∑√≈≤≥<>$+]|[a-zA-Z0-9]\s*[−-]\s*\d|\\(?:frac|sum|sqrt)",
            unicodedata.normalize("NFKC", intuition),
        ) or not re.search(r"[^\W\d_]", intuition):
            raise ValueError("Predict in words, without formulas")
        step = 4
    elif action in ("grade", "confidence"):
        uncertain = kw.get(
            "uncertain",
            kw.get("mastery_level") in (2, 3) if action == "grade" else None,
        )
        if type(uncertain) is not bool:
            raise ValueError("Confidence must be a boolean")
        if action == "grade":
            if step != 4 or not intuition:
                raise ValueError("Submit intuition before grading")
            response = required(kw.get("answer"))
            score, tag, lines = grade(q, response, en)
            db.execute(
                "insert into attempts(course,qid,response,score,mistake_tag,feedback) values (?,?,?,?,?,?)",
                (
                    course,
                    current,
                    response,
                    score,
                    tag,
                    json.dumps(lines, ensure_ascii=False),
                ),
            )
            db.execute(
                "insert or ignore into taught(course,anchor) values (?,?)",
                (course, q["anchor"]),
            )
            step = 5
        elif step < 5:
            raise ValueError("Grade first")
        db.execute(
            """update attempts set uncertain=?, mistake_tag=case when score<100
            then mistake_tag when ? then 'uncertain' else '' end
            where id=(select max(id) from attempts where course=? and qid=?)""",
            (uncertain, uncertain, course, current),
        )
        owner = sync_mastery(db, q, concept, queue)
        record_attempt(db, q, owner, kw)
        heat = mistakes()
    elif action == "variant":
        if step < 5 or q["parent"]:
            raise ValueError("Complete an original question first")
        current = variant(db, q, en, heat)
        step, intuition = 1, ""
    elif action == "tag":
        tag = required(kw.get("tag"))
        if not re.fullmatch(r"[\w-]{1,40}", tag) or step < 5:
            raise ValueError("Use a short mistake tag after grading")
        n = db.execute(
            """update attempts set mistake_tag=? where id=(select max(id) from attempts where course=? and qid=?) and score<100""",
            (tag, course, current),
        ).rowcount
        if not n:
            raise ValueError("No mistake to tag")
        from .srs import MISTAKE_TAGS

        if tag in MISTAKE_TAGS:
            db.execute(
                """UPDATE review_logs SET mistake_tag=? WHERE attempt_id=(
                SELECT max(id) FROM attempts WHERE course=? AND qid=?)""",
                (tag, course, current),
            )
        heat = mistakes()
    elif action == "cheatsheet":
        content = sheet(
            db, course, kw.get("mode") or c["mode"], kw.get("format") or "md", heat, en
        )
    elif action != "status":
        raise ValueError("Unknown study action")
    if action not in ("status", "cheatsheet"):
        db.execute(
            """update courses set current=?,step=?,intuition=?,
            practice_concept=?,practice_queue=? where name=?""",
            (current, step, intuition, concept, json.dumps(queue), course),
        )
        q = question()
    score = db.execute(
        "select round(avg(score)) from attempts where course=?", (course,)
    ).fetchone()[0]
    total = db.execute(
        "select count(*) from questions where course=? and parent is null", (course,)
    ).fetchone()[0]
    chapter = q["title"] if q else course
    command = {3: "submit-intuition", 4: "grade"}.get(step, "next")
    status = f"📍 {chapter} · {step}/6 · {int(score or 0)}% · {sum(heat.values())} ✗ · {days if days is not None else '—'}d · {command}"
    out = dict(
        step=step,
        id=current,
        page_id=None,
        stem="",
        options="",
        label="",
        cite="",
        keywords=[],
        intuition=intuition,
        anchor="",
        derivation=[],
        answer="",
        feedback=[],
        exam_sentence="",
        days=days,
        sprint=sprint,
        score=int(score or 0),
        mistakes=sum(heat.values()),
        status=status,
        heat=dict(heat),
        chapter=chapter,
        total_count=total,
        graded_score=None,
        rubric_label="",
        review="",
        mistake_tag="",
        uncertain=False,
        practice_concept=concept,
        practice_remaining=len(queue),
    )
    if content is not None:
        out["content"] = content
    if not q:
        return out
    answer, label = reference(q)
    out.update(
        stem=q["stem"],
        options=q["options"],
        label=label,
        cite=citation(q),
        page_id=q["page_id"],
    )
    if step >= 2:
        tokens = re.findall(r"[A-Za-z0-9]+|[一-鿿]{2,5}", q["stem"])
        keys = list(
            dict.fromkeys(
                tokens
                + [q["title"], "Given" if en else "已知", "Goal" if en else "求解"]
            )
        )[:5]
        out["keywords"] = keys
        calc = arithmetic(q["stem"])
        if calc:
            m = calc[0]
            out["keywords"] = [
                ("First value" if en else "已知量一") + " → " + m[1],
                ("Second value" if en else "已知量二") + " → " + m[3],
                ("Operation" if en else "运算") + " → " + m[2],
            ]
        else:
            roles = (
                ["Condition", "Target", "Context"] if en else ["条件", "目标", "背景"]
            )
            out["keywords"] = [
                roles[min(i, 2)] + " → " + key for i, key in enumerate(keys)
            ]
    if step >= 4 and intuition:
        seen = db.execute(
            "select 1 from taught where course=? and anchor=?", (course, q["anchor"])
        ).fetchone()
        out.update(anchor=q["anchor"], derivation=lesson(q, intuition, en, seen))
    if step >= 5 and intuition:
        a = db.execute(
            "select * from attempts where course=? and qid=? order by id desc limit 1",
            (course, current),
        ).fetchone()
        feedback = json.loads(a["feedback"])
        log = db.execute(
            "SELECT mastery_level,mistake_tag,note,card_id FROM review_logs WHERE attempt_id=?",
            (a["id"],),
        ).fetchone()
        out["srs"] = dict(log) if log else None
        review = "Compare prediction to result" if en else "对照预判与结果"
        out.update(
            answer=answer,
            feedback=feedback,
            graded_score=a["score"],
            mistake_tag=a["mistake_tag"],
            uncertain=bool(a["uncertain"]),
            rubric_label=RUBRIC if RUBRIC in feedback else "",
            review=f"🟡 {review} · {intuition} → {answer} {citation(q)}",
        )
        if step == 6 and answer:
            out["exam_sentence"] = (
                f"🟡 Based on {q['anchor']}, the answer is {answer}. {citation(q)}"
                if en
                else f"🟡 依据「{q['anchor']}」，可得：{answer}。{citation(q)}"
            )
    return out
