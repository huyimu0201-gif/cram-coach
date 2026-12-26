"""Question-backed clozes use an explicit key, never the end of an explanation."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from functools import partial

from cram_coach import db, mobile, service


def test_question_cloze_has_no_solution_leak_or_second_t0_rating(tmp_path):
    service.handle(tmp_path, "demo")
    run = partial(service.handle, tmp_path, course="Orbit")
    run("drill", question_id=2)
    run("next")
    run("next")
    run("submit-intuition", intuition="先求周长")
    card_id = run("grade", answer="B")["srs"]["card_id"]
    last_pass = (datetime.now(UTC) - timedelta(hours=5)).isoformat()
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute(
            "UPDATE srs_cards SET back=?,due_at=? WHERE id=?",
            ("C\n正确答案是 C，因为结果等于 16。", last_pass, card_id),
        )
        conn.commit()
        snap = mobile.snapshot(conn, "Orbit")
        item = next(x for x in snap["clozes"] if x.get("card_id") == card_id)
        assert item["target"] == "C"
        assert "正确答案" not in item["front"]
        assert "A. 8" in item["front"] and "C. 16" in item["front"]
        assert "正确答案" in item["back"]
        conn.commit()
        conn.execute("UPDATE file_tiers SET tier='T0' WHERE course='Orbit'")
        conn.execute(
            """INSERT OR REPLACE INTO t0_mastery
            (course,qid,last_pass_at,closed_book_passes) VALUES ('Orbit',2,?,1)""",
            (last_pass,),
        )
        conn.commit()
        snap = mobile.snapshot(conn, "Orbit")
        [item] = [c for c in snap["clozes"] if c.get("qid") == 2]
        assert item["target"] == "C" and item["masked_stem"]
        assert "A. 8" not in item["masked_stem"]
        assert not any(c.get("card_id") == card_id for c in snap["clozes"])
    card = next(c for c in run("review_queue")["cards"] if c["id"] == card_id)
    assert card["recall_target"] == "C"
    assert card["choice_retest"]["qid"] == 2
    assert card["choice_retest"]["closed_book_passes"] == 1
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("UPDATE file_tiers SET tier='T1' WHERE course='Orbit'")
        conn.execute("UPDATE questions SET answer='' WHERE id=2")
        conn.execute(
            "UPDATE srs_cards SET back='请对照原页人工核对。' WHERE id=?", (card_id,)
        )
        conn.commit()
        snap = mobile.snapshot(conn, "Orbit")
        item = next(c for c in snap["clozes"] if c.get("card_id") == card_id)
        assert not item.get("target") and "人工" not in item["front"]
    card = next(c for c in run("review_queue")["cards"] if c["id"] == card_id)
    assert card["recall_target"] is None and "choice_retest" not in card
