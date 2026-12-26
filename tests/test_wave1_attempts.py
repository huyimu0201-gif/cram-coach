"""Assistance and examination dates must not depend on a page's tier or host zone."""

from contextlib import closing
from datetime import UTC, datetime
from functools import partial
from zoneinfo import ZoneInfo

import pytest

from cram_coach import db, mobile, service, snapshots


def enter(run):
    run("drill", question_id=1)
    run("next")
    run("next")
    assert run("submit-intuition", intuition="S=ab")["step"] == 4


@pytest.mark.parametrize("aid", ["hint", "peeked_answer", "used_hint", "open"])
def test_non_t0_assistance_survives_confidence_edits_and_restore(tmp_path, aid):
    service.handle(tmp_path, "demo")
    run = partial(service.handle, tmp_path, course="Orbit")
    if aid == "open":
        run("setup", mode="open")
    enter(run)
    if aid == "hint":
        service.model(tmp_path, "explain", "Orbit", offline=True)
    # Pending references must survive a tab restart and a local snapshot.
    saved = run("snapshot_create")["snapshot"]["snapshot_id"]
    run("snapshot_restore", snapshot_id=saved, confirm=True)
    params = {aid: True} if aid in ("peeked_answer", "used_hint") else {}
    first = run("grade", answer="12", **params)
    assert first["graded_score"] == 100 and first["srs"]["mastery_level"] == 1
    assert first["assisted"]
    archive = snapshots.backup(tmp_path, "Orbit")
    snapshots.restore(tmp_path, archive, "Orbit", replace=True)
    run("setup", mode="closed")
    for uncertain in (True, False):
        edited = run("confidence", uncertain=uncertain)
        assert edited["assisted"] and edited["srs"]["mastery_level"] == 1
    with closing(db.connect(tmp_path)) as conn:
        assert [
            tuple(r)
            for r in conn.execute("SELECT rating,mastery_level FROM review_logs")
        ] == [(1, 1)]
    # An independent retry must not inherit a previous attempt's hint.
    enter(run)
    retry = run("grade", answer="12")
    assert not retry["assisted"] and retry["srs"]["mastery_level"] == 4


def test_fresh_cards_and_review_queue_share_the_supplied_zone(tmp_path):
    service.handle(tmp_path, "demo")
    run = partial(service.handle, tmp_path, course="Orbit")
    now = datetime.now(UTC)
    east, west = "Pacific/Kiritimati", "Pacific/Pago_Pago"
    run("setup", exam=now.astimezone(ZoneInfo(west)).date().isoformat())
    for zone, after in ((west, False), (east, True)):
        made = run("flashcards", timezone=zone)["cards"]
        due = run("review_queue", timezone=zone)["cards"]
        assert made and due
        assert all(c["post_exam"] is after for c in made + due)
        assert {c["desired_retention"] for c in made} == {
            c["desired_retention"] for c in due
        }
    with pytest.raises(ValueError, match="timezone"):
        run("flashcards", timezone="Bad/Zone")


def test_mobile_cloze_hides_the_full_equation_and_retains_the_choice_options(tmp_path):
    service.handle(tmp_path, "demo")
    cards = service.handle(tmp_path, "flashcards", "Orbit")["cards"]
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("UPDATE file_tiers SET tier='T0' WHERE course='Orbit'")
        conn.execute(
            "UPDATE srs_cards SET front=?,back=? WHERE id=?",
            (
                "F=ma\n求力的公式\n$F=m\\cdot a$",
                "举一个例子。\n原页依据：F = m * a",
                cards[0]["id"],
            ),
        )
        conn.commit()
        snapshot = mobile.snapshot(conn, "Orbit")
    item = next(x for x in snapshot["clozes"] if x.get("card_id") == cards[0]["id"])
    assert item["target"] == "F = m * a"
    assert "求力的公式" in item["front"] and "F" not in item["front"]
    assert any(
        "A. 8" in x["front"] and "C. 16" in x["front"]
        for x in snapshot["clozes"]
        if "qid" in x
    )
