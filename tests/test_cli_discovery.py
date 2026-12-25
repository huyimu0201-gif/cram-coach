"""No user profile, executable, network or credentials are required."""

from contextlib import nullcontext
import json
from pathlib import Path
import threading

import pytest

from cram_coach.providers import cli


@pytest.fixture
def commands(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "custom"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(cli, "_probed_levels", {})
    monkeypatch.setattr(cli, "executable", lambda name: [name])
    monkeypatch.setattr(cli, "readonly", lambda cwd: nullcontext())
    (tmp_path / "custom").mkdir()
    (tmp_path / ".claude").mkdir()
    calls = []

    def fake(args, stdin, cwd, env, timeout, cancel, probe, **kwargs):
        calls.append(args)
        name = args[0]
        if probe:
            assert args[1:] == (["exec", "--help"] if name == "codex" else ["--help"])
            assert 0 < timeout <= 4 and stdin == b""
            assert env["CI"] == "1" and env["CODEX_HOME"] == str(cwd)
            assert Path(env["HOME"]).is_relative_to(cwd.parent)
            extra = {
                "codex": "--image",
                "claude": "--effort",
                "agy": "--reasoning-effort",
                "doubao": "--thinking-level",
            }
            return " ".join([*cli.PRESETS[name], "--model", extra[name]])
        if name == "agy":
            return '{"event":"result","result":{"status":"SUCCESS","response":"ok"}}'
        return "ok"

    monkeypatch.setattr(cli, "invoke", fake)
    return calls


def test_help_only_and_local_metadata(commands, tmp_path, monkeypatch):
    root = tmp_path / "custom"
    (root / "config.toml").write_text(
        'model="gpt-5"\nmodel_reasoning_effort="high"\n[profiles.other]\nmodel="ignored"'
    )
    (root / "models_cache.json").write_text(
        json.dumps(
            {
                "models": [
                    {"id": "o3"},
                    {
                        "slug": "gpt-5",
                        "supported_reasoning_levels": [{"effort": "high"}],
                    },
                    {"id": "o3"},
                    {"slug": "--invalid"},
                    {"slug": "two words"},
                ]
            }
        )
    )
    (root / "auth.json").write_text("private")
    (tmp_path / ".claude" / "settings.json").write_text(
        '{"model":"claude-opus-4","env":{"model":"ignored"}}'
    )
    opened = []
    original = Path.open

    def record(path, *args, **kwargs):
        opened.append(path.name)
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", record)
    report = cli.doctor()
    assert sorted(opened) == ["config.toml", "models_cache.json", "settings.json"]
    assert len(commands) == 4 and all(info["available"] for info in report.values())
    codex = report["codex"]
    assert codex["models"] == ["gpt-5", "o3"]
    assert codex["image"] and codex["default_model"] == "gpt-5"
    assert codex["default_effort"] == "high"
    assert codex["model_details"][0]["effort_levels"] == ["high"]
    assert all(d["source"] == "detected" for d in codex["model_details"])
    claude = report["claude"]
    assert claude["models"] == ["claude-opus-4", "sonnet", "opus", "haiku"]
    assert claude["effort_levels"] == ["low", "medium", "high", "max"]
    assert claude["model_details"][1]["source"] == "preset"
    assert not claude["model_details"][-1]["supports_effort"]
    assert not report["doubao"]["verified"]
    assert "--thinking-level" in report["doubao"]["flags"]
    assert "--reasoning-effort" in report["agy"]["flags"]
    for name in ("doubao", "agy"):
        assert "--model" in report[name]["flags"] and not report[name]["models"]
    cli.CliSubprocessProvider("codex", {}, "gpt-5", 5, "xhigh").complete(
        "test", threading.Event()
    )
    assert commands[-1][1:4] == ["exec", "-c", "model_reasoning_effort=high"]


def test_oversize_metadata_and_invalid_toml(commands, tmp_path):
    root = tmp_path / "custom"
    (root / "config.toml").write_text("model = [")
    (root / "models_cache.json").write_bytes(
        b'{"models":[{"slug":"ignored"}]}' + b" " * (8 * 1024 * 1024)
    )
    (tmp_path / ".claude" / "settings.json").write_bytes(
        b'{"model":"ignored"}' + b" " * 131072
    )
    report = cli.doctor()
    for name in ("codex", "claude"):
        assert report[name]["models"]
        assert all(d["source"] == "preset" for d in report[name]["model_details"])
    assert report["codex"]["effort_levels"] == ["low", "medium", "high", "xhigh"]


@pytest.mark.parametrize(
    "name,model,extra",
    [
        ("claude", "opus", ["--effort", "high"]),
        ("claude", "haiku", []),
        ("codex", "gpt-5", ["-c", "model_reasoning_effort=xhigh"]),
        ("agy", "custom", []),
        ("doubao", "custom", []),
    ],
)
def test_cli_args_preserve_sandbox(commands, name, model, extra):
    cli.doctor()
    backend = cli.CliSubprocessProvider(name, {}, model, 5, effort="xhigh")
    assert backend.complete("test", threading.Event()) == "ok"
    expected = cli.PRESETS[name].copy()
    at = int(name == "codex")
    expected[at:at] = [*extra, "--model", model]
    assert commands[-1] == [name, *expected]


def test_claude_cold_start_probes_once_and_injects_effort(commands):
    for _ in range(2):
        backend = cli.CliSubprocessProvider("claude", {}, "opus", 5, effort="high")
        assert backend.complete("test", threading.Event()) == "ok"
    assert commands[0] == ["claude", "--help"]
    assert len(commands) == 3
    for args in commands[1:]:
        assert args == [
            "claude",
            "--effort",
            "high",
            "--model",
            "opus",
            *cli.PRESETS["claude"],
        ]


def test_claude_cold_start_retries_transient_help_failure(commands, monkeypatch):
    invoke = cli.invoke

    def fail_once(args, *args_rest, **kwargs):
        if not commands and args == ["claude", "--help"]:
            commands.append(args)
            raise cli.Failed("CLI timeout")
        return invoke(args, *args_rest, **kwargs)

    monkeypatch.setattr(cli, "invoke", fail_once)
    backend = cli.CliSubprocessProvider("claude", {}, "", 5, effort="high")
    for _ in range(3):
        assert backend.complete("hi", threading.Event()) == "ok"
    assert commands == [
        ["claude", "--help"],
        ["claude", *cli.PRESETS["claude"]],
        ["claude", "--help"],
        ["claude", "--effort", "high", *cli.PRESETS["claude"]],
        ["claude", "--effort", "high", *cli.PRESETS["claude"]],
    ]


def test_claude_empty_effort_or_unsupported_flag(commands, monkeypatch):
    backend = cli.CliSubprocessProvider("claude", {}, "opus", 5, effort="high")
    cli.CliSubprocessProvider("claude", {}, "opus", 5).complete(
        "test", threading.Event()
    )
    assert len(commands) == 1 and "--effort" not in commands[0]
    monkeypatch.setattr(
        cli.CliSubprocessProvider,
        "probe",
        lambda self, *_: " ".join(cli.PRESETS[self.name]),
    )
    assert not cli.doctor()["claude"]["supports_effort"]
    backend.complete("test", threading.Event())
    assert "--effort" not in commands[-1]


def test_cli_reject_invalid_options(commands):
    with pytest.raises(cli.Failed):
        cli.CliSubprocessProvider("codex", {}, "foo", 5, effort="ultra")
    with pytest.raises(cli.Failed):
        cli.CliSubprocessProvider("claude", {}, "--invalid", 5).complete(
            "test", threading.Event()
        )
    assert not commands


@pytest.mark.parametrize("logged_in", [True, False])
def test_manual_account_discovery(commands, monkeypatch, logged_in):
    from cram_coach import providers

    def help_only(self, args, cancel):
        return " ".join(cli.PRESETS[self.name]) + (
            "\nUsage: cli\n  status Show status\n  --status Check\n  auth status\n  login Sign in\n  models List models"
            "\n  model list List models\n--model ID\n--effort low|medium|high"
        )

    calls = []

    def invoke(args, stdin, cwd, env, timeout, cancel, *, account):
        assert account and stdin is None
        listing = args in (["agy", "models"], ["doubao", "model", "list", "--json"])
        assert timeout == (15 if listing else 4)
        assert env["CI"] == "1" and env["BROWSER"] == "none"
        name, *args = args
        calls.append((name, args))
        if args == cli._STATUS[name]:
            if name == "claude":
                return json.dumps({"loggedIn": logged_in, "email": "private.invalid"})
            if not logged_in:
                if name == "agy":
                    raise cli.Failed("CLI authentication required")
                return "Not logged in. Please login"
            return "Logged in"
        assert logged_in and args == cli._LIST[name]
        if name == "agy":
            return "model-a\tModel A (High)\nmodel-b\tModel B (Low)"
        return json.dumps(
            {
                "result": {
                    "models": [
                        {"id": "model-c", "efforts": ["medium"], "is_default": True},
                        {"id": "--bad"},
                    ]
                }
            }
        )

    monkeypatch.setattr(cli.CliSubprocessProvider, "probe", help_only)
    monkeypatch.setattr(cli, "invoke", invoke)
    result = cli.doctor()
    assert "private.invalid" not in repr(result)
    for name, command in {
        "codex": "codex login",
        "claude": "claude auth login",
        "agy": "agy login",
        "doubao": "doubao login",
    }.items():
        assert result[name]["available"] and result[name]["login_command"] == command
        assert result[name]["auth_status"] == (
            "authenticated" if logged_in else "unauthenticated"
        )
    if logged_in:
        assert result["agy"]["models"] == ["model-a", "model-b"]
        assert result["doubao"]["models"] == ["model-c"]
        assert result["doubao"]["model_details"][0]["effort_levels"] == ["medium"]
    else:
        assert len(calls) == 4 and not providers._recommend(result)
        result["agy"]["auth_status"] = "unknown"
        assert providers._recommend(result)["core"] == "agy"


def test_status_and_list_timeout(commands, monkeypatch):
    def status(backend, args, cancel):
        if args == ["login", "--status"]:
            return ""
        if backend.name == "doubao" and args == ["auth", "status"]:
            return "登录成功"
        raise cli.Failed("CLI timeout")

    monkeypatch.setattr(cli, "_account_command", status)
    monkeypatch.setattr(
        cli.CliSubprocessProvider,
        "probe",
        lambda self, args, cancel: " ".join(cli.PRESETS[self.name])
        + "\n  models List models\n  login Sign in\n  --status Check"
        + "\n  auth status\n  model list List models",
    )
    result = cli.doctor()
    assert (
        result["agy"]["auth_status"] == "authenticated" and not result["agy"]["models"]
    )
    assert result["codex"]["auth_status"] == "unknown" and result["codex"]["available"]
    assert result["agy"]["models_timeout"] is True
    assert result["doubao"]["available"] and result["doubao"]["models_timeout"]
    assert result["doubao"]["auth_status"] == "authenticated"
    assert not result["doubao"]["models"]
    assert "models_timeout" not in result["codex"]


def test_doubao_list_cancel_is_not_timeout(commands, monkeypatch):
    cancel = threading.Event()

    def command(backend, args, event):
        assert event is cancel
        if args == ["auth", "status"]:
            return "Logged in"
        assert args == ["model", "list", "--json"]
        event.set()
        raise cli.Failed("Cancelled")

    monkeypatch.setattr(cli, "_account_command", command)
    backend = cli.CliSubprocessProvider("doubao", {}, "", 4)
    info = {"auth_status": "unknown"}
    cli._account_info(backend, "  model list List models", info, cancel)
    assert cancel.is_set() and info == {"auth_status": "authenticated"}


def test_help_probes_overlap_without_chat_lock(commands, monkeypatch):
    barrier = threading.Barrier(len(cli.PRESETS), timeout=3)

    def probe(args, *rest, **kwargs):
        barrier.wait()
        return " ".join(cli.PRESETS[args[0]])

    monkeypatch.setattr(cli, "invoke", probe)
    with cli.SERIAL:
        assert all(item["available"] for item in cli.doctor().values())


def test_agy_variant_groups_dispatch_and_restart(commands, tmp_path):
    from cram_coach import providers

    text = "\n".join(
        [
            "alpha-xhigh\tAlpha (XHigh)",
            "alpha-low",
            "alpha-high",
            "alpha-low",
            "beta-medium",
            "beta-low",
            "gemini-pro-orchestrator",
            "gemini-pro-orchestrator-neon",
            "single-high",
            "--bad-high",
        ]
    )
    info = cli._account_models(
        "agy",
        text,
        {
            **cli.model_summary([]),
            "default_model": "alpha-high",
        },
    )
    assert info["models"] == [
        "alpha",
        "beta",
        "gemini-pro-orchestrator",
        "gemini-pro-orchestrator-neon",
        "single",
    ]
    assert (info["default_model"], info["default_effort"]) == ("alpha", "high")
    assert [d["effort_levels"] for d in info["model_details"]] == [
        ["low", "high", "xhigh"],
        ["low", "medium"],
        [],
        [],
        ["high"],
    ]
    assert info["model_details"][0]["effort_models"]["xhigh"] == "alpha-xhigh"
    cli._cache_levels(("agy", ""), info)
    for model, effort, expected in [
        ("alpha", "max", "alpha-xhigh"),
        ("alpha", "", "alpha-high"),
        ("alpha-high", "low", "alpha-low"),
        ("beta", "high", "beta-medium"),
        ("single", "", "single-high"),
        ("gemini-pro-orchestrator", "high", "gemini-pro-orchestrator"),
    ]:
        cli.CliSubprocessProvider("agy", {}, model, 4, effort).complete(
            "question", threading.Event()
        )
        assert commands[-1] == ["agy", "--model", expected, *cli.PRESETS["agy"]]

    providers.save(
        tmp_path,
        {
            "core": "agy",
            "core_model": "alpha",
            "core_effort": "low",
            "index_provider": "agy",
            "index_model": "beta",
            "index_effort": "medium",
        },
    )
    cli._probed_levels.clear()
    assert providers.settings(tmp_path)["index_model"] == "beta-medium"
    assert providers.run(tmp_path, "test", {})["provider"] == "agy"
    assert commands[-1] == ["agy", "--model", "alpha-low", *cli.PRESETS["agy"]]


def test_agy_local_variants_only(commands, tmp_path):
    settings = tmp_path / ".gemini/antigravity-cli/settings.json"
    settings.parent.mkdir(parents=True)
    settings.write_text('{"model":"alpha-high","models":["alpha-low","alpha-high"]}')
    info = cli._agy_models("--model ID\n--effort low|medium|high|max")
    assert info["models"] == ["alpha"]
    assert info["effort_levels"] == ["low", "high"]
    assert info["default_effort"] == "high"
    other = cli._account_models(
        "doubao", '["alpha-high","alpha-low"]', cli.model_summary([])
    )
    assert other["models"] == ["alpha-high", "alpha-low"]
