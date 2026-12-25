"""Synthetic final-review drills, including corrected attempts and time boundaries."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo
import pytest
from cram_coach import engine, exam_plan, learn, mastery, mock_exam, sprint, srs
from cram_coach.db import connect


@pytest.fixture
def db(tmp_path):
    with closing(connect(tmp_path)) as conn:
        conn.execute("INSERT INTO courses(name) VALUES('Atlas')")
        for i, tier in enumerate(("T2", "T1", "T0", "T0"), 1):
            conn.execute(
                "INSERT INTO files(id,course,path) VALUES(?,'Atlas',?)", (i, str(i))
            )
            conn.execute(
                "INSERT INTO file_tiers(file_id,course,tier,source) VALUES(?,'Atlas',?,'manual')",
                (i, tier),
            )
            conn.execute(
                "INSERT INTO pages VALUES(?,'Atlas',?,'Atlas',1,'Sum','Add',0,'Sum')",
                (i, i),
            )
            conn.execute(
                "INSERT INTO questions(id,course,page_id,stem,answer,frequency) VALUES(?,'Atlas',?,?,?,?)",
                (i, i, f"{i}+1", str(i + 1), 10 - i),
            )
            conn.execute(
                "INSERT INTO concepts(id,course,chapter,title) VALUES(?,'Atlas','Arithmetic',?)",
                (i, str(i)),
            )
            conn.execute("INSERT INTO concept_pages VALUES(?,?,1)", (i, i))
        conn.execute(
            "INSERT INTO questions(course,page_id,stem,answer,parent) VALUES('Atlas',4,'5+1','6',4)"
        )
        conn.commit()
        yield conn


def test_successive_relearning(db, monkeypatch):
    monkeypatch.setattr(mastery, "get_localzone_name", lambda: "UTC")
    now = datetime(2026, 1, 1, 12, tzinfo=UTC)

    def attempt(minutes, correct=True, **args):
        mastery.record(
            db, "Atlas", 4, correct, args, now=now + timedelta(minutes=minutes)
        )
        return mastery.progress(db, "Atlas")

    assert attempt(0, used_hint=True)["recommendations"][1]["closed_book_passes"] == 0
    assert attempt(5, closed_book=False)["mastered"] == 0
    assert attempt(10)["mastered"] == 0
    assert mastery.progress(db, "Atlas", True)["green"] == 1
    assert attempt(249)["mastered"] == 0
    assert attempt(489)["mastered"] == 1
    assert attempt(490, peeked_answer=True)["red_card"] == 1
    assert attempt(491)["red_card"] == 1
    assert attempt(492, used_hint=True)["red_card"] == 1
    assert attempt(493)["red_card"] == 1
    assert attempt(494)["red_card"] == 0
    assert attempt(719)["mastered"] == 0
    assert attempt(720)["mastered"] == 1
    assert attempt(721, False)["mastered"] == 0


def test_priority_and_scope(db):
    plan = mastery.progress(db, "Atlas")
    assert plan["total"] == 2
    preview = plan["recommendations"][0]["variant"]
    assert preview["stem"] == "4+1" and "answer" not in preview
    assert db.execute("SELECT count(*) FROM questions").fetchone()[0] == 5
    db.execute("INSERT INTO concept_pages VALUES(3,1,2)")
    assert [q["id"] for q in learn.questions(db, "Atlas", 3)] == [3]
    for qid in (1, 2, 5):
        with pytest.raises(LookupError):
            mastery.submit(db, "Atlas", dict(qid=qid, correct=True))
    with pytest.raises(LookupError):
        mastery.submit(db, "Sentinel", dict(qid=4, correct=True))
    mastery.submit(db, "Atlas", dict(qid=4, peeked_answer=True))
    assert engine.choose(db, "Atlas", True, False, True) == 4
    plan = sprint.dashboard(db, "Atlas")["t0_mastery"]
    assert plan["recommendations"][0]["variant_qid"] == 5
    rows, _ = exam_plan.draw(db, "Atlas", datetime.now(UTC).isoformat(), 4, None)
    assert [r["id"] for r in rows] == [4, 3, 2]
    for qid in (1, 2, 3, 4):
        card = srs.record(db, "Atlas", qid, qid, 5)
        assert card["desired_retention"] == [0.83, 0.88, 0.94, 0.94][qid - 1]
    db.execute("UPDATE srs_cards SET due_at='2000'")
    assert [
        c["question_id"] for c in srs.due_cards(db, "Atlas", datetime.now(UTC), 10)
    ] == [4, 3, 2]
    raw = srs.Card.from_json(card["fsrs_state_json"])
    exam = raw.last_review.date() + timedelta(days=2)
    zone = ZoneInfo("UTC")
    assert srs._due(raw, exam, zone, tier="T0") < srs._due(raw, exam, zone, tier="T1")


def test_practice_and_corrections(db):
    def run(action, **args):
        return engine.study(db, "Atlas", action, **args)

    for _ in range(3):
        assert run("next")["id"] == 3
    run("submit-intuition", intuition="Add numbers")
    run("grade", answer="4")
    assert mastery.progress(db, "Atlas", True)["green"] == 1
    run("confidence", uncertain=True)
    assert mastery.progress(db, "Atlas", True)["green"] == 0
    run("confidence", uncertain=False)
    assert db.execute("SELECT closed_book_passes FROM t0_mastery").fetchone()[0] == 1


def test_closed_mock(db):
    def run(action, **args):
        with db:
            return mock_exam.dispatch(db, "Atlas", action, args)

    paper = run("mock_create", count=1, mode="closed")
    row = db.execute("SELECT id,exam_id,question_id FROM mock_items").fetchone()
    run(
        "mock_save",
        exam_id=row["exam_id"],
        item_id=row["id"],
        student_answer=str(row["question_id"] + 1),
    )
    assert not sprint.dashboard(db, "Atlas")["t0_mastery"]["recommendations"]
    run("mock_submit", exam_id=paper["exam_id"])
    assert mastery.progress(db, "Atlas", True)["green"] == 1


def test_cram_projection_and_red_pool(db, tmp_path):
    from cram_coach import service

    def record(**args):
        return service.handle(
            tmp_path, "t0_attempt", "Atlas", qid=3, cram_24h_mode=True, **args
        )

    assert record(peeked_answer=True)["red_card"] == 1
    result = record(correct=True)
    assert (result["green"], result["red_card"], result["mastered"]) == (1, 1, 0)
    assert result["recommendations"][0]["qid"] == 4
    assert engine.choose(db, "Atlas", True, False, cram=True) == 4
    assert record(correct=True)["red_card"] == 0
    assert service.handle(tmp_path, "t0_mastery", "Atlas")["green"] == 0
    with pytest.raises(ValueError):
        record(correct="yes")
    with pytest.raises(ValueError):
        record(correct=True, used_hint=1)
    assert db.execute("SELECT count(*) FROM t0_events").fetchone()[0] == 3


def test_real_fsrs_intervals_and_explicit_review(db):
    cards = [srs.record(db, "Atlas", qid, qid, 5) for qid in (3, 2, 1)]
    raw = [srs.Card.from_json(c["fsrs_state_json"]) for c in cards]
    t0, t1, t2 = [c.due - c.last_review for c in raw]
    assert t0 < t1 < t2

    def review(**args):
        srs.dispatch(
            db, "Atlas", "review", dict(card_id=cards[0]["id"], mastery_level=4, **args)
        )
        return mastery.progress(db, "Atlas", True)

    assert review()["green"] == 0
    assert review(closed_book=True, used_hint=True)["green"] == 0
    assert review(closed_book=True)["green"] == 1
    assert review(peeked_answer=True)["red_card"] == 1


def test_hint_reply_applies_only_before_same_attempt(db, tmp_path):
    from cram_coach import service

    def run(action, **args):
        return service.handle(tmp_path, action, "Atlas", **args)

    for _ in range(3):
        run("next")
    run("submit-intuition", intuition="Add numbers")
    assert service.model(tmp_path, "explain", "Atlas", offline=True)["text"]
    run("grade", answer="4")
    run("confidence", uncertain=False)
    assert run("t0_mastery", cram_24h_mode=True)["green"] == 0
    assert [r[0] for r in db.execute("SELECT outcome FROM t0_events ORDER BY id")] == [
        "assisted",
        "assisted",
    ]
    mastery.used_hint(db, "Atlas", 3, None)
    assert db.execute("SELECT count(*) FROM t0_events").fetchone()[0] == 2
