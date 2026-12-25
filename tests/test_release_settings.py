"""Custom CLI settings, draft discovery and manual update routing."""

import os
from unittest.mock import Mock

import pytest

from cram_coach import __version__, providers, service, updates


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    for key in list(os.environ):
        if key.startswith("CRAM_COACH_"):
            monkeypatch.delenv(key)


@pytest.mark.parametrize("name", providers.PRESETS)
def test_saved_cli_path_used_for_requests(tmp_path, monkeypatch, name):
    key = name + "_path"
    assert providers.settings(tmp_path)[key] == ""
    path = str(tmp_path / "工具 dir" / name)
    saved = service.handle(tmp_path, "save", values={key: path, "core": name})
    assert saved[key] == path and saved["current_version"] == __version__
    backend = Mock()
    backend.return_value.complete.return_value = "ok"
    monkeypatch.setattr(providers, "CliSubprocessProvider", backend)
    assert providers.run(tmp_path, "test", {})["provider"] == name
    assert backend.call_args.kwargs["custom_path"] == path


@pytest.mark.parametrize(
    "value",
    [
        False,
        None,
        1,
        "codex",
        "~/bin/codex",
        "C:codex",
        r"\\host\share\codex",
        "//host/share/codex",
        r"\\?\C:\codex",
        r"\/host/share/codex",
    ],
)
def test_reject_nonlocal_path(value):
    with pytest.raises(ValueError):
        providers.validate({"codex_path": value})


@pytest.mark.parametrize("control", ["\0", "\n", "\t", "\x7f", "\x85"])
def test_reject_control(tmp_path, control):
    with pytest.raises(ValueError):
        providers.validate({"agy_path": str(tmp_path / ("agy" + control))})


def test_draft_paths_do_not_persist(tmp_path, monkeypatch):
    probe = Mock(return_value={})
    monkeypatch.setattr(providers, "cli_doctor", probe)
    monkeypatch.setattr(providers, "_ollama", lambda url: {})
    monkeypatch.setattr(providers, "_openai_models", lambda *args: {})
    saved = str(tmp_path / "saved" / "codex")
    draft = str(tmp_path / "draft" / "codex")
    other = str(tmp_path / "claude")
    providers.save(tmp_path, {"codex_path": saved, "claude_path": other})
    config = tmp_path / "config.toml"
    before = config.read_bytes()
    service.model(tmp_path, "doctor", cli_paths={"codex": draft})
    assert probe.call_args.kwargs["cli_paths"] == {
        "codex": draft,
        "claude": other,
        "doubao": "",
        "agy": "",
    }
    service.handle(tmp_path, "doctor", cli_paths={"codex": ""})
    assert probe.call_args.kwargs["cli_paths"]["codex"] == ""
    service.handle(tmp_path, "doctor")
    assert probe.call_args.kwargs["cli_paths"]["codex"] == saved
    assert config.read_bytes() == before
    for invalid in ([], {"other": draft}, {"agy": "relative"}):
        with pytest.raises(ValueError):
            service.handle(tmp_path, "doctor", cli_paths=invalid)
    assert probe.call_count == 3


def test_update_explicit_only(tmp_path, monkeypatch):
    check = Mock(return_value={"has_update": False})
    monkeypatch.setattr(updates, "check_update", check)
    assert service.handle(tmp_path, "settings")["current_version"] == __version__
    check.assert_not_called()
    assert service.handle(tmp_path, "check_update") == check.return_value
    check.assert_called_once_with()
    assert not list(tmp_path.iterdir())
