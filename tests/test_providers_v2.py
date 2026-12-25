"""Synthetic, loopback-only checks for the provider hub."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import threading
import time

import pytest

from cram_coach import providers as p
from cram_coach.providers import cli


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    for key in list(os.environ):
        if key.startswith("CRAM_COACH_"):
            monkeypatch.delenv(key)


def test_settings_scope(tmp_path, monkeypatch):
    cfg = tmp_path / "config.toml"
    cfg.write_text('[providers]\napi_key = "old-sentinel"\n[cli]\ncommand = "fake"\n')
    assert p.settings(tmp_path)["has_api_key"]
    assert p.settings(tmp_path)["context_limit"] == 12000
    assert p.settings(tmp_path)["timeout"] == 180
    settings = p.save(tmp_path, {"context_limit": 1}, api_key="new-sentinel")
    assert "sentinel" not in repr(settings)
    assert "old-sentinel" not in cfg.read_text()
    if os.name != "nt":
        assert cfg.stat().st_mode & 0o777 == 0o600
    assert p.save(tmp_path, {"timeout": 1})["has_api_key"]
    assert not p.save(
        tmp_path, {"base_url": "https://example.invalid/v1", "core": "openai"}
    )["has_api_key"]
    assert p.run(tmp_path, "test", {})["warning"] == "API key missing"
    assert p.save(tmp_path, {"base_url": settings["base_url"]})["has_api_key"]
    assert not p.save(tmp_path, {}, api_key="")["has_api_key"]
    assert "sentinel" not in cfg.read_text()
    assert p.config(tmp_path)["cli"]["command"] == "fake"
    monkeypatch.setenv("CRAM_COACH_API_KEY", "env-sentinel")
    assert p.settings(tmp_path)["has_api_key"]
    assert not p.save(tmp_path, {"base_url": "https://example.invalid/v1"})[
        "has_api_key"
    ]
    for value in (0, 200001, 1.75, True):
        with pytest.raises(ValueError):
            p.save(tmp_path, {"context_limit": value})
    with pytest.raises(ValueError):
        p.save(tmp_path, {}, api_key="invalid\nheader")


@contextmanager
def streaming_server(pause=False):
    received = []
    acknowledged = threading.Event()
    finished = threading.Event()

    class Server(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            received.append((self.path, self.headers.get("Authorization"), body))
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.end_headers()
            self.wfile.write(b': keepalive\n\ndata: {"choices":[]}\n\n')
            for part in ("星", "aba", "bac", "云"):
                packet = {"choices": [{"delta": {"content": part}}]}
                event = json.dumps(packet, ensure_ascii=False).encode()
                self.wfile.write(b"data: " + event + b"\r\n\r\n")
                self.wfile.flush()
                if not acknowledged.wait(2):
                    return
                if pause:
                    finished.wait(5)
                    return
            self.wfile.write(b"data: [DONE]\n\n")

    with ThreadingHTTPServer(("127.0.0.1", 0), Server) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1", received, acknowledged
        finally:
            finished.set()
            server.shutdown()
            thread.join()


@pytest.mark.parametrize("route", ["openai", "local"])
def test_streaming(tmp_path, route):
    with streaming_server() as (url, received, ack):
        p.save(
            tmp_path,
            {"core": route, "base_url": url, "local_url": url},
            api_key="ababac",
        )
        deltas = []

        def stream(chunk):
            deltas.append(chunk)
            ack.set()

        result = p.run(tmp_path, "lesson", {"title": "nebula"}, on_delta=stream)
        assert received[0][0] == "/v1/chat/completions"
        assert received[0][1] == ("Bearer ababac" if route == "openai" else None)
        assert received[0][2]["stream"] is True
        assert deltas[0] == "星"
        expected = "星[redacted]云" if route == "openai" else "星ababac云"
        assert "".join(deltas) == expected
        assert result["text"] == "⚠️ " + expected
        assert result["provider"] == route


@pytest.mark.parametrize("stop", [True, False])
def test_http_interrupt(tmp_path, stop):
    with streaming_server(pause=True) as (url, _, ack):
        p.save(
            tmp_path, {"core": "local", "local_url": url, "timeout": 5 if stop else 1}
        )
        cancel = threading.Event()

        def stream(chunk):
            ack.set()
            if stop:
                threading.Timer(0.15, cancel.set).start()

        start = time.monotonic()
        result = p.run(tmp_path, "test", {}, cancel, on_delta=stream)
        assert ack.is_set()
        assert result["provider"] == "offline"
        assert ("Cancelled" if stop else "timeout") in result["warning"]
        assert time.monotonic() - start < 3


@pytest.mark.parametrize(
    "name,entry",
    [
        ("doubao", r"@bytedance\doubao-cli\scripts\run.cjs"),
        ("codex", r"@openai\codex\bin\codex.js"),
        ("claude", r"@anthropic-ai\claude-code\bin\claude.exe"),
    ],
)
def test_npm_shims(tmp_path, monkeypatch, name, entry):
    shim = tmp_path / (name + ".cmd")
    node = tmp_path / "node.exe"
    node.touch()
    target = tmp_path / "node_modules" / entry.replace("\\", "/")
    target.parent.mkdir(parents=True)
    target.touch()
    shim.write_text(f'"%_prog%"  "%dp0%\\node_modules\\{entry}" %*\n')
    monkeypatch.setattr(cli.shutil, "which", lambda _: str(shim))
    received = []

    def fake(args, stdin, cwd, env, timeout, cancel, **kwargs):
        assert not list(cwd.iterdir())
        assert "CRAM_COACH_API_KEY" not in env
        received.append((args, stdin.decode()))
        return "done"

    monkeypatch.setattr(cli, "invoke", fake)
    monkeypatch.setenv("CRAM_COACH_API_KEY", "private-sentinel")
    p.save(tmp_path, {"core": name, "core_model": "guide"})
    deltas = []
    result = p.run(tmp_path, "lesson", {"title": "星 & $HOME"}, on_delta=deltas.append)
    assert result["provider"] == name
    args, stdin = received[0]
    prefix = [str(target)] if name == "claude" else [str(node), str(target)]
    assert args[: len(prefix)] == prefix
    assert "guide" in args
    assert "星" not in repr(args)
    assert stdin == result["prompt"] and "星" in stdin
    assert deltas == ["done"]
    if name == "doubao":
        assert args[-2:] == ["-p", "-"]
    if name == "claude":
        assert args[args.index("--tools") + 1] == ""
        assert "--no-session-persistence" in args
    if name == "codex":
        assert "read-only" in args


@pytest.mark.parametrize(
    "entry",
    [
        r"..\outside.js",
        r"%HOME%\module.js",
        r"foo.cmd",
        r"foo.exe",
        r"$(script).js",
        r"test.js:stream.js",
    ],
)
def test_bad_shim(tmp_path, entry):
    (tmp_path / "outside.js").touch()
    (tmp_path / "node.exe").touch()
    (tmp_path / "node_modules").mkdir()
    shim = tmp_path / "helper.cmd"
    shim.write_text(f'"%dp0%\\node_modules\\{entry}" %*\n')
    with pytest.raises(cli.Failed):
        cli.npm_entry(shim)


@pytest.fixture
def isolated_home(monkeypatch, tmp_path):
    for key in ("HOME", "USERPROFILE", "CODEX_HOME"):
        monkeypatch.setenv(key, str(tmp_path))


def test_doctor(monkeypatch, isolated_home):
    def probe(self, args, cancel):
        assert args == (["exec", "--help"] if self.name == "codex" else ["--help"])
        return " ".join(cli.PRESETS[self.name])

    monkeypatch.setattr(cli.CliSubprocessProvider, "probe", probe)
    report = p.doctor()
    assert report["doubao"]["verified"] is False
    assert "synthetic-private" not in repr(report)
    assert report["doubao"]["security"] == "仅目录隔离"
    for name in ("codex", "claude", "agy"):
        assert report[name]["available"]
        assert report[name]["security"] == "只读沙箱"


@pytest.mark.parametrize("image", [True, False])
def test_doctor_dual_cli(tmp_path, monkeypatch, image, isolated_home):
    def probe(self, args, cancel):
        return " ".join(cli.PRESETS[self.name]) + (" --image" if image else "")

    monkeypatch.setattr(cli.CliSubprocessProvider, "probe", probe)
    monkeypatch.setattr(p, "_ollama", lambda url: {"models": ["nomic-embed-text"]})
    values = p.doctor(data=tmp_path)["recommendation"]["values"]
    assert not (tmp_path / "config.toml").exists()
    saved = p.save(tmp_path, values)
    assert not saved["has_api_key"] and not saved["vision"]
    assert saved["core_model"] and saved["core_effort"] == "high"
    assert p.route_for(saved, "explain") == ("codex", saved["core_model"])
    assert p.route_for(saved, "vision_solve") == ("codex" if image else "offline", saved["core_model"] if image else "")
    assert p.route_for(saved, "index") == p.route_for(saved, "mock_grade_aux") == ("agy", "")


def test_agy_stream_transport(monkeypatch):
    prompt = '一行\n{"event":"user"}'

    def fake(args, stdin, cwd, env, timeout, cancel, **kwargs):
        assert args[-2:] == ["--print", ""]
        assert args.count("stream-json") == 2
        assert prompt not in args and stdin.count(b"\n") == 1
        assert json.loads(stdin) == {"event": "user", "message": {"content": prompt}}
        return (
            '{"event":"init","conversation_id":"private"}\n'
            '{"event":"result","result":{"status":"SUCCESS","response":"OK"}}\n'
        )

    monkeypatch.setattr(cli, "executable", lambda name: [name])
    monkeypatch.setattr(cli, "invoke", fake)
    backend = cli.CliSubprocessProvider("agy", {}, "", 10)
    assert backend.complete(prompt, threading.Event()) == "OK"
    for raw in ["", "secret", '{"event":"result","result":{"status":"ERROR"}}']:
        with pytest.raises(cli.Failed, match="Invalid CLI response"):
            cli._agy_response(raw)
