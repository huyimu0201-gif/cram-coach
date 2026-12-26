"""The Today page counts study days from actual local review events."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from functools import partial

from cram_coach import srs
from cram_coach.db import connect
from cram_coach.service import handle


def test_review_streak_is_course_and_timezone_scoped(tmp_path):
    handle(tmp_path, "demo")
    run = partial(handle, tmp_path, course="Orbit")
    assert run("exam_readiness")["review_streak"] == 0
    for _ in range(3):
        run("next")
    run("submit-intuition", intuition="Count rows")
    card = run("grade", answer="11")["srs"]["card_id"]
    for _ in range(3):
        run("review", card_id=card, mastery_level=4)
    start = datetime(2026, 2, 5, 15, 30, tzinfo=UTC)
    with closing(connect(tmp_path)) as db:
        rows = db.execute("SELECT id FROM review_logs ORDER BY id").fetchall()
        for (row_id,), hour in zip(rows, (-76, 0, 1, 3), strict=True):
            time = start + timedelta(hours=hour)
            db.execute(
                "UPDATE review_logs SET review_time_ms=? WHERE id=?",
                (int(time.timestamp() * 1000), row_id),
            )

        def streak(hours, zone="Asia/Shanghai"):
            return srs.exam_readiness(
                db, "Orbit", timezone=zone, now=start + timedelta(hours=hours)
            )["review_streak"]

        assert streak(0) == 1
        assert streak(4) == 2
        assert streak(4, "UTC") == 1
        assert streak(28) == 2
        assert streak(52) == 0
        assert srs.exam_readiness(db, "Atlas")["review_streak"] == 0



def test_priority_review_addresses_the_chosen_concept_card(tmp_path):
    import pytest

    handle(tmp_path, "demo")
    run = partial(handle, tmp_path, course="Orbit")
    cards = run("flashcards")["cards"]
    chosen = cards[-1]["id"]
    run("review", card_id=chosen, mastery_level=5)
    assert chosen not in {c["id"] for c in run("review_queue")["cards"]}
    selection = run("review_queue", focus_card_id=chosen)
    assert [c["id"] for c in selection["cards"]] == [chosen]
    with pytest.raises(LookupError):
        handle(tmp_path, "review_queue", "Atlas", focus_card_id=chosen)
    with pytest.raises(ValueError):
        run("review_queue", focus_card_id=True)
    run("course_status", status="archived")
    with pytest.raises(LookupError):
        run("review_queue", focus_card_id=chosen)
