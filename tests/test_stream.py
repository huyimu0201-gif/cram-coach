"""Exercise the actual browser SSE wire format, including cancellation."""

import json
from threading import Event, Thread
from unittest.mock import Mock
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import pytest
from cram_coach.web import server, Handler


def test_disconnected_response_is_not_retried():
    handler = Mock()
    handler.wfile.write.side_effect = ConnectionAbortedError()
    Handler.send(handler, {"ok": True})
    assert handler.close_connection is True
    handler.wfile.write.assert_called_once()


@pytest.fixture
def web(tmp_path):
    with server(tmp_path, 0) as app:
        thread = Thread(target=app.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{app.server_port}"

        def api(action, **args):
            payload = json.dumps(dict(action=action, **args)).encode()
            with urlopen(
                Request(url + "/api", payload, {"Content-Type": "application/json"}),
                timeout=5,
            ) as r:
                return json.load(r)

        try:
            yield url, api
        finally:
            app.shutdown()
            thread.join()


def event(stream):
    line = stream.readline()
    assert line.startswith(b"data: ") and stream.readline() == b"\n"
    return json.loads(line[6:])


@pytest.mark.parametrize("cancel", [True, False])
def test_incremental(web, monkeypatch, cancel):
    url, api = web
    release = Event()
    stopped = Event()

    def assist(data, cancel, on_delta, **kw):
        on_delta("第一行\n🔆")
        if release.wait(4):
            if cancel.is_set():
                stopped.set()
            else:
                on_delta("next")
        return {"text": "done"}

    monkeypatch.setattr("cram_coach.web.model", assist)
    key = api("start", task="test")["job"]
    with urlopen(url + "/events/" + key, timeout=5) as stream:
        assert stream.headers.get_content_type() == "text/event-stream"
        assert event(stream) == {"delta": "第一行\n🔆"}
        assert api("poll", job=key)["state"] == "running"
        if cancel:
            api("cancel", job=key)
        release.set()
        if cancel:
            assert event(stream) == {"state": "cancelled"}
            assert stopped.wait(1)
        else:
            assert event(stream) == {"delta": "next"}
            assert event(stream) == {"state": "done", "result": {"text": "done"}}
        assert not stream.read()
    with pytest.raises(HTTPError) as exc:
        urlopen(url + "/events/" + key + "0")
    assert exc.value.code == 404


def test_write_only(web, monkeypatch):
    monkeypatch.delenv("CRAM_COACH_API_KEY", raising=False)
    _, api = web
    value = "fictional-sentinel"
    saved = api("save", values=dict(timeout=120), api_key=value)
    assert saved["has_api_key"] and value not in str(saved)
    assert value not in str(api("settings"))
    assert not api("save", values={}, api_key="")["has_api_key"]
