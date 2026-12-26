"""Read-only dashboards. Never materialize a card back or solution in a dashboard."""

from datetime import datetime, UTC
from math import ceil, floor, log1p

from . import mastery, mock_exam, priority, srs
from .graph import weak_chains
from .drill_filters import RED, latest_review


class ExamLocked(ValueError):
    def __init__(self, lock):
        super().__init__("Closed exam in progress")
        self.lock = lock


# Reads (including tutor_state and mock_get), exports and library administration
# remain available while a course is on the shelf. Freeze learning progress.
_ACTIVE_STUDY = frozenset(
    "drill practice next submit-intuition grade confidence variant tag practice_reveal "
    "priority_queue review flashcards t0_attempt evergreen srs_optimize assess mastery "
    "lesson_start tutor_start tutor_next tutor_hint tutor_reveal tutor_reply tutor_followup "
    "mock_create mock_save mock_submit mock_adjudicate teach rethink followup generate "
    "lens_run explain diagnose vision_solve vision_save little_ask quick_capture".split()
)


def guard(db, course, action, args):
    if (
        action in _ACTIVE_STUDY
        and db.execute(
            "SELECT 1 FROM courses WHERE name=? AND status='archived'", (course,)
        ).fetchone()
    ):
        raise ValueError("Archived course")
    lock = mock_exam.closed_lock(db, course)
    if lock and action not in {"exam_lock", "dashboard", "overview", "courses"}:
        if (
            action not in {"mock_get", "mock_save", "mock_submit"}
            or args.get("exam_id") != lock["exam_id"]
        ):
            raise ExamLocked(lock)
    return lock


def _stats(db, row, now, cram=False, timezone=None):
    name = row["name"]
    days = priority.exam_days(row["exam"], timezone, now)
    locked = bool(mock_exam.closed_lock(db, name))
    progress = mastery.progress(
        db,
        name,
        cram,
        0 if locked or row["status"] == "archived" else 10,
        variants=False,
        timezone=timezone,
    )
    hold_t2 = progress["remaining"] and (days is None or days >= 0)
    due, red = db.execute(
        f"""
        SELECT count(*), count(*) FILTER(WHERE {RED} OR (tm.red_card AND {srs._TIER}='T0'))
        FROM scheduled_cards c LEFT JOIN review_logs l ON l.id={latest_review("c")}
        LEFT JOIN t0_mastery tm ON tm.qid=c.question_id AND tm.course=c.course
        WHERE c.course=? AND c.due_at<=? AND (NOT ? OR {srs._TIER} IS NOT 'T2')""",
        (name, now.isoformat(), hold_t2),
    ).fetchone()
    return dict(
        t0_mastery=progress,
        course=name,
        status=row["status"],
        term=row["term"],
        exam=row["exam"],
        days=days,
        due_count=due,
        red_count=red,
        locked=locked,
    )


def overview(db, args):
    now = datetime.now(UTC)
    zone = mastery.user_zone(args.get("timezone"))
    rows = db.execute(
        "SELECT name,exam,daily_hours,status,term FROM courses WHERE status='active' ORDER BY name"
    ).fetchall()
    minutes = args.get(
        "minutes", max(1, round(60 * max((r["daily_hours"] for r in rows), default=2)))
    )
    if type(minutes) is not int or not 1 <= minutes <= 1440:
        raise ValueError("Invalid minutes")
    items = [
        _stats(db, r, now, mastery.flag(args, "cram_24h_mode"), zone.key) for r in rows
    ]
    for item in items:
        roots = [] if item["locked"] else weak_chains(db, item["course"])
        item["recommended"] = roots[0] if roots else None

    def urgency(item):
        days = item["days"]
        horizon = 30 if days is None else 60 if days < 0 else days
        t0 = item["t0_mastery"]
        pending = 0 if item["locked"] else t0["remaining"] + t0["red_card"]
        return (
            1 + log1p(pending) + log1p(item["red_count"]) + log1p(item["due_count"]) / 4
        ) / (1 + horizon)

    items.sort(
        key=lambda x: (not x["t0_mastery"]["recommendations"], -urgency(x), x["course"])
    )
    total = sum(map(urgency, items))
    for key, budget in (("suggested_minutes", minutes), ("share_percent", 100)):
        shares = [budget * urgency(item) / total for item in items]
        for item, value in zip(items, shares):
            item[key] = floor(value)
        order = sorted(range(len(items)), key=lambda i: items[i][key] - shares[i])
        for i in order[: budget - sum(x[key] for x in items)]:
            items[i][key] += 1
    return dict(
        courses=items, minutes=minutes, date=now.astimezone(zone).date().isoformat()
    )


def dashboard(db, course, cram_24h_mode=False, *, timezone=None):
    row = db.execute("SELECT * FROM courses WHERE name=?", (course,)).fetchone()
    now = datetime.now(UTC)
    stats = _stats(db, row, now, cram_24h_mode, timezone)
    active = db.execute(
        """SELECT * FROM mock_exams WHERE course=? AND status='active'
        ORDER BY mode='closed' DESC,id DESC LIMIT 1""",
        (course,),
    ).fetchone()
    exam = None
    if active:
        deadline = mock_exam._deadline(active)
        exam = dict(
            exam_id=active["id"],
            mode=active["mode"],
            deadline=deadline.isoformat(),
            remaining_seconds=max(0, ceil((deadline - now).total_seconds())),
        )
    cards, weak, resume = [], [], None
    chains = []
    if not stats["locked"] and row["status"] == "active":
        chains = weak_chains(db, course)[:5]
        cards = [
            {
                k: c[k]
                for k in (
                    "id",
                    "concept_id",
                    "card_type",
                    "due_at",
                    "tier",
                    "question_id",
                )
            }
            for c in srs.due_cards(
                db,
                course,
                now,
                50,
                cram=cram_24h_mode,
                timezone=timezone,
                post_exam=stats["days"] is not None and stats["days"] < 0,
                order={} if stats["due_count"] < 2 else None,
            )
        ]
        weak = srs._radar(db, course)["weak_points"][:5]
        last = db.execute(
            "SELECT kind,target_id,updated_at FROM study_resume WHERE course=?",
            (course,),
        ).fetchone()
        if last:
            resume = dict(last)
        elif row["current"]:
            resume = dict(kind="practice", target_id=row["current"], updated_at=None)
        else:
            session = db.execute(
                """SELECT 'tutor' kind,id target_id,updated_at FROM tutor_sessions
                WHERE course=? ORDER BY updated_at DESC,id DESC LIMIT 1""",
                (course,),
            ).fetchone()
            if session:
                resume = dict(session)
        if resume and resume["kind"] == "practice":
            resume["step"] = row["step"]
    return dict(
        **stats,
        active_exam=exam,
        due_cards=cards,
        weak_points=weak,
        resume=resume,
        weak_chains=chains,
        recommended=chains[0] if chains else None,
    )
