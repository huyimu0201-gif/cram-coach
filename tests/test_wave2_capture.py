"""Quick capture has no model route and never uses a clipboard-supplied filename."""

from contextlib import closing

import pytest

from cram_coach import media, service
from cram_coach.db import connect
from cram_coach.demo_data import diagram


def test_capture_is_searchable_and_replay_safe(tmp_path):
    def run(action, **data):
        return service.handle(tmp_path, action, course="Orbit", **data)

    run("setup")
    item = dict(text="长方形光帆的面积怎么求？", answer="长乘以宽")
    saved = run("quick_capture", **item)
    assert saved["question_id"] and not saved["existing"]
    assert run("quick_capture", **item) == {**saved, "existing": True}
    assert run("search", query="光帆")["results"][0]["id"] == saved["page_id"]
    assert run("outline")["concepts"][0]["question_count"] == 1
    assert "长乘以宽" not in str(run("page", id=saved["page_id"]))
    assert "长乘以宽" not in str(run("priority_queue"))
    assert run("drill", question_id=saved["question_id"])["id"] == saved["question_id"]
    before = run("snapshot_create")["snapshot"]
    second = run("quick_capture", text="独立的知识片段")
    assert second["question_id"] is None
    run("snapshot_restore", confirm=True, snapshot_id=before["snapshot_id"])
    assert run("quick_capture", **item)["existing"]
    assert len(run("outline")["concepts"]) == 1


def test_capture_checks_course_and_upload_ownership(tmp_path):
    for course in ("A", "B"):
        service.handle(tmp_path, "setup", course=course)
    with closing(connect(tmp_path)) as db, db:
        mid = media.upload(db, "A", "image/png", diagram("question"))["id"]
    with pytest.raises(ValueError):
        service.handle(tmp_path, "quick_capture", course="B", media_id=mid)
    item = service.handle(tmp_path, "quick_capture", course="A", media_id=mid)
    page = service.handle(tmp_path, "page", course="A", id=item["page_id"])
    assert page["media"][0]["id"] == mid
    for text in ("", "   ", "a" * 32001, 1, "x\0y"):
        with pytest.raises(ValueError):
            service.handle(tmp_path, "quick_capture", course="A", text=text)
    service.handle(tmp_path, "course_status", course="A", status="archived")
    with pytest.raises(ValueError, match="Archived"):
        service.handle(tmp_path, "quick_capture", course="A", text="another")
