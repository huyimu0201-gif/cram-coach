"""Local-only CLI discovery and dispatch, with synthetic profiles and no subprocesses."""

from contextlib import nullcontext
import json
import os
from pathlib import Path
import threading

import pytest

from cram_coach.providers import cli


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    for key in ("HOME", "USERPROFILE", "LOCALAPPDATA", "XDG_DATA_HOME", "CODEX_HOME"):
        monkeypatch.setenv(key, str(tmp_path))
    monkeypatch.setattr(cli, "_probed_levels", {})
    monkeypatch.setattr(cli, "readonly", lambda folder: nullcontext())
    monkeypatch.setattr(cli.shutil, "which", lambda command: None)


def test_explicit_executable(tmp_path, monkeypatch):
    folder = tmp_path / "cli install"
    folder.mkdir()
    custom = folder / ("codex.exe" if os.name == "nt" else "codex")
    custom.touch(mode=0o700)
    monkeypatch.setattr(
        cli.shutil, "which", lambda command: pytest.fail("unexpected fallback")
    )
    assert cli.executable("codex", str(custom)) == [str(custom.resolve())]
    for invalid in (
        "codex",
        "//share/path/codex",
        str(custom) + "\n",
        str(tmp_path / "codex"),
    ):
        with pytest.raises(cli.Failed):
            cli.executable("codex", invalid)
    for filename in ("codex.bat", "codex.ps1", "other.exe", "codex.cmd"):
        path = folder / filename
        path.touch(mode=0o700)
        with pytest.raises(cli.Failed):
            cli.executable("codex", str(path))


def test_codex_large_cache(tmp_path):
    (tmp_path / "config.toml").write_text('model="preferred"')
    cache = {
        "models": [
            {"slug": "another"},
            {"slug": "internal", "visibility": "hide"},
            {"slug": "excluded", "visibility": "hidden"},
            {
                "slug": "preferred",
                "supported_reasoning_levels": [{"effort": "high"}, "low", {}, 3],
            },
        ]
    }
    (tmp_path / "models_cache.json").write_bytes(
        json.dumps(cache).encode() + b" " * 2**20
    )
    report = cli._codex_models()
    assert report["models"] == ["preferred", "another"]
    assert report["model_details"][0]["effort_levels"] == ["low", "high"]


@pytest.mark.parametrize("name", ["agy", "doubao"])
def test_safe_help_and_effort_dispatch(name, tmp_path, monkeypatch):
    cache = (
        tmp_path / ".gemini/antigravity-cli/settings.json"
        if name == "agy"
        else cli._doubao_runtime().parents[2] / "models_cache.json"
    )
    cache.parent.mkdir(parents=True)
    cache.write_text(
        json.dumps(
            {
                "model": "main",
                "effort": "medium",
                "models": [
                    "mini",
                    {"id": "main", "effort_levels": ["medium", "high"]},
                    "--unsafe",
                ],
            }
        )
    )
    custom = tmp_path / (name + (".exe" if os.name == "nt" else ""))
    custom.touch(mode=0o700)
    calls = []

    def fake(args, stdin, cwd, env, timeout, cancel, probe, **kwargs):
        assert args[0] == str(custom.resolve())
        calls.append(args[1:])
        if probe:
            assert args[1:] == ["--help"] and stdin == b""
            assert env["BROWSER"] == "none" and env["CI"] == "1"
            return (
                " ".join(cli.PRESETS[name])
                + "\n--model {mini,large}\n--effort none|low|medium|high|xhigh|max"
            )
        assert b"question" in stdin
        if name == "agy":
            return (
                '{"event":"result","result":{"status":"SUCCESS","response":"answer"}}'
            )
        return "answer"

    monkeypatch.setattr(cli, "invoke", fake)
    report = cli.doctor(cli_paths={name: str(custom)})[name]
    assert report["available"] and report["models"] == ["main", "mini", "large"]
    assert report["default_effort"] == "medium"
    assert report["effort_levels"] == ["low", "medium", "high", "xhigh", "max"]
    backend = cli.CliSubprocessProvider(
        name, {}, "main", 5, "max", custom_path=str(custom)
    )
    assert backend.complete("question", threading.Event()) == "answer"
    assert calls == [
        ["--help"],
        ["--effort", "high", "--model", "main", *cli.PRESETS[name]],
    ]


def test_agy_custom_model_keys_only(tmp_path):
    settings = tmp_path / ".gemini/antigravity-cli/settings.json"
    settings.parent.mkdir(parents=True)
    config = {
        "modelProvider": "gemini",
        "model": "preferred",
        "customModelsConfig": {
            "customModels": {
                "local-model": {
                    "modelName": "gemini-api://private.invalid/models/test"
                },
                "--invalid": {},
            }
        },
    }
    settings.write_text(json.dumps(config))
    result = cli._agy_models("--model ID\n--effort low|medium|high")
    assert result["models"] == ["preferred", "local-model"]
    assert "private.invalid" not in repr(result)


def test_doubao_npm_v2_isolated_help(tmp_path, monkeypatch):
    shim = tmp_path / "doubao.cmd"
    (tmp_path / "node.exe").touch()
    entry = tmp_path / "node_modules/@bytedance/doubao-cli/scripts/run.cjs"
    entry.parent.mkdir(parents=True)
    entry.touch()
    shim.write_text('"%dp0%/node_modules/@bytedance/doubao-cli/scripts/run.cjs" %*')
    binary = cli._doubao_runtime()
    binary.parent.mkdir(parents=True)
    binary.touch(mode=0o700)

    def fake(args, stdin, cwd, env, timeout, cancel, **kwargs):
        assert args == [str(binary.resolve()), "--help"]
        assert Path(env["USERPROFILE"]).parent == cwd.parent
        if os.name == "nt":
            assert (
                Path(env["LOCALAPPDATA"]) == Path(env["USERPROFILE"]) / "AppData/Local"
            )
            assert Path(env["LOCALAPPDATA"]).is_dir()
        return "-p - --permission-mode ask_always --output-format text --model <id> --effort none|minimal|low|high"

    monkeypatch.setattr(cli, "invoke", fake)
    if os.name == "nt":
        shim = shim.with_suffix("")
        shim.touch()
    result = cli.doctor(cli_paths={"doubao": str(shim)})["doubao"]
    assert result["available"] and not result["verified"]
    assert result["models"] == [] and result["effort_levels"] == ["low", "high"]
