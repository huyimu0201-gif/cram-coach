"""Successive relearning for active, original final-review questions.

The persisted mastery flag always means the strict standard. A 24h request
projects a separate green light without permanently weakening that standard.
"""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo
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


def _retest(last, zone):
    midnight = datetime.combine(
        last.astimezone(zone).date() + timedelta(days=1), time.min, zone
    )
    return min(last.astimezone(UTC) + timedelta(hours=4), midnight.astimezone(UTC))


def _hint_pending(db, course, qid):
    latest = db.execute(
        "SELECT kind FROM t0_events WHERE qid=? AND course=? ORDER BY id DESC LIMIT 1",
        (qid, course),
    ).fetchone()
    return latest is not None and latest[0] == "hint"


def used_hint(db, course, qid, previous_attempt):
    """Ignore a late provider reply after navigation or a newer grade."""
    active = db.execute(
        """SELECT 1 FROM courses WHERE name=? AND current=? AND step=4
        AND (SELECT max(id) FROM attempts WHERE course=? AND qid=?) IS ?""",
        (course, qid, course, qid, previous_attempt),
    ).fetchone()
    if active and not _hint_pending(db, course, qid):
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
    if not db.execute(f"SELECT 1 {SOURCE} AND q.id=?", (course, qid)).fetchone():
        if required:
            raise LookupError("Unknown T0 original")
        return
    peek = flag(args, "peeked_answer")
    hint = flag(args, "used_hint")
    if kind == "manual" or (kind == "grade" and not args.get("_edit_confidence")):
        hint = hint or _hint_pending(db, course, qid)
    independent = flag(args, "closed_book", True) and not hint
    if peek or correct is False:
        outcome = "red"
    elif not independent or correct is None:
        outcome = "assisted"
    elif flag(args, "uncertain"):
        outcome = "uncertain"
    else:
        outcome = "clean"
    at = (now or datetime.now(UTC)).astimezone(UTC).isoformat()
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
            """INSERT INTO t0_events(course,qid,kind,source_id,outcome,at)
              VALUES(?,?,?,?,?,?) ON CONFLICT(kind,source_id) DO UPDATE SET outcome=excluded.outcome
              WHERE qid=excluded.qid AND course=excluded.course""",
            (course, qid, kind, source_id, outcome, at),
        )
    # Replay just this question in event order, including corrected mock grades.
    zone = ZoneInfo(get_localzone_name())
    passes = spaced = clean = red = 0
    last = None
    for result, timestamp in db.execute(
        "SELECT outcome,at FROM t0_events WHERE qid=? AND course=? ORDER BY at,id",
        (qid, course),
    ):
        if result == "red":
            red = 1
            passes = spaced = clean = 0
            last = None
        elif result == "clean":
            when = datetime.fromisoformat(timestamp)
            if last and when >= _retest(last, zone):
                spaced += 1
            passes += 1
            clean += 1
            if clean >= 2:
                red = 0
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


def _variant(db, course, qid, variant_qid):
    """Offer a verified single-condition transfer task without creating a card."""
    from . import engine

    q = db.execute(
        """SELECT id,course,stem,options,answer FROM active_questions
           WHERE id=? AND course=? AND length(stem)+length(options)+length(answer)<=4000""",
        (variant_qid or qid, course),
    ).fetchone()
    if not q:
        return None
    if variant_qid:
        return dict(stem=q["stem"], options=q["options"])
    try:
        item = engine.change_condition(db, q, False, {})
    except ValueError:
        return None
    return {key: item[key] for key in ("stem", "options", "change")}


def progress(db, course, cram_24h_mode=False, limit=10, *, variants=True):
    if type(limit) is not int or not 0 <= limit <= 100:
        raise ValueError("Expected limit 0..100")
    todo = pending(cram_24h_mode)
    total, mastered, red, remaining, first_pass = db.execute(
        f"""SELECT count(*),count(*) FILTER(WHERE tm.mastered),
        count(*) FILTER(WHERE tm.red_card),count(*) FILTER(WHERE {todo}), count(*) FILTER(WHERE tm.closed_book_passes>0) {SOURCE}""",
        (course,),
    ).fetchone()
    green = first_pass if cram_24h_mode else mastered
    recommendations = []
    if remaining and limit:
        zone = ZoneInfo(get_localzone_name())
        for row in db.execute(
            f"""SELECT q.id qid,coalesce(tm.red_card,0) red_card,
           coalesce(tm.closed_book_passes,0) closed_book_passes,coalesce(tm.spaced_passes,0) spaced_passes,
           coalesce(tm.consecutive_clean,0) consecutive_clean,tm.last_pass_at,
           (SELECT v.id FROM active_questions v WHERE v.parent=q.id AND v.course=q.course
            ORDER BY v.id DESC LIMIT 1) variant_qid
           {SOURCE} AND {todo} ORDER BY {priority(cram_24h_mode)},tm.last_pass_at,q.frequency DESC,q.id LIMIT ?""",
            (course, limit),
        ):
            last = row["last_pass_at"]
            retest = (
                _retest(datetime.fromisoformat(last), zone).isoformat()
                if last
                else None
            )
            recommendation = dict(row, retest_at=retest)
            if variants:
                recommendation["variant"] = _variant(
                    db, course, row["qid"], row["variant_qid"]
                )
            recommendations.append(recommendation)
    return dict(
        course=course,
        total=total,
        mastered=mastered,
        red_card=red,
        remaining=total - green,
        green=green,
        pass_rate=green / total if total else 0.0,
        cram_24h_mode=cram_24h_mode,
        recommendations=recommendations,
    )


def submit(db, course, args):
    qid = args.get("qid")
    if type(qid) is not int or not 0 < qid < 2**63:
        raise ValueError("Invalid qid")
    if "correct" not in args and not flag(args, "peeked_answer"):
        raise ValueError("Missing correct")
    record(db, course, qid, flag(args, "correct"), args, required=True)
    return progress(db, course, flag(args, "cram_24h_mode"))
