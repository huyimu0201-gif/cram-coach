"""Timed exams use the server clock and return grades only after submission."""

from contextlib import closing
from datetime import datetime, timedelta, timezone
import json

import pytest

from cram_coach import mock_exam, providers, service, srs
from cram_coach.db import connect
from cram_coach.service import handle


@pytest.fixture
def exam(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES('Nova'),('Dusk')")
        for i, (stem, answer) in enumerate(
            [("2 + 2", "4"), ("Steps?", "fold;seal"), ("7 - 5", "2")], 1
        ):
            db.execute(
                """INSERT INTO pages(course,id,title,anchor,body,filename,num)
                VALUES('Nova',?,'Workshop',?,?, 'fold.md',?)""",
                (i, stem, stem, i),
            )
            db.execute(
                """INSERT INTO questions(course,page_id,stem,answer)
                VALUES('Nova',?,?,?)""",
                (i, stem, answer),
            )
        db.execute("""INSERT INTO questions(course,page_id,stem,answer,frequency,label)
            VALUES('Nova',1,'1 + 2','3',999,'⚠️ AI-generated'),
            ('Nova',1,'2 + 2','4',1,''),('Nova',2,'Missing?','',1,'')""")

    def run(action, course="Nova", model=None, **params):
        if model is None:
            return handle(tmp_path, action, course, **params)
        with closing(connect(tmp_path)) as db, db:
            return mock_exam.dispatch(db, course, action, params, model)

    return run


def test_mock_grades_partial_credit_and_enqueues_review(exam, tmp_path):
    paper = exam("mock_create", count=3)
    assert paper["duration_min"] == 90 and paper["total_points"] == 100
    assert 0 < paper["remaining_seconds"] <= 5400
    assert [q["question_id"] for q in paper["items"]] == [1, 2, 3]
    assert [q["points"] for q in paper["items"]] == [34, 33, 33]
    assert all(
        "answer" not in q and "rubric" not in q and "analysis" not in q
        for q in paper["items"]
    )
    assert (
        exam("mock_save", exam_id=1, item_id=1, student_answer="4", revision=0)[
            "revision"
        ]
        == 1
    )
    exam("mock_save", exam_id=1, item_id=1, flagged=True)
    exam(
        "mock_save", exam_id=1, item_id=2, student_answer="fold", mistake_tag="misread"
    )
    exam("mock_save", exam_id=1, item_id=3, student_answer="2", guessed=True)
    paper = exam("mock_get", exam_id=1)
    assert paper["items"][0]["student_answer"] == "4" and paper["items"][0]["flagged"]
    assert paper["items"][2]["guessed"]
    result = exam("mock_submit", exam_id=1)
    assert result["status"] == "submitted" and result["score"] == 83.5
    assert result["report"]["chapters"]["fold.md"]["rate"] == 0.835
    assert result["report"]["mistake_counts"] == {"misread": 1, "guessed": 1}
    assert result["report"]["review_count"] == 3
    assert [step["earned_points"] for step in result["items"][1]["rubric"]] == [16.5, 0]
    assert exam("mock_submit", exam_id=1) == result == exam("mock_get", exam_id=1)
    with pytest.raises(ValueError):
        exam("mock_save", exam_id=1, item_id=1, student_answer="0")
    with closing(connect(tmp_path)) as db:
        assert db.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 3
        assert (
            db.execute(
                "SELECT count(*) FROM srs_cards WHERE due_at<=?",
                (datetime.now(timezone.utc).isoformat(),),
            ).fetchone()[0]
            == 3
        )
        assert len(list(mock_exam.cheatsheet_lines(db, "Nova", False))) == 3
    assert "模拟考回炉" in handle(tmp_path, "cheatsheet", "Nova")["content"]


def test_deadline_and_scope(exam, monkeypatch):
    start = datetime(2030, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr(mock_exam, "_now", lambda: start)
    exam("mock_create", duration_min=60, count=1)
    exam("mock_create", duration_min=120, count=1)
    with pytest.raises(LookupError):
        exam("mock_get", course="Dusk", exam_id=1)
    with pytest.raises(LookupError):
        exam("mock_save", exam_id=1, item_id=2, flagged=True)
    for bad in (
        dict(flagged="true"),
        dict(mistake_tag="other"),
        dict(student_answer=3),
        dict(revision=42, guessed=True),
    ):
        with pytest.raises(ValueError):
            exam("mock_save", exam_id=1, item_id=1, **bad)
    monkeypatch.setattr(mock_exam, "_now", lambda: start + timedelta(hours=1))
    assert exam("mock_get", exam_id=1)["remaining_seconds"] == 0
    with pytest.raises(ValueError):
        exam("mock_save", exam_id=1, item_id=1, student_answer="4")
    assert exam("mock_submit", exam_id=1)["report"]["mistake_counts"] == {"no_idea": 1}


def test_weighted_draw(exam, tmp_path):
    handle(tmp_path, "outline", "Nova")
    with closing(connect(tmp_path)) as db, db:
        db.execute("UPDATE concepts SET stars=2,mastery=3 WHERE id!=1")
        db.execute("UPDATE concepts SET mastery=3 WHERE id=1")
        db.execute("UPDATE concepts SET mastery=1 WHERE id=2")
    assert exam("mock_create", count=1)["items"][0]["question_id"] == 2
    with closing(connect(tmp_path)) as db, db:
        db.execute("UPDATE concepts SET mastery=3")
        srs.record(db, "Nova", 3, 3, 1, flagged=True)
    assert exam("mock_create", count=1)["items"][0]["question_id"] == 3


def test_model_supplement_and_safe_grade(exam):
    def supplement(task, material, instruction):
        assert task == "generate" and material["count"] == 1
        return json.dumps(
            {
                "questions": [
                    dict(
                        page_id=2,
                        stem="First step?",
                        answer="fold",
                        analysis="Read the sequence.",
                    )
                ]
            }
        )

    paper = exam("mock_create", count=5, model=supplement)
    assert len(paper["items"]) == 5 and "⚠" in paper["items"][-1]["label"]
    assert "answer" not in paper["items"][-1]
    exam("mock_save", exam_id=1, item_id=2, student_answer="crease and seal")
    with pytest.raises(ValueError):
        exam(
            "mock_submit",
            exam_id=1,
            model=lambda *_: '{"items":[{"item_id":2,"rubric":[{"hit":1,"feedback":"bad"}]}]}',
        )
    assert exam("mock_get", exam_id=1)["status"] == "active"

    def grade(task, material, instruction):
        assert task == "rubric" and len(material["items"]) == 1
        return json.dumps(
            {
                "items": [
                    dict(item_id=2, rubric=[dict(hit=True, feedback="same meaning")])
                ]
            }
        )

    result = exam("mock_submit", exam_id=1, tier="light", model=grade)
    assert result["score"] == 20 and result["report"]["model_items"] == 1
    assert result["items"][1]["rubric"][0]["feedback"] == "same meaning"


def test_concurrent_edit_invalidates_model_grade(exam):
    exam("mock_create", count=1)
    exam("mock_save", exam_id=1, item_id=1, student_answer="3")

    def delayed_model(*args):
        exam("mock_save", exam_id=1, item_id=1, student_answer="4")
        return None

    with pytest.raises(ValueError, match="Answers changed"):
        exam("mock_submit", exam_id=1, model=delayed_model)
    assert exam("mock_submit", exam_id=1)["score"] == 100


def test_grading_failure_rolls_back_all_reviews(exam, tmp_path, monkeypatch):
    exam("mock_create", count=3)
    original = srs.record

    def interrupt(db, course, cid, qid, *args, **kwargs):
        if qid == 2:
            raise RuntimeError("Interrupted review")
        return original(db, course, cid, qid, *args, **kwargs)

    monkeypatch.setattr(srs, "record", interrupt)
    with pytest.raises(RuntimeError):
        exam("mock_submit", exam_id=1)
    assert exam("mock_get", exam_id=1)["status"] == "active"
    with closing(connect(tmp_path)) as db:
        assert db.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 0
        assert (
            db.execute(
                "SELECT count(*) FROM mock_items WHERE earned_points IS NOT NULL"
            ).fetchone()[0]
            == 0
        )


def test_async_route_hides_provider_output_and_honors_offline(
    exam, tmp_path, monkeypatch
):
    calls = []
    deltas = []

    def provider(data, task, material, event, **kwargs):
        calls.append(task)
        assert "on_delta" not in kwargs
        return dict(provider="offline", prompt="private question and answer")

    monkeypatch.setattr(providers, "run", provider)
    paper = service.model(
        tmp_path, "mock_create", "Nova", count=5, on_delta=deltas.append
    )
    assert len(paper["items"]) == 4
    assert not deltas and "prompt" not in paper and calls == ["generate"]
    exam("mock_save", exam_id=1, item_id=1, student_answer="4")
    result = service.model(tmp_path, "mock_submit", "Nova", exam_id=1, offline=True)
    assert result["score"] == 25 and calls == ["generate"]
