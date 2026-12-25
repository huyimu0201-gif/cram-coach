"""Synthetic model discovery, transport privacy, and role binding."""

from http.client import HTTPConnection
import json
import os
from threading import Event, Thread
import time

import pytest

from cram_coach import providers as p, service, web

URL = "https://models.invalid/v1"
TOKEN = "temporary-sentinel"


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    for name in os.environ.copy():
        if name.startswith("CRAM_COACH_"):
            monkeypatch.delenv(name)
    monkeypatch.setattr(p, "_LEVELS", {})
    monkeypatch.setattr(
        p, "cli_doctor", lambda cancel: pytest.fail("unexpected CLI probe")
    )


@pytest.fixture
def remote(monkeypatch):
    calls = []

    class Remote:
        status = 200
        body = {
            "data": [
                {"id": "private-chat", "supported_reasoning_efforts": ["low", "high"]},
                {"id": "private-chat"},
                {"id": "gpt-5-mini"},
                {"id": "whisper-1"},
                {"id": "-unsafe"},
                {"id": "echo-" + TOKEN},
                {"id": "tts-1"},
            ]
        }

        def __init__(self, host, port, timeout):
            assert host == "models.invalid" and 0 < timeout <= 4

        def request(self, method, path, body=None, headers=None):
            calls.append((method, path, body, headers))

        def getresponse(self):
            return self

        def read(self, size):
            assert size <= 2_000_001
            if isinstance(self.body, bytes):
                return self.body[:size]
            return json.dumps(self.body).encode()[:size]

        def close(self):
            pass

    monkeypatch.setattr(p.http.client, "HTTPSConnection", Remote)
    return Remote, calls


def test_saved_key_bound_to_endpoint(tmp_path, remote):
    _, calls = remote
    args = dict(scope="openai", base_url=URL)
    assert service.handle(tmp_path, "doctor", **args)["openai"]["skipped"]
    p.save(tmp_path, {"base_url": URL}, api_key=TOKEN)
    for override in [{"base_url": "https://other.invalid"}, {"api_key": ""}]:
        assert service.handle(tmp_path, "doctor", **(args | override))["openai"][
            "skipped"
        ]
    assert not calls
    result = service.model(tmp_path, "doctor", **args)
    assert result["openai"]["models"] == ["private-chat", "gpt-5-mini"]
    assert TOKEN not in repr(result)
    assert calls == [("GET", "/v1/models", None, {"Authorization": "Bearer " + TOKEN})]


def test_web_temporary_key(tmp_path, remote):
    _, calls = remote
    with web.server(tmp_path, 0) as app:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        client = HTTPConnection("127.0.0.1", app.server_port, timeout=5)

        def post(**body):
            client.request(
                "POST", "/api", json.dumps(body), {"Content-Type": "application/json"}
            )
            response = client.getresponse()
            raw = response.read()
            assert response.status == 200 and TOKEN.encode() not in raw
            return json.loads(raw)

        try:
            job = post(action="doctor", scope="openai", base_url=URL, api_key=TOKEN)[
                "job"
            ]
            for _ in range(100):
                state = post(action="poll", job=job)
                if state["state"] == "done":
                    break
                time.sleep(0.01)
            assert state["result"]["openai"]["model_details"][0]["effort_levels"] == [
                "low",
                "high",
            ]
            assert len(calls) == 1 and not (tmp_path / "config.toml").exists()
        finally:
            client.close()
            app.shutdown()
            worker.join()


@pytest.mark.parametrize(
    "status,body",
    [(302, {}), (401, {"error": TOKEN}), (200, b" " * 2_000_001), (200, b"malformed")],
)
def test_no_redirect_or_error_echo(remote, status, body):
    server, calls = remote
    server.status, server.body = status, body
    result = p._openai_models(URL, TOKEN, Event())
    assert not result["available"] and TOKEN not in repr(result) and len(calls) == 1


def test_cancel_or_invalid_target(remote):
    _, calls = remote
    stop = Event()
    stop.set()
    assert not p._openai_models(URL, TOKEN, stop)["available"]
    with pytest.raises(ValueError):
        p._openai_models("http://models.invalid/v1", TOKEN, Event())
    assert not calls


def test_ollama_show_and_fallback(monkeypatch):
    seen = []

    class Local:
        status = 200

        def __init__(self, host, port, timeout):
            assert host == "127.0.0.1" and timeout <= 0.4

        def request(self, method, path, body=None, headers=None):
            if method == "GET":
                assert path == "/api/tags"
                self.body = {
                    "models": [
                        {"name": name}
                        for name in ("custom", "qwen3", "embed", "llava", "custom")
                    ]
                }
            else:
                assert (
                    method == "POST"
                    and path == "/api/show"
                    and "Authorization" not in headers
                )
                name = json.loads(body)["model"]
                seen.append(name)
                if name == "llava":
                    raise TimeoutError
                self.body = (
                    {
                        "thinking": {"values": ["low", "high"], "default": "high"},
                        "capabilities": ["thinking", "vision"],
                    }
                    if name == "custom"
                    else {}
                )

        def getresponse(self):
            return self

        def read(self, size):
            return json.dumps(self.body).encode()

        def close(self):
            pass

    monkeypatch.setattr(p.http.client, "HTTPConnection", Local)
    url = p.DEFAULTS["local_url"]
    result = p._ollama(url)
    assert sorted(seen) == ["custom", "llava", "qwen3"]
    models = {m["id"]: m for m in result["model_details"]}
    assert (
        models["custom"]["default_effort"] == "high"
        and models["custom"]["supports_vision"]
    )
    assert models["llava"]["supports_vision"] and models["qwen3"]["supports_effort"]
    assert p.LocalProvider(url, "custom", 3, effort="medium").effort == "low"


@pytest.mark.parametrize("effort,expected", [("xhigh", "high"), ("", None)])
def test_transport_levels(remote, effort, expected):
    server, calls = remote
    p._openai_models(URL, TOKEN, Event())
    server.body = {"choices": [{"message": {"content": "ok"}}]}
    assert (
        p.OpenAIProvider(URL, TOKEN, "private-chat", 3, effort=effort).complete(
            "hi", Event()
        )
        == "ok"
    )
    payload = json.loads(calls[-1][2])
    if expected:
        assert payload["reasoning_effort"] == expected
    else:
        assert "reasoning_effort" not in payload


def test_rejected_effort_retries_once(remote, monkeypatch):
    server, calls = remote

    def response(self):
        self.status = 400 if len(calls) == 1 else 200
        self.body = (
            {"error": "unsupported reasoning_effort"}
            if self.status == 400
            else {"choices": [{"message": {"content": "ok"}}]}
        )
        return self

    monkeypatch.setattr(server, "getresponse", response)
    assert (
        p.OpenAIProvider(URL, TOKEN, "gpt-5", 3, effort="high").complete("hi", Event())
        == "ok"
    )
    assert len(calls) == 2 and "reasoning_effort" not in json.loads(calls[-1][2])


def test_effort_validation():
    for role in ("core", "light", "index", "reasoning", "auxiliary", "vision"):
        assert p.DEFAULTS[role + "_effort"] == ""
        with pytest.raises(ValueError):
            p.validate({role + "_effort": "urgent"})
    with pytest.raises(ValueError):
        p.OpenAIProvider(URL, TOKEN, "gpt-5", 3, effort="urgent")


def test_priority_and_role_routing(tmp_path, monkeypatch, remote):
    entries = {
        "codex": dict(available=True, image=True, models=["gpt-5-mini", "gpt-6"]),
        "agy": dict(available=True, models=[]),
    }
    monkeypatch.setattr(p, "cli_doctor", lambda cancel: entries.copy())
    monkeypatch.setattr(
        p, "_ollama", lambda url: dict(available=True, models=["llava", "qwen3"])
    )

    def recommend():
        values = p.doctor(data=tmp_path, base_url=URL, api_key=TOKEN)["recommendation"][
            "values"
        ]
        p.validate(values)
        return values

    values = recommend()
    assert values["core"] == values["reasoning_provider"] == "codex"
    assert values["core_model"] == values["reasoning_model"] == "gpt-6"
    assert values["core_effort"] == values["reasoning_effort"] == "high"
    assert values["vision_effort"] == "medium" and "vision" not in values
    assert values["index_provider"] == values["auxiliary_provider"] == "agy"
    entries.clear()
    entries["doubao"] = dict(available=True, verified=False, models=[])
    values = recommend()
    assert values["core"] == "openai" and values["vision_model"] == "gpt-5-mini"
    assert values["index_effort"] == "low"
    assert "doubao" not in values.values()
    local = p.doctor(data=tmp_path)["recommendation"]["values"]
    assert local["core"] == "local" and "doubao" not in local.values()
    assert p._recommend(entries)["core"] == "doubao"


def test_runtime_inherits_and_overrides(tmp_path, monkeypatch, remote):
    server, calls = remote
    server.body = {"choices": [{"message": {"content": "ok"}}]}
    p.save(
        tmp_path,
        dict(
            base_url=URL,
            timeout=3,
            core="openai",
            core_model="gpt-5",
            core_effort="high",
            light="openai",
            light_model="o3",
            light_effort="low",
            index_effort="medium",
            auxiliary_provider="codex",
            auxiliary_effort="xhigh",
        ),
        api_key=TOKEN,
    )
    for task, expected in [
        ("index", "medium"),
        ("test_light", "low"),
        ("lesson", "high"),
    ]:
        assert p.run(tmp_path, task, {})["provider"] == "openai"
        assert json.loads(calls[-1][2])["reasoning_effort"] == expected

    def complete(self, prompt, cancel):
        assert self.model == "" and self.effort == "xhigh"
        return "ok"

    monkeypatch.setattr(p.CliSubprocessProvider, "complete", complete)
    assert p.run(tmp_path, "mock_grade_aux", {})["provider"] == "codex"
