"""Bounded, offline calibration of a course's FSRS 6 weights.

Fit only four groups of coefficients, leaving the shape of the initial
stabilities and the remaining parameters at their published defaults. Replay
the actual FSRS transition code and validate against later recall outcomes.
"""

from datetime import UTC, datetime
import json
from math import log, log1p

from fsrs import Card, Rating, Scheduler

from . import sprint, srs

MIN_SAMPLES = 20
MAX_LOGS = 2048


def _history(db, course):
    # Keep recent logs, but replay in each card's real order. An offline batch
    # can arrive long after an online review of the same card.
    rows = db.execute(
        """SELECT l.id,l.card_id,l.rating,l.mastery_level,l.review_time_ms
           FROM available_cards c JOIN review_logs l ON c.id=l.card_id
           WHERE c.course=? ORDER BY l.review_time_ms DESC,l.id DESC LIMIT ?""",
        (course, MAX_LOGS + 1),
    )
    return [tuple(row) for row in rows]


def _samples(rows):
    last = {}
    events, samples = [], []
    for key, card_id, rating, level, timestamp in reversed(rows[:MAX_LOGS]):
        at = srs.review_instant(timestamp)
        if at is None or rating not in (1, 2, 3, 4) or level not in range(6):
            continue
        # FSRS treats same-day responses as short-term learning. They shape
        # the next state but must not masquerade as long-term recall tests.
        measured = card_id in last and (at - last[card_id]).days >= 1
        success = level >= 3
        if measured:
            samples.append((key, success))
        events.append((key, card_id, Rating(rating), at, success if measured else None))
        last[card_id] = at
    return events, samples


def _loss(weights, events, held_out):
    scheduler = Scheduler(parameters=weights, enable_fuzzing=False)
    cards = {}
    train = validation = 0.0
    count = 0
    for key, cid, rating, at, success in events:
        card = cards.get(cid)
        if card is None:
            card = Card(card_id=cid, due=at)
        if success is not None:
            p = scheduler.get_card_retrievability(card, at)
            p = min(1 - 1e-9, max(1e-9, p))
            loss = -log(p) if success else -log1p(-p)
            if key in held_out:
                validation += loss
            else:
                train += loss
                count += 1
        cards[cid], _ = scheduler.review_card(card, rating, at)
    return train / count, validation / len(held_out)


def _fit(events, samples, baseline):
    # Keep a chronological hold-out. Never choose a candidate using its score
    # on the held-out reviews.
    held_out = {key for key, _ in samples[-len(samples) // 5 :]}
    defaults = srs.SCHEDULER.parameters
    weights = list(defaults)
    baseline_train, baseline_valid = _loss(baseline, events, held_out)
    best = _loss(weights, events, held_out)[0]
    penalty = 0.0
    for group in ((0, 1, 2, 3), (8,), (11,), (20,)):
        chosen = weights
        next_penalty = penalty
        for scale in (0.65, 0.85, 1.2, 1.5):
            candidate = weights.copy()
            for i in group:
                candidate[i] = defaults[i] * scale
            train, _ = _loss(candidate, events, held_out)
            # The default model acts as a weak prior, especially in small
            # courses. Initial ordering is preserved by a shared scale.
            regularization = penalty + 0.5 * log(scale) ** 2 / len(samples)
            if train + regularization < best:
                best = train + regularization
                chosen, next_penalty = candidate, regularization
        weights, penalty = chosen, next_penalty
    train, valid = _loss(weights, events, held_out)
    improved = train < baseline_train and valid < baseline_valid
    return dict(
        applied=improved,
        baseline_loss=baseline_valid,
        optimized_loss=valid if improved else baseline_valid,
        validation_count=len(held_out),
        parameters=weights if improved else list(baseline),
    )


def optimize(db, course):
    """Persist a validated fit for subsequent reviews, preserving all logs."""
    sprint.guard(db, course, "srs_optimize", {})
    baseline = srs.parameters(db, course)
    rows = _history(db, course)
    events, samples = _samples(rows)
    info = dict(
        course=course,
        sample_count=len(samples),
        minimum_samples=MIN_SAMPLES,
        truncated_history=len(rows) > MAX_LOGS,
    )
    successes = sum(success for _, success in samples)
    if len(samples) < MIN_SAMPLES or min(successes, len(samples) - successes) < 2:
        return dict(
            info,
            status="insufficient_history",
            applied=False,
            parameters=list(baseline),
            validation_count=0,
            baseline_loss=None,
            optimized_loss=None,
        )
    info.update(_fit(events, samples, baseline))
    if not info["applied"]:
        return dict(info, status="no_improvement")

    # The expensive calibration above runs without a writer lock. Check for
    # changes to this course before committing the result to the live model.
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    sprint.guard(db, course, "srs_optimize", {})
    if rows != _history(db, course) or baseline != srs.parameters(db, course):
        raise ValueError("Review history changed during optimization. Retry.")
    trained = int(datetime.now(UTC).timestamp() * 1000)
    db.execute(
        """INSERT INTO srs_parameters(
             course,parameters_json,sample_count,trained_time_ms,baseline_loss,optimized_loss)
           VALUES(?,?,?,?,?,?)
           ON CONFLICT(course) DO UPDATE SET parameters_json=excluded.parameters_json,
             sample_count=excluded.sample_count, trained_time_ms=excluded.trained_time_ms,
             baseline_loss=excluded.baseline_loss,optimized_loss=excluded.optimized_loss""",
        (
            course,
            json.dumps(info["parameters"]),
            len(samples),
            trained,
            info["baseline_loss"],
            info["optimized_loss"],
        ),
    )
    return dict(info, status="optimized", trained_time_ms=trained)
