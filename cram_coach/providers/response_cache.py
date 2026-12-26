"""Bounded, disposable response storage, separate from study data and backups."""

from contextlib import closing, contextmanager
from hashlib import sha256
import json
import logging
from pathlib import Path
import sqlite3
from threading import Lock
from time import time

from .cli import Failed

TTL = 30 * 86400
MAX_BYTES = 64 * 1024**2
MAX_ITEMS = 2048
_log = logging.getLogger(__name__)
_flights = {}
_guard = Lock()
_KEY = "task=? AND model=? AND source_hash=? AND prompt_hash=?"
_SCHEMA = """CREATE TABLE IF NOT EXISTS responses(
    task TEXT NOT NULL, model TEXT NOT NULL, source_hash TEXT NOT NULL, prompt_hash TEXT NOT NULL,
    response TEXT NOT NULL, created REAL NOT NULL, size INTEGER NOT NULL,
    PRIMARY KEY(task,model,source_hash,prompt_hash))"""


def digest(value):
    return sha256(
        json.dumps(
            value,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            default=str,
        ).encode()
    ).hexdigest()


def key(task, route, model, source, policy, target, effort, image):
    # The random fence nonce is a transport detail, never a semantic input.
    # Hash binary image content; identifiers and filename alone are insufficient.
    attachment = (image[0], sha256(image[1]).hexdigest()) if image is not None else None
    return (
        task,
        route + ":" + model,
        digest((source, attachment)),
        digest(("v1", policy, target, effort)),
    )


@contextmanager
def _flight(identity, cancel):
    """Serialize only identical calls. Waiters can cancel independently."""
    with _guard:
        group = _flights.setdefault(identity, [Lock(), 0])
        group[1] += 1
    try:
        while not group[0].acquire(timeout=0.05):
            if cancel.is_set():
                raise Failed("Cancelled")
        try:
            if cancel.is_set():
                raise Failed("Cancelled")
            yield
        finally:
            group[0].release()
    finally:
        with _guard:
            group[1] -= 1
            if not group[1]:
                del _flights[identity]


def _path(data):
    folder = Path(data).resolve() / "cache"
    path = folder / "llm.sqlite"
    if path.is_symlink() or folder.is_symlink() or path.resolve() != path:
        raise OSError("Unexpected cache path")
    return path


def _read(data, identity):
    try:
        path = _path(data)
        if path.is_file():
            with closing(
                sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.15)
            ) as db:
                db.execute("PRAGMA trusted_schema=OFF")
                row = db.execute(
                    f"SELECT response FROM responses WHERE {_KEY} AND created>?",
                    (*identity, time() - TTL),
                ).fetchone()
                if row and isinstance(row[0], str) and row[0].strip():
                    return row[0]
    except (OSError, sqlite3.Error) as exc:
        _log.debug("Local response cache read skipped (%s)", type(exc).__name__)
    return None


def _write(data, identity, text):
    try:
        path = _path(data)
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.touch(mode=0o600, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=0.3)) as db, db:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("BEGIN IMMEDIATE")
            db.execute(_SCHEMA)
            now = time()
            db.execute("DELETE FROM responses WHERE created<=?", (now - TTL,))
            db.execute(
                "INSERT OR REPLACE INTO responses VALUES(?,?,?,?,?,?,?)",
                (*identity, text, now, len(text.encode())),
            )
            db.execute(
                """DELETE FROM responses WHERE rowid IN (
                SELECT rowid FROM (
                    SELECT rowid, row_number() OVER w AS n, sum(size) OVER w AS used
                    FROM responses WINDOW w AS (ORDER BY created DESC, rowid DESC)
                ) WHERE n>? OR used>?)""",
                (MAX_ITEMS, MAX_BYTES),
            )
    except (OSError, sqlite3.Error) as exc:
        # Cache failures must never turn a paid, successful call into a retry.
        _log.debug("Local response cache write skipped (%s)", type(exc).__name__)


def _valid(text, task, source, instruction):
    if not isinstance(text, str) or not text.strip() or "\0" in text:
        return False
    if "<<<MATERIAL" in text or len(text.encode()) > 2_000_000:
        return False
    if "json" not in instruction.lower():
        return True
    from .. import cards

    try:
        result = cards.parse_json(text)
        if task == "generate" and "pages" in source:
            cards.validate_questions(result["questions"], source["pages"])
        elif task in ("teach", "rethink") and "pages" in source:
            cards.validate_card(result, source["pages"])
        elif task == "index" and "pages" in source:
            from ..ai_index import validate_batch

            validate_batch(result.get("concepts"), source["pages"])
        elif task == "merge" and "pages" in source:
            from ..indexing import _combine

            _combine({}, result.get("concepts"), {p["id"] for p in source["pages"]})
        elif task in ("page_recognize", "vision_transcribe"):
            return isinstance(result.get("text"), str) and bool(result["text"].strip())
        return bool(result)
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return False


def complete(data, identity, source, instruction, cancel, on_delta, generate):
    with _flight((Path(data).resolve(), *identity), cancel):
        saved = _read(data, identity)
        if saved is not None and _valid(saved, identity[0], source, instruction):
            if cancel.is_set():
                raise Failed("Cancelled")
            if on_delta:
                on_delta(saved)
            return saved, True
        text = generate()
        if not cancel.is_set() and _valid(text, identity[0], source, instruction):
            _write(data, identity, text)
        return text, False
