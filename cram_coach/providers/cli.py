"""Process-level safeguards for trusted executables. No shell, minimal environment."""

from contextlib import contextmanager
from concurrent.futures import FIRST_EXCEPTION, ThreadPoolExecutor, wait
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import tomllib

from .capabilities import (
    EFFORT_LEVELS,
    MODEL_ID_RE,
    infer_model_capabilities,
    model_summary,
    normalize_effort,
)

SERIAL = threading.Lock()
PRESETS = {
    "doubao": ["--permission-mode", "ask_always", "--output-format", "text", "-p", "-"],
    "claude": [
        "--print",
        "--restricted",
        "--tools",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--permission-mode",
        "plan",
        "--no-session-persistence",
    ],
    "codex": [
        "exec",
        "--sandbox",
        "read-only",
        "--ephemeral",
        "--skip-git-repo-check",
        "--ignore-user-config",
        "--no-subagents",
        "-",
    ],
    "agy": [
        "--sandbox",
        "--mode",
        "plan",
        "--disable-slash-commands",
        "--no-server",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--print",
        "",  # agy requires a value even when the actual input arrives as NDJSON.
    ],
}
SYSTEM = Path(os.environ.get("SYSTEMROOT", "")) / "System32"
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))")


class Failed(Exception):
    """Only fixed, non-sensitive messages reach the UI."""


def npm_entry(shim):
    """Read the literal npm entry only. Never interpret batch instructions."""
    if shim.is_symlink() or shim.stat().st_size > 16384:
        raise Failed("Invalid npm shim")
    raw = shim.read_text("utf-8-sig")
    matches = re.findall(
        r'"(?:%dp0%|%~dp0)[\\/]?(node_modules[\\/][\w@./\\-]+)"[ \t]+%\*[ \t]*$',
        raw,
        re.M | re.I | re.ASCII,
    )
    if len(matches) != 1:
        raise Failed("Invalid npm shim")
    parts = re.split(r"[\\/]", matches[0])
    if any(not part or part.endswith(".") for part in parts):
        raise Failed("Invalid npm entry")
    root = shim.resolve().parent
    target = root.joinpath(*parts).resolve()
    if not target.is_relative_to(root / "node_modules") or not target.is_file():
        raise Failed("Invalid npm entry")
    if target.suffix.lower() == ".exe" and target.stem.lower() == shim.stem.lower():
        return [str(target)]  # Native Claude Code npm distribution
    if target.suffix.lower() not in (".js", ".cjs", ".mjs"):
        raise Failed("Invalid npm entry")
    node = root / "node.exe"
    if not node.is_file():
        node = Path(shutil.which("node.exe" if os.name == "nt" else "node") or "")
    if not node.is_file() or node.name.lower() not in ("node.exe", "node"):
        raise Failed("Node executable unavailable")
    return [str(node), str(target)]


def _doubao_runtime():
    """@bytedance/doubao-cli v2 stores the native binary outside the npm tree."""
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
    elif sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return (
        base
        / "doubao_cli/app/current"
        / ("doubao.exe" if os.name == "nt" else "doubao")
    )


def _local_path(value):
    from . import validate_cli_path

    try:
        validate_cli_path(value)
    except ValueError:
        raise Failed("Invalid CLI path") from None


def executable(name, custom_path=""):
    _local_path(custom_path)
    command = custom_path or shutil.which(name)
    if not command and name == "doubao":
        command = shutil.which(str(_doubao_runtime()))
    if not command:
        raise Failed("CLI executable unavailable")
    path = Path(command)
    if custom_path and path.name.lower() not in (name, name + ".exe", name + ".cmd"):
        raise Failed("Invalid CLI filename")
    if not path.is_file():
        raise Failed("CLI executable unavailable")
    _local_path(str(path.resolve()))
    if os.name == "nt" and custom_path and not path.suffix:
        # where.exe can list npm's POSIX shim ahead of the Windows launcher.
        path = path.with_suffix(".cmd")
        if not path.is_file():
            raise Failed("CLI executable unavailable")
        _local_path(str(path.resolve()))
    if path.suffix.lower() == ".cmd":
        entry = npm_entry(path)
        for part in entry:
            _local_path(str(Path(part).resolve()))
        return entry
    path = path.resolve()
    if path.suffix.lower() in (".bat", ".cmd", ".ps1") or (
        os.name == "nt" and path.suffix.lower() != ".exe"
    ):
        raise Failed("CLI executable unavailable")
    if not os.access(path, os.X_OK):
        raise Failed("CLI executable unavailable")
    return [str(path)]


def environment(extra):
    keys = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG", *extra]
    return {k: os.environ[k] for k in keys if k in os.environ} | {"PYTHONUTF8": "1"}


CODEX_LEVELS = ("low", "medium", "high", "xhigh")
CLAUDE_LEVELS = ("low", "medium", "high", "max")
_effort_probe_lock = threading.Lock()
_probed_levels = {}


def _read_metadata(path, limit):
    """Read only bounded regular configuration files, ignoring malformed installs."""
    try:
        if (
            not path.is_absolute()
            or path.drive.startswith("\\\\")
            or path.is_symlink()
            or not path.is_file()
            or path.stat().st_size > limit
        ):
            return {}
        with path.open("rb") as stream:
            raw = stream.read(limit + 1)
        if len(raw) <= limit:
            parse = tomllib.loads if path.suffix == ".toml" else json.loads
            data = parse(raw.decode("utf-8-sig"))
            if isinstance(data, dict):
                return data
    except (OSError, ValueError, RecursionError, OverflowError):
        pass
    return {}


def _model_id(value):
    return value if isinstance(value, str) and MODEL_ID_RE.fullmatch(value) else ""


def _codex_models():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    config = _read_metadata(home / "config.toml", 512 * 1024)
    default = _model_id(config.get("model"))
    cache = _read_metadata(home / "models_cache.json", 8 * 1024 * 1024)
    entries = cache.get("models")
    models = {default: {}} if default else {}
    hidden = set()
    if not isinstance(entries, list):
        entries = []
    for item in entries:
        if not isinstance(item, dict):
            continue
        model = _model_id(item.get("slug")) or _model_id(item.get("id"))
        if str(item.get("visibility", "")).lower() in ("hide", "hidden"):
            hidden.add(model)
            continue
        if model:
            levels = item.get("supported_reasoning_levels")
            models.setdefault(model, {})
            if isinstance(levels, list):
                models[model]["supported_reasoning_levels"] = levels
    details = []
    for model in models or ("gpt-5.4", "gpt-5-codex"):
        if model in hidden:
            continue
        detail = infer_model_capabilities(
            model, provider="codex", raw_entry=models.get(model)
        )
        if not models:
            detail["source"] = "preset"
        if model == default:
            effort = config.get("model_reasoning_effort", "")
            if effort in EFFORT_LEVELS:
                detail["default_effort"] = normalize_effort(
                    effort, detail["effort_levels"]
                )
        details.append(detail)
    summary = model_summary(details, default)
    if not default and config.get("model_reasoning_effort") in EFFORT_LEVELS:
        summary["default_effort"] = normalize_effort(
            config["model_reasoning_effort"], summary["effort_levels"]
        )
    return summary


def _claude_models(flags):
    config = _read_metadata(Path.home() / ".claude" / "settings.json", 128 * 1024)
    default = _model_id(config.get("model"))
    details = []
    for model in dict.fromkeys((default, "sonnet", "opus", "haiku")):
        if not model:
            continue
        detail = infer_model_capabilities(model, provider="claude")
        if model != default:
            detail["source"] = "preset"
        if "--effort" not in flags or "haiku" in model.lower():
            detail.update(effort_levels=[], supports_effort=False, default_effort="")
        elif detail["supports_effort"]:
            detail["effort_levels"] = list(CLAUDE_LEVELS)
        details.append(detail)
    return model_summary(details, default)


def _has_flag(output, flag):
    return bool(re.search(r"(?<![\w-])" + re.escape(flag) + r"(?![\w-])", output))


def _help_models(name, output, config):
    """Only use explicit local hints. Both model-list commands can require login."""
    levels = []
    for line in output.splitlines():
        if _has_flag(line, "--effort"):
            levels = [v for v in EFFORT_LEVELS[1:] if _has_flag(line, v)]
            if levels:
                break
    models = {}
    default = _model_id(config.get("model")) or _model_id(config.get("defaultModel"))
    if _has_flag(output, "--model"):
        if default:
            models[default] = {}
        entries = config.get("models")
        if isinstance(entries, list):
            for entry in entries:
                raw = entry if isinstance(entry, dict) else {"id": entry}
                model = _model_id(raw.get("id"))
                if model:
                    models[model] = raw
        for choices in re.findall(
            r"--model\s+(?:\{([^}]+)\}|\[choices: ([^\]]+)\])", output
        ):
            for value in re.split(r"[,|]", choices[0] or choices[1]):
                model = _model_id(value.strip())
                if model:
                    models.setdefault(model, {})
    details = []
    for model, raw in models.items():
        allowed = raw.get("effort_levels", raw.get("supported_reasoning_levels"))
        if isinstance(allowed, list):
            allowed = [i.get("effort") if isinstance(i, dict) else i for i in allowed]
        else:
            allowed = levels
        entry = {
            "supported_reasoning_levels": [v for v in levels if v in allowed],
            "default_effort": config.get("effort")
            if model == default
            else raw.get("default_effort"),
        }
        details.append(infer_model_capabilities(model, provider=name, raw_entry=entry))
    info = model_summary(details, default)
    if not details:
        info.update(effort_levels=levels, supports_effort=bool(levels))
    return info


def _agy_split(model):
    base, _, level = model.rpartition("-")
    if level in ("low", "medium", "high", "xhigh") and _model_id(base):
        return base, level
    return model, ""


def _agy_summary(details, default):
    groups, variants = {}, {}
    default_base, default_level = _agy_split(_model_id(default))
    for item in details:
        base, level = _agy_split(item["id"])
        groups.setdefault(base, item)
        if level:
            variants.setdefault(base, {})[level] = item["id"]
        elif "orchestrator" in base.lower().split("-"):
            groups[base] = dict(
                item, supports_effort=False, effort_levels=[], default_effort=""
            )
    for base, ids in variants.items():
        levels = [level for level in EFFORT_LEVELS if level in ids]
        preferred = default_level if base == default_base else ""
        if preferred not in ids:
            preferred = "medium" if "medium" in ids else levels[0]
        groups[base] = dict(
            groups[base],
            id=base,
            effort_levels=levels,
            supports_effort=True,
            default_effort=preferred,
            effort_models={level: ids[level] for level in levels},
        )
    return model_summary(groups.values(), default_base)


def agy_wire_model(model, effort, custom_path=""):
    """Use one real model ID without also passing --effort."""
    base, suffix = _agy_split(model)
    _, _, variants = _probed_levels.get(("agy", custom_path), ({}, (), {}))
    if base in variants:
        ids, default = variants[base]
        level = normalize_effort(effort, ids) or suffix
        return ids.get(level, ids[default]), ""
    if suffix or "orchestrator" in model.lower().split("-"):
        return model, ""
    return model, effort


def _agy_models(output):
    settings = Path.home() / ".gemini" / "antigravity-cli" / "settings.json"
    config = _read_metadata(settings, 128 * 1024)
    # AGY accepts the custom model's key as --model. Never expose its endpoint.
    custom = config.get("customModelsConfig")
    if config.get("modelProvider") == "gemini" and isinstance(custom, dict):
        aliases = custom.get("customModels")
        if isinstance(aliases, dict):
            models = config.get("models")
            config["models"] = (models if isinstance(models, list) else []) + [
                key for key, entry in aliases.items() if isinstance(entry, dict)
            ]
    info = _help_models("agy", output, config)
    if info["model_details"]:
        return _agy_summary(
            info["model_details"], config.get("model") or config.get("defaultModel")
        )
    return info


def _doubao_models(output):
    # Offline hints remain useful when account discovery is unavailable.
    cache = _doubao_runtime().parents[2] / "models_cache.json"
    return _help_models("doubao", output, _read_metadata(cache, 512 * 1024))


def _cache_levels(name, info):
    levels = {d["id"]: tuple(d["effort_levels"]) for d in info["model_details"]}
    levels[""] = levels.get(info["default_model"], tuple(info["effort_levels"]))
    variants = {
        d["id"]: (d["effort_models"], d["default_effort"])
        for d in info["model_details"]
        if d.get("effort_models")
    }
    _probed_levels[name] = (levels, tuple(info["effort_levels"]), variants)


def _ensure_effort(name, custom_path, cancel, deadline):
    # Probe before acquiring SERIAL: probe() itself uses the sandboxed _run path.
    while not _effort_probe_lock.acquire(timeout=0.1):
        if cancel.is_set():
            raise Failed("Cancelled")
        if time.monotonic() >= deadline:
            raise Failed("CLI timeout")
    try:
        if cancel.is_set():
            raise Failed("Cancelled")
        key = (name, custom_path)
        if key in _probed_levels:
            return
        timeout = min(4, deadline - time.monotonic())
        if timeout <= 0:
            raise Failed("CLI timeout")
        try:
            output = CliSubprocessProvider(
                name, {}, "", timeout, custom_path=custom_path
            ).probe(["--help"], cancel)
        except (OSError, UnicodeError, subprocess.SubprocessError, Failed):
            if cancel.is_set():
                raise Failed("Cancelled") from None
            # A transient probe failure should not block a normal completion.
            return
        if cancel.is_set():
            raise Failed("Cancelled")
        _cache_levels(key, _probe_models(name, output))
    finally:
        _effort_probe_lock.release()


def _probe_models(name, output):
    if name == "agy":
        return _agy_models(output)
    if name == "doubao":
        return _doubao_models(output)
    return _claude_models(["--effort"] if _has_flag(output, "--effort") else [])


_LOGIN = {
    "codex": "codex login",
    "claude": "claude auth login",
    "agy": "agy login",
    "doubao": "doubao login",
}
_STATUS = {
    "codex": ["login", "status"],
    "claude": ["auth", "status", "--json"],
    "agy": ["login", "--status"],
    "doubao": ["auth", "status"],
}
_LIST = {"agy": ["models"], "doubao": ["model", "list", "--json"]}
_SIGN_IN = re.compile(
    r"not (?:logged|signed) in|unauth|sign in|\blogin\b|\b401\b|未登录|请.*登录|登录失效",
    re.I,
)


def _account_command(backend, args, cancel):
    """Only fixed read-only subcommands run against the real CLI profile."""
    if cancel.is_set():
        raise Failed("Cancelled")
    name = backend.name
    command = (
        executable(name, backend.custom_path)
        if backend.custom_path
        else executable(name)
    )
    env = environment(
        [
            *backend.cfg["env_passthrough"],
            "XDG_DATA_HOME",
            "XDG_CONFIG_HOME",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "NO_PROXY",
            "http_proxy",
            "https_proxy",
            "no_proxy",
        ]
    )
    env.update(CI="1", BROWSER="none", NO_COLOR="1", TERM="dumb")
    with tempfile.TemporaryDirectory(
        prefix="coach-status-", ignore_cleanup_errors=True
    ) as tmp:
        with readonly(Path(tmp)):
            output = invoke(
                [*command, *args],
                None,
                Path(tmp),
                env,
                15 if args == _LIST.get(name) else 4,
                cancel,
                account=True,
            )
    return ANSI.sub("", output).strip()


def _account_models(name, text, info):
    try:
        data = json.loads(text)
    except ValueError:
        if name != "agy":
            return {}
        # AGY prints ID<TAB>display label. Older versions may emit bare IDs.
        lines = [
            line.partition("\t")[0].strip()
            for line in text.splitlines()
            if line.strip()
        ]
        data = (
            [line for line in lines if _model_id(line)]
            if all(not re.search(r"\s", line) for line in lines)
            else re.findall(r"(?im)^\s*(?:model[_ ]?)?id\s*[:=]\s*(\S+)\s*$", text)
        )
    if isinstance(data, dict):
        if data.get("is_error"):
            return {}
        data = data.get("result", data)
    if isinstance(data, dict):
        data = data.get("models")
    if not isinstance(data, list):
        return {}
    default = info.get("default_model")
    for detail in info["model_details"]:
        if detail["id"] == default and detail.get("effort_models"):
            default = detail["effort_models"][detail["default_effort"]]
    details = {}
    for item in data:
        entry = item if isinstance(item, dict) else {"id": item}
        model = _model_id(
            entry.get("id") or entry.get("model_id") or entry.get("modelId")
        )
        if not model:
            continue
        levels = entry.get("efforts", entry.get("effort_levels"))
        if not isinstance(levels, list):
            levels = [] if name == "agy" else info["effort_levels"]
        raw = dict(
            supported_reasoning_levels=levels,
            default_effort=entry.get("default_effort"),
        )
        details[model] = infer_model_capabilities(model, provider=name, raw_entry=raw)
        if entry.get("is_default") is True:
            default = model
    if name == "agy" and details:
        return _agy_summary(details.values(), default)
    return model_summary(details.values(), default) if details else {}


def _account_info(backend, help_text, info, cancel):
    name = backend.name
    try:
        status = _account_command(backend, _STATUS[name], cancel)
        if name == "claude" and not status.startswith("{") and _SIGN_IN.search(status):
            info["auth_status"] = "unauthenticated"
            return
        if name == "claude":
            logged = json.loads(status)
            if isinstance(logged, dict) and type(logged.get("loggedIn")) is bool:
                info["auth_status"] = (
                    "authenticated" if logged["loggedIn"] else "unauthenticated"
                )
        elif _SIGN_IN.search(status) and not re.search(
            r"login successful|logged in as|登录成功", status, re.I
        ):
            info["auth_status"] = "unauthenticated"
        elif name == "agy" or re.search(
            r"logged in|signed in|authenticated|登录成功|已登录", status, re.I
        ):
            info["auth_status"] = "authenticated"
        if info["auth_status"] != "authenticated" or name not in _LIST:
            return
        if not re.search(
            r"(?m)^\s*"
            + _LIST[name][0]
            + (r"\s+list" if name == "doubao" else "")
            + r"\s",
            help_text,
        ):
            return
        try:
            text = _account_command(backend, _LIST[name], cancel)
        except (Failed, subprocess.TimeoutExpired, TimeoutError) as exc:
            if not cancel.is_set() and (
                not isinstance(exc, Failed) or str(exc) == "CLI timeout"
            ):
                info["models_timeout"] = True
                return
            raise
        if not text.startswith(("{", "[")) and _SIGN_IN.search(text):
            info["auth_status"] = "unauthenticated"
            return
        models = _account_models(name, text, info)
        if models:
            info.update(models)
        elif _SIGN_IN.search(text):
            info["auth_status"] = "unauthenticated"
    except Failed as exc:
        if "authentication required" in str(exc):
            info["auth_status"] = "unauthenticated"
    except (OSError, ValueError, RecursionError, subprocess.SubprocessError):
        pass


def _probe_cli(name, custom_path, cancel):
    args = PRESETS[name]
    needed = [a for a in args if a.startswith("-") and a != "-"]
    found = []
    info = dict(
        available=False,
        auth_status="unknown",
        login_command=_LOGIN[name],
        flags=found,
        security="仅目录隔离" if name == "doubao" else "只读沙箱",
        **model_summary([]),
    )
    if name == "doubao":
        info["verified"] = False
    key = (name, custom_path)
    _probed_levels.pop(key, None)
    try:
        if cancel.is_set():
            return info
        backend = CliSubprocessProvider(name, {}, "", 4, custom_path=custom_path)
        help_args = ["exec", "--help"] if name == "codex" else ["--help"]
        output = backend.probe(help_args, cancel)

        found.extend(a for a in needed if _has_flag(output, a))
        info["available"] = found == needed
        found.extend(
            flag
            for flag in (
                "--model",
                "--effort",
                "--reasoning-effort",
                "--reasoning_effort",
                "--model-reasoning-effort",
                "--thinking",
                "--reasoning",
                "--thinking-effort",
                "--thinking-level",
                "--reasoning-level",
            )
            if _has_flag(output, flag)
        )
        if name == "codex":
            info["image"] = _has_flag(output, "--image")
            info.update(_codex_models())
        else:
            info.update(_probe_models(name, output))
        if name == "agy" and "stream-json" not in output:
            info["available"] = False
        if info["available"]:
            _cache_levels(key, info)
            # Older AGY versions may have an interactive-only login command.
            if name == "agy":
                if not re.search(r"(?m)^\s*login\s", output):
                    return info
                if not _has_flag(
                    backend.probe(["login", "--help"], cancel), "--status"
                ):
                    return info
            elif name == "codex":
                if not re.search(r"(?im)^\s*usage:", output):
                    return info
                if not re.search(
                    r"(?m)^\s*status\s", backend.probe(["login", "--help"], cancel)
                ):
                    return info
            elif not re.search(r"(?m)^\s*auth\s", output):
                return info
            _account_info(backend, output, info, cancel)
            _cache_levels(key, info)
    except (OSError, UnicodeError, subprocess.SubprocessError, Failed):
        pass
    return info


def doctor(cancel=None, cli_paths=None):
    cancel = cancel or threading.Event()
    with ThreadPoolExecutor(max_workers=len(PRESETS)) as pool:
        jobs = {
            name: pool.submit(_probe_cli, name, (cli_paths or {}).get(name, ""), cancel)
            for name in PRESETS
        }
        return {name: job.result() for name, job in jobs.items()}


@contextmanager
def readonly(folder):
    if os.name == "nt":

        def acl(*args):
            subprocess.run(
                [str(SYSTEM / "icacls.exe"), str(folder), *args],
                check=True,
                capture_output=True,
                shell=False,
                creationflags=FLAGS,
                timeout=8,
            )

        acl("/deny", "*S-1-1-0:(WD,AD,WEA,WA)")
        try:
            yield
        finally:
            acl("/remove:d", "*S-1-1-0")
    else:
        folder.chmod(0o500)
        try:
            yield
        finally:
            folder.chmod(0o700)


def kill(proc):
    if os.name == "nt" and getattr(proc, "_terminate_tree", lambda: False)():
        proc.wait()
        return
    if os.name == "nt":
        try:
            subprocess.run(
                [str(SYSTEM / "taskkill.exe"), "/PID", str(proc.pid), "/T", "/F"],
                shell=False,
                timeout=5,
                capture_output=True,
                creationflags=FLAGS,
            )
        except (OSError, subprocess.SubprocessError):
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    if proc.poll() is None:
        proc.kill()
    proc.wait()


@contextmanager
def _child_group(proc):
    """Keep a Windows child tree addressable even after its root exits."""
    if os.name != "nt":
        yield
        return
    import ctypes
    from ctypes.wintypes import HANDLE

    kernel = ctypes.WinDLL("kernel32")
    kernel.CreateJobObjectW.restype = HANDLE
    group = HANDLE(kernel.CreateJobObjectW(None, None))
    try:
        assigned = group and kernel.AssignProcessToJobObject(
            group, HANDLE(proc._handle)
        )
        if assigned:
            proc._terminate_tree = lambda: kernel.TerminateJobObject(group, 1)
        yield
    finally:
        proc._terminate_tree = None
        if group:
            kernel.CloseHandle(group)


def invoke(
    args, stdin, cwd, env, timeout, cancel, probe=False, on_delta=None, *, account=False
):
    deadline = time.monotonic() + timeout
    with (
        subprocess.Popen(
            args,
            stdin=subprocess.DEVNULL if account else subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd,
            env=env,
            shell=False,
            start_new_session=os.name != "nt",
            creationflags=FLAGS,
        ) as proc,
        ThreadPoolExecutor(max_workers=3) as pool,
        _child_group(proc),
    ):

        def write():
            if account:
                return
            try:
                with proc.stdin:
                    if stdin:
                        proc.stdin.write(stdin)
            except BrokenPipeError:
                pass

        def read(pipe, emit=None):
            output = bytearray()
            while line := pipe.readline(8 * 1024 * 1024 + 1):
                if len(output) + len(line) > 8 * 1024 * 1024:
                    raise Failed("CLI response too large")
                output.extend(line)
                if emit and not cancel.is_set():
                    emit(line.decode("utf-8", "replace"))
            return bytes(output)

        # Drain both pipes while writing: even a blocked stdin must be cancellable.
        writer = pool.submit(write)
        stdout = pool.submit(read, proc.stdout, None if probe else on_delta)
        stderr = pool.submit(read, proc.stderr)
        pending = {writer, stdout, stderr}
        try:
            while pending or proc.poll() is None:
                if cancel.is_set() or time.monotonic() >= deadline:
                    raise Failed("Cancelled" if cancel.is_set() else "CLI timeout")
                if pending:
                    done, pending = wait(
                        pending, timeout=0.04, return_when=FIRST_EXCEPTION
                    )
                    for future in done:
                        future.result()
                else:
                    cancel.wait(0.02)
        except BaseException:
            kill(proc)
            raise
        out, err = stdout.result(), stderr.result()
        if account and proc.returncode:
            if (
                args[-2:] == ["login", "--status"]
                and proc.returncode == 1
                or _SIGN_IN.search((out + err).decode("utf8", "replace"))
            ):
                raise Failed("CLI authentication required")
            raise Failed("CLI status unavailable")
        if account and not out.strip() and "status" in args:
            out = err
        if proc.returncode:
            # Classify stderr without forwarding any of it (may contain keys, prompts, paths).
            if re.search(rb"login|unauth|authenticat|401|sign in", err, re.I):
                raise Failed("CLI authentication required")
            raise Failed(f"CLI failed (exit {proc.returncode})")
        return (out + (err if probe else b"")).decode("utf-8", "replace")


def _agy_response(text):
    """Discard progress, conversation IDs and diagnostics, even on failures."""
    try:
        event = json.loads(text.rstrip().splitlines()[-1])
    except (ValueError, IndexError):
        raise Failed("Invalid CLI response") from None
    if isinstance(event, dict) and event.get("event") == "result":
        result = event.get("result")
        if isinstance(result, dict) and result.get("status") == "SUCCESS":
            response = result.get("response")
            if isinstance(response, str):
                return response.strip()
    raise Failed("Invalid CLI response")


class CliSubprocessProvider:
    def __init__(self, name, cfg, model, timeout, effort="", *, custom_path=""):
        self.custom_path = custom_path
        self.cfg = (
            cfg
            if name == "cli"
            else dict(
                command=name,
                args=PRESETS[name],
                env_passthrough=[
                    "HOME",
                    "USERPROFILE",
                    "APPDATA",
                    "LOCALAPPDATA",
                    "CODEX_HOME",
                    "HOMEDRIVE",
                    "HOMEPATH",
                ],
            )
        )
        self.timeout = float(self.cfg.get("timeout", timeout))
        if not 0 < self.timeout <= 900:
            raise Failed("Invalid timeout")
        self.model = model
        self.name = name
        if effort not in EFFORT_LEVELS:
            raise Failed("Invalid reasoning effort")
        self.effort = effort

    def probe(self, args, cancel):
        return self._run("", cancel, args)

    def complete(self, prompt, cancel, *, image=None, on_delta=None):
        return self._run(prompt, cancel, image=image, on_delta=on_delta)

    def _run(self, prompt, cancel, probe_args=None, image=None, on_delta=None):
        deadline = time.monotonic() + self.timeout
        key = (self.name, self.custom_path)
        model, effort = self.model, self.effort
        if (
            probe_args is None
            and self.name in {"claude", "agy", "doubao"}
            and effort
            and key not in _probed_levels
            and not (self.name == "agy" and _model_id(model) and _agy_split(model)[1])
        ):
            _ensure_effort(self.name, self.custom_path, cancel, deadline)
            if time.monotonic() >= deadline:
                raise Failed("CLI timeout")
        while probe_args is None and not SERIAL.acquire(timeout=0.1):
            if cancel.is_set():
                raise Failed("Cancelled")
            if time.monotonic() >= deadline:
                raise Failed("CLI timeout")
        try:
            if cancel.is_set():
                raise Failed("Cancelled")
            helper = self.name in {"doubao", "agy"}
            with tempfile.TemporaryDirectory(
                prefix="coach-", ignore_cleanup_errors=helper
            ) as tmp:
                cwd = Path(tmp) / "work"
                cwd.mkdir()
                cfg = self.cfg
                mode = cfg.get("input_mode", "stdin")
                args = list(cfg.get("args", []))
                if probe_args is not None:
                    args = probe_args
                elif self.name in PRESETS:
                    if model and not _model_id(model):
                        raise Failed("Invalid CLI model")
                    if self.name == "agy" and model:
                        model, effort = agy_wire_model(model, effort, self.custom_path)
                    if model:
                        at = 1 if self.name == "codex" else 0
                        args[at:at] = ["--model", model]
                    if effort:
                        levels, channel, _ = _probed_levels.get(key, ({}, (), {}))
                        fallback = CODEX_LEVELS if self.name == "codex" else channel
                        resolved = normalize_effort(effort, levels.get(model, fallback))
                        if resolved and self.name == "codex":
                            args[1:1] = ["-c", f"model_reasoning_effort={resolved}"]
                        elif resolved and (
                            self.name != "claude" or "haiku" not in self.model.lower()
                        ):
                            args[:0] = ["--effort", resolved]
                if image is not None:
                    params = (
                        ["--image", "{image}"]
                        if self.name == "codex"
                        else cfg.get("image_args")
                    )
                    if (
                        mode not in ("stdin", "file")
                        or not isinstance(params, list)
                        or params.count("{image}") != 1
                        or not all(isinstance(a, str) for a in params)
                    ):
                        raise Failed("CLI vision unavailable")
                    mime, raw = image
                    ext = {"image/jpeg": ".jpg", "image/png": ".png"}[mime]
                    picture = Path(tmp) / ("question" + ext)
                    picture.write_bytes(raw)
                    picture.chmod(0o600)
                    at = len(args) - 1 if args[-1:] == ["-"] else len(args)
                    args[at:at] = [
                        str(picture) if a == "{image}" else a for a in params
                    ]
                stdin = prompt.encode("utf8")
                if self.name == "agy" and probe_args is None:
                    event = {"event": "user", "message": {"content": prompt}}
                    stdin = json.dumps(event, ensure_ascii=False).encode("utf8") + b"\n"
                if mode in ("arg", "file"):
                    key = "{file}" if mode == "file" else "{prompt}"
                    if mode == "file":
                        path = Path(tmp) / "input.txt"
                        path.write_bytes(stdin)
                        path.chmod(0o600)
                        value = str(path)
                    else:
                        value = prompt
                    if key not in args:
                        args.append(key)
                    args = [value if a == key else a for a in args]
                    stdin = None
                elif mode != "stdin":
                    raise Failed("Invalid CLI input mode")
                env = environment(cfg.get("env_passthrough", []))
                command = (
                    executable(cfg["command"], self.custom_path)
                    if self.custom_path
                    else executable(cfg["command"])
                )
                if self.name == "doubao" and sys.platform.startswith("linux"):
                    env.update(environment(["XDG_DATA_HOME"]))
                if self.name == "agy":
                    env.update(CI="1", BROWSER="none")
                if probe_args is not None:
                    # Keep even help commands away from account state and credentials.
                    env = (
                        environment([])
                        | dict.fromkeys(
                            (
                                "HOME",
                                "USERPROFILE",
                                "APPDATA",
                                "LOCALAPPDATA",
                                "CODEX_HOME",
                            ),
                            str(cwd),
                        )
                        | {"CI": "1", "BROWSER": "none", "NO_COLOR": "1"}
                    )
                    if self.name == "doubao":
                        # The npm launcher looks inside the real profile for the
                        # native runtime. Run its help with a disposable profile.
                        if (
                            Path(command[-1])
                            .as_posix()
                            .lower()
                            .endswith("/@bytedance/doubao-cli/scripts/run.cjs")
                        ):
                            command = executable("doubao", str(_doubao_runtime()))
                        home = Path(tmp) / "profile"
                        home.mkdir()
                        env["USERPROFILE"] = str(home)
                        if os.name == "nt":
                            for var, folder in (
                                ("LOCALAPPDATA", "Local"),
                                ("APPDATA", "Roaming"),
                            ):
                                target = home / "AppData" / folder
                                target.mkdir(parents=True)
                                env[var] = str(target)
                        else:
                            env["XDG_DATA_HOME"] = str(home)
                            if sys.platform == "darwin":
                                env["HOME"] = str(home)
                command = [*command, *args]

                def publish(line):
                    if cfg.get("strip_ansi", True):
                        line = ANSI.sub("", line)
                    if line:
                        on_delta(line)

                with readonly(cwd):
                    if cancel.is_set():
                        raise Failed("Cancelled")
                    text = invoke(
                        command,
                        stdin,
                        cwd,
                        env,
                        deadline - time.monotonic(),
                        cancel,
                        probe=probe_args is not None,
                        # agy stdout is private protocol traffic, not answer text.
                        on_delta=publish if on_delta and self.name != "agy" else None,
                    )
                # A helper may briefly keep the empty Windows cwd open.
                if os.name == "nt" and helper:
                    for _ in range(10):
                        try:
                            cwd.rmdir()
                            break
                        except PermissionError:
                            time.sleep(0.05)
                if self.name == "agy" and probe_args is None:
                    text = _agy_response(text)
                    if on_delta and not cancel.is_set():
                        publish(text)
                return ANSI.sub("", text) if cfg.get("strip_ansi", True) else text
        finally:
            if probe_args is None:
                SERIAL.release()
