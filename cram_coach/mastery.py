"""Successive relearning for active, original final-review questions.

The persisted mastery flag always means the strict standard. A 24h request
projects a separate green light without permanently weakening that standard.
"""

from datetime import UTC, datetime, timedelta
import json
import logging
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from tzlocal import get_localzone_name

# Callers join q (active_questions) and p (pages). A generated exercise or
# one-condition variant never counts as an independent pass on its parent.
JOIN = """
LEFT JOIN file_tiers ft ON ft.file_id=p.file_id AND ft.course=q.course
LEFT JOIN t0_mastery tm ON tm.qid=q.id AND tm.course=q.course"""
ORIGINAL = "ft.tier='T0' AND q.parent IS NULL AND q.label=''"
SOURCE = f"""FROM active_questions q JOIN pages p ON p.id=q.page_id AND p.course=q.course
{JOIN} WHERE q.course=? AND {ORIGINAL}"""


def flag(args, key, default=False):
    value = args.get(key, default)
    if type(value) is not bool:
        raise ValueError(f"Expected boolean {key}")
    return value


def conservative_level(level, args):
    """Do not feed assisted recall or guesses to FSRS as fluent success."""
    if type(level) is not int or not 0 <= level <= 5:
        raise ValueError("Expected mastery_level 0..5")
    closed = flag(args, "closed_book", True)
    hint = flag(args, "used_hint")
    peeked = flag(args, "peeked_answer")
    uncertain = flag(args, "uncertain")
    if not closed or hint or peeked:
        return min(1, level)
    if args.get("mistake_tag") == "guessed" or (uncertain and level != 3):
        return min(2, level)
    return level


def pending(cram=False):
    if type(cram) is not bool:
        raise ValueError("Expected boolean cram_24h_mode")
    passed = "tm.closed_book_passes" if cram else "tm.mastered"
    return f"({ORIGINAL} AND (coalesce({passed},0)=0 OR tm.red_card=1))"


def priority(cram=False):
    # In a last-day sweep, defer the second red-card clean-up pass until
    # every unseen final has had its first independent success.
    if cram:
        return f"""CASE WHEN {pending(cram)} THEN
          CASE WHEN tm.closed_book_passes>0 THEN 2 WHEN tm.red_card THEN 0 ELSE 1 END
          ELSE 3 END"""
    return f"""CASE WHEN {pending(cram)} THEN
      CASE WHEN tm.red_card THEN 0 WHEN tm.last_pass_at IS NULL THEN 1 ELSE 2 END
      ELSE 3 END"""


def outstanding(db, course, cram=False):
    return bool(
        db.execute(
            f"SELECT 1 {SOURCE} AND {pending(cram)} LIMIT 1", (course,)
        ).fetchone()
    )


RETEST_INTERVAL = timedelta(hours=4)


def user_zone(name=None):
    """Resolve a client IANA zone. Only an omitted zone uses the host default."""
    if name is None:
        name = get_localzone_name()
    try:
        if not isinstance(name, str) or not 0 < len(name) <= 100:
            raise ValueError
        return ZoneInfo(name)
    except (ValueError, ZoneInfoNotFoundError, OSError) as exc:
        raise ValueError("Invalid IANA timezone") from exc


def _retest(last, zone):
    # UTC arithmetic measures elapsed time through midnight and both DST folds.
    # A legacy timestamp without an offset is interpreted in its recorded zone.
    if last.tzinfo is None:
        last = last.replace(tzinfo=zone)
    return last.astimezone(UTC) + RETEST_INTERVAL


def _deadline(last, zone):
    try:
        when = _retest(datetime.fromisoformat(last), zone) if last else None
    except (TypeError, ValueError, OverflowError):
        logging.getLogger(__name__).warning("Invalid stored retest timestamp")
        when = None
    return dict(
        retest_at=when.isoformat() if when else None,
        retest_local=when.astimezone(zone).isoformat() if when else None,
        timezone=zone.key,
    )


def retest_info(db, course, qid, timezone=None):
    """One indexed lookup for the current choice, even beyond the top 100."""
    zone = user_zone(timezone)
    row = db.execute(
        f"""SELECT q.id qid, tm.closed_book_passes, tm.last_pass_at
        {SOURCE} AND q.id=? AND tm.closed_book_passes>0""",
        (course, qid),
    ).fetchone()
    if row:
        return dict(row, **_deadline(row["last_pass_at"], zone))


def _hint_pending(db, course, qid, at=None, *, grading=False):
    # A delayed offline review must neither consume a newer hint nor reset
    # the hint attached to an in-progress main-line question.
    latest = db.execute(
        """SELECT kind FROM t0_events WHERE qid=? AND course=? AND at<=?
           AND (NOT ? OR kind IN ('grade','hint')) ORDER BY at DESC,id DESC LIMIT 1""",
        (qid, course, at or datetime.now(UTC).isoformat(), grading),
    ).fetchone()
    return latest is not None and latest[0] == "hint"


def used_hint(db, course, qid, previous_attempt):
    """Ignore a late provider reply after navigation or a newer grade."""
    active = db.execute(
        """SELECT 1 FROM courses WHERE name=? AND current=? AND step=4
        AND (SELECT max(id) FROM attempts WHERE course=? AND qid=?) IS ?""",
        (course, qid, course, qid, previous_attempt),
    ).fetchone()
    if active:
        # A hint belongs to this question even when it has no T0 projection.
        # Persist it until the next committed submission, across tab restarts.
        db.execute(
            "UPDATE questions SET pending_hint=1 WHERE id=? AND course=?",
            (qid, course),
        )
        if not _hint_pending(db, course, qid, grading=True):
            record(db, course, qid, None, {"used_hint": True}, kind="hint")


def record(
    db,
    course,
    qid,
    correct,
    args,
    *,
    kind="manual",
    source_id=None,
    now=None,
    required=False,
):
    zone = user_zone(args.get("timezone"))
    source = db.execute(
        f"""SELECT (SELECT mode FROM courses WHERE name=q.course) AS mode
            {SOURCE} AND q.id=?""",
        (course, qid),
    ).fetchone()
    if not source:
        if required:
            raise LookupError("Unknown T0 original")
        return
    when = now or datetime.now(UTC)
    if when.tzinfo is None:
        raise ValueError("Expected an offset-aware attempt time")
    at = when.astimezone(UTC).isoformat()
    level = args.get("mastery_level", 4)
    conservative_level(level, args)
    if correct is not None and type(correct) is not bool:
        raise ValueError("Expected boolean correct")
    hint = flag(args, "used_hint")
    if kind in ("manual", "review") or (
        kind == "grade" and not args.get("_edit_confidence")
    ):
        hint = hint or _hint_pending(db, course, qid, at, grading=kind == "grade")
    # Mock papers have their own explicit book mode. All other paths must
    # respect the course mode as well as the learner's attempt flags.
    closed = kind == "mock" or source["mode"] == "closed"
    independent = closed and flag(args, "closed_book", True) and not hint
    if flag(args, "peeked_answer") or correct is False or level <= 1:
        outcome = "red"
    elif not independent or correct is None:
        outcome = "assisted"
    elif (
        flag(args, "uncertain")
        or level in (2, 3)
        or args.get("mistake_tag") == "guessed"
    ):
        outcome = "uncertain"
    else:
        outcome = "clean"
    if kind == "grade" and args.get("_edit_confidence"):
        # Only change confidence. Never upgrade an assisted attempt on edit.
        changed = db.execute(
            """UPDATE t0_events SET outcome=? WHERE kind='grade'
           AND source_id=? AND course=? AND qid=? AND outcome IN ('clean','uncertain')""",
            (outcome, source_id, course, qid),
        ).rowcount
        if not changed:
            return
    else:
        db.execute(
            """INSERT INTO t0_events(course,qid,kind,source_id,outcome,at,timezone)
              VALUES(?,?,?,?,?,?,?) ON CONFLICT(kind,source_id) DO UPDATE SET outcome=excluded.outcome
              WHERE qid=excluded.qid AND course=excluded.course""",
            (course, qid, kind, source_id, outcome, at, zone.key),
        )
    replay(db, course, qid)
    return outcome


def replay(db, course, qid):
    """Rebuild one projection on corrections, offline replay and v5 upgrades."""
    passes = spaced = clean = red = 0
    last = None
    pending_hint = False
    for result, timestamp, timezone, kind in db.execute(
        """SELECT outcome,at,timezone,kind FROM t0_events
           WHERE qid=? AND course=? ORDER BY at,id""",
        (qid, course),
    ):
        if kind == "hint":
            pending_hint = True
        elif kind == "grade":
            if pending_hint and result == "clean":
                result = "assisted"
            pending_hint = False
        if result == "clean":
            try:
                when = datetime.fromisoformat(timestamp)
                if when.tzinfo is None:
                    when = when.replace(tzinfo=user_zone(timezone or "UTC"))
                when = when.astimezone(UTC)
                _retest(when, UTC)
            except (TypeError, ValueError, OverflowError):
                # Preserve the event for recovery. Never count unverifiable
                # elapsed time towards mastery or silently clear a red card.
                logging.getLogger(__name__).warning("Invalid stored T0 attempt time")
                result = "assisted"
        if result == "red":
            red = 1
            passes = spaced = clean = 0
            last = None
        elif result == "clean":
            if clean and when - last >= RETEST_INTERVAL:
                spaced += 1
                clean += 1
                red = 0
            elif not clean:
                clean = 1
            # Immediate duplicates count as practice, never as independent
            # spaced successes. The most recent exposure restarts the clock.
            passes += 1
            last = when
        else:
            clean = 0
    db.execute(
        """INSERT INTO t0_mastery(qid,course,closed_book_passes,spaced_passes,
      red_card,consecutive_clean,last_pass_at,mastered) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(qid) DO UPDATE SET closed_book_passes=excluded.closed_book_passes,
      spaced_passes=excluded.spaced_passes,red_card=excluded.red_card,
      consecutive_clean=excluded.consecutive_clean,last_pass_at=excluded.last_pass_at,
      mastered=excluded.mastered""",
        (
            qid,
            course,
            passes,
            spaced,
            red,
            clean,
            last.isoformat() if last else None,
            int(spaced > 0 and not red),
        ),
    )


def _cached_change(row):
    """Retain the actual change, including variants created by older versions."""
    if row["variant_change"]:
        try:
            change = json.loads(row["variant_change"])
        except (ValueError, TypeError):
            change = None
        if isinstance(change, dict) and all(
            isinstance(change.get(key), str) for key in ("before", "after")
        ):
            return {key: change[key] for key in ("before", "after")}
    before, after = row["original_stem"], row["stem"]
    if before == after:
        before, after = row["original_options"], row["options"]
    if after.startswith(before):
        return dict(before="", after=after[len(before) :].strip())
    # Legacy arithmetic variants can replace a whole multi-digit operand.
    from .engine import arithmetic

    old, new = arithmetic(before), arithmetic(after)
    if old and new:
        changes = [(a, b) for a, b in zip(old[0].groups(), new[0].groups()) if a != b]
        if len(changes) == 1:
            return dict(before=changes[0][0], after=changes[0][1])
    return dict(before=before, after=after)


def _variant(db, course, qid, variant_qid):
    """Offer a verified single-condition transfer task without creating a card."""
    from . import engine

    q = db.execute(
        """SELECT q.id,q.course,q.stem,q.options,q.answer,q.variant_change,
              p.stem original_stem,p.options original_options
           FROM active_questions q JOIN active_questions p
             ON p.id=coalesce(q.parent,q.id) AND p.course=q.course
           WHERE q.id=? AND q.course=? AND p.id=?
             AND length(q.stem)+length(q.options)+length(q.answer)<=4000""",
        (variant_qid or qid, course, qid),
    ).fetchone()
    if not q:
        return None
    if variant_qid:
        return dict(stem=q["stem"], options=q["options"], change=_cached_change(q))
    try:
        item = engine.change_condition(db, q, False, {})
    except ValueError:
        return None
    return {key: item[key] for key in ("stem", "options", "change")}


def progress(
    db, course, cram_24h_mode=False, limit=10, *, variants=True, timezone=None
):
    if type(limit) is not int or not 0 <= limit <= 100:
        raise ValueError("Expected limit 0..100")
    zone = user_zone(timezone)
    todo = pending(cram_24h_mode)
    total, mastered, red, remaining, first_pass = db.execute(
        f"""SELECT count(*),count(*) FILTER(WHERE tm.mastered),
        count(*) FILTER(WHERE tm.red_card),count(*) FILTER(WHERE {todo}), count(*) FILTER(WHERE tm.closed_book_passes>0) {SOURCE}""",
        (course,),
    ).fetchone()
    green = first_pass if cram_24h_mode else mastered
    recommendations = []
    if remaining and limit:
        for row in db.execute(
            f"""SELECT q.id qid,coalesce(tm.red_card,0) red_card,
           coalesce(tm.closed_book_passes,0) closed_book_passes,coalesce(tm.spaced_passes,0) spaced_passes,
           coalesce(tm.consecutive_clean,0) consecutive_clean,tm.last_pass_at,
           (SELECT v.id FROM active_questions v WHERE v.parent=q.id AND v.course=q.course
            ORDER BY v.id DESC LIMIT 1) variant_qid
           {SOURCE} AND {todo} ORDER BY {priority(cram_24h_mode)},tm.last_pass_at,q.frequency DESC,q.id LIMIT ?""",
            (course, limit),
        ):
            recommendation = dict(row, **_deadline(row["last_pass_at"], zone))
            if variants:
                recommendation["variant"] = _variant(
                    db, course, row["qid"], row["variant_qid"]
                )
            recommendations.append(recommendation)
    return dict(
        course=course,
        timezone=zone.key,
        total=total,
        mastered=mastered,
        red_card=red,
        remaining=total - green,
        green=green,
        pass_rate=green / total if total else 0.0,
        cram_24h_mode=cram_24h_mode,
        recommendations=recommendations,
    )


def record_manual(db, course, args, *, when=None):
    """Shared online/offline T0 path. Keep its FSRS log at the event time."""
    qid = args.get("qid")
    if type(qid) is not int or not 0 < qid < 2**63:
        raise ValueError("Invalid qid")
    if "correct" not in args and not flag(args, "peeked_answer"):
        raise ValueError("Missing correct")
    correct = flag(args, "correct")
    when = when or datetime.now(UTC)
    outcome = record(db, course, qid, correct, args, required=True, now=when)
    from . import srs

    level = {"clean": 4, "uncertain": 2, "assisted": 1, "red": 1}[outcome]
    level = min(level, args.get("mastery_level", level))
    srs.record(
        db,
        course,
        None,
        qid,
        level,
        reviewed_at=when,
        accuracy=float(correct and outcome != "red"),
        **{k: args[k] for k in srs.MEASURES if k in args},
    )


def submit(db, course, args):
    record_manual(db, course, args)
    return progress(
        db, course, flag(args, "cram_24h_mode"), timezone=args.get("timezone")
    )
