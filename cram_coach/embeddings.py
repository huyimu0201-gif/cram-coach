"""Optional semantic ranking. Nothing but hashes and floats is cached locally.

An explicit OpenAI-compatible embedding role may use the configured API.
Otherwise discovery only touches the configured loopback Ollama endpoint.
Remote calls never run inside a study database write transaction.
"""

from contextlib import closing
from contextvars import ContextVar
from dataclasses import dataclass
from functools import wraps
from hashlib import sha256
import http.client
from inspect import signature
from itertools import chain, islice
import json
import math
from pathlib import Path
import re
import sqlite3
import struct
import threading
from time import monotonic


_POLICY = ContextVar("retrieval_policy", default=(False, None, False, None))
_LOCAL = {}
_COOLDOWN = {}
_PROBE = threading.Lock()
_ACTIVE = threading.BoundedSemaphore(2)
_EMBED_MODEL = re.compile(
    r"(?:embed|(?:^|/)(?:bge-|all-minilm|e5-|multilingual-e5|gte-))", re.I
)
_BATCH = 16
_MAX_BYTES = 8 * 1024**2
_MAX_DIMS = 8192


def retrieval_policy(function):
    """Carry --offline and cancellation through nested lesson/evidence calls."""
    parameters = signature(function)

    @wraps(function)
    def guarded(*args, **kwargs):
        bound = parameters.bind_partial(*args, **kwargs).arguments
        options = bound.get("args", bound.get("kwargs", {}))
        offline, cancel, _, destination = _POLICY.get()
        # An empty destination keeps interactive searches local. Only the
        # endpoint displayed when the user opted in may see this request.
        if destination is None and "embedding_destination" in options:
            destination = options.get("embedding_destination") or ""
        token = _POLICY.set(
            (
                offline or bool(options.get("offline")),
                bound.get("cancel") or cancel,
                bound.get("action") in ("search", "search_evidence"),
                destination,
            )
        )
        try:
            return function(*args, **kwargs)
        finally:
            _POLICY.reset(token)

    return guarded


@dataclass(frozen=True, repr=False)
class _Route:
    provider: str
    model: str
    url: str
    key: str = ""
    revision: str = ""

    @property
    def namespace(self):
        return sha256(
            "\0".join((self.provider, self.url, self.model, self.revision)).encode()
        ).digest()


def _discover(url):
    from . import providers

    target = providers.endpoint(url, local=True)
    prefix = target.path.rstrip("/").removesuffix("/v1")
    now = monotonic()
    until, route = _LOCAL.get(url, (0, None))
    if until > now:
        return route
    if not _PROBE.acquire(timeout=0.05):
        return None
    try:
        until, route = _LOCAL.get(url, (0, None))
        if until > monotonic():
            return route
        result = providers._probe_json(target, prefix + "/api/tags", 0.04)
        route = None
        for entry in result.get("models", []):
            if not isinstance(entry, dict):
                continue
            name = entry.get("name") or entry.get("model")
            if not isinstance(name, str) or not providers.MODEL_ID_RE.fullmatch(name):
                continue
            # Avoid cloud-backed Ollama routes even if listed on localhost.
            if entry.get("remote_host") or re.search(r"[:-]cloud\b", name, re.I):
                continue
            if _EMBED_MODEL.search(name) or "embedding" in entry.get(
                "capabilities", []
            ):
                route = _Route(
                    "local", name, url, revision=str(entry.get("digest", ""))
                )
                break
        if len(_LOCAL) >= 32:
            _LOCAL.clear()
        _LOCAL[url] = (now + (180 if route else 20), route)
        return route
    finally:
        _PROBE.release()


def _route(data):
    from . import providers

    conf = providers.config(data)
    values = providers._settings(conf)
    provider = values["embedding_provider"]
    model = values["embedding_model"]
    if provider == "offline":
        return None
    if provider == "openai":
        if not model:
            return None
        url = values["base_url"]
        target = providers.endpoint(url, local=False)
        key = providers._key(conf, url)
        if not key and target.hostname not in ("127.0.0.1", "::1", "localhost"):
            return None
        return _Route("openai", model, url, key)
    url = values["local_url"]
    if re.search(r"[:-]cloud\b", model, re.I):
        return None
    return _Route("local", model, url) if model else _discover(url)


def _unit(row):
    if (
        not isinstance(row, (list, tuple))
        or not 1 <= len(row) <= _MAX_DIMS
        or any(type(n) not in (int, float) for n in row)
    ):
        raise ValueError("Invalid vector")
    norm = math.hypot(*row)
    if not math.isfinite(norm) or norm == 0:
        raise ValueError("Invalid vector")
    return tuple(n / norm for n in row)


def _request(route, texts, timeout):
    """Bounded batch transport, no redirects or environment proxy forwarding."""
    from . import providers

    local = route.provider == "local"
    target = providers.endpoint(route.url, local=local)
    prefix = target.path.rstrip("/")
    path = (
        prefix.removesuffix("/v1") + "/api/embed" if local else prefix + "/embeddings"
    )
    client = (
        http.client.HTTPSConnection
        if target.scheme == "https"
        else http.client.HTTPConnection
    )
    headers = {"Content-Type": "application/json"}
    if not local and route.key:
        headers["Authorization"] = "Bearer " + route.key
    payload = json.dumps(
        {"input": texts, "model": route.model}, ensure_ascii=False
    ).encode()
    with closing(client(target.hostname, target.port, timeout=timeout)) as conn:
        conn.request("POST", path, payload, headers)
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("Embedding service unavailable")
        raw = response.read(_MAX_BYTES + 1)
        if len(raw) > _MAX_BYTES:
            raise ValueError("Embedding response too large")
        result = json.loads(raw)
    if not isinstance(result, dict):
        raise ValueError("Invalid response")
    if local:
        values = result.get("embeddings")
    else:
        rows = result.get("data")
        if not isinstance(rows, list) or any(not isinstance(r, dict) for r in rows):
            raise ValueError("Invalid response")
        # Compatible gateways may return rows out of order. Never associate a
        # vector with the wrong source, even on a malformed partial response.
        by_index = {r.get("index", i): r.get("embedding") for i, r in enumerate(rows)}
        if len(rows) != len(texts) or set(by_index) != set(range(len(texts))):
            raise ValueError("Invalid embedding order")
        values = [by_index[i] for i in range(len(rows))]
    if not isinstance(values, list) or len(values) != len(texts):
        raise ValueError("Wrong number of embeddings")
    vectors = [_unit(v) for v in values]
    if len({len(v) for v in vectors}) != 1:
        raise ValueError("Inconsistent vector dimensions")
    return vectors


def _cache(data):
    folder = data / "cache"
    folder.mkdir(mode=0o700, exist_ok=True)
    path = folder / "embeddings.sqlite"
    if folder.resolve() != folder or path.is_symlink() or path.resolve() != path:
        raise ValueError("Invalid cache location")
    if not path.exists():
        path.touch(mode=0o600, exist_ok=True)
    cache = sqlite3.connect(path, timeout=0.05)
    try:
        cache.execute("PRAGMA trusted_schema=OFF")
        cache.execute(
            "CREATE TABLE IF NOT EXISTS vectors(key BLOB PRIMARY KEY, value BLOB)"
        )
        return cache
    except sqlite3.Error:
        cache.close()
        raise


def _chunks(db, course):
    rows = db.execute(
        """SELECT p.id,p.body FROM active_pages p
        WHERE p.course=? AND p.body IS NOT NULL AND p.body!=''
        AND NOT EXISTS(SELECT 1 FROM paper_sealed s WHERE s.page_id=p.id)
        ORDER BY p.id""",
        (course,),
    )
    for pid, body in rows:
        # Overlap preserves definitions straddling passage boundaries. No
        # filename, enclosing directory, private answer field or model key.
        for start in range(0, len(body), 960):
            text = body[start : start + 1056].strip()
            if text:
                yield pid, text, start
            if start + 1056 >= len(body):
                break


def _read(cache, keys):
    marks = ",".join("?" for _ in keys)
    vectors = {}
    for key, raw in cache.execute(
        f"SELECT key,value FROM vectors WHERE key IN ({marks})", keys
    ):
        if (
            isinstance(raw, bytes)
            and 0 < len(raw) <= 4 * _MAX_DIMS
            and not len(raw) % 4
        ):
            vectors[key] = struct.unpack(f"<{len(raw) // 4}f", raw)
    return vectors


def _fetch(cache, route, ids, missing, cancel, deadline):
    from .providers import response_cache
    from .providers.cli import Failed

    identity = ("vectors", cache.execute("PRAGMA database_list").fetchone()[2], *ids)
    try:
        with response_cache._flight(identity, cancel):
            # Another request may have paid for precisely this batch meanwhile.
            vectors = _read(cache, ids)
            ids = [key for key in ids if key not in vectors]
            if not ids or deadline - monotonic() < 0.05:
                return vectors
            if not _ACTIVE.acquire(timeout=0.05):
                return vectors
            try:
                result = _request(
                    route,
                    [missing[key] for key in ids],
                    max(0.01, deadline - monotonic()),
                )
            finally:
                _ACTIVE.release()
            with cache:
                cache.executemany(
                    "INSERT OR REPLACE INTO vectors VALUES(?,?)",
                    ((k, struct.pack(f"<{len(v)}f", *v)) for k, v in zip(ids, result)),
                )
                cache.execute(
                    """DELETE FROM vectors WHERE rowid<=
                    (SELECT max(rowid)-32768 FROM vectors)"""
                )
            vectors.update(zip(ids, result))
            return vectors
    except Failed:
        return {}


def _rank(cache, route, pages, query, cancel, passages):
    scores, query_vector = {}, None
    namespace = route.namespace
    # Cache each successful batch. Long courses warm incrementally across
    # requests, without detached workers or a second study-database writer.
    deadline = monotonic() + 3
    entries = chain([(None, query, 0)], pages)
    while batch := list(islice(entries, 128)):
        if cancel and cancel.is_set():
            return {}
        keys = [sha256(namespace + text.encode()).digest() for _, text, _ in batch]
        vectors = _read(cache, keys)
        missing = {
            key: text for key, (_, text, _) in zip(keys, batch) if key not in vectors
        }
        pending = iter(missing)
        while ids := list(islice(pending, _BATCH)):
            if cancel and cancel.is_set():
                return {}
            if deadline - monotonic() < 0.05:
                break
            vectors.update(_fetch(cache, route, ids, missing, cancel, deadline))
        for key, (pid, _, offset) in zip(keys, batch):
            vector = vectors.get(key)
            if pid is None:
                query_vector = vector
            elif vector and query_vector and len(vector) == len(query_vector):
                cosine = sum(a * b for a, b in zip(vector, query_vector))
                if 0.4 <= cosine <= 1.001 and cosine > scores.get(pid, 0.0):
                    scores[pid] = cosine
                    passages[pid] = offset
    best = max(scores.values(), default=0)
    return {
        pid: scores[pid]
        for pid in sorted(scores, key=lambda p: (-scores[p], p))[:32]
        if scores[pid] >= best - 0.2
    }


def rank(db, course, query, *, passages=None):
    offline, cancel, allow_read, destination = _POLICY.get()
    if (
        offline
        or (cancel and cancel.is_set())
        or (db.in_transaction and not allow_read)
    ):
        return {}
    database = db.execute("PRAGMA database_list").fetchone()[2]
    if not database:
        return {}
    route = None
    try:
        data = Path(database).resolve().parent
        route = _route(data)
        if not route or _COOLDOWN.get(route.namespace, 0) > monotonic():
            return {}
        if route.provider == "openai" and destination not in (None, route.url):
            return {}
        pages = _chunks(db, course)
        first = next(pages, None)
        if not first:
            return {}
        with closing(_cache(data)) as cache:
            return _rank(
                cache,
                route,
                chain([first], pages),
                query[:500],
                cancel or threading.Event(),
                passages if passages is not None else {},
            )
    except (
        OSError,
        sqlite3.Error,
        ValueError,
        TypeError,
        OverflowError,
        RecursionError,
        http.client.HTTPException,
    ):
        if route:
            if len(_COOLDOWN) >= 32:
                _COOLDOWN.clear()
            _COOLDOWN[route.namespace] = monotonic() + 15
        return {}
