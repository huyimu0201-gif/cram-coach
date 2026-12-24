"""Process-level safeguards for trusted executables. No shell, minimal environment."""

from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor, wait
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time

SERIAL = threading.Lock()
PRESETS = {
    "doubao": ["--permission-mode", "ask_always", "-p", "-"],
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
        "--print",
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


def executable(name):
    command = shutil.which(name)
    if not command:
        raise Failed("CLI executable unavailable")
    path = Path(command)
    if path.suffix.lower() == ".cmd":
        return npm_entry(path)
    path = path.resolve()
    if path.suffix.lower() in (".bat", ".cmd", ".ps1") or (
        os.name == "nt" and path.suffix.lower() != ".exe"
    ):
        raise Failed("CLI executable unavailable")
    return [str(path)]


def environment(extra):
    keys = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG", *extra]
    return {k: os.environ[k] for k in keys if k in os.environ} | {"PYTHONUTF8": "1"}


def doctor(cancel=None):
    cancel = cancel or threading.Event()
    result = {}
    for name, args in PRESETS.items():
        needed = [a for a in args if a.startswith("-") and a != "-"]
        found = []
        info = result[name] = dict(
            available=False,
            flags=found,
            security="仅目录隔离" if name == "doubao" else "只读沙箱",
        )
        try:
            if cancel.is_set():
                break
            backend = CliSubprocessProvider(name, {}, "", 12)
            help_args = ["exec", "--help"] if name == "codex" else ["--help"]
            output = backend.probe(help_args, cancel)
            found.extend(
                a
                for a in needed
                if re.search(r"(?<![\w-])" + re.escape(a) + r"(?![\w-])", output)
            )
            info["available"] = found == needed
            if name == "doubao" and info["available"]:
                info["verified"] = False
                status = backend.probe(["auth", "status", "--verify"], cancel)
                info["verified"] = bool(
                    re.search(r"已通过验证|已登录|logged in|verified", status, re.I)
                    and not re.search(
                        r"未登录|失败|not logged in|not verified", status, re.I
                    )
                )
        except (OSError, UnicodeError, subprocess.SubprocessError, Failed):
            pass
    return result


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


def invoke(args, stdin, cwd, env, timeout, cancel, probe=False):
    deadline = time.monotonic() + timeout
    with (
        subprocess.Popen(
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd,
            env=env,
            shell=False,
            start_new_session=os.name != "nt",
            creationflags=FLAGS,
        ) as proc,
        ThreadPoolExecutor(max_workers=1) as pool,
    ):
        # Windows writes stdin synchronously even when communicate has a timeout.
        # Monitor the writer independently so a tool that never reads can be killed.
        transfer = pool.submit(proc.communicate, stdin)
        while not transfer.done():
            if cancel.is_set() or time.monotonic() >= deadline:
                kill(proc)
                raise Failed("Cancelled" if cancel.is_set() else "CLI timeout")
            wait([transfer], timeout=0.1)
        out, err = transfer.result()
        if proc.returncode:
            # Classify stderr without forwarding any of it (may contain keys, prompts, paths).
            if re.search(rb"login|unauth|authenticat|401|sign in", err, re.I):
                raise Failed("CLI authentication required")
            raise Failed(f"CLI failed (exit {proc.returncode})")
        return (out + (err if probe else b"")).decode("utf-8", "replace")


class CliSubprocessProvider:
    def __init__(self, name, cfg, model, timeout):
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

    def probe(self, args, cancel):
        return self._run("", cancel, args)

    def complete(self, prompt, cancel):
        return self._run(prompt, cancel)

    def _run(self, prompt, cancel, probe_args=None):
        deadline = time.monotonic() + self.timeout
        while not SERIAL.acquire(timeout=0.1):
            if cancel.is_set():
                raise Failed("Cancelled")
            if time.monotonic() >= deadline:
                raise Failed("CLI timeout")
        try:
            if cancel.is_set():
                raise Failed("Cancelled")
            with tempfile.TemporaryDirectory(
                prefix="coach-", ignore_cleanup_errors=self.name == "doubao"
            ) as tmp:
                cwd = Path(tmp) / "work"
                cwd.mkdir()
                cfg = self.cfg
                mode = cfg.get("input_mode", "stdin")
                args = list(cfg.get("args", []))
                if probe_args is not None:
                    args = probe_args
                elif self.name in PRESETS:
                    if self.model:
                        if self.model.startswith("-"):
                            raise Failed("Invalid CLI model")
                        at = 1 if self.name == "codex" else 0
                        args[at:at] = ["--model", self.model]
                stdin = prompt.encode("utf8")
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
                command = [*executable(cfg["command"]), *args]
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
                    )
                # A Doubao helper may briefly keep the empty Windows cwd open.
                if os.name == "nt" and self.name == "doubao":
                    for _ in range(10):
                        try:
                            cwd.rmdir()
                            break
                        except PermissionError:
                            time.sleep(0.05)
                return ANSI.sub("", text) if cfg.get("strip_ansi", True) else text
        finally:
            SERIAL.release()
