"""Synthetic course-local exercises for the rolling work queue."""

from contextlib import closing
from datetime import UTC, date, datetime, timedelta

import pytest

from cram_coach import engine, exam_plan, learn, mastery, priority, service, srs
from cram_coach.db import connect
from cram_coach.graph import weak_chains


NOW = datetime(2030, 4, 12, 10, tzinfo=UTC)


@pytest.fixture
def course(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute(
            """INSERT INTO courses(name,exam,daily_hours)
               VALUES('Lab','2030-04-15',0.25),('Elsewhere',NULL,1)"""
        )
        for i, (tier, frequency) in enumerate(
            [("T2", 30), ("T1", 3), ("T0", 1), ("T0", 2), ("T1", 1000)], 1
        ):
            db.execute(
                "INSERT INTO files(id,course,path) VALUES(?,'Lab',?)", (i, f"{i}.md")
            )
            db.execute(
                "INSERT INTO file_tiers(file_id,course,tier,source) VALUES(?,'Lab',?,'manual')",
                (i, tier),
            )
            db.execute(
                """INSERT INTO pages(id,course,file_id,filename,num,title,body,anchor)
                VALUES(?,'Lab',?,'lesson.md',1,'Chapter','Private solution','Sum')""",
                (i, i),
            )
            db.execute(
                """INSERT INTO questions(id,course,page_id,stem,answer,frequency,label)
                VALUES(?,'Lab',?,?,?, ?,?)""",
                (
                    i,
                    i,
                    f"{i}+10",
                    str(i + 10),
                    frequency,
                    engine.GENERATED if i == 5 else "",
                ),
            )
            db.execute(
                """INSERT INTO concepts(id,course,chapter,title,stars)
                VALUES(?,'Lab','Chapter',?,2)""",
                (i, f"Sum {i}"),
            )
            db.execute("INSERT INTO concept_pages VALUES(?,?,?)", (i, i, i))
        db.executemany(
            "INSERT INTO paper_items VALUES(?,?,?,?)",
            [(3, 3, "A", 9), (4, 4, "B", 2)],
        )
        db.commit()
        yield db


def test_single_priority_and_timeboxes(course, tmp_path):
    db = course
    # The API uses the wall clock. Fix the no-exam baseline for exact weights.
    db.execute("UPDATE courses SET exam=NULL WHERE name='Lab'")
    db.commit()
    result = service.handle(tmp_path, "priority_queue", "Lab", energy="rescue")
    assert result["minutes"] == result["planned_minutes"] == 3
    assert len(result["queue"]) == 1
    (first,) = result["queue"]
    assert first["source"] == "paper" and first["question_id"] == 3
    assert first["points"] == 9 and first["first_step_only"] and first["protected"]
    assert first["priority"] == 1 * 4 * 2 * 9
    assert result["overloaded"] and result["protected_pending"] == 2
    assert result["postponed"][0]["question_id"] == 3
    assert "Private solution" not in str(result)
    assert all("answer" not in item and "back" not in item for item in result["queue"])
    minimum = service.handle(tmp_path, "priority_queue", "Lab", energy="minimum")
    assert minimum["minutes"] == minimum["planned_minutes"] == 15
    assert [t["question_id"] for t in minimum["queue"]][:2] == [3, 4]
    tiny = service.handle(
        tmp_path, "priority_queue", "Lab", energy="minimum", minutes=1
    )
    assert (
        tiny["minutes"] == tiny["planned_minutes"] == tiny["queue"][0]["minutes"] == 1
    )
    assert engine.choose(db, "Lab", True, False) == 3
    drawn, _ = exam_plan.draw(db, "Lab", NOW.isoformat(), 2, None)
    assert [q["id"] for q in drawn] == [3, 4]
    db.execute("INSERT INTO concept_pages VALUES(2,3,17)")
    assert learn.questions(db, "Lab", 2)[0]["id"] == 3
    # A shared page must not double the workload.
    assert priority.build(db, "Lab", {}, now=NOW)["total"] == 5
    assert priority.build(db, "Elsewhere", {}, now=NOW)["total"] == 0


def test_missed_days_rebase_without_mutation_or_backlog_spike(course):
    db = course
    args = dict(minutes=6, timezone="UTC")
    before = db.total_changes
    plan = priority.build(db, "Lab", args, calendar=True, now=NOW)
    assert [d["date"] for d in plan["plan"]] == [
        "2030-04-12",
        "2030-04-13",
        "2030-04-14",
    ]
    assert plan["packs"]["minimum"]["minutes"] == 15
    assert plan["packs"]["rescue"]["minutes"] == 3
    # A long high-value question gets the first six minutes, then its remaining three.
    assert plan["plan"][0]["items"][0]["question_id"] == 3
    assert plan["plan"][1]["items"][0]["question_id"] == 3
    assert plan["plan"][1]["items"][0]["minutes"] == 3
    assert plan["plan"][1]["items"][0]["continuation"]
    assert plan["postponed"][0]["scheduled_for"] == "2030-04-13"
    assert plan["postponed"][0]["remaining_minutes"] == 3
    assert plan["postponed"][0]["reason"] == "capacity"
    for day in plan["plan"]:
        assert sum(day[k] for k in ("learn", "reinforce", "sprint", "reserve")) == 6
    assert plan["plan"][1]["items"][1]["question_id"] == 4
    late = priority.build(db, "Lab", args, calendar=True, now=NOW + timedelta(days=2))
    assert len(late["plan"]) == 1 and late["plan"][0]["date"] == "2030-04-14"
    assert late["planned_minutes"] == 6 and late["total"] == plan["total"]
    assert [t["question_id"] for t in late["queue"]] == [3]
    assert late["outside_exam_window_minutes"] > plan["outside_exam_window_minutes"]
    assert late["queue"][0]["exam_weight"] > plan["queue"][0]["exam_weight"]
    assert late["postponed"][0]["outside_exam_window"]
    after = priority.build(db, "Lab", args, calendar=True, now=NOW + timedelta(days=5))
    assert after["days"] == -2 and after["plan"] == [] and after["queue"]
    assert db.total_changes == before


def test_non_exam_material_is_deferred_until_finals_clear(course):
    db = course
    result = priority.build(db, "Lab", dict(minutes=120), now=NOW)
    assert 1 not in [q["question_id"] for q in result["queue"]]
    (held,) = result["postponed"]
    assert held["question_id"] == 1 and held["reason"] == "exam_first"
    assert not result["overloaded"]
    after = priority.build(db, "Lab", dict(minutes=120), now=NOW + timedelta(days=4))
    assert 1 in [q["question_id"] for q in after["queue"]]
    for qid in (3, 4):
        for hour in (6, 1):
            mastery.record(db, "Lab", qid, True, {}, now=NOW - timedelta(hours=hour))
    assert 1 in [
        q["question_id"]
        for q in priority.build(db, "Lab", dict(minutes=120), now=NOW)["queue"]
    ]


def test_drill_opens_exact_linked_and_legacy_unlinked_questions(course, tmp_path):
    db = course
    db.execute("DELETE FROM concept_pages WHERE page_id=3")
    db.commit()

    def drill(**kwargs):
        return service.handle(tmp_path, "drill", "Lab", **kwargs)

    legacy = service.handle(tmp_path, "priority_queue", "Lab", energy="rescue")[
        "queue"
    ][0]
    assert legacy["concept_id"] is None and legacy["question_id"] == 3
    question = drill(question_id=3, concept_id=None)
    assert question["id"] == 3 and question["step"] == 1 and not question["answer"]
    assert question["practice_concept"] is None
    linked = drill(concept_id=4, question_id=4)
    assert linked["id"] == linked["practice_concept"] == 4
    assert linked["practice_remaining"] == 0
    with pytest.raises(LookupError):
        drill(concept_id=4, question_id=3)
    with pytest.raises(LookupError):
        service.handle(tmp_path, "drill", "Elsewhere", question_id=3)
    with pytest.raises(LookupError):
        drill(question_id=3, only_mistakes=True)
    for invalid in (True, 0, 2**63, "3", None):
        with pytest.raises(ValueError):
            drill(question_id=invalid)
    assert service.handle(tmp_path, "status", "Lab")["id"] == 4


def test_old_sync_cannot_override_latest_review_or_weak_chain(course):
    db = course
    for hours, level in ((1, 5), (5, 1)):
        srs.record(db, "Lab", 2, 2, level, reviewed_at=NOW - timedelta(hours=hours))
    latest = next(t for t in priority.ranked(db, "Lab", now=NOW) if t.question_id == 2)
    assert not latest.red
    assert all(item["review_red"] == 0 for item in weak_chains(db, "Lab"))
    db.execute(
        "UPDATE review_logs SET review_time_ms=? WHERE mastery_level=1", (2**62,)
    )
    assert not priority.ranked(db, "Lab", now=NOW, mistakes=True)
    assert all(item["review_red"] == 0 for item in weak_chains(db, "Lab"))


def test_dashboard_and_review_queue_share_learner_local_exam_boundary(
    course, monkeypatch
):
    from cram_coach import sprint

    db = course
    # Due order is deliberately the inverse of the exam-value order.
    for qid, due in [(1, "2000-01-01"), (4, "2001-01-01"), (3, "2002-01-01")]:
        card = srs._ensure(db, "Lab", qid, qid, "question", "front", "private", "ref")
        db.execute("UPDATE srs_cards SET due_at=? WHERE id=?", (due, card["id"]))
    db.execute("UPDATE courses SET exam='2030-04-12' WHERE name='Lab'")

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz)

    monkeypatch.setattr(sprint, "datetime", Clock)
    monkeypatch.setattr(srs, "datetime", Clock)
    for zone, expected in [("UTC", [3, 4]), ("Pacific/Kiritimati", [3, 4, 1])]:
        dashboard = sprint.dashboard(db, "Lab", timezone=zone)
        cards = srs.dispatch(db, "Lab", "review_queue", dict(timezone=zone))["cards"]
        assert [card["question_id"] for card in cards] == expected
        assert [card["question_id"] for card in dashboard["due_cards"]] == expected
        assert dashboard["due_count"] == len(expected)
        assert all(card["post_exam"] == (zone != "UTC") for card in cards)
        assert "private" not in str(dashboard)


def test_verified_spacing_and_recurrent_errors_reprioritize(course):
    db = course
    for offset in (6, 3):
        mastery.record(db, "Lab", 4, False, {}, now=NOW - timedelta(hours=offset))
    tasks = priority.ranked(db, "Lab", now=NOW)
    assert tasks[0].question_id == 4 and tasks[0].red and tasks[0].red_rate == 1
    mastery.record(db, "Lab", 4, True, {}, now=NOW)
    plan = priority.build(db, "Lab", {}, now=NOW + timedelta(minutes=3))
    assert plan["queue"][0]["question_id"] == 3
    assert 4 not in [q["question_id"] for q in plan["queue"]]
    waiting = next(t for t in plan["postponed"] if t["question_id"] == 4)
    assert waiting["reason"] == "spacing"
    assert waiting["ready_at"] == (NOW + timedelta(hours=4)).isoformat()
    ready = priority.build(db, "Lab", {}, now=NOW + timedelta(hours=4))
    assert ready["queue"][0]["question_id"] == 4


def test_fsrs_risk_and_duration_change_plan_without_mutating_due_dates(course):
    db = course
    for i, stability in ((3, 200), (4, 0.5)):
        card = srs.record(
            db, "Lab", i, i, 4, reviewed_at=NOW - timedelta(days=7), duration_ms=125000
        )
        db.execute(
            "UPDATE srs_cards SET stability=?,due_at=? WHERE id=?",
            (stability, (NOW + timedelta(days=1)).isoformat(), card["id"]),
        )
    before = db.total_changes
    tasks = priority.ranked(db, "Lab", now=NOW)
    assert tasks[0].question_id == 4 and tasks[0].minutes == 3
    assert tasks[0].risk > tasks[1].risk
    assert db.total_changes == before


def test_weak_chain_combines_lapses_and_t0_without_l2_rows(course):
    db = course
    db.execute("UPDATE concepts SET prereqs='[3]' WHERE id=4")
    mastery.record(db, "Lab", 3, False, {}, now=NOW)
    card = srs._ensure(db, "Lab", 4, 4, "question", "front", "back", "ref")
    db.execute("UPDATE srs_cards SET lapses=3,reps=6 WHERE id=?", (card["id"],))
    assert not db.execute("SELECT 1 FROM memories").fetchone()
    (root,) = weak_chains(db, "Lab")
    assert root["path"] == [3, 4] and root["affected"] == 2
    assert root["t0_red"] == 1 and root["fsrs_lapses"] == 3 and root["count"] == 4
    assert weak_chains(db, "Elsewhere") == []
    db.execute("INSERT INTO retired_files VALUES(3)")
    (remaining,) = weak_chains(db, "Lab")
    assert remaining["concept_id"] == 4 and remaining["t0_red"] == 0


def test_queue_validation_archives_and_closed_exam_lock(course, tmp_path):
    def queue(**kwargs):
        return service.handle(tmp_path, "priority_queue", "Lab", **kwargs)

    for args in (
        dict(minutes=False),
        dict(minutes=0),
        dict(minutes=1441),
        dict(energy="ultra"),
        dict(timezone="bad-zone"),
        dict(cram_24h_mode="yes"),
    ):
        with pytest.raises(ValueError):
            queue(**args)
    service.handle(tmp_path, "course_status", "Lab", status="archived")
    with pytest.raises(ValueError):
        queue()
    service.handle(tmp_path, "course_status", "Lab", status="active")
    service.handle(tmp_path, "mock_create", "Lab", count=1, mode="closed")
    with pytest.raises(ValueError):
        queue()


def test_queue_calendar_uses_learner_date_across_midnight(course):
    # Kiritimati is already on the next calendar day.
    result = priority.build(
        course, "Lab", dict(timezone="Pacific/Kiritimati"), now=NOW, calendar=True
    )
    assert result["date"] == "2030-04-13" and result["days"] == 2
    assert result["plan"][0]["date"] == result["date"]
    assert priority.exam_days(date(2030, 4, 12).isoformat(), "UTC", NOW) == 0
    assert priority.exam_days("2030-04-12", "Pacific/Kiritimati", NOW) == -1
