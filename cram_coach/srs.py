"""Course-local FSRS scheduling and portable Anki notes. Caller owns the transaction."""

from collections import Counter, defaultdict
from contextlib import closing
from datetime import UTC, date, datetime, time, timedelta
from functools import lru_cache
from hashlib import sha256
from html import escape
from io import BytesIO
import json
from itertools import count
import logging
from math import isfinite, tanh
import sqlite3
from zipfile import ZIP_DEFLATED, ZipFile
from fsrs import Card, Rating, Scheduler, State

from . import drill_filters, engine, mastery, media, memory, outline

logger = logging.getLogger(__name__)

ACTIONS = {
    "flashcards",
    "review_queue",
    "review",
    "mistake_radar",
    "exam_readiness",
    "srs_optimize",
}
MEASURES = ("timezone", "day_start", "duration_ms", "confidence")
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
    Rating.Again,  # no idea: shorter first relearning step
    Rating.Again,  # wrong: an actual lapse, never a successful Hard recall
    Rating.Hard,  # guessed correctly: keep in the red pool for early retesting
    Rating.Hard,  # uncertain
    Rating.Good,
    Rating.Easy,
)
SCHEDULER = Scheduler(enable_fuzzing=True)
EVERGREEN = Scheduler(desired_retention=0.80, enable_fuzzing=True)
_EVERGREEN = """(c.evergreen OR EXISTS(SELECT 1 FROM concepts n
    WHERE n.id=c.concept_id AND n.course=c.course AND n.evergreen))"""
RETENTION = {"T0": 0.94, "T1": 0.88, "T2": 0.83}
SCHEDULERS = {
    tier: Scheduler(desired_retention=value, enable_fuzzing=True)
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


def migrate(db):
    """Apply the additive learning schema under the caller's migration lock."""
    legacy = not db.execute(
        "SELECT 1 FROM sqlite_master WHERE name='srs_parameters' AND type='table'"
    ).fetchone()
    additions = {
        "questions": (
            "variant_change TEXT",
            "pending_hint INTEGER NOT NULL DEFAULT 0 CHECK(pending_hint IN (0,1))",
        ),
        "attempts": ("assisted INTEGER NOT NULL DEFAULT 0 CHECK(assisted IN (0,1))",),
        "t0_events": ("timezone TEXT",),
        "review_logs": (
            "confidence REAL CHECK(confidence BETWEEN 0 AND 1)",
            "calibration_gap REAL CHECK(calibration_gap BETWEEN -1 AND 1)",
        ),
    }
    for table, columns in additions.items():
        present = {r[1] for r in db.execute(f"PRAGMA table_info({table})")}
        for column in columns:
            if column.split()[0] not in present:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {column}")
    db.execute("""CREATE TABLE IF NOT EXISTS srs_parameters(
        course TEXT PRIMARY KEY, parameters_json TEXT NOT NULL,
        sample_count INTEGER NOT NULL, trained_time_ms INTEGER NOT NULL,
        baseline_loss REAL NOT NULL, optimized_loss REAL NOT NULL)""")
    db.execute("""CREATE INDEX IF NOT EXISTS review_chronology
                  ON review_logs(card_id,review_time_ms DESC,id DESC)""")
    # The expression index on ifnull(concept_id,0) does not cover this
    # ordinary join. Avoid scanning all course cards on every mobile event.
    db.execute("""CREATE INDEX IF NOT EXISTS srs_concept_history
                  ON srs_cards(course,concept_id)""")
    db.execute("""CREATE INDEX IF NOT EXISTS t0_chronology
                  ON t0_events(qid,at DESC,id DESC)""")
    if legacy:
        refresh_legacy(db)


def refresh_legacy(db, course=None):
    """Recalculate derived fields only. Never rewrite historical ratings."""
    args = () if course is None else (course,)
    for name, qid in db.execute(
        "SELECT DISTINCT course,qid FROM t0_events"
        + ("" if course is None else " WHERE course=?"),
        args,
    ):
        mastery.replay(db, name, qid)
    for (name,) in db.execute(
        "SELECT name FROM courses WHERE exam IS NOT NULL AND exam!=''"
        + ("" if course is None else " AND name=?"),
        args,
    ):
        reschedule(db, name)


def parameters(db, course):
    """Course-local, validated FSRS 6 parameters. No heavy ML dependencies."""
    row = db.execute(
        "SELECT parameters_json FROM srs_parameters WHERE course=?", (course,)
    ).fetchone()
    if not row:
        return SCHEDULER.parameters
    try:
        return _validated_parameters(row[0])
    except (TypeError, ValueError, RecursionError, OverflowError):
        logger.warning("Invalid stored FSRS weights, using default parameters")
        return SCHEDULER.parameters


@lru_cache(maxsize=128)
def _validated_parameters(encoded):
    values = json.loads(encoded)
    if not isinstance(values, list) or not all(
        type(x) in (int, float) and isfinite(x) for x in values
    ):
        raise ValueError("Invalid course FSRS parameters")
    return Scheduler(parameters=values).parameters


@lru_cache(maxsize=128)
def _personalized(weights, target):
    return Scheduler(parameters=weights, desired_retention=target, enable_fuzzing=True)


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


def _scheduler(row, weights=None):
    base = EVERGREEN if row["evergreen"] else SCHEDULERS.get(row["tier"], SCHEDULER)
    if weights is None or weights == base.parameters:
        return base
    return _personalized(weights, base.desired_retention)


def _post_exam(exam, zone, now=None):
    return bool(exam and exam < (now or datetime.now(UTC)).astimezone(zone).date())


def _public_card(db, course, row, *, post_exam=None):
    card = dict(row, media=media.for_card(db, course, row["id"]))
    if post_exam is None:
        post_exam = _post_exam(_exam(db, course), mastery.user_zone())
    card["manual_evergreen"] = bool(card.pop("effective_evergreen"))
    card["post_exam"] = post_exam
    card["evergreen"] = card["manual_evergreen"] or post_exam
    card["desired_retention"] = _scheduler(card).desired_retention
    return card


def _exam(db, course):
    row = db.execute("SELECT exam FROM courses WHERE name=?", (course,)).fetchone()
    if not row:
        raise LookupError("Unknown course")
    return date.fromisoformat(row[0]) if row[0] else None


def _stored_zone(name):
    """Recover old timezone labels without relaxing validation of new input."""
    try:
        return mastery.user_zone(name)
    except ValueError:
        logger.warning("Invalid stored timezone, recovering in UTC")
        return mastery.user_zone("UTC")


_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
_MAX_REVIEW_MS = drill_filters.MAX_REVIEW_MS


def review_instant(milliseconds):
    """Timestamp shared by history replay and local fitting."""
    # Reserve space for FSRS's maximum interval of a hundred years.
    if type(milliseconds) is int and 0 <= milliseconds < _MAX_REVIEW_MS:
        return _EPOCH + timedelta(milliseconds=milliseconds)
    logger.warning("Skipping invalid stored review timestamp")
    return None


def _stored_card(raw, cid):
    """Only derived state is repairable. Never discard the evidence logs."""
    try:
        card = Card.from_json(raw)
        if card.card_id != cid or not card.due.tzinfo:
            raise ValueError
        if card.state != State.Review and (type(card.step) is not int or card.step < 0):
            raise ValueError
        if card.last_review is not None:
            if (
                not card.last_review.tzinfo
                or card.due < card.last_review
                or not 0 < card.stability < 1_000_000
                or not 1 <= card.difficulty <= 10
            ):
                raise ValueError
        elif card.state != State.Learning or card.stability or card.difficulty:
            raise ValueError
        return card
    except (KeyError, TypeError, ValueError, OverflowError, RecursionError):
        logger.warning("Rebuilding invalid stored FSRS card state from review logs")
        return None


def retention_at(stability, last_review, when, parameters=None):
    """Continuous FSRS 6 forgetting curve for sub-day exam projections."""
    if (
        type(stability) not in (float, int)
        or stability <= 0
        or not isfinite(stability)
        or not last_review
    ):
        return None
    elapsed = (
        when.astimezone(UTC) - last_review.astimezone(UTC)
    ).total_seconds() / 86400
    decay = -(parameters or SCHEDULER.parameters)[20]
    factor = 0.9 ** (1 / decay) - 1
    return (1 + factor * max(0.0, elapsed) / stability) ** decay


def retrievability(row, when, parameters=None):
    """A new card has unknown recall probability, distinct from zero recall."""
    if not row["stability"]:
        return None
    try:
        last = json.loads(row["fsrs_state_json"]).get("last_review")
        if last is None:
            return None
        instant = datetime.fromisoformat(last)
        if not instant.tzinfo:
            raise ValueError
        return retention_at(row["stability"], instant, when, parameters)
    except (AttributeError, TypeError, ValueError, OverflowError, RecursionError):
        # A dashboard read must not take a write lock to repair a card.
        logger.warning("Skipping unreadable FSRS state in recall projection")
        return None


def _review_streak(db, course, now, zone):
    """Count consecutive local review days. Visiting the dashboard never counts."""
    today = now.astimezone(zone).date()
    rows = db.execute(
        """SELECT l.review_time_ms FROM review_logs l
           JOIN available_cards c ON c.id=l.card_id
           WHERE c.course=? AND l.review_time_ms BETWEEN 0 AND ?
           ORDER BY l.review_time_ms DESC""",
        (course, int(now.timestamp() * 1000)),
    )
    count = 0
    last = None
    for (stamp,) in rows:
        day = datetime.fromtimestamp(stamp / 1000, zone).date()
        if day == last:
            continue
        # A streak through yesterday is still live until local midnight.
        if ((last or today) - day).days > 1:
            break
        count += 1
        last = day
    return count


def exam_readiness(db, course, *, timezone=None, now=None):
    """Estimate recall without any further study. Never expose card contents."""
    zone = mastery.user_zone(timezone)
    now = (now or datetime.now(UTC)).astimezone(UTC)
    exam = _exam(db, course)
    target = None
    if not exam:
        state = "no_exam"
    elif _post_exam(exam, zone, now):
        state = "post_exam"
    else:
        cutoff = datetime.combine(exam, time.min, zone).astimezone(UTC)
        state = "today" if cutoff <= now else "scheduled"
        target = max(now, cutoff)
    weights = parameters(db, course)
    rows = db.execute(
        f"""SELECT c.stability,c.fsrs_state_json,{_TIER} tier
            FROM available_cards c WHERE c.course=?
            AND (c.concept_id IS NULL OR EXISTS(SELECT 1 FROM concepts n
                WHERE n.id=c.concept_id AND n.course=c.course AND n.active))
            AND (c.question_id IS NULL OR EXISTS(SELECT 1 FROM active_questions q
                WHERE q.id=c.question_id AND q.course=c.course))""",
        (course,),
    )
    totals = defaultdict(Counter)
    for row in rows:
        current = retrievability(row, now, weights)
        projected = retrievability(row, target, weights) if target else None
        for name in ("all", row["tier"] or "unclassified"):
            totals[name]["cards"] += 1
            if current is not None:
                totals[name]["reviewed"] += 1
                totals[name]["current"] += current
                totals[name]["projected"] += projected or 0.0

    def summary(group):
        count, reviewed = group["cards"], group["reviewed"]
        return dict(
            cards=count,
            reviewed=reviewed,
            unseen=count - reviewed,
            coverage=reviewed / count if count else 0.0,
            current_retention=group["current"] / reviewed if reviewed else None,
            projected_retention=(
                group["projected"] / reviewed if reviewed and target else None
            ),
            # Unseen cards do not artificially inflate the whole-deck estimate.
            projected_exam_readiness=(
                group["projected"] / count if count and target else None
            ),
        )

    metrics = db.execute(
        """SELECT count(nullif(l.duration_ms,0)) timed_reviews,
           avg(nullif(l.duration_ms,0)) mean_solve_ms,
           count(l.calibration_gap) calibrated_reviews,
           avg(l.calibration_gap) calibration_gap,
           avg(abs(l.calibration_gap)) mean_absolute_gap
           FROM review_logs l JOIN available_cards c ON c.id=l.card_id
           WHERE c.course=?""",
        (course,),
    ).fetchone()
    return dict(
        course=course,
        timezone=zone.key,
        as_of=now.isoformat(),
        exam_date=exam.isoformat() if exam else None,
        projected_at=target.isoformat() if target else None,
        state=state,
        personalized=weights != SCHEDULER.parameters,
        review_streak=_review_streak(db, course, now, zone),
        **summary(totals.pop("all", Counter())),
        by_tier={key: summary(value) for key, value in totals.items()},
        metrics=dict(metrics),
    )


def _due(card, exam, zone, flagged=False, tier=None, *, level=None):
    """Keep raw FSRS intervals intact for subsequent changes of exam date."""
    start = card.last_review or card.due
    due = start if flagged else card.due
    # Preserve both failure signals. Not knowing at all gets a shorter step
    # than a wrong attempt. A lucky answer must be recalled again unaided.
    if level in (0, 2):
        limit = timedelta(seconds=30) if level == 0 else timedelta(minutes=5)
        due = min(due, start + limit)
    if exam:
        cutoff = datetime.combine(exam, time.min, zone).astimezone(UTC)
        if cutoff <= start:
            return due.isoformat()
        # Reserve the final tenth of the available window for actual retrieval.
        remaining = (cutoff - start).total_seconds() * 0.9
        seconds = (due - start).total_seconds()
        if tier == "T0" and cutoff - start <= timedelta(hours=72):
            seconds *= 0.5
        ratio = seconds / remaining
        # tanh saturates for long intervals, erasing FSRS's native fuzz.
        # Spread only the compressed tail. A stable per-card draw makes
        # repeated setup and rescheduling idempotent without a global RNG.
        if ratio > 1 and remaining >= 60:
            spread = sha256(str(card.card_id).encode()).digest()[0] / 255
            remaining *= 1 - 0.10 * spread * min(1, ratio - 1)
        due = start + timedelta(seconds=remaining * tanh(ratio))
    return due.isoformat()


def reschedule(db, course, *, now=None):
    exam = _exam(db, course)
    cards = db.execute(
        f"""
        SELECT c.id,c.fsrs_state_json,l.timezone,l.flagged OR {drill_filters.DISPUTED}, {_TIER},
        l.mastery_level,{_EVERGREEN} FROM srs_cards c
        LEFT JOIN review_logs l ON l.id={drill_filters.latest_review("c")}
        WHERE c.course=?""",
        (course,),
    ).fetchall()
    for cid, raw, timezone, flagged, tier, level, evergreen in cards:
        card = _stored_card(raw, cid)
        if card is None:
            _rescore(db, course, _get(db, course, cid), None, True, now=now)
            continue
        zone = _stored_zone(timezone)
        due = _due(
            card,
            None if evergreen or _post_exam(exam, zone, now) else exam,
            zone,
            flagged,
            tier,
            level=level,
        )
        db.execute(
            "UPDATE srs_cards SET due_at=? WHERE id=? AND due_at<>?", (due, cid, due)
        )


def _get(db, course, card_id, *, visible=False, post_exam=None):
    if type(card_id) is not int or not 0 < card_id < 2**63:
        raise ValueError("Invalid card id")
    table = "available_cards" if visible else "srs_cards"
    row = db.execute(
        f"SELECT c.*, {_TIER} tier, {_EVERGREEN} effective_evergreen FROM {table} c WHERE c.course=? AND c.id=?",
        (course, card_id),
    ).fetchone()
    if not row:
        raise LookupError("Unknown card")
    return _public_card(db, course, row, post_exam=post_exam)


def _ensure(db, course, concept, question, kind, front, back, source, *, zone=None):
    zone = zone or mastery.user_zone()
    exam = _exam(db, course)
    post_exam = _post_exam(exam, zone)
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
        return _get(db, course, existing[0], post_exam=post_exam)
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
    row = _get(db, course, card_id, post_exam=post_exam)
    due = _due(card, None if row["evergreen"] else exam, zone, tier=row["tier"])
    row.update(fsrs_state_json=card.to_json(), due_at=due)
    db.execute(
        "UPDATE srs_cards SET fsrs_state_json=?,due_at=? WHERE id=?",
        (row["fsrs_state_json"], due, card_id),
    )
    return row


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
    confidence=None,
    accuracy=None,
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
    timezone = mastery.user_zone(timezone).key
    for name, value in (("confidence", confidence), ("accuracy", accuracy)):
        if value is not None and (
            type(value) not in (int, float) or not 0 <= value <= 1
        ):
            raise ValueError(f"Expected {name} from 0 to 1")
    # Signed prediction error. Never infer confidence from an assigned grade.
    gap = (
        confidence - accuracy
        if confidence is not None and accuracy is not None
        else None
    )
    if not mistake_tag and mastery_level <= 2:
        mistake_tag = ("no_idea", "wrong_method", "guessed")[mastery_level]
    rating = RATINGS[mastery_level]
    cid = row["id"]
    now_ms = int((reviewed_at or datetime.now(UTC)).timestamp() * 1000)
    previous = (
        db.execute(
            "SELECT rating,mastery_level FROM review_logs WHERE attempt_id=?",
            (attempt_id,),
        ).fetchone()
        if attempt_id is not None
        else None
    )
    entry = db.execute(
        """INSERT INTO review_logs(card_id,rating,state,review_time_ms,duration_ms,timezone,
        day_start,mastery_level,mistake_tag,note,flagged,attempt_id,confidence,calibration_gap)
        VALUES(?,?,0,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(attempt_id) DO UPDATE SET rating=excluded.rating,
          mastery_level=excluded.mastery_level,mistake_tag=excluded.mistake_tag,note=excluded.note,
          confidence=coalesce(excluded.confidence,confidence),
          calibration_gap=coalesce(excluded.calibration_gap,calibration_gap)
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
            confidence,
            gap,
        ),
    ).fetchone()
    if not entry:
        raise ValueError("Practice card changed")
    if (
        previous
        and tuple(previous) == (rating.value, mastery_level)
        and _stored_card(row["fsrs_state_json"], cid) is not None
    ):
        # A repeated confidence action may edit the note, but must not roll
        # the scheduler's random interval a second time.
        memory.review(db, course, entry["id"])
        return _get(
            db,
            course,
            cid,
            post_exam=_post_exam(_exam(db, course), mastery.user_zone(timezone)),
        )
    correcting = bool(previous)
    if (
        reviewed_at
        and db.execute(
            "SELECT 1 FROM review_logs WHERE card_id=? AND review_time_ms>? AND review_time_ms<? LIMIT 1",
            (cid, now_ms, _MAX_REVIEW_MS),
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


def _rescore(db, course, row, entry, correcting, *, now=None):
    """Increment normally. Replay a single card on corrections or state loss."""
    cid = row["id"]
    card = None if correcting else _stored_card(row["fsrs_state_json"], cid)
    reps, lapses = row["reps"], row["lapses"]
    # Editing confidence replaces an earlier rating. Only replay that card, and
    # retain the actual timestamps of reviews made since the original attempt.
    if (
        card is None
        or type(reps) is not int
        or type(lapses) is not int
        or not 0 <= lapses <= reps
    ):
        try:
            created = datetime.fromisoformat(row["created_at"])
            if created.tzinfo is None:
                created = created.replace(tzinfo=UTC)
        except (TypeError, ValueError, OverflowError):
            created = now or datetime.now(UTC)
        card = Card(card_id=cid, due=created)
        reps = lapses = 0
        history = []
        for log in db.execute(
            "SELECT * FROM review_logs WHERE card_id=? ORDER BY review_time_ms,id",
            (cid,),
        ):
            when = review_instant(log["review_time_ms"])
            if when is None:
                continue
            if log["rating"] not in (1, 2, 3, 4) or log["mastery_level"] not in range(
                6
            ):
                logger.warning("Skipping invalid historical FSRS rating")
                continue
            history.append((log, when))
    else:
        history = [(entry, review_instant(entry["review_time_ms"]))]
    latest = history[-1][0] if history else None
    zone = _stored_zone(latest["timezone"] if latest else None)
    exam = _exam(db, course)
    post_exam = _post_exam(exam, zone, now)
    evergreen = row["manual_evergreen"] or post_exam
    scheduler = _scheduler(dict(row, evergreen=evergreen), parameters(db, course))
    for log, when in history:
        state = card.state.value if reps else 0
        if entry is not None and state != log["state"]:
            db.execute("UPDATE review_logs SET state=? WHERE id=?", (state, log["id"]))
        rating = Rating(log["rating"])
        duration = log["duration_ms"]
        if type(duration) is not int or duration < 0:
            duration = 0
        card, _ = scheduler.review_card(card, rating, when, duration)
        reps += 1
        lapses += int(state == State.Review.value and rating == Rating.Again)
    priority = (
        latest
        and latest is not entry
        and db.execute(
            "SELECT 1 FROM mock_items WHERE dispute_priority_log_id=?", (latest["id"],)
        ).fetchone()
    )
    due = _due(
        card,
        None if evergreen else exam,
        zone,
        latest and (latest["flagged"] or priority),
        row["tier"],
        level=latest["mastery_level"] if latest else None,
    )
    db.execute(
        """UPDATE srs_cards SET fsrs_state_json=?,due_at=?,stability=?,difficulty=?,
        reps=?,lapses=? WHERE id=?""",
        (card.to_json(), due, card.stability, card.difficulty, reps, lapses, cid),
    )
    if entry is None:
        # A schema upgrade repairs derived state only, never learner history.
        return
    if latest is None:
        raise ValueError("Invalid review time")
    # A later review of a different card may now own this concept's rating.
    if (
        row["concept_id"] is not None
        and not db.execute(
            """SELECT 1 FROM review_logs l JOIN srs_cards c ON c.id=l.card_id
           WHERE c.course=? AND c.concept_id=? AND (l.review_time_ms,l.id)>(?,?)
           AND l.review_time_ms<? LIMIT 1""",
            (
                course,
                row["concept_id"],
                latest["review_time_ms"],
                latest["id"],
                _MAX_REVIEW_MS,
            ),
        ).fetchone()
    ):
        db.execute(
            "UPDATE concepts SET mastery_level=? WHERE id=? AND course=? AND active",
            (latest["mastery_level"], row["concept_id"], course),
        )
    memory.review(db, course, entry["id"])
    return _get(db, course, cid, post_exam=post_exam)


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
    row = _ensure(
        db,
        course,
        concept_id,
        question_id,
        kind,
        front,
        back,
        source,
        zone=mastery.user_zone(kwargs.get("timezone")),
    )
    if kind == "check":
        db.execute(
            "UPDATE srs_cards SET session_id=? WHERE id=?", (session_id, row["id"])
        )
    if question_id and kwargs.get("attempt_id") is not None:
        # Re-reading an assisted attempt on a confidence edit must not turn
        # its FSRS estimate into an independent success.
        event = db.execute(
            """SELECT outcome FROM t0_events WHERE course=? AND qid=?
               AND kind='grade' AND source_id=?""",
            (course, question_id, kwargs["attempt_id"]),
        ).fetchone()
        if event and type(mastery_level) is int and 0 <= mastery_level <= 5:
            if event["outcome"] in ("assisted", "red"):
                mastery_level = min(mastery_level, 1)
            elif event["outcome"] == "uncertain" and mastery_level > 3:
                mastery_level = 2
    return _answer(db, course, row, mastery_level, **kwargs)


def _flashcards(db, course, *, timezone=None):
    """At most one source-grounded prompt per concept. Keep previous IDs on rerun."""
    zone = mastery.user_zone(timezone)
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
            _ensure(
                db,
                course,
                r["id"],
                None,
                kind,
                front,
                back,
                engine.citation(r),
                zone=zone,
            )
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
           WHERE s.course=? AND l.note!='' ORDER BY l.review_time_ms DESC,l.id DESC LIMIT 50""",
        (course,),
    )
    return dict(
        by_chapter=dict(chapters),
        by_tag=dict(tags),
        weak_points=weak,
        recent_notes=[dict(n) for n in notes],
    )


def _review_order(db, course, now, cram, timezone):
    """Reuse exam weights before LIMIT without materializing any card body."""
    from . import priority

    if not db.execute(
        """SELECT 1 FROM scheduled_cards WHERE course=? AND due_at<=?
           LIMIT 1 OFFSET 1""",
        (course, now.isoformat()),
    ).fetchone():
        return {}
    order = {}
    priorities = {}
    for task in priority.ranked(
        db, course, now=now, timezone=timezone, cram=cram, include_topics=True
    ):
        # Equally useful tasks keep their original FSRS due order.
        key = (task.ready_at is not None, task.band, task.score)
        index = priorities.setdefault(key, len(priorities))
        if task.question_id:
            order[f"q{task.question_id}"] = index
        if task.concept_id:
            order.setdefault(f"c{task.concept_id}", index)
    return order


def due_cards(
    db,
    course,
    now,
    limit,
    only_mistakes=False,
    min_stars=None,
    cram=False,
    *,
    order=None,
    timezone=None,
    post_exam=None,
):
    """Keep disputed and flagged reviews ahead of ordinary exam priorities."""
    if isinstance(now, str):
        now = datetime.fromisoformat(now)
    zone = mastery.user_zone(timezone)
    if post_exam is None:
        post_exam = _post_exam(_exam(db, course), zone, now)
    if order is None:
        order = _review_order(db, course, now, cram, zone.key)
    ranking = "NULL" if post_exam else mastery.priority(cram)
    return db.execute(
        f"""WITH work AS MATERIALIZED (
           SELECT key,value AS position FROM json_each(?)
        ), due AS MATERIALIZED (
           SELECT c.id, {_TIER} tier FROM scheduled_cards c WHERE c.course=? AND c.due_at<=?
        )
        SELECT c.*, ft.tier, {_EVERGREEN} effective_evergreen, {drill_filters.DISPUTED} AS dispute_priority FROM due ft
        JOIN srs_cards c ON c.id=ft.id
        LEFT JOIN questions q ON q.id=c.question_id AND q.course=c.course
        LEFT JOIN work w ON w.key=CASE WHEN c.question_id IS NULL
           THEN 'c'||c.concept_id ELSE 'q'||coalesce(q.parent,q.id) END
        LEFT JOIN t0_mastery tm ON tm.qid=q.id AND tm.course=c.course AND ft.tier='T0'
        LEFT JOIN review_logs l ON l.id={drill_filters.latest_review("c")}
        WHERE (NOT ? OR ft.tier IS NOT 'T2')
          AND (NOT ? OR {drill_filters.RED} OR tm.red_card)
          AND (? IS NULL OR EXISTS(SELECT 1 FROM concepts n
            WHERE n.id=c.concept_id AND n.course=c.course AND n.active AND n.stars>=?))
        ORDER BY {ranking},dispute_priority DESC,coalesce(l.flagged,0) DESC,
                 CASE WHEN l.flagged THEN l.mastery_level END,
                 CASE WHEN l.flagged THEN c.due_at END,
                 CASE WHEN l.flagged THEN c.id END,
                 w.position IS NULL,w.position,c.due_at,c.id LIMIT ?""",
        (
            json.dumps(order or {}),
            course,
            now.isoformat(),
            not post_exam and mastery.outstanding(db, course, cram),
            only_mistakes,
            min_stars,
            min_stars,
            limit,
        ),
    ).fetchall()


def review(db, course, data, *, when=None):
    """Apply the same self-rating and assistance rules online and offline."""
    row = _get(db, course, data.get("card_id"), visible=True)
    level = data.get("mastery_level")
    effective = mastery.conservative_level(level, data)
    accuracy = data.get("recall_score")
    if accuracy is not None:
        if type(accuracy) not in (int, float) or not 0 <= accuracy <= 1:
            raise ValueError("Expected recall_score from 0 to 1")
        if accuracy < 1 and level >= 2:
            raise ValueError("Partial recall cannot count as a successful review")
    else:
        accuracy = float(effective >= 2)
    when = when or datetime.now(UTC)
    if row["question_id"]:
        # A traditional flip-and-rate review is useful FSRS evidence. It is
        # also a fresh exposure to the solution, so it interrupts a pending
        # pair of independent passes unless explicitly marked closed-book.
        outcome = mastery.record(
            db,
            course,
            row["question_id"],
            level >= 3,
            dict(data, closed_book=data.get("closed_book", False)),
            kind="review",
            now=when,
        )
        if outcome in ("assisted", "red") and level > 2 and "closed_book" in data:
            effective = 1
    options = {
        key: data[key] for key in ("mistake_tag", "note", *MEASURES) if key in data
    }
    card = _answer(
        db, course, row, effective, accuracy=accuracy, reviewed_at=when, **options
    )
    # The just-inserted log can be older than another offline review.
    measures = db.execute(
        """SELECT duration_ms,confidence,calibration_gap
           FROM review_logs WHERE card_id=? ORDER BY id DESC LIMIT 1""",
        (row["id"],),
    ).fetchone()
    return {"card": card, "metrics": dict(measures)}


def _attach_review_keys(db, course, cards, zone):
    """Batch exact question targets for cloze and choice retests, never parse explanations."""
    wanted = defaultdict(list)
    for card in cards:
        if card["question_id"] is not None:
            wanted[card["question_id"]].append(card)
    if not wanted:
        return
    for qid, options, answer, passes, last in db.execute(
        """SELECT q.id,q.options,q.answer,tm.closed_book_passes,tm.last_pass_at
        FROM active_questions q
        LEFT JOIN t0_mastery tm ON tm.course=q.course AND tm.qid=q.id
        WHERE q.course=? AND q.id IN (SELECT value FROM json_each(?))""",
        (course, json.dumps(list(wanted))),
    ):
        for card in wanted[qid]:
            card["recall_target"] = (answer or "").strip() or None
            if options and passes and card.get("tier") == "T0":
                card["choice_retest"] = dict(
                    qid=qid,
                    closed_book_passes=passes,
                    options=options,
                    **mastery._deadline(last, zone),
                )


def dispatch(conn, course, action, data):
    if action == "exam_readiness":
        return exam_readiness(conn, course, timezone=data.get("timezone"))
    if action == "srs_optimize":
        from .srs_fit import optimize

        return optimize(conn, course)
    if action == "flashcards":
        return _flashcards(conn, course, timezone=data.get("timezone"))
    if action == "review_queue":
        zone = mastery.user_zone(data.get("timezone"))
        now = datetime.now(UTC)
        post_exam = _post_exam(_exam(conn, course), zone, now)
        limit = data.get("limit", 100)
        if type(limit) is not int or not 1 <= limit <= 500:
            raise ValueError("Expected limit 1..500")
        cram = mastery.flag(data, "cram_24h_mode")
        if "focus_card_id" in data:
            # A time-budgeted concept task deliberately targets one card. It
            # may not be due yet. Never substitute the first unrelated card.
            card_id = data["focus_card_id"]
            if type(card_id) is not int or not 0 < card_id < 2**63:
                raise ValueError("Invalid card id")
            row = conn.execute(
                """SELECT 1 FROM scheduled_cards s JOIN concepts c
                   ON c.id=s.concept_id AND c.course=s.course AND c.active
                   WHERE s.course=? AND s.id=? AND s.question_id IS NULL""",
                (course, card_id),
            ).fetchone()
            if not row:
                raise LookupError("Unknown study-plan card")
            card = _get(conn, course, card_id, visible=True, post_exam=post_exam)
            return {"cards": [card]}
        cards = due_cards(
            conn,
            course,
            now,
            limit,
            *drill_filters.parse(data),
            cram=cram,
            timezone=zone.key,
            post_exam=post_exam,
        )
        public = [
            dict(
                _public_card(conn, course, r, post_exam=post_exam),
                dispute_priority=bool(r["dispute_priority"]),
            )
            for r in cards
        ]
        _attach_review_keys(conn, course, public, zone)
        return {"cards": public}
    if action == "review":
        return review(conn, course, data)
    if action == "mistake_radar":
        return _radar(conn, course)
    raise ValueError("Unknown SRS action")


def export_anki(conn, course):
    """One stable deck and note type per course. Card edits preserve the GUID."""
    import genanki

    def stable_id(kind):
        # Keep v5 identifiers: importing a rebranded deck updates existing notes.
        key = f"cram-coach/{kind}/{course}".encode()
        return int.from_bytes(sha256(key).digest()[:6], "big") or 2

    model = genanki.Model(
        stable_id("model"),
        f"NaiWa Coach · {course}",
        fields=[dict(name=x) for x in ("Front", "Back", "Source")],
        templates=[
            dict(
                name="Recall",
                qfmt="{{Front}}",
                afmt="{{FrontSide}}<hr id=answer>{{Back}}<br><small>{{Source}}</small>",
            )
        ],
    )
    deck = genanki.Deck(stable_id("deck"), f"NaiWa Coach::{course}")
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
