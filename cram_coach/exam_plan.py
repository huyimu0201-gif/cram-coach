"""Deterministic, course-local paper selection and exact integer apportionment."""

from collections import Counter, defaultdict, deque
from datetime import datetime
import json
import re

from . import cards, engine, mastery, memory, priority
from .graph import weak_chains


def question_type(q):
    if (q["options"] or "").strip():
        return "choice"
    if engine.arithmetic(q["stem"]) or re.fullmatch(
        r"[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:/[1-9]\d*)?%?", (q["answer"] or "").strip()
    ):
        return "calculation"
    return "short"


def blueprint(args):
    """Return the exact per-item constraints, or None for a flexible v3 paper."""
    if "blueprint" not in args:
        return None
    groups = args["blueprint"]
    if not isinstance(groups, list) or not 1 <= len(groups) <= 100:
        raise ValueError("Expected blueprint groups")
    slots = []
    for group in groups:
        if not isinstance(group, dict) or set(group) != {"type", "count", "points"}:
            raise ValueError("Invalid blueprint group")
        kind, n, points = group["type"], group["count"], group["points"]
        if (
            kind not in ("choice", "calculation", "short")
            or type(n) is not int
            or not 1 <= n <= 100 - len(slots)
            or type(points) is not int
            or not 1 <= points <= 10000
        ):
            raise ValueError("Invalid blueprint item")
        slots.extend([(kind, points)] * n)
    total = sum(p for _, p in slots)
    if (
        total > 10000
        or args.get("total_points", total) != total
        or args.get("count", len(slots)) != len(slots)
    ):
        raise ValueError("Blueprint and exam totals disagree")
    return slots


# Count each result exactly once. In particular, an exam miss also creates an
# immediate FSRS log. Successes without a log must still enter the denominator.
_RISK = """
WITH history AS (
    SELECT s.concept_id, (l.mastery_level<=2) missed
    FROM review_logs l JOIN srs_cards s ON s.id=l.card_id
    WHERE s.course=:course AND NOT EXISTS (
        SELECT 1 FROM mock_items i WHERE i.review_log_id=l.id)
    UNION ALL
    SELECT i.concept_id,(i.earned_points<i.points OR i.guessed OR i.mistake_tag='guessed')
    FROM mock_exams e JOIN mock_items i ON i.exam_id=e.id
    WHERE e.course=:course AND e.status='submitted'
      AND (i.review_log_id IS NOT NULL OR (i.earned_points=i.points AND NOT i.guessed
            AND NOT i.flagged AND i.mistake_tag=''))
    UNION ALL
    SELECT m.concept_id,(a.score<100 OR a.uncertain)
    FROM attempts a JOIN questions q ON q.id=a.qid AND q.course=a.course
    JOIN concept_pages m ON m.page_id=q.page_id
    WHERE a.course=:course AND a.score IS NOT NULL
      AND (q.concept_id IS NULL OR q.concept_id=m.concept_id)
      AND NOT EXISTS (SELECT 1 FROM review_logs l WHERE l.attempt_id=a.id)
), errors AS (
    SELECT concept_id,avg(missed) AS rate FROM history GROUP BY concept_id
), due AS (
    SELECT concept_id,min(due_at) earliest FROM scheduled_cards
    WHERE course=:course AND due_at<=:now GROUP BY concept_id
), risks AS (
    SELECT c.id AS cid,c.chapter,c.title,
       coalesce(c.stars,1)
       * CASE WHEN due.earliest IS NULL THEN 100 ELSE
             200+min(300,cast((julianday(:now)-julianday(due.earliest))*10 AS INTEGER)) END
       * (100+cast(round(200*coalesce(errors.rate,
             CASE WHEN c.mastery_level IS NOT NULL THEN (5-c.mastery_level)/5.0
                  WHEN c.mastery=1 THEN 1 WHEN c.mastery=3 THEN 0 ELSE 0.25 END)) AS INTEGER))
       AS weight
    FROM concepts c LEFT JOIN errors ON errors.concept_id=c.id
    LEFT JOIN due ON due.concept_id=c.id WHERE c.course=:course AND c.active
)
"""


def identity(q):
    # Preserve punctuation and case: 1.2 and 12 or m and M may differ.
    return (" ".join(q["stem"].split()), " ".join((q["options"] or "").split()))


def draw(db, course, now, count, slots, *, timezone=None):
    # Reuse the practice order. The existing point allocation still handles
    # per-concept errors, mock-only answers and integer blueprint constraints.
    work = priority.ranked(
        db, course, now=datetime.fromisoformat(now), timezone=timezone
    )
    roots = [r["concept_id"] for r in weak_chains(db, course)]
    rows = db.execute(
        _RISK
        + """
      SELECT q.id,q.stem,q.options,q.answer,q.analysis,q.label,q.page_id,
             p.filename,p.num,r.cid,r.chapter,r.weight
      FROM json_each(:work) j JOIN active_questions q ON q.id=j.value
      JOIN pages p ON p.id=q.page_id
      JOIN concept_pages m ON m.page_id=q.page_id JOIN risks r ON r.cid=m.concept_id
      WHERE q.course=:course AND q.parent IS NULL
        AND (q.concept_id IS NULL OR q.concept_id=r.cid)
      ORDER BY j.key,r.weight DESC,
               (r.cid IN (SELECT value FROM json_each(:roots))) DESC,
               q.frequency DESC,q.id,r.cid""",
        {
            "course": course,
            "now": now,
            "roots": json.dumps(roots),
            "work": json.dumps([t.question_id for t in work]),
        },
    )
    needs = Counter(t for t, _ in slots) if slots else Counter(any=count)
    queues = defaultdict(deque)
    seen = set()
    for q in rows:
        key = identity(q)
        kind = question_type(q) if slots else "any"
        if not needs[kind] or key in seen or not engine.reference(q)[0].strip():
            continue
        queues[kind].append(q)
        seen.add(key)
        needs[kind] -= 1
        if len(seen) == count:
            break
    if slots:
        return [queues[k].popleft() for k, _ in slots if queues[k]], +needs
    return list(queues["any"]), +needs


def points(rows, total, slots):
    if slots:
        return [p for _, p in slots]
    # Reserve one point per question, then award the largest remainders.
    scale = sum(q["weight"] for q in rows)
    shares = [divmod((total - len(rows)) * q["weight"], scale) for q in rows]
    result = [q + 1 for q, _ in shares]
    order = sorted(range(len(rows)), key=lambda i: -shares[i][1])
    for i in order[: total - sum(result)]:
        result[i] += 1
    return result


def _pages(db, course, now, *, empty_only=False):
    # Round-robin chapters at each rank, with high-risk, under-represented
    # concepts first. Rotate ties between exams using the golden-ratio step,
    # so even a chapter with many equally ranked pages samples the full span.
    offset = db.execute(
        "SELECT count(*) FROM mock_exams WHERE course=?", (course,)
    ).fetchone()[0]
    return db.execute(
        _RISK
        + """
       , ranked AS (
         SELECT p.id,r.title,r.chapter,r.weight,
                row_number() OVER (PARTITION BY r.chapter ORDER BY
                    r.weight DESC,(SELECT count(*) FROM questions q WHERE q.page_id=p.id),
                    ((p.id+:offset)*2654435761)%4294967296) AS rn
         FROM risks r JOIN concept_pages m ON m.concept_id=r.cid
         JOIN active_pages p ON p.id=m.page_id
         LEFT JOIN file_tiers ft ON ft.file_id=p.file_id AND ft.course=p.course
         WHERE p.course=:course AND length(trim(p.body))>0
           AND (NOT :hide_t2 OR ft.tier IS NOT 'T2')
           AND (NOT :empty_only OR NOT EXISTS(
             SELECT 1 FROM questions q WHERE q.page_id=p.id AND q.course=:course))
       )
       SELECT p.id,p.filename,p.num,p.anchor,p.title,r.title AS topic,
              substr(p.body,max(1,instr(p.body,p.anchor)-350),1100) AS body
       FROM ranked r JOIN pages p ON p.id=r.id
       ORDER BY r.rn,r.weight DESC,((p.id+:offset)*2654435761)%4294967296""",
        {
            "course": course,
            "now": now,
            "offset": offset,
            "empty_only": empty_only,
            "hide_t2": mastery.outstanding(db, course),
        },
    )


def seed(db, course, now, count, en):
    seen = set()
    for p in _pages(db, course, now, empty_only=True):
        evidence = p["anchor"] if p["anchor"] != p["title"] else None
        if not evidence:
            evidence = next(
                (
                    x.strip()
                    for x in p["body"].splitlines()
                    if x.strip() and not x.startswith("#")
                ),
                "",
            )
        if not evidence or p["id"] in seen:
            continue
        instruction = "Recall the core statement" if en else "请复述本页的核心要点"
        stem = f"{p['title'] or p['filename']} · p.{p['num']} — {instruction}"
        db.execute(
            """INSERT INTO questions(course,page_id,stem,answer,label)
                      VALUES(?,?,?,?,?)""",
            (course, p["id"], stem, evidence[:240], engine.GENERATED),
        )
        seen.add(p["id"])
        if len(seen) >= count:
            break


def supplement(db, course, now, needs, chosen, model, context_limit=None):
    """Stage candidate questions in memory so a failed blueprint leaves no rows."""
    candidates = {}
    for row in _pages(db, course, now):
        candidates.setdefault(row["id"], dict(row))
        if len(candidates) >= min(100, 6 * needs.total()):
            break
    if not candidates:
        return []
    seen = {identity(q) for q in chosen}
    profile = memory.context(db, course)
    pool = list(candidates.values())
    staged = []
    for batch in range((needs.total() + 2) // 3):
        count = min(needs.total(), 3)
        start = (batch * 6) % len(pool)
        pages = []
        remaining = context_limit
        for page in (pool[start:] + pool[:start])[: max(6, count * 3)]:
            if remaining is None:
                pages.append(page)
            elif remaining > 0:
                pages.append(page | {"body": page["body"][:remaining]})
                remaining -= len(pages[-1]["body"])
        kinds = list(needs.elements())[:count]
        text = model(
            "generate",
            {"pages": pages, "count": count, "types": kinds, "memory": profile},
            cards.INSTRUCTIONS["generate"]
            + "按 types 顺序出题。choice 须带选项，calculation 为无选项的数值题，"
            "short 为无选项的文字简答，any 不限制。围绕薄弱点选择新情境，"
            "遵循讲解风格，记忆不能替代题目依据。最多生成 count 道题。",
        )
        if text is None:
            break
        before = len(staged)
        for q in cards.validate_questions(
            cards.parse_json(text).get("questions"), pages
        )[:count]:
            kind = "any" if "any" in needs else question_type(q)
            if needs[kind] and identity(q) not in seen:
                seen.add(identity(q))
                staged.append(q)
                needs[kind] -= 1
        if len(staged) == before or not needs.total() or "any" in needs:
            break
    return staged


def insert_generated(db, course, rows):
    for q in rows:
        db.execute(
            """INSERT INTO questions(course,page_id,stem,answer,analysis,options,label)
            SELECT ?,?,?,?,?,?,? WHERE EXISTS(
                SELECT 1 FROM active_pages WHERE course=? AND id=?)
            AND NOT EXISTS(
                SELECT 1 FROM active_questions WHERE course=? AND stem=? AND options=?)""",
            (
                course,
                q["page_id"],
                q["stem"],
                q["answer"],
                q["analysis"],
                q["options"],
                engine.GENERATED,
                course,
                q["page_id"],
                course,
                q["stem"],
                q["options"],
            ),
        )
