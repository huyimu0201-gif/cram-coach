"""Course-local FSRS scheduling and portable Anki notes. Caller owns the transaction."""

from collections import Counter, defaultdict
from contextlib import closing
from datetime import UTC, date, datetime, time, timedelta
from hashlib import sha256
from html import escape
from io import BytesIO
import json
from itertools import count
from math import tanh
import sqlite3
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fsrs import Card, Rating, Scheduler, State
from tzlocal import get_localzone_name

from . import drill_filters, engine, mastery, media, memory, outline

ACTIONS = {"flashcards", "review_queue", "review", "mistake_radar"}
MISTAKE_TAGS = {
    "no_idea",
    "forgot_formula",
    "wrong_method",
    "calc_error",
    "misread",
    "too_slow",
    "guessed",
}
RATINGS = (
    Rating.Again,
    Rating.Again,
    Rating.Again,
    Rating.Hard,
    Rating.Good,
    Rating.Easy,
)
SCHEDULER = Scheduler(enable_fuzzing=False)
EVERGREEN = Scheduler(desired_retention=0.80, enable_fuzzing=False)
_EVERGREEN = """(c.evergreen OR EXISTS(SELECT 1 FROM concepts n
    WHERE n.id=c.concept_id AND n.course=c.course AND n.evergreen))"""
RETENTION = {"T0": 0.94, "T1": 0.88, "T2": 0.83}
SCHEDULERS = {
    tier: Scheduler(desired_retention=value, enable_fuzzing=False)
    for tier, value in RETENTION.items()
}

# Question cards inherit their own file, never a different page sharing the topic.
# Concept-only cards use the most authoritative active source for that concept.
_TIER = """CASE WHEN c.question_id IS NOT NULL THEN (
    SELECT ft.tier FROM questions q JOIN pages p ON p.id=q.page_id
    JOIN file_tiers ft ON ft.file_id=p.file_id AND ft.course=c.course
    WHERE q.id=c.question_id AND q.course=c.course)
    ELSE (SELECT min(ft.tier) FROM concept_pages cp JOIN active_pages p ON p.id=cp.page_id
    JOIN file_tiers ft ON ft.file_id=p.file_id AND ft.course=c.course
    WHERE cp.concept_id=c.concept_id AND p.course=c.course) END"""

SCHEMA = """
CREATE TABLE srs_cards(
  id INTEGER PRIMARY KEY, course TEXT NOT NULL, concept_id INTEGER, question_id INTEGER,
  card_type TEXT NOT NULL, front TEXT NOT NULL, back TEXT NOT NULL, source_ref TEXT NOT NULL,
  fsrs_state_json TEXT NOT NULL, due_at TEXT NOT NULL, stability REAL, difficulty REAL,
  reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  session_id INTEGER REFERENCES tutor_sessions(id));
CREATE INDEX srs_due ON srs_cards(course,due_at);
CREATE UNIQUE INDEX srs_key ON srs_cards(course,ifnull(concept_id,0),ifnull(question_id,0),card_type,
    CASE WHEN card_type='check' THEN front ELSE '' END);
CREATE VIEW available_cards AS SELECT s.* FROM srs_cards s WHERE s.session_id IS NULL
  OR EXISTS(SELECT 1 FROM tutor_sessions t WHERE t.id=s.session_id AND t.current_step>=3);
CREATE TABLE review_logs(
  id INTEGER PRIMARY KEY, card_id INTEGER NOT NULL REFERENCES srs_cards(id),
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 4), state INTEGER NOT NULL,
  review_time_ms INTEGER NOT NULL, duration_ms INTEGER NOT NULL, timezone TEXT NOT NULL,
  day_start INTEGER NOT NULL, mastery_level INTEGER NOT NULL CHECK(mastery_level BETWEEN 0 AND 5),
  mistake_tag TEXT, note TEXT NOT NULL, flagged INTEGER NOT NULL, attempt_id INTEGER UNIQUE);
CREATE INDEX srs_history ON review_logs(card_id,id);
"""


def set_evergreen(db, course, args):
    flag = args.get("evergreen")
    if type(flag) is not bool or ("card_id" in args) == ("concept_id" in args):
        raise ValueError("Expected evergreen and exactly one card or concept")
    key, table = (
        ("card_id", "srs_cards") if "card_id" in args else ("concept_id", "concepts")
    )
    target = args[key]
    if type(target) is not int or not 0 < target < 2**63:
        raise ValueError("Invalid id")
    if not db.execute(
        f"UPDATE {table} SET evergreen=? WHERE course=? AND id=?",
        (flag, course, target),
    ).rowcount:
        raise LookupError("Unknown target")
    return {"ok": True, key: target, "evergreen": flag}


def _scheduler(row):
    return EVERGREEN if row["evergreen"] else SCHEDULERS.get(row["tier"], SCHEDULER)


def _public_card(db, course, row):
    card = dict(row, media=media.for_card(db, course, row["id"]))
    card["evergreen"] = bool(card.pop("effective_evergreen"))
    card["desired_retention"] = _scheduler(card).desired_retention
    return card


def _exam(db, course):
    row = db.execute("SELECT exam FROM courses WHERE name=?", (course,)).fetchone()
    if not row:
        raise LookupError("Unknown course")
    return date.fromisoformat(row[0]) if row[0] else None


def _due(card, exam, zone, flagged=False, tier=None):
    """Keep raw FSRS intervals intact for subsequent changes of exam date."""
    start = card.last_review or card.due
    due = start if flagged else card.due
    if exam:
        cutoff = datetime.combine(exam, time.min, zone).astimezone(UTC)
        # Reserve the final tenth of the available window for actual retrieval.
        remaining = (cutoff - start).total_seconds() * 0.9
        if remaining > 0:
            seconds = (due - start).total_seconds()
            if tier == "T0" and cutoff - start <= timedelta(hours=72):
                seconds *= 0.5
            due = start + timedelta(seconds=remaining * tanh(seconds / remaining))
        due = min(due, cutoff - timedelta(microseconds=1))
    return due.isoformat()


_PRIORITY = """EXISTS(
    SELECT 1 FROM mock_items dispute WHERE dispute.dispute_priority_log_id=(
        SELECT max(id) FROM review_logs WHERE card_id=c.id))"""


def reschedule(db, course):
    exam = _exam(db, course)
    cards = db.execute(
        f"""
        SELECT c.id,c.fsrs_state_json,l.timezone,l.flagged OR {_PRIORITY}, {_TIER} FROM srs_cards c
        LEFT JOIN review_logs l ON l.id=(SELECT max(id) FROM review_logs WHERE card_id=c.id)
        WHERE c.course=?""",
        (course,),
    ).fetchall()
    for cid, raw, zone, flagged, tier in cards:
        due = _due(
            Card.from_json(raw),
            exam,
            ZoneInfo(zone or get_localzone_name()),
            flagged,
            tier,
        )
        db.execute("UPDATE srs_cards SET due_at=? WHERE id=?", (due, cid))


def _get(db, course, card_id, *, visible=False):
    if type(card_id) is not int or not 0 < card_id < 2**63:
        raise ValueError("Invalid card id")
    table = "available_cards" if visible else "srs_cards"
    row = db.execute(
        f"SELECT c.*, {_TIER} tier, {_EVERGREEN} effective_evergreen FROM {table} c WHERE c.course=? AND c.id=?",
        (course, card_id),
    ).fetchone()
    if not row:
        raise LookupError("Unknown card")
    return _public_card(db, course, row)


def _ensure(db, course, concept, question, kind, front, back, source):
    existing = db.execute(
        """SELECT id FROM srs_cards WHERE course=? AND ifnull(concept_id,0)=?
        AND ifnull(question_id,0)=? AND card_type=?
        AND (card_type!='check' OR front=?)""",
        (course, concept or 0, question or 0, kind, front),
    ).fetchone()
    if existing and kind != "vision":
        db.execute(
            "UPDATE srs_cards SET front=?,back=?,source_ref=? WHERE id=?",
            (front, back, source, existing[0]),
        )
        return _get(db, course, existing[0])
    now = datetime.now(UTC)
    card_id = db.execute(
        """INSERT INTO srs_cards(course,concept_id,question_id,card_type,front,back,source_ref,
        fsrs_state_json,due_at,created_at) VALUES(?,?,?,?,?,?,?,'{}',?,?)""",
        (
            course,
            concept,
            question,
            kind,
            front,
            back,
            source,
            now.isoformat(),
            now.isoformat(),
        ),
    ).lastrowid
    card = Card(card_id=card_id, due=now)
    due = _due(card, _exam(db, course), ZoneInfo(get_localzone_name()))
    db.execute(
        "UPDATE srs_cards SET fsrs_state_json=?,due_at=? WHERE id=?",
        (card.to_json(), due, card_id),
    )
    return _get(db, course, card_id)


def _answer(
    db,
    course,
    row,
    mastery_level,
    *,
    mistake_tag=None,
    note="",
    timezone=None,
    day_start=4,
    duration_ms=0,
    flagged=False,
    attempt_id=None,
    reviewed_at=None,
):
    if type(mastery_level) is not int or not 0 <= mastery_level <= 5:
        raise ValueError("Expected mastery_level 0..5")
    if mistake_tag is not None and (
        not isinstance(mistake_tag, str) or mistake_tag not in MISTAKE_TAGS
    ):
        raise ValueError("Unknown mistake tag")
    if not isinstance(note, str) or len(note) > 2000:
        raise ValueError("Invalid review note")
    if type(day_start) is not int or not 0 <= day_start <= 23:
        raise ValueError("Expected day_start 0..23")
    if type(duration_ms) is not int or not 0 <= duration_ms < 2**63:
        raise ValueError("Invalid review duration")
    if timezone is None:
        timezone = get_localzone_name()
    try:
        if not isinstance(timezone, str) or len(timezone) > 100:
            raise ValueError("Invalid timezone")
        ZoneInfo(timezone)
    except (ValueError, ZoneInfoNotFoundError, OSError) as exc:
        raise ValueError("Invalid IANA timezone") from exc
    if not mistake_tag and mastery_level <= 2:
        mistake_tag = ("no_idea", "wrong_method", "guessed")[mastery_level]
    rating = RATINGS[mastery_level]
    cid = row["id"]
    now_ms = int((reviewed_at or datetime.now(UTC)).timestamp() * 1000)
    correcting = (
        attempt_id is not None
        and db.execute(
            "SELECT 1 FROM review_logs WHERE attempt_id=?", (attempt_id,)
        ).fetchone()
    )
    entry = db.execute(
        """INSERT INTO review_logs(card_id,rating,state,review_time_ms,duration_ms,timezone,
        day_start,mastery_level,mistake_tag,note,flagged,attempt_id) VALUES(?,?,0,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(attempt_id) DO UPDATE SET rating=excluded.rating,
          mastery_level=excluded.mastery_level,mistake_tag=excluded.mistake_tag,note=excluded.note
        WHERE card_id=excluded.card_id RETURNING *""",
        (
            cid,
            rating.value,
            now_ms,
            duration_ms,
            timezone,
            day_start,
            mastery_level,
            mistake_tag,
            note,
            int(flagged),
            attempt_id,
        ),
    ).fetchone()
    if not entry:
        raise ValueError("Practice card changed")
    if (
        reviewed_at
        and db.execute(
            "SELECT 1 FROM review_logs WHERE card_id=? AND review_time_ms>? LIMIT 1",
            (cid, now_ms),
        ).fetchone()
    ):
        correcting = True
    return _rescore(db, course, row, entry, correcting)


def correct_mock_review(db, course, log_id, level, tag, flagged):
    """Replace precisely one mock result without creating a second FSRS event."""
    entry = db.execute(
        """UPDATE review_logs SET rating=?,mastery_level=?,mistake_tag=?,flagged=?
           WHERE id=? AND EXISTS(
             SELECT 1 FROM mock_items i JOIN mock_exams e ON e.id=i.exam_id
             WHERE i.review_log_id=review_logs.id AND e.course=? AND e.status='submitted')
           RETURNING *""",
        (RATINGS[level].value, level, tag or None, flagged, log_id, course),
    ).fetchone()
    if not entry:
        raise LookupError("Unknown exam review")
    return _rescore(db, course, _get(db, course, entry["card_id"]), entry, True)


def _rescore(db, course, row, entry, correcting):
    cid = row["id"]
    card = Card.from_json(row["fsrs_state_json"])
    reps, lapses = row["reps"], row["lapses"]
    # Editing confidence replaces an earlier rating. Only replay that card, and
    # retain the actual timestamps of reviews made since the original attempt.
    if correcting:
        card = Card(card_id=cid, due=datetime.fromisoformat(row["created_at"]))
        reps = lapses = 0
        history = db.execute(
            "SELECT * FROM review_logs WHERE card_id=? ORDER BY review_time_ms,id",
            (cid,),
        ).fetchall()
    else:
        history = [entry]
    scheduler = _scheduler(row)
    for log in history:
        state = card.state.value if reps else 0
        if state != log["state"]:
            db.execute("UPDATE review_logs SET state=? WHERE id=?", (state, log["id"]))
        rating = Rating(log["rating"])
        when = datetime.fromtimestamp(log["review_time_ms"] / 1000, UTC)
        card, _ = scheduler.review_card(card, rating, when, log["duration_ms"])
        reps += 1
        lapses += int(state == State.Review.value and rating == Rating.Again)
    latest = history[-1]
    priority = (
        correcting
        and db.execute(
            "SELECT 1 FROM mock_items WHERE dispute_priority_log_id=?", (latest["id"],)
        ).fetchone()
    )
    due = _due(
        card,
        _exam(db, course),
        ZoneInfo(latest["timezone"]),
        latest["flagged"] or priority,
        row["tier"],
    )
    db.execute(
        """UPDATE srs_cards SET fsrs_state_json=?,due_at=?,stability=?,difficulty=?,
        reps=?,lapses=? WHERE id=?""",
        (card.to_json(), due, card.stability, card.difficulty, reps, lapses, cid),
    )
    # A later review of a different card may now own this concept's rating.
    if (
        not correcting
        or not db.execute(
            """SELECT 1 FROM review_logs l JOIN srs_cards c ON c.id=l.card_id
           WHERE c.course=? AND c.concept_id=? AND l.id>? LIMIT 1""",
            (course, row["concept_id"], latest["id"]),
        ).fetchone()
    ):
        db.execute(
            "UPDATE concepts SET mastery_level=? WHERE id=? AND course=? AND active",
            (latest["mastery_level"], row["concept_id"], course),
        )
    memory.review(db, course, entry["id"])
    return _get(db, course, cid)


def record(
    db,
    course,
    concept_id,
    question_id=None,
    mastery_level=None,
    *,
    front=None,
    back=None,
    source_ref=None,
    session_id=None,
    **kwargs,
):
    """Attach a practice or micro-quiz result to one unambiguous, scoped card."""
    if question_id is not None:
        q = db.execute(
            f"SELECT {engine.FIELDS} FROM {engine.JOIN} WHERE q.id=? AND q.course=?",
            (question_id, course),
        ).fetchone()
        if not q:
            raise LookupError("Unknown question")
        links = [
            r[0]
            for r in db.execute(
                """SELECT c.id FROM concepts c JOIN concept_pages p ON p.concept_id=c.id
            WHERE c.course=? AND c.active AND p.page_id=?""",
                (course, q["page_id"]),
            )
        ]
        if concept_id not in links:
            concept_id = (
                q["concept_id"]
                if q["concept_id"] in links
                else links[0]
                if len(links) == 1
                else None
            )
        answer, label = engine.reference(q)
        front = "\n".join(filter(None, [label, q["stem"], q["options"]]))
        back = (
            "\n".join(filter(None, [answer, q["analysis"]])) or "请对照原页人工核对。"
        )
        source = engine.citation(q)
        kind = "question"
    else:
        topic = db.execute(
            """SELECT c.title,p.filename,p.num,p.anchor,p.body FROM concepts c
            LEFT JOIN concept_pages m ON m.concept_id=c.id LEFT JOIN active_pages p ON p.id=m.page_id
            WHERE c.course=? AND c.active AND c.id=? ORDER BY m.position LIMIT 1""",
            (course, concept_id),
        ).fetchone()
        if not topic:
            raise LookupError("Unknown concept")
        source = source_ref or (
            engine.citation(topic) if topic["filename"] else topic["title"]
        )
        front = front or f"怎样判断「{topic['title']}」是否适用？给出关键依据。"
        back = back or (topic["body"] or topic["anchor"] or topic["title"])[:400]
        kind = "check"
    row = _ensure(db, course, concept_id, question_id, kind, front, back, source)
    if kind == "check":
        db.execute(
            "UPDATE srs_cards SET session_id=? WHERE id=?", (session_id, row["id"])
        )
    return _answer(db, course, row, mastery_level, **kwargs)


def _flashcards(db, course):
    """At most one source-grounded prompt per concept. Keep previous IDs on rerun."""
    outline.index(db, course)
    rows = db.execute(
        """
      SELECT c.id,c.chapter,c.title,p.filename,p.num,p.anchor,substr(p.body,1,500) body,
        s.id AS existing_id,s.card_type, q.stem,q.analysis
      FROM concepts c
      JOIN active_pages p ON p.id=(SELECT m.page_id FROM concept_pages m JOIN active_pages a ON a.id=m.page_id
        WHERE m.concept_id=c.id ORDER BY m.position,m.page_id LIMIT 1) AND p.course=c.course
      LEFT JOIN srs_cards s ON s.course=c.course AND s.concept_id=c.id
        AND s.card_type IN ('reasoning','transfer')
      LEFT JOIN active_questions q ON q.id=(SELECT id FROM active_questions WHERE page_id=p.id AND course=c.course
        AND NOT EXISTS (SELECT 1 FROM paper_sealed x WHERE x.page_id=p.id)
        AND (concept_id IS NULL OR concept_id=c.id) AND label='' AND analysis!=''
        ORDER BY frequency DESC,id LIMIT 1)
      WHERE c.course=? AND c.active
      ORDER BY c.chapter,s.id IS NULL,s.id,c.stars DESC,c.id""",
        (course,),
    ).fetchall()
    sizes, transfer = Counter(), Counter()
    cards = []
    for r in rows:
        chapter, title = r["chapter"], r["title"]
        if sizes[chapter] >= 25:
            continue
        sizes[chapter] += 1
        kind = r["card_type"] or "reasoning"
        if transfer[chapter] * 5 < sizes[chapter]:
            kind = "transfer"
            if r["card_type"] == "reasoning":
                # A renamed chapter can inherit only reasoning cards. Preserve
                # the card ID and scheduling history while adapting the prompt.
                db.execute(
                    "UPDATE srs_cards SET card_type='transfer' WHERE id=?",
                    (r["existing_id"],),
                )
        context = r["stem"] or r["anchor"] or title
        evidence = r["analysis"] or r["body"] or r["anchor"] or title
        if kind == "transfer":
            transfer[chapter] += 1
            prompt = "把这条原理迁移到另一个情境。哪些条件必须保留？改变其中一个，结论会怎样？"
            assess = "先写出两个情境中的对应条件，再用原页依据逐项检验改变后的推论。"
        else:
            prompt = "从哪些条件能推出结论？去掉关键一步后，推理为什么不再成立？"
            assess = "逐步对照原页，指出缺失的依据及其影响。"
        front = (
            f"{title}\n{context[:250]}\n{prompt}"
            if context != title
            else f"{title}\n{prompt}"
        )
        back = f"{assess}\n原页依据：{evidence[:400]}"
        cards.append(
            _ensure(db, course, r["id"], None, kind, front, back, engine.citation(r))
        )
    return {"cards": cards}


def _radar(db, course):
    # Legacy errors have no FSRS logs. Include them in the overview without
    # inventing review timestamps or mutating the original attempt history.
    rows = db.execute(
        """
      WITH errors AS (
        SELECT s.concept_id,l.mistake_tag FROM review_logs l JOIN srs_cards s ON s.id=l.card_id
        WHERE s.course=? AND l.mistake_tag IS NOT NULL
        UNION ALL
        SELECT coalesce(q.concept_id,(SELECT min(c.id) FROM concept_pages m JOIN concepts c
          ON c.id=m.concept_id WHERE m.page_id=q.page_id AND c.active AND c.course=q.course
          HAVING count(*)=1)),
          CASE WHEN a.score=100 THEN 'guessed' WHEN a.mistake_tag='calculation' THEN 'calc_error'
          WHEN a.mistake_tag='omission' THEN 'misread' ELSE 'wrong_method' END
        FROM attempts a JOIN questions q ON q.id=a.qid AND q.course=a.course
        WHERE a.course=? AND (a.uncertain OR a.score<100)
        AND NOT EXISTS(SELECT 1 FROM review_logs WHERE attempt_id=a.id)
      )
      SELECT e.concept_id,c.title,c.chapter,e.mistake_tag,count(*) n FROM errors e
      LEFT JOIN concepts c ON c.id=e.concept_id AND c.course=?
      GROUP BY e.concept_id,e.mistake_tag ORDER BY n DESC,e.concept_id,e.mistake_tag""",
        (course, course, course),
    )
    chapters, tags = Counter(), Counter()
    concepts = defaultdict(Counter)
    for cid, title, chapter, tag, n in rows:
        chapter = chapter or "未归类"
        chapters[chapter] += n
        tags[tag] += n
        concepts[cid, title, chapter][tag] += n
    weak = [
        dict(
            concept_id=cid,
            title=title,
            chapter=chapter,
            count=counts.total(),
            by_tag=dict(counts),
        )
        for (cid, title, chapter), counts in concepts.items()
    ]
    weak.sort(key=lambda x: (-x["count"], x["concept_id"] or 0))
    notes = db.execute(
        """SELECT s.concept_id,l.card_id,l.review_time_ms,l.mistake_tag,l.note
           FROM review_logs l JOIN srs_cards s ON s.id=l.card_id
           WHERE s.course=? AND l.note!='' ORDER BY l.id DESC LIMIT 50""",
        (course,),
    )
    return dict(
        by_chapter=dict(chapters),
        by_tag=dict(tags),
        weak_points=weak,
        recent_notes=[dict(n) for n in notes],
    )


def due_cards(db, course, now, limit, only_mistakes=False, min_stars=None, cram=False):
    """Prioritize T0 red cards and unfinished originals before other due work."""
    ranking = mastery.priority(cram)
    return db.execute(
        f"""WITH due AS MATERIALIZED (
           SELECT c.id, {_TIER} tier FROM scheduled_cards c WHERE c.course=? AND c.due_at<=?
        )
        SELECT c.*, ft.tier, {_EVERGREEN} effective_evergreen, {drill_filters.DISPUTED} AS dispute_priority FROM due ft
        JOIN srs_cards c ON c.id=ft.id
        LEFT JOIN questions q ON q.id=c.question_id AND q.course=c.course
        LEFT JOIN t0_mastery tm ON tm.qid=q.id AND tm.course=c.course AND ft.tier='T0'
        LEFT JOIN review_logs l ON l.id=(SELECT max(id) FROM review_logs WHERE card_id=c.id)
        WHERE (NOT ? OR ft.tier IS NOT 'T2')
          AND (NOT ? OR {drill_filters.RED} OR tm.red_card)
          AND (? IS NULL OR EXISTS(SELECT 1 FROM concepts n
            WHERE n.id=c.concept_id AND n.course=c.course AND n.active AND n.stars>=?))
        ORDER BY {ranking},dispute_priority DESC,coalesce(l.flagged,0) DESC,c.due_at,c.id LIMIT ?""",
        (
            course,
            now.isoformat() if isinstance(now, datetime) else now,
            mastery.outstanding(db, course, cram),
            only_mistakes,
            min_stars,
            min_stars,
            limit,
        ),
    ).fetchall()


def dispatch(conn, course, action, data):
    if action == "flashcards":
        return _flashcards(conn, course)
    if action == "review_queue":
        limit = data.get("limit", 100)
        if type(limit) is not int or not 1 <= limit <= 500:
            raise ValueError("Expected limit 1..500")
        cards = due_cards(
            conn,
            course,
            datetime.now(UTC),
            limit,
            *drill_filters.parse(data),
            cram=mastery.flag(data, "cram_24h_mode"),
        )
        return {
            "cards": [
                dict(
                    _public_card(conn, course, r),
                    dispute_priority=bool(r["dispute_priority"]),
                )
                for r in cards
            ]
        }
    if action == "review":
        row = _get(conn, course, data.get("card_id"), visible=True)
        options = {
            key: data[key]
            for key in ("mistake_tag", "note", "timezone", "day_start", "duration_ms")
            if key in data
        }
        level = data.get("mastery_level")
        card = _answer(conn, course, row, level, **options)
        if row["question_id"] and (
            level <= 2
            or "closed_book" in data
            or "peeked_answer" in data
            or "used_hint" in data
        ):
            mastery.record(
                conn,
                course,
                row["question_id"],
                level >= 3,
                dict(data, closed_book=data.get("closed_book", False)),
                kind="review",
            )
        return {"card": card}
    if action == "mistake_radar":
        return _radar(conn, course)
    raise ValueError("Unknown SRS action")


def export_anki(conn, course):
    """One stable deck and note type per course. Card edits preserve the GUID."""
    import genanki

    def stable_id(kind):
        key = f"cram-coach/{kind}/{course}".encode()
        return int.from_bytes(sha256(key).digest()[:6], "big") or 2

    model = genanki.Model(
        stable_id("model"),
        f"Cram Coach · {course}",
        fields=[dict(name=x) for x in ("Front", "Back", "Source")],
        templates=[
            dict(
                name="Recall",
                qfmt="{{Front}}",
                afmt="{{FrontSide}}<hr id=answer>{{Back}}<br><small>{{Source}}</small>",
            )
        ],
    )
    deck = genanki.Deck(stable_id("deck"), course)
    pictures = {}
    for row in conn.execute(
        "SELECT id,front,back,source_ref FROM available_cards WHERE course=? ORDER BY id",
        (course,),
    ):
        fields = [escape(x).replace("\x1f", " ").replace("\n", "<br>") for x in row[1:]]
        question_image = conn.execute(
            "SELECT media_id FROM vision_solutions WHERE course=? AND card_id=?",
            (course, row[0]),
        ).fetchone()
        for item in media.for_card(conn, course, row[0]):
            mid = item["id"]
            if mid not in pictures:
                mime, raw = media.read(conn, course, mid)
                suffix = "png" if mime == "image/png" else "jpg"
                pictures[mid] = f"coach-{sha256(raw).hexdigest()}.{suffix}"
            original = conn.execute(
                """SELECT 1 FROM question_images x JOIN srs_cards s
                ON s.question_id=x.question_id WHERE s.id=? AND x.media_id=? AND x.kind='question'""",
                (row[0], mid),
            ).fetchone()
            side = 0 if original or (question_image and question_image[0] == mid) else 1
            fields[side] += f'<br><img src="{pictures[mid]}">'
        guid = genanki.guid_for("cram-coach", course, str(row[0]))
        deck.add_note(genanki.Note(model=model, fields=fields, guid=guid))
    if not deck.notes:
        raise LookupError("No cards. Run flashcards first")
    # Keep private study material out of temporary disk files.
    output = BytesIO()
    timestamp = datetime.now(UTC).timestamp()
    with (
        closing(sqlite3.connect(":memory:")) as db,
        ZipFile(output, "w", ZIP_DEFLATED) as archive,
    ):
        genanki.Package(deck).write_to_db(
            db.cursor(), timestamp, count(int(timestamp * 1000))
        )
        db.commit()
        archive.writestr("collection.anki2", db.serialize())
        manifest = {}
        for i, (mid, name) in enumerate(pictures.items()):
            manifest[str(i)] = name
            archive.writestr(str(i), media.read(conn, course, mid)[1])
        archive.writestr("media", json.dumps(manifest))
    return output.getvalue()
