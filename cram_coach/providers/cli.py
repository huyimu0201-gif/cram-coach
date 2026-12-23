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
    "codex": ["exec", "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check"],
    "agy": ["--sandbox", "--mode", "plan", "--disable-slash-commands", "--print"],
}
SYSTEM = Path(os.environ.get("SYSTEMROOT", "")) / "System32"
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))")


class Failed(Exception):
    """Only fixed, non-sensitive messages reach the UI."""


def executable(name):
    command = shutil.which(
        name + ".exe" if os.name == "nt" and name in PRESETS else name
    )
    if not command or Path(command).suffix.lower() in (".bat", ".cmd", ".ps1"):
        raise Failed("CLI executable unavailable")
    return str(Path(command).resolve())


def doctor():
    result = {}
    for name, args in PRESETS.items():
        needed = [a for a in args if a.startswith("--")]
        found = []
        try:
            r = subprocess.run(
                [executable(name), *(["exec"] if name == "codex" else []), "--help"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=12,
                shell=False,
                creationflags=FLAGS,
            )
            output = (r.stdout + r.stderr).decode("utf-8", "replace")
            found = [a for a in needed if a in output]
            ready = r.returncode == 0 and found == needed
        except (OSError, subprocess.SubprocessError, Failed):
            ready = False
        result[name] = dict(available=ready, flags=found)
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


def invoke(args, stdin, cwd, env, timeout, cancel):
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
        return out.decode("utf-8", "replace")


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

    def complete(self, prompt, cancel):
        while not SERIAL.acquire(timeout=0.1):
            if cancel.is_set():
                raise Failed("Cancelled")
        try:
            if cancel.is_set():
                raise Failed("Cancelled")
            with tempfile.TemporaryDirectory(prefix="coach-") as tmp:
                cwd = Path(tmp) / "work"
                cwd.mkdir()
                cfg = self.cfg
                mode = cfg.get("input_mode", "stdin")
                args = list(cfg.get("args", []))
                if self.name in PRESETS:
                    if self.model:
                        at = 0 if self.name == "agy" else 1
                        args[at:at] = ["--model", self.model]
                    if self.name == "codex":
                        args.append("-")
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
                keys = [
                    "PATH",
                    "SYSTEMROOT",
                    "WINDIR",
                    "TEMP",
                    "TMP",
                    "LANG",
                    *cfg.get("env_passthrough", []),
                ]
                env = {k: os.environ[k] for k in keys if k in os.environ}
                env["PYTHONUTF8"] = "1"
                command = [executable(cfg["command"]), *args]
                with readonly(cwd):
                    text = invoke(command, stdin, cwd, env, self.timeout, cancel)
                return ANSI.sub("", text) if cfg.get("strip_ansi", True) else text
        finally:
            SERIAL.release()
