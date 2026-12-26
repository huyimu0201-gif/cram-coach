"""Consent boundaries between the web settings, exam UI and provider routes."""

from contextlib import closing
from io import BytesIO

from PIL import Image
import pytest

from cram_coach import media, providers, service, vision
from cram_coach.db import connect


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch):
    for prefix in ("NAIWA_COACH_", "CRAM_COACH_"):
        for field in ("API_KEY", "BASE_URL"):
            monkeypatch.delenv(prefix + field, raising=False)


@pytest.fixture
def paper(tmp_path):
    photo = BytesIO()
    Image.new("RGB", (3, 3), "white").save(photo, "PNG")
    with closing(connect(tmp_path)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES ('Math')")
        db.execute(
            """INSERT INTO pages(id,course,title,anchor,body,filename,num)
               VALUES (1, 'Math', 'Review', 'Addition', '2+2', 'lesson.pdf', 1)"""
        )
        db.execute(
            """INSERT INTO questions(course,page_id,stem,options,answer,analysis)
               VALUES ('Math', 1, '2 + 2', '', '4', 'Reference explanation')"""
        )
        mid = media.upload(db, "Math", "image/png", photo.getvalue())["id"]
    exam = service.handle(tmp_path, "mock_create", "Math", count=1, dual_grade=True)
    saved = service.handle(
        tmp_path, "mock_save", "Math", exam_id=exam["exam_id"],
        item_id=exam["items"][0]["item_id"], media_id=mid, student_answer="4",
    )
    return saved["exam_id"], mid


@pytest.mark.parametrize("text_only", [False, True, None])
def test_local_grading_never_calls_a_grader(tmp_path, monkeypatch, paper, text_only):
    eid, mid = paper
    images = []

    def read(_db, _data, _course, image_id, _cancel):
        images.append(image_id)
        return "2+2=4"

    def unexpected(*args, **kwargs):
        pytest.fail("Local grading sent the exam to a model")

    monkeypatch.setattr(vision, "handwriting", read)
    monkeypatch.setattr(providers, "run", unexpected)
    # The saved exam asks for two graders. Explicit local grading overrides it.
    options = {} if text_only is None else {"text_only": text_only}
    result = service.model(
        tmp_path, "mock_submit", "Math", exam_id=eid, tier="local", **options
    )
    assert images == ([mid] if text_only is False else [])
    assert result["items"][0]["transcript"] == ("2+2=4" if text_only is False else None)
    assert not result["dual_grade"] and result["score"] == 100
    assert "阅卷模型不可用" not in result.get("warning", "")


def test_invalid_grading_tier_rejected_before_photo_read(tmp_path, monkeypatch, paper):
    monkeypatch.setattr(
        vision, "handwriting", lambda *args: pytest.fail("Unexpected vision call")
    )
    with pytest.raises(ValueError, match="grading tier"):
        service.model(tmp_path, "mock_submit", "Math", exam_id=paper[0], tier="unknown")


def test_saving_key_rejects_an_overridden_endpoint(tmp_path, monkeypatch):
    shown = "https://shown.invalid/v1"
    monkeypatch.setenv("NAIWA_COACH_BASE_URL", "https://override.invalid/v1")
    with pytest.raises(ValueError, match="API endpoint changed"):
        service.handle(tmp_path, "save", values={"base_url": shown}, api_key="mock-key")
    assert not (tmp_path / "config.toml").exists()


def test_saving_key_checks_the_shown_url_even_when_unchanged_in_form(tmp_path):
    shown, other = "https://shown.invalid/v1", "https://other.invalid/v1"
    service.handle(tmp_path, "save", values={"base_url": shown})
    saved = service.handle(
        tmp_path, "save", values={}, api_key_url=shown + "/", api_key="mock-key"
    )
    assert saved["has_api_key"] and "mock-key" not in repr(saved)
    # Another window changed the endpoint while the old settings form was open.
    service.handle(tmp_path, "save", values={"base_url": other})
    before = (tmp_path / "config.toml").read_bytes()
    with pytest.raises(ValueError, match="API endpoint changed"):
        service.handle(
            tmp_path, "save", values={"timeout": 20}, api_key_url=shown, api_key="new-key"
        )
    assert (tmp_path / "config.toml").read_bytes() == before
    assert not providers.settings(tmp_path)["has_api_key"]
