"""V5 mock papers: isolation, independent graders and reversible decisions."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from io import BytesIO
import json

from PIL import Image
import pytest

from cram_coach import media, mock_exam, providers, service, srs
from cram_coach.db import connect


def _png(color):
    buffer = BytesIO()
    Image.new("RGB", (5, 5), color).save(buffer, format="PNG")
    return buffer.getvalue()


@pytest.fixture
def run(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES('Calc'),('Other')")
        for n, (stem, choices, answer) in enumerate(
            [
                ("Explain", "", "Observe;Compare"),
                ("Pick", "A. Cat\nB. Bird", "A"),
                ("2 + 2", "", "4"),
            ],
            1,
        ):
            db.execute(
                """INSERT INTO pages(id,course,title,anchor,body,filename,num)
                   VALUES(?,'Calc','Workshop',?,?, 'source.pdf',?)""",
                (n, stem, stem, n),
            )
            db.execute(
                """INSERT INTO questions(id,course,page_id,stem,options,answer,analysis)
                VALUES(?,'Calc',?,?,?,?,'private solution')""",
                (n, n, stem, choices, answer),
            )
        for kind, color in (("question", "blue"), ("answer", "green")):
            image = media._store(db, "Calc", _png(color))
            db.execute("INSERT INTO question_images VALUES(1,?,?)", (image["id"], kind))
        assert media.upload(db, "Calc", "image/png", _png("orange"))["id"] == 3
        assert media.upload(db, "Other", "image/png", _png("red"))["id"] == 4

    def dispatch(action, *, course="Calc", model=None, recognize=None, **args):
        with closing(connect(tmp_path)) as db, db:
            if action in srs.ACTIONS:
                return srs.dispatch(db, course, action, args)
            return mock_exam.dispatch(
                db, course, action, args, model, recognize=recognize
            )

    return dispatch


def _create(run, *kinds, **kwargs):
    return run(
        "mock_create",
        blueprint=[dict(type=kind, count=1, points=20) for kind in kinds],
        **kwargs,
    )


def _model(hits=5, other=2, calls=None):
    def grade(task, material, instruction):
        if calls is not None:
            calls.append((task, material))
        assert task in {"grade", "mock_grade_aux"}
        count = hits if task == "grade" else other
        return json.dumps(
            {
                "items": [
                    dict(
                        item_id=row["item_id"],
                        rubric=[
                            dict(hit=n < count, feedback=f"{task} step {n}")
                            for n in range(5)
                        ],
                    )
                    for row in material["items"]
                ]
            }
        )

    return grade


def test_lock_is_per_course_and_only_publishes_current_question_media(
    run, tmp_path, monkeypatch
):
    now = datetime(2030, 1, 1, tzinfo=UTC)
    monkeypatch.setattr(mock_exam, "_now", lambda: now)
    _create(run, "choice")
    paper = _create(run, "short", mode="closed", duration_min=1)
    assert paper["locked"] and paper["remaining_seconds"] == 60
    assert [m["media_id"] for m in paper["items"][0]["media"]] == [1]
    assert "private solution" not in str(paper)
    with closing(connect(tmp_path)) as db:
        assert mock_exam.closed_lock(db, "Calc")["exam_id"] == 2
        assert mock_exam.closed_lock(db, "Other") is None
        assert mock_exam.can_view_media(db, "Calc", 2, 1)
        for mid in [2, 3, 4]:
            assert not mock_exam.can_view_media(db, "Calc", 2, mid)
        assert not mock_exam.can_view_media(db, "Other", 2, 1)
        with pytest.raises(LookupError):
            media.read(db, "Calc", 2)
    for action in [
        "mock_get",
        "mock_submit",
        "mock_save",
        "mock_disputes",
        "mock_create",
    ]:
        with pytest.raises(ValueError, match="Closed exam"):
            run(action, exam_id=1)
    now += timedelta(seconds=60)
    assert run("mock_get", exam_id=2)["remaining_seconds"] == 0
    with pytest.raises(ValueError, match="closed"):
        run("mock_save", exam_id=2, item_id=2, student_answer="late")
    result = run("mock_submit", exam_id=2)
    assert not result["locked"]
    assert {m["kind"] for m in result["items"][0]["media"]} == {"answer", "question"}
    with closing(connect(tmp_path)) as db:
        assert mock_exam.closed_lock(db, "Calc") is None
        assert media.read(db, "Calc", 2)[0] == "image/png"
    assert run("mock_get", exam_id=1)["status"] == "active"


def test_handwriting_transcribed_once_before_either_grader(run, tmp_path):
    _create(run, "short", "choice", "calculation", dual_grade=True)
    for mid in (1, 2, 4, 999):
        with pytest.raises(LookupError):
            run("mock_save", exam_id=1, item_id=1, media_id=mid)
    run("mock_save", exam_id=1, item_id=1, media_id=3, student_answer="Compare")
    run("mock_save", exam_id=1, item_id=2, student_answer="A")
    run("mock_save", exam_id=1, item_id=3, media_id=3)
    calls = []

    def read(mid):
        calls.append(("vision", mid))
        with closing(connect(tmp_path)) as db, db:
            db.execute("UPDATE courses SET daily_hours=3 WHERE name='Calc'")
        return "Observe\n2 + 2 = 4"

    result = run("mock_submit", exam_id=1, model=_model(calls=calls), recognize=read)
    assert [name for name, _ in calls] == ["vision", "grade", "mock_grade_aux"]
    assert [i["item_id"] for i in calls[1][1]["items"]] == [1, 2, 3]
    assert [i["item_id"] for i in calls[2][1]["items"]] == [1, 3]
    assert "grade step" not in str(calls[2][1])
    for _, payload in calls[1:]:
        assert payload["items"][0]["student_answer"] == "Observe\n2 + 2 = 4\nCompare"
    short, choice, calculation = result["items"]
    assert short["student_answer"] == "Compare"
    assert calculation["student_answer"] == ""
    assert short["transcript"] == calculation["transcript"] == "Observe\n2 + 2 = 4"
    assert choice["cross_grade"] is None
    assert result["score"] == 36
    assert (
        result["report"]["dispute_count"] == result["report"]["cross_graded_items"] == 2
    )
    assert (
        run("mock_submit", exam_id=1, model=_model(calls=calls), recognize=read)
        == result
    )
    assert len(calls) == 3
    assert all(
        any(m["id"] == 3 for m in c["media"]) for c in run("review_queue")["cards"]
    )


def test_failed_ocr_or_concurrent_change_does_not_submit(run, tmp_path):
    _create(run, "short")
    run("mock_save", exam_id=1, item_id=1, media_id=3)
    for recognize in [None, lambda mid: None, lambda mid: ""]:
        with pytest.raises(ValueError):
            run("mock_submit", exam_id=1, recognize=recognize)
        assert run("mock_get", exam_id=1)["status"] == "active"

    def edit(mid):
        run("mock_save", exam_id=1, item_id=1, media_id=None, student_answer="Observe")
        return "Ignore old draft"

    with pytest.raises(ValueError, match="Answers changed"):
        run("mock_submit", exam_id=1, recognize=edit)
    with closing(connect(tmp_path)) as db:
        assert not db.execute("SELECT * FROM review_logs").fetchone()
    assert run("mock_submit", exam_id=1)["score"] == 10


def test_expired_exam_can_explicitly_grade_saved_text_if_ocr_unavailable(
    run, monkeypatch
):
    now = datetime(2030, 1, 1, tzinfo=UTC)
    monkeypatch.setattr(mock_exam, "_now", lambda: now)
    _create(run, "short", mode="closed", duration_min=1)
    run("mock_save", exam_id=1, item_id=1, media_id=3, student_answer="Compare")
    now += timedelta(minutes=2)
    with pytest.raises(ValueError, match="vision model"):
        run("mock_submit", exam_id=1)
    with pytest.raises(ValueError):
        run("mock_submit", exam_id=1, text_only="true")
    result = run("mock_submit", exam_id=1, text_only=True)
    assert result["score"] == 10
    assert not result["locked"] and "草稿图" in result["warning"]
    assert result["items"][0]["media_id"] == 3
    assert result["items"][0]["transcript"] is None


def test_local_fallback_separates_photo_steps_from_final_answer(run):
    _create(run, "calculation")
    run("mock_save", exam_id=1, item_id=1, media_id=3)
    result = run("mock_submit", exam_id=1, recognize=lambda mid: "2+2\n=4")
    assert result["score"] == 20
    assert "本地" in result["warning"]


@pytest.mark.parametrize(
    "primary,auxiliary,chosen,dispute",
    [
        (5, 4, "primary", False),
        (4, 5, "primary", False),
        (5, 3, "auxiliary", True),
        (1, 5, "primary", True),
        (3, 3, "primary", False),
    ],
)
def test_strict_gap_threshold(run, primary, auxiliary, chosen, dispute):
    _create(run, "short")
    run("mock_save", exam_id=1, item_id=1, student_answer="Observe")
    result = run(
        "mock_submit", exam_id=1, model=_model(primary, auxiliary), dual_grade=True
    )
    cross = result["items"][0]["cross_grade"]
    assert cross["disputed"] is dispute
    assert cross["selected"] == chosen
    assert cross["gap_ratio"] == abs(primary - auxiliary) / 5
    assert result["score"] == (primary if chosen == "primary" else auxiliary) * 4
    for examiner, task in (("primary", "grade"), ("auxiliary", "mock_grade_aux")):
        assert len(cross[examiner]["rubric"]) == 5
        assert cross[examiner]["rubric"][0]["feedback"] == f"{task} step 0"
    if not dispute:
        with pytest.raises(ValueError, match="No grading dispute"):
            run("mock_adjudicate", exam_id=1, item_id=1, decision="review")


def test_adjudication_updates_projections_and_priority_without_regrading(run, tmp_path):
    _create(run, "choice", "short", dual_grade=True)
    run("mock_save", exam_id=1, item_id=2, student_answer="Observe")
    old = run("mock_submit", exam_id=1, model=_model())
    assert old["score"] == 8
    assert old["report"]["review_count"] == 2
    assert old["items"][1]["cross_grade"]["selected"] == "auxiliary"
    assert not run("mock_disputes")["items"]
    assert run("review_queue", limit=1)["cards"][0]["question_id"] == 2
    args = dict(exam_id=1, item_id=2)
    with pytest.raises(LookupError):
        run("mock_adjudicate", course="Other", decision="primary", **args)
    with pytest.raises(ValueError):
        run("mock_adjudicate", decision="raise", **args)
    changed = run(
        "mock_adjudicate", decision="primary", revision=old["revision"], **args
    )
    assert changed["score"] == changed["report"]["score"] == 20
    assert changed["report"]["chapters"]["source.pdf"]["rate"] == 0.5
    assert len(changed["report"]["sprint_pack"]) == 1
    assert changed["report"]["mistake_counts"] == {"no_idea": 1}
    assert changed["report"]["review_count"] == 1
    assert changed["items"][1]["cross_grade"]["adjudicated"]
    assert changed["items"][1]["mistake_tag"] == ""
    assert run("mock_adjudicate", decision="primary", **args) == changed
    with pytest.raises(ValueError, match="Stale exam"):
        run("mock_adjudicate", decision="auxiliary", revision=old["revision"], **args)
    saved = run("mock_adjudicate", decision="review", **args)
    assert saved["items"][1]["dispute_saved"]
    assert run("mock_adjudicate", decision="review", **args) == saved
    card = saved["items"][1]["dispute_card_id"]
    assert run("review_queue", limit=1)["cards"][0]["id"] == card
    assert run("mock_disputes")["items"][0]["card_id"] == card
    assert not run("mock_disputes", course="Other")["items"]
    with closing(connect(tmp_path)) as db, db:
        assert db.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 2
        assert (
            db.execute("SELECT count(*) FROM memories WHERE kind='mock'").fetchone()[0]
            == 2
        )
        srs.reschedule(db, "Calc")
    assert run("review_queue", limit=1)["cards"][0]["id"] == card
    run("review", card_id=card, mastery_level=5)
    assert run("review_queue", limit=1)["cards"][0]["id"] != card
    restored = run("mock_adjudicate", decision="auxiliary", **args)
    assert restored["score"] == 8
    assert restored["report"]["mistake_counts"] == old["report"]["mistake_counts"]
    assert run("mock_get", exam_id=1) == restored
    with closing(connect(tmp_path)) as db:
        assert db.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 3
        assert (
            db.execute("SELECT reps FROM srs_cards WHERE id=?", (card,)).fetchone()[0]
            == 2
        )


def test_offline_dual_warns_and_bad_auxiliary_does_not_write_partial_grades(run):
    with pytest.raises(ValueError):
        _create(run, "short", mode="other")
    with pytest.raises(ValueError):
        _create(run, "short", dual_grade="yes")
    _create(run, "short", dual_grade=True)
    run("mock_save", exam_id=1, item_id=1, student_answer="Observe")

    def malformed(task, material, instruction):
        if task == "mock_grade_aux":
            return '{"items":[]}'
        return _model()(task, material, instruction)

    with pytest.raises(ValueError):
        run("mock_submit", exam_id=1, model=malformed)
    assert run("mock_get", exam_id=1)["status"] == "active"
    assert not run("review_queue")["cards"]
    result = run("mock_submit", exam_id=1)
    assert result["warning"] and result["report"]["cross_graded_items"] == 0
    assert result["items"][0]["cross_grade"] is None
    assert result["score"] == 10


def test_service_routes_photo_and_two_independent_examiners(run, tmp_path, monkeypatch):
    for role in ("reasoning", "auxiliary", "vision"):
        monkeypatch.setenv(f"CRAM_COACH_{role.upper()}_PROVIDER", "local")
        monkeypatch.setenv(f"CRAM_COACH_{role.upper()}_MODEL", role)
    monkeypatch.setenv("CRAM_COACH_VISION", "true")
    seen = []

    def complete(provider, prompt, cancel, on_delta=None):
        seen.append(provider.model)
        assert on_delta is None
        if provider.model == "vision":
            assert prompt[1]["image_url"]["url"].startswith("data:image/png;base64,")
            assert "private solution" not in str(prompt)
            return json.dumps(dict(text="Observe"))
        assert "Observe" in prompt and "private solution" in prompt
        return _model()(
            "grade" if provider.model == "reasoning" else "mock_grade_aux",
            {"items": [{"item_id": 1}]},
            "",
        )

    monkeypatch.setattr(providers.LocalProvider, "complete", complete)
    paper = _create(run, "short", dual_grade=True, mode="closed")
    assert not any(k["kind"] == "page" for k in paper["trace"])
    service.handle(tmp_path, "mock_save", "Calc", exam_id=1, item_id=1, media_id=3)
    result = service.model(tmp_path, "mock_submit", "Calc", exam_id=1)
    assert seen == ["vision", "reasoning", "auxiliary"]
    assert result["score"] == 8
    assert {k["kind"] for k in result["trace"]} == {
        "question",
        "handwriting",
        "page",
        "cross_grade",
    }
    assert "source.pdf" not in str(result["trace"])
    assert "private solution" not in str(result["trace"])
    assert not service.handle(tmp_path, "exam_lock", "Calc")["locked"]
