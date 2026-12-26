"""Public server transitions, including resume, stale clients and guided attempts."""

from contextlib import closing
from datetime import UTC, date, datetime, timedelta

import pytest

from cram_coach import priority, providers, service
from cram_coach.db import connect


@pytest.fixture
def tutor(tmp_path):
    service.handle(tmp_path, "demo")
    with closing(connect(tmp_path)) as db, db:
        db.execute("UPDATE file_tiers SET tier='T0' WHERE course='Orbit'")

    def call(action, **kwargs):
        return service.handle(tmp_path, action, "Orbit", **kwargs)

    return call


def assert_private(result, phase):
    assert result["phase"] == phase
    assert result["session"]["current_step"] == 1
    assert "variant" not in result and "grading" not in result and not result["blocks"]
    assert "将矩形光帆" not in str(result) and "原题核验" not in str(result)
    assert "运算 →" not in str(result) and "已知量一 →" not in str(result)
    assert all(t["kind"] != "reveal" for t in result["turns"])
    assert all(
        img["kind"] == "question" for t in result["turns"] for img in t["inline_media"]
    )


def test_wrong_rule_and_setup_only_prompt_current_step(tutor, tmp_path, monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("No model is needed until a learner has tried the actual result")

    monkeypatch.setattr(providers, "run", unexpected)
    start = tutor("lesson_start", id=1)
    sid = start["session"]["id"]
    assert start["tutor_mode"] == "gated" and not start["speedrun_available"]
    assert_private(start, "intuition")
    with pytest.raises(ValueError):
        tutor("tutor_reveal", session_id=sid)
    with pytest.raises(ValueError):
        tutor("tutor_next", session_id=sid, tutor_mode="speedrun")
    with pytest.raises(ValueError):
        tutor("tutor_reply", session_id=sid, tutor_mode="speedrun", message="12")
    for text, phase in [
        ("S=a+b", "intuition"),
        ("S=ab", "setup"),
        ("3 + 4", "setup"),
        ("3 × 4", "solve"),
        ("11", "solve"),
    ]:
        step = service.model(
            tmp_path, "tutor_reply", "Orbit", session_id=sid, message=text
        )
        assert_private(step, phase)
        latest = tutor("tutor_state", session_id=sid, visual="steps")
        assert_private(latest, phase)
        assert latest["turns"] == step["turns"]
    assert step["can_reveal_step"]
    follow = tutor("tutor_followup", message="直接给出结果", session_id=sid)
    assert_private(follow, "solve")
    assert tutor("t0_mastery")["red_card"] == 1
    monkeypatch.undo()
    # Using help to retry the original must never erase the first miss.
    result = tutor("tutor_reply", session_id=sid, message="12")
    assert result["phase"] == "variant" and "原题核验" in str(result)
    assert "answer" not in result["variant"]
    with closing(connect(tmp_path)) as db:
        assert (
            db.execute("SELECT count(*) FROM attempts WHERE qid=1").fetchone()[0] == 1
        )
        assert db.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 1
    assert tutor("t0_mastery")["red_card"] == 1


def test_tutor_solve_and_transfer_have_distinct_measurements(tutor, tmp_path):
    first = tutor("lesson_start", id=1, timezone="America/New_York")
    sid = first["session"]["id"]
    for text in ("S = a × b", "a=3,b=4"):
        state = tutor("tutor_reply", session_id=sid, message=text)
    final_id = state["turns"][-1]["id"]
    result = tutor(
        "tutor_reply",
        session_id=sid,
        message="12",
        duration_ms=45000,
        confidence=0.75,
        last_turn_id=final_id,
    )
    assert result["phase"] == "variant"
    with pytest.raises(ValueError):
        tutor("tutor_reply", session_id=sid, message="12", last_turn_id=final_id)
    grade = tutor(
        "tutor_reply", session_id=sid, message="15", duration_ms=15000, confidence=0.9
    )
    assert not grade["passed"]
    with closing(connect(tmp_path)) as db:
        logs = db.execute(
            """SELECT duration_ms,confidence,calibration_gap,timezone
            FROM review_logs ORDER BY id"""
        ).fetchall()
        assert [tuple(row) for row in logs] == [
            (45000, 0.75, -0.25, "America/New_York"),
            (15000, 0.9, 0.9, "America/New_York"),
        ]
        assert (
            db.execute(
                "SELECT closed_book_passes FROM t0_mastery WHERE qid=1"
            ).fetchone()[0]
            == 1
        )


def test_implicit_product_passes_formula_gates_and_hint_stays_assisted(tutor, tmp_path):
    sid = tutor("lesson_start", id=1)["session"]["id"]
    assert tutor("tutor_reply", session_id=sid, message="S=ab")["phase"] == "setup"
    assert tutor("tutor_reply", session_id=sid, message="3*4")["phase"] == "solve"
    tutor("tutor_hint", session_id=sid)
    tutor("tutor_reply", session_id=sid, message="12", confidence=1.0)
    with closing(connect(tmp_path)) as db:
        level, rating = db.execute(
            "SELECT mastery_level,rating FROM review_logs"
        ).fetchone()
        assert level <= 1 and rating == 1
    assert tutor("t0_mastery")["mastered"] == 0
    with pytest.raises(ValueError, match="explanation check"):
        tutor("drill", question_id=1)
    assert tutor("tutor_reply", session_id=sid, message="16")["passed"]
    assert tutor("drill", question_id=1)["id"] == 1
    for _ in range(2):
        state = tutor("next")
        assert "运算 →" not in str(state)
    answer = tutor("submit-intuition", intuition="S=ab")
    assert answer["step"] == 4 and "S = a × b" not in str(answer)


def test_hints_and_page_reference_prevent_independent_credit(tutor):
    start = tutor("lesson_start", id=1)
    sid = start["session"]["id"]
    for tier in (1, 2):
        hint = tutor("tutor_hint", session_id=sid)
        assert hint["session"]["hint_tier"] == tier
        assert_private(hint, "intuition")
    first = tutor("tutor_reveal", session_id=sid)
    assert_private(first, "setup")
    assert first["session"]["hint_tier"] == 0
    with pytest.raises(ValueError):
        tutor("tutor_reveal", session_id=sid)
    opened = tutor("tutor_hint", session_id=sid, peeked_answer=True)
    assert_private(opened, "setup")
    tutor("tutor_reply", session_id=sid, message="3*4")
    tutor("tutor_reply", session_id=sid, message="12")
    progress = tutor("t0_mastery", cram_24h_mode=True)
    assert progress["red_card"] == 1 and progress["green"] == 0


@pytest.mark.parametrize("offset", [-2, -1, 0, 1, 2, None])
def test_speedrun_window_and_exam_guard(tutor, offset):
    target = (
        (date.today() + timedelta(days=offset)).isoformat()
        if offset is not None
        else ""
    )
    tutor("setup", exam=target)
    start = tutor("lesson_start", id=1)
    sid = start["session"]["id"]
    assert_private(start, "intuition")
    assert start["speedrun_available"] is (offset in (0, 1))
    if offset not in (0, 1):
        with pytest.raises(ValueError):
            tutor("tutor_next", session_id=sid, tutor_mode="speedrun")
        with pytest.raises(ValueError):
            tutor("lesson_start", id=1, tutor_mode="speedrun")
        return
    state = tutor("tutor_next", session_id=sid, tutor_mode="speedrun")
    assert state["tutor_mode"] == "speedrun" and not state["speedrun_available"]
    assert state["phase"] == "variant" and "原题核验" in str(state)
    assert "answer" not in state["variant"]
    assert tutor("t0_mastery")["red_card"] == 1
    with pytest.raises(ValueError):
        tutor("tutor_next", session_id=sid, tutor_mode="speedrun")
    direct = tutor("lesson_start", id=1, tutor_mode="speedrun")
    assert direct["phase"] == "variant"
    tutor("mock_create", mode="closed", count=1)
    with pytest.raises(ValueError):
        tutor("lesson_start", id=1, tutor_mode="speedrun")


def test_speedrun_rechecks_exam_after_session_start(tutor):
    tutor("setup", exam=date.today().isoformat())
    sid = tutor("lesson_start", id=1)["session"]["id"]
    tutor("setup", exam="")
    with pytest.raises(ValueError):
        tutor("tutor_next", session_id=sid, tutor_mode="speedrun")
    assert_private(tutor("tutor_state", session_id=sid), "intuition")


def test_explicit_speedrun_is_local_and_reuses_the_checked_answer(tutor, monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("Opening a source answer should not cost a provider request")

    monkeypatch.setattr(providers, "run", unexpected)
    tutor("setup", exam=date.today().isoformat())
    direct = tutor("tutor_start", id=1, tutor_mode="speedrun")
    assert direct["provider"] == "offline" and direct["phase"] == "variant"
    assert "原题核验 · 12" in str(direct)
    started = tutor("tutor_start", id=1, tutor_mode="gated")
    assert_private(started, "intuition")
    fast = tutor(
        "tutor_next", session_id=started["session"]["id"], tutor_mode="speedrun"
    )
    assert fast["phase"] == "variant"


def test_word_problem_requires_a_noncontradictory_rule_and_substitution(
    tutor, tmp_path
):
    with closing(connect(tmp_path)) as db, db:
        db.execute("UPDATE questions SET stem='长 3 米，宽 4 米，求面积。' WHERE id=1")
    sid = tutor("lesson_start", id=1)["session"]["id"]
    for message, phase in [
        ("不要用乘法", "intuition"),
        ("S=ab", "setup"),
        ("S=ab", "setup"),
        ("3 + 4", "setup"),
        ("4 × 3", "solve"),
    ]:
        assert_private(tutor("tutor_reply", session_id=sid, message=message), phase)


def test_practice_speedrun_validates_target_and_cannot_be_rescored(tutor):
    tutor("setup", exam=date.today().isoformat())
    first = tutor("next")
    assert first["speedrun_available"] and not first["answer"]
    for qid in [True, first["id"] + 1]:
        with pytest.raises(ValueError):
            tutor("practice_reveal", id=qid)
    viewed = tutor(
        "practice_reveal",
        id=first["id"],
        answer="12",
        mastery_level=5,
        duration_ms=4200,
    )
    assert viewed["step"] == 5 and viewed["graded_score"] == 0 and viewed["uncertain"]
    assert viewed["srs"]["duration_ms"] == 4200
    assert viewed["answer"] == "12" and viewed["tutor_mode"] == "speedrun"
    assert tutor("status")["tutor_mode"] == "speedrun"
    with pytest.raises(ValueError):
        tutor("confidence", uncertain=False)
    assert tutor("t0_mastery")["red_card"] == 1


def test_timezone_controls_dashboard_lesson_and_practice(monkeypatch, tutor):
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2030, 4, 12, 11, tzinfo=UTC).astimezone(tz)

    from cram_coach import sprint

    monkeypatch.setattr(priority, "datetime", Clock)
    monkeypatch.setattr(sprint, "datetime", Clock)
    tutor("setup", exam="2030-04-12")
    for zone, expected in [("UTC", True), ("Pacific/Kiritimati", False)]:
        assert tutor("dashboard", timezone=zone)["days"] == (0 if expected else -1)
        assert (
            tutor("lesson_start", id=1, timezone=zone)["speedrun_available"] is expected
        )
    started = tutor("next", timezone="Pacific/Kiritimati")
    assert not started["sprint"] and not started["speedrun_available"]
    with pytest.raises(ValueError):
        tutor("practice_reveal", id=started["id"], timezone="Pacific/Kiritimati")
    assert tutor("status", timezone="UTC")["speedrun_available"]
