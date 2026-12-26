"""One course-local work queue for planning, practice and example selection.

Rebuild from the surviving evidence at the time of the request. A missed day
changes the available time and forgetting risk, never the underlying history.
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
import heapq
from math import ceil

from . import drill_filters, mastery

HELD_FOR_FINALS = 3


def exam_days(exam, timezone=None, now=None):
    zone = mastery.user_zone(timezone)
    today = (now or datetime.now(UTC)).astimezone(zone).date()
    return (date.fromisoformat(exam) - today).days if exam else None


@dataclass(frozen=True, slots=True)
class Work:
    question_id: int | None
    concept_id: int | None
    page_id: int
    card_id: int | None
    tier: str | None
    source: str
    frequency: int
    exam_weight: float
    points: float
    risk: float
    retention: float | None
    recency: float
    red_rate: float
    red: bool
    minutes: int
    score: float
    band: int
    seen: int
    ready_at: datetime | None

    def order(self):
        return (
            self.ready_at is not None,
            self.band,
            -self.score,
            self.seen,
            self.question_id or 0,
            self.concept_id or 0,
        )

    def public(self, available):
        """Never copy the source page, original key, card back or model output."""
        return dict(
            question_id=self.question_id,
            concept_id=self.concept_id,
            page_id=self.page_id,
            card_id=self.card_id,
            source=self.source,
            tier=self.tier,
            frequency=self.frequency,
            exam_weight=round(self.exam_weight, 5),
            points=self.points,
            forgetting_risk=round(self.risk, 5),
            fsrs_retention=round(self.retention, 5)
            if self.retention is not None
            else None,
            recency_factor=round(self.recency, 5),
            red_rate=round(self.red_rate, 5),
            red_card=self.red,
            priority=round(self.score, 5),
            protected=self.band == 0,
            minutes=min(available, self.minutes),
            estimated_minutes=self.minutes,
            first_step_only=self.minutes > available,
            ready_at=self.ready_at.isoformat() if self.ready_at else None,
        )


@dataclass(slots=True)
class History:
    card_id: int | None = None
    risk: float | None = None
    retention: float | None = None
    red: bool = False
    rate: float = 0.0
    duration: int = 0
    last_review_ms: int = 0


def _history(db, course, now, cid):
    """Aggregate once per course, including variants and concept-only checks."""
    from . import srs

    by_question, by_concept = {}, {}
    params = None
    where = ""
    values = [course]
    if cid is not None:
        where = """AND (s.concept_id=? OR q.page_id IN (
            SELECT page_id FROM concept_pages WHERE concept_id=?))"""
        values.extend([cid, cid])
    for row in db.execute(
        f"""SELECT s.id,coalesce(q.parent,q.id) qid,s.concept_id,
            s.stability,s.fsrs_state_json,s.due_at,s.reps,s.lapses,
            {drill_filters.RED} red,l.duration_ms,l.review_time_ms
        FROM scheduled_cards s
        LEFT JOIN active_questions q ON q.id=s.question_id AND q.course=s.course
        LEFT JOIN review_logs l ON l.id={drill_filters.latest_review("s")}
        WHERE s.course=? AND (s.question_id IS NULL OR q.id IS NOT NULL) {where}
        ORDER BY s.id""",
        values,
    ):
        if row["qid"] is not None:
            h = by_question.setdefault(row["qid"], History())
        elif row["concept_id"] is not None:
            h = by_concept.setdefault(row["concept_id"], History())
        else:
            continue
        retention = None
        if row["stability"]:
            if params is None:
                params = srs.parameters(db, course)
            retention = srs.retrievability(row, now, params)
        risk = 1.0 if retention is None else 1.0 - retention
        if row["due_at"] <= now.isoformat():
            # An intentionally accelerated exam review must not disappear
            # merely because the unconstrained long-term retention is high.
            risk = max(risk, 0.50)
        if row["red"]:
            risk = max(risk, 0.80)
        if h.risk is None or risk > h.risk:
            h.card_id = row["id"]
            h.risk = risk
            h.retention = retention
        h.red |= bool(row["red"])
        h.rate = max(h.rate, row["lapses"] / max(1, row["reps"]))
        h.duration = max(h.duration, row["duration_ms"] or 0)
        h.last_review_ms = max(h.last_review_ms, row["review_time_ms"] or 0)
    return by_question, by_concept


def _work(row, h, now, zone, cram, days, hold_t2):
    qid, cid = row["qid"], row["cid"]
    tier = row["tier"]
    original = qid is not None and not row["label"]
    paper = original and row["paper"]
    source = (
        "concept"
        if qid is None
        else "paper"
        if paper
        else "original"
        if original
        else "generated"
    )
    # Generated and hand-written questions can share the same source. Repeated
    # generation of an exercise cannot manufacture an exam frequency.
    frequency = max(1, row["frequency"] or 1) if original else 1
    points = row["points"] if row["points"] and row["points"] > 0 else 1.0
    stars = row["stars"] or 1
    provenance = (
        4.0
        if paper or (original and tier == "T0")
        else 1.0
        if original
        else 0.70
        if source == "concept"
        else 0.35
    )
    if tier == "T2":
        provenance *= 0.35
    # Urgency ramps up over the final week, not at a midnight cliff.
    if (paper or (original and tier == "T0")) and days is not None and 0 <= days < 7:
        provenance *= 1 + (7 - days) / 7
    # Legacy attempts have no timestamp. Prefer reviewed cards (including a
    # later offline sync) for the *current* flag, but retain historical misses.
    t0 = original and tier == "T0"
    red = bool(
        (t0 and row["red_card"])
        or h.red
        or (not h.last_review_ms and row["latest_miss"])
    )
    # The same miss can appear in T0 events, attempts and FSRS. Taking the
    # largest observed rate avoids triple-counting that single outcome.
    rate = min(
        1.0, max(h.rate, (t0 and row["red_rate"]) or 0.0, row["miss_rate"] or 0.0)
    )
    risk = h.risk
    if risk is None:
        level = row["mastery_level"]
        risk = 1 - level / 5 if level is not None else 1 - (row["mastery"] or 0) / 3
    risk = max(0.05, risk, 0.8 if red else 0.0)
    # Leave space for another item between failed attempts. This short
    # cooldown is confined to the ranking; it never moves the FSRS deadline.
    recency = 1.0
    if red and row["seen"] and h.last_review_ms:
        age = now.timestamp() - h.last_review_ms / 1000
        if 0 <= age < 180:
            recency = 0.2 + 0.8 * age / 180
    exam_weight = provenance * stars
    score = frequency * exam_weight * points * risk * (1 + 2 * rate + red) * recency
    # In the last-day pass, first cover untouched finals, then revisit misses.
    pending = t0 and (
        row["red_card"] or not (row["passes"] if cram else row["mastered"])
    )
    ready_at = None
    if pending and row["last_pass_at"]:
        deadline = mastery._deadline(row["last_pass_at"], zone)["retest_at"]
        if deadline and (next_try := datetime.fromisoformat(deadline)) > now:
            ready_at = next_try
    protected = (days is None or days >= 0) and (
        pending or (paper and (red or not row["seen"] or risk >= 0.5))
    )
    band = 0 if protected else 1 if original or qid is None else 2
    if cram and pending and row["passes"]:
        band = 1
    if hold_t2 and tier == "T2":
        band = HELD_FOR_FINALS
    if h.duration:
        minutes = min(45, max(1, ceil(h.duration / 60000)))
    else:
        minutes = (
            6 if qid is None else 2 if row["choice"] else min(30, max(3, ceil(points)))
        )
    return Work(
        question_id=qid,
        concept_id=cid,
        page_id=row["page_id"],
        card_id=h.card_id,
        tier=tier,
        source=source,
        frequency=frequency,
        exam_weight=exam_weight,
        points=points,
        risk=risk,
        red_rate=rate,
        red=red,
        minutes=minutes,
        retention=h.retention,
        recency=recency,
        score=score,
        band=band,
        seen=row["seen"] or 0,
        ready_at=ready_at,
    )


def ranked(
    db,
    course,
    *,
    cid=None,
    mistakes=False,
    stars=None,
    cram=False,
    now=None,
    timezone=None,
    include_topics=False,
):
    """Rank original questions once, even on pages linked to several concepts."""
    now = (now or datetime.now(UTC)).astimezone(UTC)
    zone = mastery.user_zone(timezone)
    settings = db.execute("SELECT exam FROM courses WHERE name=?", (course,)).fetchone()
    if not settings:
        raise LookupError("Unknown course")
    days = exam_days(settings["exam"], zone.key, now)
    by_q, by_c = _history(db, course, now, cid)
    where, params = drill_filters.questions(course, mistakes, stars)
    if cid is not None:
        where += " AND c.id=?"
        params.append(cid)
    # Suppress non-exam material in actual practice while finals are outstanding.
    # Planning still needs that material to report what has been postponed.
    hold_t2 = (days is None or days >= 0) and mastery.outstanding(db, course, cram)
    if not include_topics and hold_t2:
        where += " AND ft.tier IS NOT 'T2'"
    rows = db.execute(
        f"""WITH attempts_by_q AS (
            SELECT qid,max(id) seen,avg(score<100 OR uncertain) miss_rate
            FROM attempts WHERE course=? GROUP BY qid
        ), events AS (
            SELECT qid,avg(outcome='red') red_rate FROM t0_events
            WHERE course=? AND outcome IN ('red','clean','uncertain') GROUP BY qid
        )
        SELECT q.id qid,q.page_id,q.label,q.frequency,q.options!='' AS choice,
            pi.question_id IS NOT NULL AS paper,pi.points,ft.tier,
            c.id cid,c.stars,c.mastery,c.mastery_level,
            tm.red_card,tm.mastered,tm.closed_book_passes passes,tm.last_pass_at,
            h.seen,h.miss_rate,e.red_rate,(a.score<100 OR a.uncertain) latest_miss
        FROM active_questions q JOIN pages p ON p.id=q.page_id
        {mastery.JOIN}
        LEFT JOIN paper_items pi ON pi.question_id=q.id
        LEFT JOIN concept_pages cp ON cp.page_id=q.page_id
              AND (q.concept_id IS NULL OR q.concept_id=cp.concept_id)
        LEFT JOIN concepts c ON c.id=cp.concept_id AND c.course=q.course AND c.active
        LEFT JOIN attempts_by_q h ON h.qid=q.id
        LEFT JOIN attempts a ON a.id=h.seen
        LEFT JOIN events e ON e.qid=q.id
        WHERE q.course=? AND q.parent IS NULL {where}""",
        (course, course, course, *params),
    )
    candidates = {}
    linked = set()
    for row in rows:
        qid, owner = row["qid"], row["cid"]
        if owner is not None:
            linked.add(owner)
        h = by_q.get(qid) or by_c.get(owner) or History()
        task = _work(row, h, now, zone, cram, days, hold_t2)
        prior = candidates.get(qid)
        if (
            not prior
            or (prior.concept_id is None and owner is not None)
            or (owner is not None and task.order() < prior.order())
        ):
            candidates[qid] = task
    tasks = list(candidates.values())
    if include_topics:
        for row in db.execute(
            """SELECT c.id cid,c.stars,c.mastery,c.mastery_level,min(p.id) page_id,
               min(t.tier) tier FROM concepts c
               JOIN concept_pages cp ON cp.concept_id=c.id
               JOIN active_pages p ON p.id=cp.page_id AND p.course=c.course
               LEFT JOIN file_tiers t ON p.file_id=t.file_id AND t.course=c.course
               WHERE c.course=? AND c.active GROUP BY c.id""",
            (course,),
        ):
            if row["cid"] not in linked:
                topic = dict(
                    row,
                    qid=None,
                    points=None,
                    red_card=False,
                    latest_miss=False,
                    red_rate=0,
                    miss_rate=0,
                    seen=0,
                )
                tasks.append(
                    _work(
                        topic,
                        by_c.get(row["cid"]) or History(),
                        now,
                        zone,
                        cram,
                        days,
                        hold_t2,
                    )
                )
    tasks.sort(key=Work.order)
    return tasks


def target(rows, question_id):
    """A caller can choose only a visible, course-local exercise."""
    if type(question_id) is not int or not 0 < question_id < 2**63:
        raise ValueError("Invalid question_id")
    for task in rows:
        if task.question_id == question_id:
            return task
    raise LookupError("No matching question")


ENERGY = {"minimum": 15, "rescue": 3}


def _pack(tasks, budget):
    remaining = budget
    items = []
    for task in tasks:
        if not remaining:
            break
        if task.ready_at or task.band == HELD_FOR_FINALS:
            continue
        item = task.public(remaining)
        items.append(item)
        remaining -= item["minutes"]
    return dict(minutes=budget, planned_minutes=budget - remaining, queue=items)


def build(db, course, args, *, calendar=False, now=None):
    """Allocate a rolling budget. Do not mutate due dates or erase progress."""
    now = now or datetime.now(UTC)
    zone = mastery.user_zone(args.get("timezone"))
    today = now.astimezone(zone).date()
    settings = db.execute(
        "SELECT daily_hours,exam,status FROM courses WHERE name=?", (course,)
    ).fetchone()
    if not settings:
        raise LookupError("Unknown course")
    days = exam_days(settings["exam"], zone.key, now)
    energy = args.get("energy", "normal")
    if energy not in ("normal", "minimum", "rescue"):
        raise ValueError("Expected energy normal, minimum or rescue")
    minutes = args.get("minutes", max(1, round(settings["daily_hours"] * 60)))
    if type(minutes) is not int or not 1 <= minutes <= 1440:
        raise ValueError("Expected minutes 1..1440")
    offset = args.get("offset", 0)
    if type(offset) is not int or offset < 0:
        raise ValueError("Invalid offset")
    cram = mastery.flag(args, "cram_24h_mode")
    tasks = (
        ranked(db, course, now=now, timezone=zone.key, cram=cram, include_topics=True)
        if settings["status"] == "active"
        else []
    )
    budget = ENERGY.get(energy, minutes)
    if "minutes" in args:
        budget = min(budget, minutes)
    pack = _pack(tasks, budget)
    result = dict(
        course=course,
        date=today.isoformat(),
        days=days,
        timezone=zone.key,
        energy=energy,
        **pack,
        total=len(tasks),
    )
    if calendar:
        result["packs"] = {key: _pack(tasks, n) for key, n in ENERGY.items()}
    projection = _project(
        tasks, today, days, budget, zone, offset if calendar else None
    )
    return result | projection


def _segments(tasks, today, zone, budget):
    """Yield contiguous spans of study time, never minutes of wall-clock debt.

    Releases can preempt a low-priority item at a day boundary. The length of
    a span is independent of the requested calendar offset and course horizon.
    """
    pending = []
    for i, task in enumerate(tasks):
        day = 1 if task.band == HELD_FOR_FINALS else 0
        if task.ready_at:
            # Recompute after the exact deadline to pick this up later today.
            day = max(1, (task.ready_at.astimezone(zone).date() - today).days)
        pending.append((day * budget, i))
    pending.sort(reverse=True)
    ready = []
    position = 0
    while ready or pending:
        if not ready:
            position = max(position, pending[-1][0])
        while pending and pending[-1][0] <= position:
            _, i = pending.pop()
            task = tasks[i]
            heapq.heappush(ready, (task.band, -task.score, i, task.minutes))
        band, score, i, length = heapq.heappop(ready)
        stop = position + length
        if pending and stop > pending[-1][0]:
            boundary = pending[-1][0]
            heapq.heappush(ready, (band, score, i, stop - boundary))
            stop = boundary
        yield i, position, stop, length
        position = stop


def _project(tasks, today, days, budget, zone, offset):
    """Assign deferred minutes to specific dates without changing FSRS records."""
    horizon = max(1, days) if days is not None and days >= 0 else 0
    start = offset if offset is not None else 0
    end = min(horizon, start + 366) if offset is not None else 0
    plan = [
        dict(
            date=(today + timedelta(days=i)).isoformat(),
            learn=0,
            reinforce=0,
            sprint=0,
            reserve=budget,
            items=[],
        )
        for i in range(start, end)
    ]
    deferred = set()
    postponed = []
    overload = protected = beyond = 0
    for i, left, right, length in _segments(tasks, today, zone, budget):
        task = tasks[i]
        if horizon:
            beyond += max(0, right - max(left, horizon * budget))
        if right > budget and i not in deferred:
            deferred.add(i)
            protected += task.band == 0
            remaining = length - max(0, budget - left)
            held = task.band == HELD_FOR_FINALS
            if not task.ready_at and not held:
                overload += remaining
            if len(postponed) < 100:
                scheduled = max(1, left // budget)
                postponed.append(
                    task.public(remaining)
                    | dict(
                        reason="spacing"
                        if task.ready_at
                        else "exam_first"
                        if held
                        else "capacity",
                        scheduled_for=(today + timedelta(days=scheduled)).isoformat(),
                        remaining_minutes=remaining,
                        continuation=remaining < task.minutes,
                        outside_exam_window=bool(horizon and scheduled >= horizon),
                    )
                )
        # Materialize only the requested rows even for multi-year schedules.
        for day in range(
            max(start, left // budget), min(end, (right - 1) // budget + 1)
        ):
            row = plan[day - start]
            begin = max(day * budget, left)
            spent = min((day + 1) * budget, right) - begin
            phase = (
                "sprint"
                if task.band == 0 or days - day <= 1
                else "reinforce"
                if task.seen or task.card_id or task.red
                else "learn"
            )
            row[phase] += spent
            row["reserve"] -= spent
            remainder = length - (begin - left) - spent
            row["items"].append(
                task.public(spent)
                | dict(
                    phase=phase,
                    continuation=length < task.minutes or begin > left,
                    first_step_only=remainder > 0,
                    remaining_minutes=remainder,
                )
            )
    result = dict(
        postponed=postponed,
        postponed_count=len(deferred),
        postponed_more=len(deferred) > len(postponed),
        protected_pending=protected,
        overloaded=bool(overload),
        overload_minutes=overload,
        outside_exam_window_minutes=beyond,
    )
    if offset is not None:
        result.update(plan=plan, plan_more=end < horizon)
    return result
