"""Exercise lens permissions, committed SSE deltas and replay over loopback."""

from contextlib import closing
from http.client import HTTPConnection
import json
import re
from threading import Thread

import pytest

from cram_coach.web import server


@pytest.fixture
def api(tmp_path):
    with server(tmp_path, 0) as app:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()

        def request(action, status=200, **params):
            with closing(HTTPConnection(*app.server_address, timeout=8)) as conn:
                if action == "events":
                    conn.request("GET", "/events/" + params["job"])
                else:
                    body = json.dumps(dict(action=action, **params)).encode()
                    conn.request(
                        "POST", "/api", body, {"Content-Type": "application/json"}
                    )
                response = conn.getresponse()
                raw = response.read().decode()
                assert response.status == status, raw
                if action == "events" and status == 200:
                    assert response.headers.get_content_type() == "text/event-stream"
                    frames = raw.split("\n\n")
                    assert frames.pop() == ""
                    assert all(f.startswith("data: ") for f in frames)
                    return [json.loads(f[6:]) for f in frames]
                return json.loads(raw)

        try:
            request.sample = request("demo")["Atlas"]["sample"]
            yield request
        finally:
            app.shutdown()
            worker.join()


def test_lens_management_and_course_boundaries(api):
    template = "先分别列出直接证据和间接证据，再给出适用范围。"
    fields = dict(title="证据分类", summary="区分两类证据并推断边界", template=template)
    saved = api("lens_save", **fields)
    entries = api("lens_list")["lenses"]
    assert len(entries) == 11 and sum(lens["builtin"] for lens in entries) == 10
    assert saved["id"] in {lens["id"] for lens in entries if not lens["builtin"]}
    assert template not in str([saved, entries])
    api("lens_save", 400, id="explain_twice", **fields)
    api("lens_delete", 400, id="explain_twice")
    assert api("lens_delete", id=saved["id"])["ok"]
    assert len(api("lens_list")["lenses"]) == 10
    for key in ("question_id", "concept_id"):
        api(
            "lens_run",
            404,
            course="Orbit",
            lens_id="explain_twice",
            **{key: api.sample[key]},
        )


def test_lens_sse_and_closed_exam_replay(api):
    args = dict(course="Atlas", lens_id="explain_twice")
    concept_id = api.sample["concept_id"]
    sync = api("lens_run", concept_id=concept_id, **args)
    assert sync["content"] and sync["sections"] and sync["sources"] and sync["trace"]
    assert sync["provider"] == "offline" and sync["warning"]
    private = "仅用于学情注入的私有标记"
    api("memory_save", course="Atlas", layer="L2", text=private, concept_id=concept_id)
    session = api("lesson_start", course="Atlas", id=concept_id)["session"]
    tasks = {
        "lens_run": dict(concept_id=concept_id),
        "tutor_followup": dict(session_id=session["id"], message="再讲一次"),
        "little_ask": dict(
            source="page",
            source_id=api.sample["page_id"],
            selection="每排格数",
            message="它指的是什么？",
        ),
    }
    jobs = []
    for task, params in tasks.items():
        job = api("start", task=task, offline=True, **args, **params)["job"]
        assert re.fullmatch("[a-f0-9]{32}", job)
        jobs.append(job)
        frames = api("events", job=job)
        assert frames[-1] == api("poll", job=job)
        assert frames[-1]["state"] == "done"
        result = frames[-1]["result"]
        assert result["lens_id"] == args["lens_id"] and result["trace"]
        assert result["provider"] == "offline" and result["warning"]
        assert private not in str(frames) and "<<<MATERIAL" not in str(frames)
        assert "prompt" not in result
        if task == "lens_run":
            text = result["content"]
        elif task == "tutor_followup":
            text = result["turns"][-1]["content"]
        else:
            text = result["turns"][-1]["answer"]
        assert text and [f["delta"].strip() for f in frames if "delta" in f] == [
            text.strip()
        ]

    exam = api("mock_create", course="Atlas", count=1, mode="closed")

    def locked(action, **params):
        error = api(action, 423, **params)
        assert error["error"] == "exam_locked" and error["locked"] is True
        assert error["exam"]["exam_id"] == exam["exam_id"]

    for task, params in tasks.items():
        locked(task, **args, **params)
        locked("start", task=task, **args, **params)
    for job in jobs:
        locked("poll", job=job)
        locked("events", job=job)
    assert api("lens_run", course="Orbit", lens_id="premortem")["content"]


def test_handwriting_errors_preserve_variant(api, tmp_path, monkeypatch):
    from cram_coach import media
    from cram_coach.demo_data import diagram
    from cram_coach.db import connect

    first = api(
        "lesson_start", course="Atlas", id=api.sample["concept_id"], offline=True
    )
    session = dict(course="Atlas", session_id=first["session"]["id"])
    api("tutor_reply", **session, message="按排数相乘")
    api("tutor_reply", **session, message="3 × 5")
    before = api("tutor_reply", **session, message="15")
    with closing(connect(tmp_path)) as db, db:
        mid = media.upload(db, "Atlas", "image/png", diagram("formula", 7))["id"]
    args = dict(**session, media_id=mid, message="草稿")
    direct = api("tutor_reply", 400, **args)
    assert direct["error"] == direct["code"] == "handwriting_requires_job"
    assert direct["keep_draft"] and "tutor_reply" in direct["message"]
    monkeypatch.setenv("CRAM_COACH_VISION", "false")
    for offline in (True, False):
        job = api("start", task="tutor_reply", **args, offline=offline)
        result = api("events", **job)[-1]["result"]
        assert result["error"] == result["code"] == "vision_unavailable"
        assert result["keep_draft"] and result["message"]
    after = api("tutor_state", **session)
    assert before["session"] == after["session"] and before["turns"] == after["turns"]
    assert after["phase"] == "variant"
    with closing(connect(tmp_path)) as db:
        assert media.is_upload(db, "Atlas", mid)
    assert api("tutor_reply", **session, message="20")["passed"] is True


def test_demo_clear_is_scoped(api):
    api("demo_clear", 400)
    api("demo_clear", 400, course="Other")
    assert api("demo_clear", course="Atlas")["ok"]
    assert [row["name"] for row in api("courses")["courses"]] == ["Harbor", "Orbit"]
