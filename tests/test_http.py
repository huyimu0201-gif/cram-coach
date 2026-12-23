import json
import subprocess
import sys
import threading
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import pytest
from cram_coach.web import server


@pytest.fixture
def api(tmp_path):
    data = tmp_path / "state"
    with server(data, 0) as srv:
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        url = f"http://127.0.0.1:{srv.server_port}"

        def post(action, **kwargs):
            payload = json.dumps(dict(action=action, course="Echo", **kwargs)).encode()
            with urlopen(
                Request(url + "/api", payload, {"Content-Type": "application/json"}),
                timeout=10,
            ) as response:
                return json.load(response)

        try:
            yield post, data, url
        finally:
            srv.shutdown()
            t.join()


def cmd(data, *args):
    p = subprocess.run(
        [
            sys.executable,
            "-m",
            "cram_coach.cli",
            "--data-dir",
            str(data),
            "-c",
            "Echo",
            "--json",
            *args,
        ],
        capture_output=True,
        timeout=15,
    )
    return p.returncode, json.loads(p.stdout)


def test_session(api, tmp_path):
    post, data, url = api
    src = tmp_path / "course"
    src.mkdir()
    (src / "questions.md").write_text(
        "Anchor: S = a × b\nQ: 3 × 4 = ?\nAnswer: 12\nAnalysis: multiply the lengths",
        encoding="utf8",
    )
    assert post("ingest", path=str(src), template="stem_formula")["questions"] == 1
    assert cmd(data, "search", "无匹配")[0] == 4
    assert cmd(data, "next")[1]["step"] == 1
    assert post("next")["step"] == 2
    assert post("next")["step"] == 3
    with pytest.raises(HTTPError):
        post("grade", answer="12")
    assert cmd(data, "submit-intuition", "面积会变大")[1]["step"] == 4
    assert post("status")["derivation"]
    assert post("grade", answer="11")["mistakes"] == 1
    assert post("tag", tag="arithmetic")["heat"]["arithmetic"] == 1
    assert post("variant")["step"] == 1


def test_job(api, monkeypatch):
    post, data, url = api
    monkeypatch.setattr(
        "cram_coach.web.model", lambda data, cancel, **kw: cancel.wait(2)
    )
    key = post("start", task="test")["job"]
    assert post("poll", job=key)["state"] == "running"
    assert post("cancel", job=key)["state"] == "cancelled"


def test_local_boundary(api):
    post, data, url = api
    with pytest.raises(HTTPError) as e:
        urlopen(
            Request(
                url + "/api",
                b"{}",
                {"Origin": "https://example.org", "Content-Type": "application/json"},
            )
        )
    assert e.value.code == 403
