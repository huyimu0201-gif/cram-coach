"""Private local checkpoints. Keep the live database and its WAL in place."""

from contextlib import closing
from datetime import UTC, date, datetime, timedelta
import logging
import os
from pathlib import Path
import re
import secrets
import sqlite3
from tempfile import NamedTemporaryFile
from threading import Lock
from time import monotonic

RETENTION = timedelta(days=7)
_NAME = re.compile(
    r"study-([0-9]{4}-[0-9]{2}-[0-9]{2})(?:-(manual|undo)-([0-9a-f]{16}))?\.sqlite"
)
_states = {}
_locks = tuple(Lock() for _ in range(32))
_log = logging.getLogger(__name__)
ACTIONS = {"backup_health", "snapshot_list", "snapshot_create", "snapshot_restore"}


def due(data, today):
    state = _states.get(data)
    return not state or state["day"] != today or monotonic() >= state["retry"]


def _folder(data):
    folder = data / "backups"
    if folder.is_symlink() or folder.resolve() != folder:
        raise ValueError("Invalid backup directory")
    folder.mkdir(mode=0o700, exist_ok=True)
    return folder


def _entries(folder):
    for path in folder.iterdir():
        match = _NAME.fullmatch(path.name)
        if not match or path.is_symlink() or not path.is_file():
            continue
        try:
            day = date.fromisoformat(match[1])
        except ValueError:
            continue
        yield path, day, match[2] or "daily"


def _describe(path, day, kind):
    stat = path.stat()
    return dict(
        snapshot_id=path.stem.removeprefix("study-"),
        day=day.isoformat(),
        kind=kind,
        bytes=stat.st_size,
        created_at=datetime.fromtimestamp(stat.st_mtime, UTC).isoformat(),
    )


def _open_snapshot(path):
    if path.is_symlink() or path.resolve() != path or not path.is_file():
        raise ValueError("Invalid checkpoint")
    # A checkpoint is self-contained, never replay foreign WAL or journal files.
    src = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        src.row_factory = sqlite3.Row
        src.execute("PRAGMA trusted_schema=OFF")
        src.execute("PRAGMA query_only=ON")
        return src
    except Exception:
        src.close()
        raise


def _signature(path):
    info = path.stat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _verify(path):
    with closing(_open_snapshot(path)) as src:
        if (
            not src.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='courses'"
            ).fetchone()
            or src.execute("PRAGMA quick_check").fetchone()[0] != "ok"
        ):
            raise ValueError("Invalid daily backup")


def _publish(db, target):
    if db.in_transaction:
        raise ValueError("Backup requires a free connection")
    with NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        staging = Path(tmp.name)
    try:
        with closing(sqlite3.connect(staging)) as dest:
            db.backup(dest)
            dest.execute("PRAGMA journal_mode=DELETE")
            if dest.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise ValueError("Invalid checkpoint")
        try:
            if os.name == "nt":
                staging.rename(target)
            else:
                os.link(staging, target)
        except FileExistsError:
            # Another process published the same day's snapshot first.
            if not target.is_file() or target.is_symlink():
                raise
    finally:
        staging.unlink(missing_ok=True)


def daily_backup(db, data, today, *, force=False):
    """Fail visibly and retry later, without blocking study on a disk error."""
    data = Path(data).resolve()
    lock = _locks[hash(data) % len(_locks)]
    if not lock.acquire(blocking=force):
        return False
    try:
        if not force and not due(data, today):
            return _states[data]["error_code"] is None
        now = datetime.now(UTC)
        error = None
        signature = None
        try:
            if db.in_transaction:
                raise ValueError("Backup requires a free connection")
            folder = _folder(data)
            target = folder / f"study-{today}.sqlite"
            if not target.exists():
                _publish(db, target)
            else:
                _verify(target)
            signature = _signature(target)
            for path, day, _ in _entries(folder):
                if day <= today - RETENTION:
                    path.unlink(missing_ok=True)
            if db.execute(
                "SELECT 1 FROM course_trash WHERE expires_at<=? LIMIT 1",
                (now.isoformat(),),
            ).fetchone():
                with db:
                    db.execute(
                        "DELETE FROM course_trash WHERE expires_at<=?",
                        (now.isoformat(),),
                    )
        except Exception as exc:
            error = type(exc).__name__
            _log.warning(
                "NaiWa Coach daily backup failed (%s). Retrying in 60s.", error
            )
        if len(_states) >= 512:
            _states.pop(next(iter(_states)))
        _states[data] = dict(
            day=today,
            last_attempt_at=now.isoformat(),
            signature=signature,
            error_code=error,
            retry=monotonic() + 60 if error else float("inf"),
        )
        return error is None
    finally:
        lock.release()


def _list(data, today):
    return sorted(
        (
            _describe(path, day, kind)
            for path, day, kind in _entries(_folder(data))
            if today - RETENTION < day <= today
        ),
        key=lambda row: row["created_at"],
        reverse=True,
    )


def health(data, today=None):
    data = Path(data).resolve()
    today = today or date.today()
    state = _states.get(data, {})
    error = state.get("error_code")
    try:
        items = _list(data, today)
    except (OSError, ValueError) as exc:
        items = []
        error = error or type(exc).__name__
    daily = [row for row in items if row["kind"] == "daily" and row["bytes"] > 0]
    if not error:
        try:
            target = data / "backups" / f"study-{today}.sqlite"
            if not any(row["day"] == today.isoformat() for row in daily):
                error = "missing_daily"
            elif state.get("signature") != _signature(target):
                _verify(target)
        except (OSError, sqlite3.Error, ValueError):
            error = "invalid_daily"
        if error and state:
            _states[data] = dict(state, error_code=error, retry=monotonic())
    return dict(
        healthy=not error,
        error_code=error,
        retention_days=RETENTION.days,
        last_attempt_at=state.get("last_attempt_at"),
        latest_daily=max((item["day"] for item in daily), default=None),
        snapshots=items,
    )


def _checkpoint(db, data, kind):
    day = date.today()
    target = _folder(data) / f"study-{day}-{kind}-{secrets.token_hex(8)}.sqlite"
    _publish(db, target)
    return _describe(target, day, kind)


def undo_checkpoint(db, data):
    """Copy the committed library while the restoring writer holds its reservation."""
    if not db.in_transaction:
        raise ValueError("Missing restore transaction")
    data = Path(data).resolve()
    # SQLite's backup API needs a separate reader during BEGIN IMMEDIATE.
    live = (data / "study.sqlite").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(live, uri=True)) as reader:
        return _checkpoint(reader, data, "undo")["snapshot_id"]


def _restore(db, data, snapshot_id):
    from . import snapshots

    # Bind the selection to the local inventory. Never interpret a client path.
    today = date.today()
    selected = next(
        (
            path
            for path, day, _ in _entries(_folder(data))
            if today - RETENTION < day <= today and path.stem[6:] == snapshot_id
        ),
        None,
    )
    if selected is None:
        raise LookupError("Unknown or expired snapshot")
    db.execute("BEGIN IMMEDIATE")
    snapshots._check_scope(db, None)
    try:
        with closing(_open_snapshot(selected)) as src:
            if not src.execute(
                "SELECT 1 FROM sqlite_master WHERE name='courses' AND type='table'"
            ).fetchone():
                raise ValueError("Invalid snapshot")
            undo = undo_checkpoint(db, data)
            # Only copy known rows, in one transaction. Existing readers and pool
            # handles keep the same database file and see the commit atomically.
            result = snapshots._replace(src, db, None, None, True, False)
    except sqlite3.Error as exc:
        raise ValueError("Unable to restore snapshot") from exc
    return result | dict(snapshot_id=snapshot_id, undo_snapshot_id=undo)


def dispatch(db, data, action, args):
    data = Path(data).resolve()
    if action == "snapshot_restore":
        if args.get("confirm") is not True:
            raise ValueError("Explicit confirmation required")
        return _restore(db, data, args["snapshot_id"])
    if action == "snapshot_create":
        return dict(ok=True, snapshot=_checkpoint(db, data, "manual"))
    if action == "backup_health" and args.get("retry") is True:
        daily_backup(db, data, date.today(), force=True)
    return health(data)
