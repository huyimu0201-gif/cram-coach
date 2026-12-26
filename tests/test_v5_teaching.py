"""Observe only public transitions, checking the SQLite side effects separately."""

from contextlib import closing
from io import BytesIO
import json

from PIL import Image
import pytest

from cram_coach import engine, media, providers, service
from cram_coach.db import connect


def png(color):
    f = BytesIO()
    Image.new("RGB", (42, 27), color).save(f, "PNG")
    return f.getvalue()


@pytest.fixture
def lesson(tmp_path):
    service.handle(tmp_path, "demo")

    def call(action, **kwargs):
        return service.handle(tmp_path, action, "Orbit", **kwargs)

    call.path = tmp_path
    return call


def test_problem_first_source_order_unlock_and_single_commit(lesson):
    with closing(connect(lesson.path)) as db, db:
        aid = db.execute(
            "SELECT media_id FROM question_images WHERE question_id=1 AND kind='answer'"
        ).fetchone()[0]
        with pytest.raises(LookupError):
            media.read(db, "Orbit", aid)
        pid = db.execute(
            """INSERT INTO pages(course,filename,num,title,anchor,body)
               VALUES('Orbit','公式表.pdf',4,'矩形','S = a × b','S = a × b')"""
        ).lastrowid
        fid = media.attach(db, "Orbit", pid, png("green"))["id"]
    first = lesson("lesson_start", id=1, offline=True)
    assert first["flow"] == "problem_first"
    assert [t["meta"]["phase"] for t in first["turns"]] == [
        "question",
        "keywords",
        "intuition",
    ]
    assert first["problem"]["stem"] == "3 × 4 = ?"
    assert first["problem"]["source"] == "example"
    assert all(t["trace"] for t in first["turns"])
    assert all(
        k not in str(first)
        for k in ["将矩形光帆", "a × b", "<<<MATERIAL", "lesson_json"]
    )
    image = first["turns"][0]["inline_media"][0]
    assert image["kind"] == "question" and image["after_line"] == 0
    assert image["media_id"] != aid
    assert "variant" not in first and "grading" not in first
    sid = first["session"]["id"]
    with pytest.raises(ValueError):
        lesson("tutor_reveal", session_id=sid)
    with pytest.raises(ValueError):
        lesson("tutor_reply", session_id=sid, message="12")
    for message, phase in [("用乘法", "setup"), ("3 × 4", "solve")]:
        gate = lesson("tutor_reply", session_id=sid, message=message)
        assert gate["phase"] == phase and "variant" not in gate
        assert "将矩形光帆" not in str(gate)
        assert lesson("tutor_state", session_id=sid, visual="steps")["blocks"] == []
        with closing(connect(lesson.path)) as db, pytest.raises(LookupError):
            media.read(db, "Orbit", aid)
    step = lesson("tutor_reply", session_id=sid, message="12")
    assert step["phase"] == "variant"
    assert step["variant"] == {
        "stem": "4 × 4 = ?",
        "options": "",
        "verified": True,
        "change": {"before": "3", "after": "4"},
    }
    assert "grading" not in step and "answer" not in step["variant"]
    pictures = [p for t in step["turns"] for p in t["inline_media"]]
    assert [p["kind"] for p in pictures] == ["question", "formula", "lecture", "answer"]
    assert pictures[1]["media_id"] == fid and pictures[-1]["media_id"] == aid
    assert dict(kind="formula", page_id=pid) in step["trace"]
    assert dict(kind="page", page_id=pid, num=4) in step["trace"]
    assert lesson("tutor_state", session_id=sid, visual="steps")["blocks"][0]["steps"]
    assert step["turns"][-2]["meta"]["phase"] == "worked_answer"
    assert step["turns"][-1]["meta"]["phase"] == "variant"
    assert lesson("tutor_state", id=1)["turns"] == step["turns"]
    with closing(connect(lesson.path)) as db:
        assert media.read(db, "Orbit", aid)[0] == "image/png"
        assert not db.execute("SELECT 1 FROM questions WHERE parent=1").fetchone()
    for i in (1, 2):
        assert lesson("tutor_hint", session_id=sid)["session"]["hint_tier"] == i
    with pytest.raises(ValueError):
        lesson(
            "tutor_reply",
            session_id=sid,
            message="16",
            last_turn_id=step["turns"][-1]["id"],
        )
    graded = lesson("tutor_reply", session_id=sid, message="S=a*b\n4 × 4 = 15")
    result = graded["grading"]
    assert graded["phase"] == "graded" and graded["practice_unlocked"]
    assert graded["passed"] is result["passed"] is False
    assert graded["turns"][-1]["meta"]["passed"] is False
    assert not lesson("graph")["nodes"][0]["tutor_completed"]
    assert result["answer"] == "16" and result["score"] == 0
    assert [line["mark"] for line in result["lines"]] == ["✓", "✗"]
    assert lesson("tutor_state", session_id=sid)["grading"] == result
    with pytest.raises(ValueError):
        lesson("tutor_reply", session_id=sid, message="16")
    with closing(connect(lesson.path)) as db:
        assert (
            db.execute("SELECT count(*) FROM questions WHERE parent=1").fetchone()[0]
            == 1
        )
        assert (
            db.execute(
                "SELECT count(*) FROM review_logs WHERE attempt_id=?",
                (result["attempt_id"],),
            ).fetchone()[0]
            == 1
        )
        assert db.execute("SELECT mastery FROM concepts WHERE id=1").fetchone()[0] == 1


def test_prioritize_real_paper_and_verify_word_problem(lesson):
    with closing(connect(lesson.path)) as db, db:
        qid = db.execute(
            """INSERT INTO questions(course,page_id,stem,answer,analysis)
               VALUES('Orbit',1,'长 8 米，宽 3 米，求面积。','24','行数乘每行格数')"""
        ).lastrowid
        db.execute("INSERT INTO paper_items VALUES(?,1,'26',6)", (qid,))
    lesson("coach_mode", coach_mode="free")
    first = lesson("tutor_start", id=1, flow="problem_first")
    assert first["problem"]["source"] == "paper"
    assert first["problem"]["question_id"] == qid
    assert first["problem"]["points"] == 6
    assert "行数乘" not in str(first)
    sid = first["session"]["id"]
    lesson("tutor_reply", session_id=sid, message="面积是长乘宽")
    lesson("tutor_reply", session_id=sid, message="长 8 米，宽 3 米")
    state = lesson("tutor_reply", session_id=sid, message="24")
    assert state["variant"]["stem"] == "长 9 米，宽 3 米，求面积。"
    assert state["variant"]["verified"]
    result = lesson("tutor_reply", session_id=sid, message="9 × 3 = 27")
    assert result["grading"]["score"] == 100


def test_concept_fallback_stays_interactive_even_after_practice_seed(lesson):
    course = "Harbor"
    service.handle(lesson.path, "next", course)
    node = service.handle(lesson.path, "outline", course)["concepts"][0]
    service.handle(lesson.path, "coach_mode", course, coach_mode="free")
    result = service.handle(lesson.path, "lesson_start", course, id=node["id"])
    assert result["flow"] == "concept" and result["session"]["mode"] == "interactive"
    assert all(t["trace"] for t in result["turns"])
    assert "problem" not in result and "variant" not in result


@pytest.mark.parametrize("valid", [True, False])
def test_model_requires_verbatim_evidence_and_private_response(
    lesson, monkeypatch, valid
):
    with closing(connect(lesson.path)) as db, db:
        db.execute("""INSERT INTO memories(course,layer,kind,text)
                    VALUES('Orbit','L2','manual','private memory')""")
        db.execute(r"""UPDATE pages SET filename='C:\private\lecture.md' WHERE id=1""")

    def run(data, action, material, event, **kwargs):
        assert "memory" in material and not kwargs.get("on_delta")
        assert action == "tutor_reply"
        return dict(
            provider="local",
            prompt="private system prompt",
            text=json.dumps(
                dict(
                    steps=[
                        dict(
                            page_id=1,
                            quote="S = a × b" if valid else "fake",
                            reason="每排数量一致，分组后相乘。",
                        )
                    ]
                )
            ),
        )

    monkeypatch.setattr(providers, "run", run)
    first = service.model(lesson.path, "lesson_start", "Orbit", id=1)
    lesson("tutor_reply", session_id=first["session"]["id"], message="用乘法")
    lesson("tutor_reply", session_id=first["session"]["id"], message="3 × 4")
    stream = []
    result = service.model(
        lesson.path,
        "tutor_reply",
        "Orbit",
        session_id=first["session"]["id"],
        message="12",
        on_delta=stream.append,
    )
    assert result["phase"] == "variant"
    assert ("每排数量一致" in str(stream)) == valid
    assert ("推导缺少" in result["warning"]) != valid
    assert "private system prompt" not in str(result) + str(stream)
    assert "private" not in str(result) + str(stream)
    assert "private memory" not in str(result) + str(stream)
    assert any(e["kind"] == "memory" for e in result["trace"])
    traces = [
        result["trace"],
        *(t["trace"] for t in result["turns"] if t["role"] == "assistant"),
    ]
    assert "private" not in str(traces) and "lecture.md" not in str(traces)


@pytest.mark.parametrize("mode", ["practice", "lesson"])
def test_handwriting_is_graded_and_linked_only_once(lesson, monkeypatch, mode):
    with closing(connect(lesson.path)) as db, db:
        mid = media.upload(db, "Orbit", "image/png", png("navy"))["id"]
    monkeypatch.setenv("CRAM_COACH_VISION", "true")
    if mode == "practice":
        for _ in range(3):
            before = lesson("next")
            assert [p["kind"] for p in before["inline_media"]] == ["question"]
        before = lesson("submit-intuition", intuition="按排数相乘")
        assert "将矩形光帆" not in str(before)
        task, params, line = "grade", {}, "3 × 4 = 12"
    else:
        first = lesson("lesson_start", id=1)
        params = dict(session_id=first["session"]["id"])
        lesson("tutor_reply", message="按排数相乘", **params)
        lesson("tutor_reply", message="3 × 4", **params)
        lesson("tutor_reply", message="12", **params)
        task, line = "tutor_reply", "4 × 4 = 16"

    def run(data, action, material, event, **kwargs):
        assert action == "handwriting" and kwargs["image"][0] == "image/png"
        return dict(provider="local", text=json.dumps({"text": "S = a × b\n" + line}))

    monkeypatch.setattr(providers, "run", run)
    with pytest.raises(ValueError):
        lesson(task, media_id=mid, **params)
    result = service.model(lesson.path, task, "Orbit", media_id=mid, **params)
    assert result["transcript"].endswith(line)
    if mode == "practice":
        assert result["graded_score"] == 100 and result["media_id"] == mid
        assert {p["kind"] for p in result["inline_media"]} >= {
            "question",
            "answer",
            "draft",
        }
        lines = result["line_grades"]
        assert lesson("status")["line_grades"] == lines
    else:
        assert result["grading"]["score"] == 100
        assert result["turns"][-2]["inline_media"][0]["media_id"] == mid
        lines = result["grading"]["lines"]
    assert [row["mark"] for row in lines] == ["✓", "✓"]
    with closing(connect(lesson.path)) as db:
        assert (
            db.execute(
                "SELECT count(*) FROM practice_details WHERE media_id=?", (mid,)
            ).fetchone()[0]
            == 1
        )
        assert db.execute(
            "SELECT 1 FROM card_media WHERE media_id=?", (mid,)
        ).fetchone()


def test_wrong_intermediate_equation_blocks_perfect_score():
    q = dict(
        answer="12",
        label="",
        filename="s.md",
        num=3,
        anchor="S=a*b",
        stem="3 × 4 = ?",
        options="",
    )
    result = engine.mark_lines(q, "3 × 4 = 15\n12")
    assert result["score"] < 100
    assert [x["mark"] for x in result["lines"]] == ["✗", "✓"]
    assert engine.mark_lines(q, "S = a + b\n12")["score"] < 100
    measured = q | {"answer": "12 平方米"}
    assert engine.mark_lines(measured, "3 × 4 = 12 平方米")["score"] == 100
    assert all(
        line["mark"] == "✓"
        for line in engine.mark_lines(q, "S = a × b\nS = 3 × 4\n= 12")["lines"]
    )


def test_cancelled_or_locked_mid_derivation_never_unlocks_images(lesson, monkeypatch):
    import threading

    cancel = threading.Event()
    start = lesson("lesson_start", id=1)
    sid = start["session"]["id"]
    lesson("tutor_reply", session_id=sid, message="分组相乘")
    start = lesson("tutor_reply", session_id=sid, message="3 × 4")
    params = dict(session_id=sid, message="12")

    def interrupted(*args, **kwargs):
        cancel.set()
        return dict(provider="offline")

    monkeypatch.setattr(providers, "run", interrupted)
    assert service.model(
        lesson.path, "tutor_reply", "Orbit", cancel=cancel, **params
    ) == dict(error="Cancelled")
    assert lesson("tutor_state", session_id=sid)["turns"] == start["turns"]

    def begin_exam(*args, **kwargs):
        lesson("mock_create", mode="closed", count=1)
        return dict(provider="offline")

    monkeypatch.setattr(providers, "run", begin_exam)
    with pytest.raises(ValueError):
        service.model(lesson.path, "tutor_reply", "Orbit", **params)
    with closing(connect(lesson.path)) as db:
        assert not db.execute(
            "SELECT 1 FROM paper_reveals WHERE question_id=1"
        ).fetchone()
        assert (
            db.execute(
                "SELECT current_step FROM tutor_sessions WHERE id=?", (sid,)
            ).fetchone()[0]
            == 1
        )


def test_revisit_same_variant_reuses_one_card_and_manual_reveal_is_a_miss(lesson):
    for i in (0, 1):
        start = lesson("lesson_start", id=1, pages=[1])
        sid = start["session"]["id"]
        lesson("tutor_reply", session_id=sid, message="分组计数")
        lesson("tutor_reply", session_id=sid, message="3 × 4")
        lesson("tutor_reply", session_id=sid, message="12")
        if not i:
            first = lesson("tutor_reveal", session_id=sid)["grading"]
            assert first["score"] == 0 and first["passed"] is False
        else:
            second = lesson("tutor_reply", session_id=sid, message="16")["grading"]
            assert second["score"] == 100 and second["passed"] is True
            assert lesson("tutor_state", session_id=sid)["passed"] is True
            assert second["question_id"] == first["question_id"]
    with closing(connect(lesson.path)) as db:
        rows = list(
            db.execute(
                "SELECT reps FROM available_cards WHERE question_id=?",
                (first["question_id"],),
            )
        )
        assert len(rows) == 1 and rows[0]["reps"] == 2
