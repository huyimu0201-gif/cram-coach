"""Local lesson transitions. The caller owns the write transaction."""

from collections import Counter

from . import drill_filters, mastery, memory, priority, rubric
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
    # Old, manually imported rows may contain an absolute path as their filename.
    filename = re.split(r"[/\\]", str(q["filename"]))[-1]
    return f"({filename} p.{q['num']})"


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
        """select p.id,p.title,p.anchor,p.body,p.num from active_pages p where course=? and length(trim(body))>0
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


def choose(
    db, course, sprint, en, mistakes=False, stars=None, cram=False, *, timezone=None
):
    if not db.execute(
        "select 1 from active_questions where course=?", (course,)
    ).fetchone():
        seed(db, course, en)
    rows = priority.ranked(
        db, course, mistakes=mistakes, stars=stars, cram=cram, timezone=timezone
    )
    if not rows:
        raise LookupError("未覆盖 / No material")
    return rows[0].question_id


def variant(db, q, en, heat):
    return insert_variant(db, q, change_condition(db, q, en, heat))


def change_condition(db, q, en, heat):
    """Plan without writing. The tutor can keep the answer private until grading."""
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
        change = dict(before=m[idx], after=replacement)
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
        change = dict(before="", after=stem[len(q["stem"]) :].strip())
    else:
        parts = points(q["answer"])
        if len(parts) < 2:
            raise ValueError("No verified single-condition variant is available")
        last = db.execute(
            "select response from attempts where course=? and qid=? order by id desc limit 1",
            (q["course"], q["id"]),
        ).fetchone()
        missed = len(parts) - 1
        if last:
            marks = rubric.checkpoints(parts, last[0], "")["rubric"]
            missed = next((i for i, row in enumerate(marks) if not row["hit"]), missed)
        number = next((n for n, x in enumerate(parts) if focus and focus in x), missed)
        condition = (
            f"Give only point {number + 1} of the reference."
            if en
            else f"仅写出参考答案的第 {number + 1} 个要点。"
        )
        stem = q["stem"] + "\n" + condition
        change = dict(before="", after=condition)
        answer = parts[number]
        if not norm(answer):
            raise ValueError("Cannot verify this point")
    return dict(stem=stem, options=q["options"], answer=answer, change=change)


def insert_variant(db, q, item):
    # Repeating a lesson reuses the same FSRS card for the same verified item.
    existing = db.execute(
        """SELECT id,variant_change FROM questions WHERE course=? AND page_id=? AND parent=?
        AND stem=? AND options=? AND answer=? AND analysis=? AND concept_id IS ?
        ORDER BY id LIMIT 1""",
        (
            q["course"],
            q["page_id"],
            q["id"],
            item["stem"],
            item["options"],
            item["answer"],
            item.get("analysis", ""),
            q["concept_id"],
        ),
    ).fetchone()
    change = (
        json.dumps(item["change"], ensure_ascii=False) if item.get("change") else None
    )
    if existing:
        if change and not existing["variant_change"]:
            db.execute(
                "UPDATE questions SET variant_change=? WHERE id=?",
                (change, existing[0]),
            )
        return existing[0]
    return db.execute(
        """insert into questions(course,page_id,stem,options,answer,label,parent,concept_id,analysis,variant_change)
        values (?,?,?,?,?,?,?,?,?,?)""",
        (
            q["course"],
            q["page_id"],
            item["stem"],
            item["options"],
            item["answer"],
            ADAPTED,
            q["id"],
            q["concept_id"],
            item.get("analysis", ""),
            change,
        ),
    ).lastrowid


def reference(q):
    if q["answer"]:
        return q["answer"], q["label"]
    calc = arithmetic(q["stem"])
    return (calc[1] if calc else ""), "⚠️ AI-generated · 无标准答案 / No reference"


def final_value(text):
    """Read a final value or a complete last equation, never a number in prose."""
    line = text.strip().splitlines()[-1] if text.strip() else ""
    return (
        re.sub(r"^(?:答(?:案)?|结果|answer)\s*[:：]\s*", "", line, flags=re.I)
        .replace("＝", "=")
        .split("=")[-1]
        .strip()
    )


def grade(q, response, en):
    result = mark_answer(q, response, en)
    return result["score"], result["mistake_tag"], result["feedback"]


def mark_answer(q, response, en=False):
    answer, label = reference(q)
    proof = citation(q)
    if not answer.strip():
        return dict(
            score=None,
            passed=False,
            mistake_tag="",
            feedback=[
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
    lines = [label] if label else []
    if not objective:
        items = points(answer)
        result = rubric.checkpoints(items, response, proof, en)
        if not rubric.annotated(result["rubric"], items):
            lines.append(RUBRIC)
        lines.extend(row["feedback"] for row in result["rubric"])
        return result | dict(
            mistake_tag="" if result["passed"] else "omission", feedback=lines
        )
    value = final_value(response)
    ok = matches(response, answer) or matches(value, answer)
    if re.fullmatch("[A-H]{2,8}", answer) and re.fullmatch("[a-h]+", norm(value)):
        ok = sorted(norm(value)) == sorted(norm(answer))
    correction = "Use " if en else "修正为 "
    lines.append(("✓ " if ok else "✗ " + correction) + answer + " " + proof)
    return dict(
        score=100 if ok else 0,
        passed=ok,
        mistake_tag="" if ok else "calculation" if arithmetic(q["stem"]) else "choice",
        feedback=lines,
    )


def mark_lines(q, response, en=False):
    """Keep v4 rubric points and align each submitted line with checkable evidence."""
    marked = mark_answer(q, response, en)
    feedback = marked["feedback"]
    answer = reference(q)[0]
    rows = [line.strip() for line in response.splitlines() if line.strip()]
    result = []
    contradiction = False
    for i, line in enumerate(rows, 1):
        local, _, evidence = grade(q, line, en)
        ok = bool(local)
        reason = next((s for s in evidence if s.startswith("✓")), evidence[-1]).lstrip(
            "✓✗ "
        )
        # Validate intermediate equations independently of the final answer.
        terms = re.split("[=＝]", line)
        calc = arithmetic(terms[-2]) if len(terms) >= 2 else None
        if calc:
            value = terms[-1].strip()
            measured = re.fullmatch(r"([+-]?\d+(?:\.\d+)?)\s*[A-Za-z一-鿿²³]+", value)
            exact = matches(value, calc[1]) or (
                measured and matches(measured[1], calc[1]) and matches(value, answer)
            )
            if not exact:
                contradiction = True
                ok = False
                reason = f"{terms[-2].strip()} = {calc[1]}"
            elif i < len(rows):
                ok = True
                reason = "Arithmetic verified" if en else "本行算术成立"
        elif i < len(rows) and not ok:
            expr = rubric._clean(line)
            anchor = q["anchor"] or ""
            pair = arithmetic(terms[-1])
            rule_status, _, why = rubric._claim(anchor, [line])
            if expr and expr in {
                rubric._clean(anchor),
                rubric._clean(q["stem"]).rstrip("=?"),
            }:
                ok = True
                reason = "Matches source" if en else "与原页依据或题设相符"
            elif pair and matches(pair[1], answer):
                ok = True
                reason = "Substitution verified" if en else "代入后与参考结果相符"
            elif (
                "=" in expr and not re.search(r"\d", expr) and rule_status != "missing"
            ):
                ok = rule_status == "met"
                contradiction |= not ok
                reason = why
            else:
                reason = "Unverified step" if en else "未匹配到可核对的采分点，请复核"
        if not answer:
            ok, reason = False, feedback[-1]
        result.append(dict(number=i, text=line, mark="✓" if ok else "✗", reason=reason))
    if contradiction and marked["score"] == 100:
        score = min(
            99, round(100 * sum(r["mark"] == "✓" for r in result) / len(result))
        )
        marked.update(score=score, passed=False, mistake_tag="calculation")
        feedback.append("✗ " + ("Check the arithmetic" if en else "检查中间等式"))
    return marked | dict(lines=result)


def save_attempt(
    db, q, response, marked, media_id=None, uncertain=False, *, flags=None
):
    flags = flags or {}
    # Commit the evidence of help with the attempt. A later confidence change
    # may correct uncertainty, but cannot turn an open-book answer into recall.
    pending = db.execute(
        "UPDATE questions SET pending_hint=0 WHERE id=? AND course=? AND pending_hint=1",
        (q["id"], q["course"]),
    ).rowcount
    mode = db.execute(
        "SELECT mode FROM courses WHERE name=?", (q["course"],)
    ).fetchone()[0]
    assisted = bool(
        pending
        or mode != "closed"
        or not mastery.flag(flags, "closed_book", True)
        or mastery.flag(flags, "used_hint")
        or mastery.flag(flags, "peeked_answer")
    )
    if media_id is not None:
        from .media import read

        read(db, q["course"], media_id)
    attempt_id = db.execute(
        """insert into attempts(course,qid,response,score,mistake_tag,feedback,uncertain,assisted)
        values (?,?,?,?,?,?,?,?)""",
        (
            q["course"],
            q["id"],
            response,
            marked["score"],
            marked["mistake_tag"] or ("uncertain" if uncertain else ""),
            json.dumps(marked["feedback"], ensure_ascii=False),
            uncertain,
            assisted,
        ),
    ).lastrowid
    details = marked["lines"]
    if "rubric" in marked or "tutor_mode" in marked:
        details = {
            k: marked[k] for k in ("lines", "rubric", "tutor_mode") if k in marked
        }
    db.execute(
        "INSERT INTO practice_details(attempt_id,media_id,lines_json) VALUES(?,?,?)",
        (attempt_id, media_id, json.dumps(details, ensure_ascii=False)),
    )
    return attempt_id


def sheet_lines(db, course, mode, heat, en):
    from .mock_exam import cheatsheet_lines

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
        """select p.*,coalesce(miss.n,0) as misses from active_pages p left join
        (select q.page_id,count(*) n from questions q join attempts a on a.qid=q.id
        where q.course=? and a.mistake_tag!='' group by q.page_id) miss on miss.page_id=p.id
        where p.course=? order by case when ?='closed' then coalesce(miss.n,0) end desc,p.filename,p.num""",
        (course, course, mode),
    ):
        text = p["title"] if mode == "open" else p["anchor"]
        lines.append(f"{text} {citation(p)}")
    return lines


def sheet(db, course, mode, fmt, heat, en):
    if mode not in ("open", "closed") or fmt not in ("html", "md"):
        raise ValueError("Unknown sheet format")
    heading = (
        ("Page index" if en else "开卷速查")
        if mode == "open"
        else ("Mistakes & recall" if en else "闭卷速背")
    )
    lines = sheet_lines(db, course, mode, heat, en)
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


def keywords(q, en=False, *, guided=False):
    calc = arithmetic(q["stem"])
    if calc:
        if guided:
            # Picking the operands and operation can solve a one-step exercise.
            # Keep that work for the learner until their own result is in.
            return (
                ["Target → identify the unknown", "Rule → recall the relation"]
                if en
                else ["目标 → 先确定待求量", "原理 → 回忆适用的关系式"]
            )
        m = calc[0]
        return [
            ("First value" if en else "已知量一") + " → " + m[1],
            ("Second value" if en else "已知量二") + " → " + m[3],
            ("Operation" if en else "运算") + " → " + m[2],
        ]
    parts = re.split("[，,；;。？！?!\n]+", q["stem"])
    parts = [x.strip() for x in parts if x.strip()]
    if len(parts) > 1:
        return [
            *(
                ("Given" if en else "条件") + " → " + x[:100]
                for x in parts[:4]
                if x != parts[-1]
            ),
            ("Target" if en else "目标") + " → " + parts[-1][:100],
        ]
    tokens = re.findall(r"[A-Za-z0-9]+|[一-鿿]{2,5}", q["stem"])
    keys = list(
        dict.fromkeys(tokens + ["Given" if en else "已知", "Goal" if en else "求解"])
    )[:5]
    roles = ["Condition", "Target", "Context"] if en else ["条件", "目标", "背景"]
    return [roles[min(i, 2)] + " → " + key for i, key in enumerate(keys)]


def lesson(q, intuition, en, seen):
    cite = citation(q)
    first = ("Reuse" if en else "复用") if seen else ("Start" if en else "起点")
    steps = [f"{first} · {q['anchor']} {cite}"]
    if calc := arithmetic(q["stem"]):
        m = calc[0]
        steps += [f"🟡 a ← {m[1]} · b ← {m[3]}", f"🟡 {m[1]} {m[2]} {m[3]} = □"]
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
        """select 1 from attempts where (uncertain or assisted or score<100) and id in (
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
        memory.trace(db, course, "ungraded", attempt["response"], concept)
        return
    previous = db.execute(
        "SELECT mistake_tag,note,mastery_level FROM review_logs WHERE attempt_id=?",
        (attempt["id"],),
    ).fetchone()
    default = 1 if score != 100 else 2 if attempt["uncertain"] else 4
    level = options.get("mastery_level", default)
    if score is not None and type(level) is int and (level >= 2) != (score == 100):
        raise ValueError("Mastery level contradicts grade")
    if type(level) is int and 0 <= level <= 5:
        level = mastery.conservative_level(level, options)
        if attempt["assisted"] or (
            previous and previous["mastery_level"] <= 1 and score == 100
        ):
            level = min(level, 1)
    tag = options.get("mistake_tag")
    if tag is None and score != 100 and level == 1:
        if previous:
            tag = previous["mistake_tag"]
        elif attempt["mistake_tag"] == "calculation":
            tag = "calc_error"
    card = srs.record(
        db,
        course,
        concept,
        q["id"],
        level,
        attempt_id=attempt["id"],
        mistake_tag=tag,
        note=options.get("note", previous["note"] if previous else ""),
        accuracy=score / 100 if score is not None else None,
        **{
            k: options[k]
            for k in ("duration_ms", "day_start", "timezone", "confidence")
            if k in options
        },
    )
    db.execute(
        """INSERT OR IGNORE INTO card_media(card_id,media_id)
        SELECT ?,media_id FROM practice_details WHERE attempt_id=? AND media_id IS NOT NULL""",
        (card["id"], attempt["id"]),
    )
    db.execute(
        """INSERT OR IGNORE INTO card_media(card_id,media_id)
        SELECT ?,media_id FROM question_images WHERE question_id=? AND kind='question'""",
        (card["id"], q["id"]),
    )


def mistakes(db, course):
    return Counter(
        dict(
            db.execute(
                "select mistake_tag,count(*) from attempts where course=? and mistake_tag!='' group by mistake_tag",
                (course,),
            )
        )
    )


def study(db, course, action, **kw):
    en = kw.get("lang") == "en"
    c = db.execute("select * from courses where name=?", (course,)).fetchone()
    if not c:
        raise LookupError("未覆盖 / No course")
    days = priority.exam_days(c["exam"], kw.get("timezone"))
    sprint = days is not None and 0 <= days <= 1
    current = c["current"]
    step = c["step"] if current else 0
    intuition = c["intuition"]
    concept = c["practice_concept"]
    queue = json.loads(c["practice_queue"])

    def question():
        return db.execute(
            f"""select {FIELDS} from {JOIN} where q.course=? and q.id=?
                and (not exists(select 1 from paper_sealed where page_id=q.page_id)
                     or exists(select 1 from active_questions where id=q.id))""",
            (course, current),
        ).fetchone()

    q = question()
    if current and not q:
        current, step, intuition, queue = None, 0, "", []

    heat = mistakes(db, course)
    content = None
    # A direct reveal must refer to the visible question and cannot produce
    # a successful recall, even if the caller also supplies a correct answer.
    direct = action == "practice_reveal"
    if direct:
        if (
            not sprint
            or not 1 <= step <= 4
            or type(kw.get("id")) is not int
            or current != kw["id"]
        ):
            raise ValueError("Speedrun is unavailable for this question")
        step, intuition = 4, intuition or ("Viewed solution" if en else "速通看解答")
        kw = {k: kw[k] for k in ("timezone", "day_start", "duration_ms") if k in kw}
        kw.update(uncertain=True, peeked_answer=True)
        action = "grade"
    if action == "drill":
        mistakes_only, stars = drill_filters.parse(kw)
        rows = priority.ranked(
            db,
            course,
            mistakes=mistakes_only,
            stars=stars,
            cram=mastery.flag(kw, "cram_24h_mode"),
            timezone=kw.get("timezone"),
        )
        task = priority.target(rows, kw.get("question_id"))
        kw.update(concept_id=task.concept_id, qids=[task.question_id])
        action = "practice"
    if action == "practice":
        concept = kw["concept_id"]
        if (
            concept is not None
            and c["coach_mode"] == "strict"
            and db.execute(
                """SELECT 1 FROM tutor_sessions WHERE course=? AND concept_id=?
               AND mode='interactive' GROUP BY concept_id HAVING sum(status='completed')=0""",
                (course, concept),
            ).fetchone()
        ):
            raise ValueError("Complete the explanation check first")
        qids = kw["qids"]
        if not 1 <= len(qids) <= 3 or len(set(qids)) != len(qids):
            raise ValueError("Choose one to three questions")
        current, *queue = qids
        step, intuition = 1, ""
    elif action == "next":
        filters = drill_filters.parse(kw)
        if step in (0, 6):
            cram = mastery.flag(kw, "cram_24h_mode")
            if queue:
                candidates = priority.ranked(
                    db,
                    course,
                    cid=concept,
                    mistakes=filters[0],
                    stars=filters[1],
                    cram=cram,
                    timezone=kw.get("timezone"),
                )
                queue = [
                    task.question_id
                    for task in candidates
                    if task.question_id in queue and not task.ready_at
                ]
            if queue:
                current = queue.pop(0)
            else:
                concept = None
                current = choose(
                    db, course, sprint, en, *filters, cram, timezone=kw.get("timezone")
                )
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
        source = rubric.math_key(q["anchor"] or "")
        formula = (
            source is not None
            and "=" in source
            and source == rubric.math_key(intuition)
        )
        if not formula and (
            re.search(
                r"[=×÷*/^∑√≈≤≥<>$+]|[a-zA-Z0-9]\s*[−-]\s*\d|\\(?:frac|sum|sqrt)",
                unicodedata.normalize("NFKC", intuition),
            )
            or not re.search(r"[^\W\d_]", intuition)
        ):
            raise ValueError("Use words or the initial source formula")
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
            response = "" if direct else required(kw.get("answer"))
            marked = mark_lines(q, response, en)
            if direct:
                marked["tutor_mode"] = "speedrun"
                if marked["score"] is not None:
                    marked.update(score=0, passed=False)
            aid = save_attempt(db, q, response, marked, kw.get("media_id"), flags=kw)
            db.execute(
                "insert or ignore into taught(course,anchor) values (?,?)",
                (course, q["anchor"]),
            )
            step = 5
        elif step < 5:
            raise ValueError("Grade first")
        else:
            previous = db.execute(
                """SELECT id,score,response FROM attempts WHERE course=? AND qid=?
                   ORDER BY id DESC LIMIT 1""",
                (course, current),
            ).fetchone()
            if previous is None or not previous["response"]:
                raise ValueError("Cannot change the confidence of a revealed solution")
            aid, score_value = previous["id"], previous["score"]
        db.execute(
            """update attempts set uncertain=?, mistake_tag=case when score<100
            then mistake_tag when ? then 'uncertain' else '' end
            where id=(select max(id) from attempts where course=? and qid=?)""",
            (uncertain, uncertain, course, current),
        )
        if action == "grade":
            score_value = marked["score"]
        kw.setdefault("closed_book", c["mode"] == "closed" or action == "confidence")
        mastery.record(
            db,
            course,
            current,
            score_value == 100 if score_value is not None else None,
            dict(
                kw,
                uncertain=uncertain,
                _edit_confidence=action == "confidence",
            ),
            kind="grade",
            source_id=aid,
        )
        owner = sync_mastery(db, q, concept, queue)
        record_attempt(db, q, owner, kw)
        heat = mistakes(db, course)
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
            log = db.execute(
                """UPDATE review_logs SET mistake_tag=? WHERE attempt_id=(
                SELECT max(id) FROM attempts WHERE course=? AND qid=?) RETURNING id""",
                (tag, course, current),
            ).fetchone()
            if log:
                memory.review(db, course, log[0])
        heat = mistakes(db, course)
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
        "select count(*) from active_questions where course=? and parent is null",
        (course,),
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
        speedrun_available=sprint and 1 <= step <= 4,
        tutor_mode="speedrun" if direct else "gated",
        score=int(score or 0),
        mistakes=sum(heat.values()),
        status=status,
        heat=dict(heat),
        chapter=chapter,
        total_count=total,
        graded_score=None,
        line_grades=[],
        inline_media=[],
        trace=[],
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
    if q["options"]:
        out["retest"] = mastery.retest_info(db, course, current, kw.get("timezone"))
    if step >= 2:
        out["keywords"] = keywords(q, en, guided=step < 5)
    if step >= 4 and intuition:
        seen = db.execute(
            "select 1 from taught where course=? and anchor=?", (course, q["anchor"])
        ).fetchone()
        if step == 4:
            start = ("Reuse" if en else "复用") if seen else ("Start" if en else "起点")
            prompt = (
                "Write the initial formula or principle and the givens before the result."
                if en
                else "先写起始公式或判断依据，列出已知条件，再写结论。"
            )
            out["derivation"] = [f"{start} · {prompt} {citation(q)}"]
        else:
            out.update(anchor=q["anchor"], derivation=lesson(q, intuition, en, seen))
    if step >= 5 and intuition:
        a = db.execute(
            "select * from attempts where course=? and qid=? order by id desc limit 1",
            (course, current),
        ).fetchone()
        feedback = json.loads(a["feedback"])
        details = db.execute(
            "SELECT media_id,lines_json FROM practice_details WHERE attempt_id=?",
            (a["id"],),
        ).fetchone()
        if details:
            saved = json.loads(details["lines_json"])
            # Historical attempts stored just the array of per-line marks.
            if isinstance(saved, dict):
                out.update(
                    {k: saved[k] for k in ("rubric", "tutor_mode") if k in saved}
                )
                saved = saved["lines"]
            out.update(media_id=details["media_id"], line_grades=saved)
        log = db.execute(
            """SELECT mastery_level,mistake_tag,note,card_id,duration_ms,confidence,
               calibration_gap FROM review_logs WHERE attempt_id=?""",
            (a["id"],),
        ).fetchone()
        out["srs"] = dict(log) if log else None
        review = "Compare prediction to result" if en else "对照预判与结果"
        out.update(
            answer=answer,
            analysis=q["analysis"],
            feedback=feedback,
            graded_score=a["score"],
            passed=a["score"] == 100,
            mistake_tag=a["mistake_tag"],
            uncertain=bool(a["uncertain"]),
            assisted=bool(a["assisted"]),
            rubric_label=RUBRIC if RUBRIC in feedback else "",
            review=f"🟡 {review} · {intuition} → {answer} {citation(q)}",
        )
        if step == 6 and answer:
            out["exam_sentence"] = (
                f"🟡 Based on {q['anchor']}, the answer is {answer}. {citation(q)}"
                if en
                else f"🟡 依据「{q['anchor']}」，可得：{answer}。{citation(q)}"
            )
    from . import teaching_blocks

    teaching_blocks.practice(db, course, q, out)
    return out
