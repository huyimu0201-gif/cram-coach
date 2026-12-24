"""Timed mock papers. Writer transactions never span a provider request."""

from collections import Counter
from datetime import datetime, timedelta, timezone
import json
from math import ceil

from . import cards, engine, outline, srs

ACTIONS = {"mock_create", "mock_get", "mock_save", "mock_submit"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS mock_exams(
  id INTEGER PRIMARY KEY, course TEXT NOT NULL, title TEXT NOT NULL,
  duration_min INTEGER NOT NULL, total_points INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','submitted')),
  started_at TEXT NOT NULL, submitted_at TEXT, score REAL, report_json TEXT,
  revision INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS mock_history ON mock_exams(course,id);
CREATE TABLE IF NOT EXISTS mock_items(
  id INTEGER PRIMARY KEY, exam_id INTEGER NOT NULL REFERENCES mock_exams(id),
  position INTEGER NOT NULL, question_id INTEGER NOT NULL, concept_id INTEGER,
  chapter TEXT NOT NULL, points INTEGER NOT NULL CHECK(points>0),
  flagged INTEGER NOT NULL DEFAULT 0, guessed INTEGER NOT NULL DEFAULT 0,
  student_answer TEXT NOT NULL DEFAULT '', earned_points REAL, rubric_json TEXT,
  mistake_tag TEXT NOT NULL DEFAULT '', UNIQUE(exam_id,position), UNIQUE(exam_id,question_id));
"""


def _now():
    return datetime.now(timezone.utc)


def _integer(value, maximum=2**63 - 1):
    if type(value) is not int or not 1 <= value <= maximum:
        raise ValueError("Invalid integer")
    return value


def _candidates(db, course, count):
    rows = db.execute(
        """WITH overdue AS (
           SELECT concept_id,count(*) AS n FROM srs_cards
           WHERE course=? AND due_at<=? GROUP BY concept_id)
        SELECT q.id, q.stem, q.options, q.answer, q.label, c.id AS cid, c.chapter,
          3*c.stars + min(q.frequency,10) +
          COALESCE(6-c.mastery_level,
            CASE c.mastery WHEN 1 THEN 6 WHEN 0 THEN 3 WHEN 2 THEN 2 ELSE 0 END) +
          4*min(coalesce(overdue.n,0),5) AS priority
        FROM questions q JOIN concept_pages m ON m.page_id=q.page_id
        JOIN concepts c ON c.id=m.concept_id AND c.course=q.course AND c.active=1
        LEFT JOIN overdue ON overdue.concept_id=c.id
        WHERE q.course=? AND q.parent IS NULL
          AND (q.concept_id IS NULL OR q.concept_id=c.id)
        ORDER BY (q.label='') DESC, priority DESC, q.id, c.id""",
        (course, _now().isoformat(), course),
    )
    chosen, seen = [], set()
    for q in rows:
        # Keep punctuation and case: 1.2 and 12 or m and M may differ.
        key = (" ".join(q["stem"].split()), " ".join(q["options"].split()))
        if key in seen or not engine.reference(q)[0].strip():
            continue
        seen.add(key)
        chosen.append(q)
        if len(chosen) == count:
            break
    return chosen


def _supplement(db, course, needed, model):
    # Bound both the source window and the number of paid calls per paper.
    pages = []
    remaining = 12000
    for row in db.execute(
        """SELECT id,filename,num,substr(body,1,12000) AS body FROM pages
           WHERE course=? AND length(trim(body))>0 ORDER BY id LIMIT 12""",
        (course,),
    ):
        pages.append(dict(row) | {"body": row["body"][:remaining]})
        remaining -= len(pages[-1]["body"])
        if not remaining:
            break
    if not pages:
        return []
    text = model(
        "generate",
        {"pages": pages, "count": min(needed, 3)},
        cards.INSTRUCTIONS["generate"] + "最多生成 count 道题。",
    )
    if text is None:
        return []
    return cards.validate_questions(cards.parse_json(text).get("questions"), pages)[
        :needed
    ]


def _create(db, course, args, model):
    total = _integer(args.get("total_points", 100), 10000)
    count = _integer(args.get("count", min(total, 10)), min(100, total))
    duration = _integer(args.get("duration_min", 90), 1440)
    title = engine.required(args.get("title", "模拟考试"))
    if len(title) > 160:
        raise ValueError("Title too long")

    db.execute("BEGIN IMMEDIATE")
    outline.index(db, course)
    chosen = _candidates(db, course, count)
    if model and len(chosen) < count:
        db.commit()
        questions = _supplement(db, course, count - len(chosen), model)
        db.execute("BEGIN IMMEDIATE")
        for q in questions:
            db.execute(
                """INSERT INTO questions(course,page_id,stem,answer,analysis,options,label)
                SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(
                  SELECT 1 FROM questions WHERE course=? AND stem=? AND options=?)""",
                (
                    course,
                    q["page_id"],
                    q["stem"],
                    q["answer"],
                    q["analysis"],
                    q["options"],
                    engine.GENERATED,
                    course,
                    q["stem"],
                    q["options"],
                ),
            )
        chosen = _candidates(db, course, count)
    if (
        not chosen
        and not db.execute(
            "SELECT 1 FROM questions WHERE course=?", (course,)
        ).fetchone()
    ):
        engine.seed(db, course, args.get("lang") == "en")
        chosen = _candidates(db, course, count)
    if not chosen:
        raise LookupError("No gradable questions")
    exam_id = db.execute(
        """INSERT INTO mock_exams(course,title,duration_min,total_points,started_at)
        VALUES(?,?,?,?,?)""",
        (course, title, duration, total, _now().isoformat()),
    ).lastrowid
    base, extra = divmod(total, len(chosen))
    db.executemany(
        """INSERT INTO mock_items(exam_id,position,question_id,concept_id,chapter,points)
        VALUES(?,?,?,?,?,?)""",
        [
            (exam_id, i, q["id"], q["cid"], q["chapter"], base + (i <= extra))
            for i, q in enumerate(chosen, 1)
        ],
    )
    return _view(db, _exam(db, course, exam_id))


def _exam(db, course, exam_id):
    exam = db.execute(
        "SELECT * FROM mock_exams WHERE course=? AND id=?", (course, _integer(exam_id))
    ).fetchone()
    if not exam:
        raise LookupError("Unknown exam")
    return exam


def _deadline(exam):
    return datetime.fromisoformat(exam["started_at"]) + timedelta(
        minutes=exam["duration_min"]
    )


def _items(db, exam):
    return db.execute(
        """SELECT m.*, q.stem,q.options,q.answer,q.analysis,q.label,p.filename,p.num,p.id AS page_id
        FROM mock_items m JOIN questions q ON q.id=m.question_id AND q.course=?
        JOIN pages p ON p.id=q.page_id AND p.course=q.course
        WHERE m.exam_id=? ORDER BY m.position""",
        (exam["course"], exam["id"]),
    ).fetchall()


def _view(db, exam):
    submitted = exam["status"] == "submitted"
    items = []
    for q in _items(db, exam):
        answer, label = engine.reference(q)
        item = {
            k: q[k]
            for k in (
                "position",
                "question_id",
                "concept_id",
                "chapter",
                "points",
                "stem",
                "options",
                "student_answer",
                "mistake_tag",
            )
        }
        item.update(
            item_id=q["id"],
            label=label,
            flagged=bool(q["flagged"]),
            guessed=bool(q["guessed"]),
        )
        if submitted:
            item.update(
                answer=answer,
                analysis=q["analysis"],
                cite=engine.citation(q),
                page_id=q["page_id"],
                earned_points=q["earned_points"],
                rubric=json.loads(q["rubric_json"]),
            )
        items.append(item)
    result = dict(exam)
    result["exam_id"] = result.pop("id")
    result["report"] = json.loads(result.pop("report_json") or "null")
    deadline = _deadline(exam)
    remaining = 0 if submitted else max(0, ceil((deadline - _now()).total_seconds()))
    return dict(
        **result,
        items=items,
        deadline=deadline.isoformat(),
        remaining_seconds=remaining,
    )


def _save(db, exam, args):
    if exam["status"] != "active" or _now() >= _deadline(exam):
        raise ValueError("Paper is closed")
    if "revision" in args and (
        type(args["revision"]) is not int or args["revision"] != exam["revision"]
    ):
        raise ValueError("Stale exam")
    changes = {}
    for key in ("flagged", "guessed"):
        if key in args:
            if type(args[key]) is not bool:
                raise ValueError("Expected boolean")
            changes[key] = args[key]
    if "student_answer" in args:
        answer = args["student_answer"]
        if not isinstance(answer, str) or len(answer) > 12000:
            raise ValueError("Invalid answer")
        changes["student_answer"] = answer
    if "mistake_tag" in args:
        tag = args["mistake_tag"]
        if tag != "" and tag not in srs.MISTAKE_TAGS:
            raise ValueError("Invalid mistake tag")
        changes["mistake_tag"] = tag
    if not changes:
        raise ValueError("No changes")
    assignments = ", ".join(key + "=?" for key in changes)
    if not db.execute(
        f"UPDATE mock_items SET {assignments} WHERE exam_id=? AND id=?",
        (*changes.values(), exam["id"], _integer(args["item_id"])),
    ).rowcount:
        raise LookupError("Unknown item")
    db.execute("UPDATE mock_exams SET revision=revision+1 WHERE id=?", (exam["id"],))
    return dict(
        exam_id=exam["id"], item_id=args["item_id"], revision=exam["revision"] + 1
    )


def _local(q, en):
    response = q["student_answer"].strip()
    _, tag, lines = engine.grade(q, response, en)
    return tag, [
        dict(hit=bool(response) and line.startswith("✓"), feedback=line)
        for line in lines
        if line.startswith(("✓ ", "✗ "))
    ]


def _online(model, items, tier):
    if tier not in ("light", "core"):
        raise ValueError("Invalid grading tier")
    work = []
    for q in items:
        if not q["student_answer"].strip():
            continue
        work.append(
            {
                "item_id": q["id"],
                **{k: q[k] for k in ("stem", "options", "analysis", "student_answer")},
                "answer": engine.reference(q)[0],
            }
        )
    if not work:
        return {}
    text = model(
        "rubric" if tier == "light" else "grade",
        {"items": work},
        """逐题按参考答案和解析拆成等权采分点，逐行核对学生答案，客观题只核对最终答案。
        只返回 JSON {"items":[{"item_id":1,"rubric":[{"hit":true,"feedback":"采分点、依据和修正"}]}]}。
        每题一到二十点，每个 item_id 必须出现且只出现一次。""",
    )
    if text is None:
        return {}
    rows = cards.parse_json(text).get("items")
    pending = {q["item_id"] for q in work}
    if not isinstance(rows, list) or len(rows) != len(pending):
        raise ValueError("Incomplete grading")
    results = {}
    for row in rows:
        if (
            not isinstance(row, dict)
            or type(row.get("item_id")) is not int
            or row["item_id"] not in pending
        ):
            raise ValueError("Unexpected grading item")
        key = row["item_id"]
        pending.remove(key)
        rubric = row.get("rubric")
        if not isinstance(rubric, list) or not 1 <= len(rubric) <= 20:
            raise ValueError("Invalid grading")
        results[key] = []
        for line in rubric:
            if not isinstance(line, dict) or type(line.get("hit")) is not bool:
                raise ValueError("Invalid rubric line")
            results[key].append(
                dict(hit=line["hit"], feedback=engine.required(line.get("feedback")))
            )
    return results


def _grade(db, exam, items, online, en):
    chapters = {}
    tags = Counter()
    score = reviews = 0
    for q in items:
        local_tag, lines = _local(q, en)
        lines = online.get(q["id"], lines)
        # Allocate integer hundredths to avoid cumulative floating-point drift.
        earned = 0
        for i, line in enumerate(lines):
            points = q["points"] * 100 // len(lines) + (
                i < q["points"] * 100 % len(lines)
            )
            line["points"] = points / 100
            line["earned_points"] = points / 100 if line["hit"] else 0
            if line["hit"]:
                earned += points
        score += earned
        chapter = chapters.setdefault(q["chapter"], dict(score=0, total_points=0))
        chapter["score"] += earned
        chapter["total_points"] += q["points"]
        tag = ""
        missed = earned < q["points"] * 100
        if missed or q["guessed"] or q["flagged"] or q["mistake_tag"]:
            reviews += 1
            if not q["student_answer"].strip():
                level, tag = 0, "no_idea"
            elif missed:
                level = 1
                tag = "calc_error" if local_tag == "calculation" else "wrong_method"
            elif q["guessed"] or q["mistake_tag"] == "guessed":
                level, tag = 2, "guessed"
            else:
                level = 3
            tag = q["mistake_tag"] or tag
            if tag:
                tags[tag] += 1
            srs.record(
                db,
                exam["course"],
                q["concept_id"],
                q["question_id"],
                level,
                mistake_tag=tag or None,
                flagged=True,
            )
        db.execute(
            """UPDATE mock_items SET earned_points=?,rubric_json=?,mistake_tag=? WHERE id=?""",
            (earned / 100, json.dumps(lines, ensure_ascii=False), tag, q["id"]),
        )
    for row in chapters.values():
        row["score"] /= 100
        row["rate"] = round(row["score"] / row["total_points"], 4)
    return dict(
        score=score / 100,
        total_points=exam["total_points"],
        chapters=chapters,
        mistake_counts=dict(tags),
        review_count=reviews,
        model_items=len(online),
    )


def cheatsheet_lines(db, course, en):
    label = "Mock review" if en else "模拟考回炉"
    for q in db.execute(
        """SELECT q.stem,q.answer,q.label,p.filename,p.num,m.mistake_tag,m.flagged
        FROM mock_items m JOIN mock_exams e ON e.id=m.exam_id
        JOIN questions q ON q.id=m.question_id AND q.course=e.course
        JOIN pages p ON p.id=q.page_id AND p.course=e.course
        WHERE e.course=? AND e.status='submitted' AND (m.mistake_tag!='' OR m.flagged)
        ORDER BY e.id DESC,m.position""",
        (course,),
    ):
        answer, source = engine.reference(q)
        reason = q["mistake_tag"] or ("Flagged" if en else "标疑")
        yield f"{label} · {reason} · {source} {q['stem']} → {answer} {engine.citation(q)}"


def dispatch(db, course, action, data, model=None):
    if action == "mock_create":
        return _create(db, course, data, model)
    if action == "mock_save":
        db.execute("BEGIN IMMEDIATE")
        return _save(db, _exam(db, course, data["exam_id"]), data)
    if action == "mock_get":
        db.execute("BEGIN")
        return _view(db, _exam(db, course, data["exam_id"]))
    if action != "mock_submit":
        raise ValueError("Invalid exam action")
    db.execute("BEGIN IMMEDIATE")
    exam = _exam(db, course, data["exam_id"])
    if exam["status"] == "submitted":
        return _view(db, exam)
    submitted_at = _now().isoformat()
    items = _items(db, exam)
    online = {}
    if model:
        db.commit()
        online = _online(model, items, data.get("tier", "core"))
        db.execute("BEGIN IMMEDIATE")
        latest = _exam(db, course, exam["id"])
        if latest["status"] == "submitted":
            return _view(db, latest)
        if latest["revision"] != exam["revision"]:
            raise ValueError("Answers changed during grading")
    report = _grade(db, exam, items, online, data.get("lang") == "en")
    db.execute(
        """UPDATE mock_exams SET status='submitted',submitted_at=?,score=?,report_json=?
            WHERE id=?""",
        (
            submitted_at,
            report["score"],
            json.dumps(report, ensure_ascii=False),
            exam["id"],
        ),
    )
    return _view(db, _exam(db, course, exam["id"]))
