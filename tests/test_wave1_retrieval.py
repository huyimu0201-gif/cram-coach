"""Course-local retrieval and synthetic embedding transports on loopback."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from secrets import token_hex
import sqlite3
from threading import Barrier, Event, Thread

import pytest

from cram_coach import (
    db,
    embeddings,
    lexical,
    providers,
    retrieval,
    search,
    service,
    snapshots,
)


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    for key in os.environ.copy():
        if key.startswith(("CRAM_COACH_", "NAIWA_COACH_")):
            monkeypatch.delenv(key)
    monkeypatch.setenv("CRAM_COACH_EMBEDDING_PROVIDER", "offline")
    monkeypatch.setattr(embeddings, "_LOCAL", {})
    monkeypatch.setattr(embeddings, "_COOLDOWN", {})


def page(conn, text, *, course="A", title="", anchor="", fid=None):
    conn.execute("INSERT OR IGNORE INTO courses(name) VALUES(?)", (course,))
    pid = conn.execute(
        """INSERT INTO pages(course,file_id,filename,num,title,body,ocr,anchor)
        VALUES(?,?,'lesson.md',1,?,?,0,?)""",
        (course, fid, title, text, anchor),
    ).lastrowid
    conn.execute(
        "INSERT INTO idx(rowid,title,anchor,body) VALUES(?,?,?,?)",
        (pid, title, anchor, text),
    )
    return pid


def ids(conn, query, course="A"):
    return [p["id"] for p in search.search(conn, course, query)]


def test_chinese_pairs_outrank_shared_grams_and_mixed_scripts(tmp_path):
    with closing(db.connect(tmp_path)) as conn, conn:
        for i in range(16):
            page(conn, f"如何计算第{i}类面积问题")
        momentum = page(conn, "物体运动时的动量守恒。", title="动量")
        japanese = page(conn, "波動の振幅を調べる")
        korean = page(conn, "운동에너지와 보존")
        acronym = page(conn, "中英混排ＣＰＵハードウェア")
        page(conn, "Hosts and scripts are different.")
        page(conn, "动量与速度", course="B")
        assert ids(conn, "如何计算动量")[0] == momentum
        assert ids(conn, "动量") == [momentum]
        assert ids(conn, "波動") == [japanese]
        assert ids(conn, "에너지") == [korean]
        assert ids(conn, "cpu") == ids(conn, "CPUハード") == [acronym]
        assert not ids(conn, "OS") and not ids(conn, "IP")
        assert not ids(conn, '" * OR (NOT : ""')
        pages, _ = retrieval.recall(conn, "A", "请解释动量是什么")
        assert pages[0]["id"] == momentum


def test_profile_glossary_reload_is_local_bounded_and_optional(tmp_path, monkeypatch):
    db_dir = tmp_path / "one"
    other = tmp_path / "other"
    with closing(db.connect(db_dir)) as conn, conn:
        first = page(conn, "A ballistic curve.")
        second = page(conn, "A technical note.")
        angular = page(conn, "angular velocity")
        assert ids(conn, "角速度") == [angular]
        monkeypatch.setattr(lexical, "_DEFAULT_GLOSSARY", {})
        page(conn, "反复运动。量子\n反复运动 。\n量子")
        momentum = page(conn, "动 量")
        assert ids(conn, "动量") == [momentum]
        assert not ids(conn, "抛物线")
        path = db_dir / "glossary.tsv"
        path.write_text("# test\n抛物线\tballistic curve\n", encoding="utf-8-sig")
        assert ids(conn, "抛物线") == [first]
        with closing(db.connect(other)) as isolated, isolated:
            page(isolated, "A ballistic curve.")
            assert not ids(isolated, "抛物线")
        path.write_text("# test\n抛物线\ttechnical note\n", encoding="utf-8-sig")
        assert ids(conn, "抛物线") == [second]
        for line in (
            b"\xff",
            "抛物线\ttechnical note\t\x00\n".encode(),
            "抛物线\ttechnical note\n".encode() + b"x" * lexical._GLOSSARY_LIMIT,
        ):
            path.write_bytes(line)
            assert not ids(conn, "抛物线")
            assert ids(conn, "动量") == [momentum]


def test_glossary_follows_live_pages_and_does_not_cross_courses(tmp_path):
    with closing(db.connect(tmp_path)) as conn, conn:
        definition = page(conn, "动能（kinetic energy）", fid=1)
        english = page(conn, "Conservation of kinetic energy", fid=2)
        page(conn, "kinetic energy", course="B")
        short = page(conn, "Support Vector Machine (SVM)", fid=3)
        long = page(conn, "Support Vector Machine applications", fid=4)
        assert ids(conn, "动能") == [definition, english]
        assert ids(conn, "动能", "B") == []
        assert ids(conn, "SVM") == [short, long]
        conn.execute("INSERT INTO retired_files VALUES(1)")
        assert ids(conn, "动能") == []
        conn.execute("UPDATE pages SET body='updated' WHERE id=?", (short,))
        assert not conn.execute(
            "SELECT 1 FROM page_aliases WHERE page_id=?", (short,)
        ).fetchone()
        conn.execute("INSERT INTO paper_sealed VALUES(?,1)", (english,))
        assert not conn.execute(
            "SELECT 1 FROM page_fts WHERE rowid=?", (english,)
        ).fetchone()
        assert not ids(conn, "kinetic energy")


def test_legacy_v5_migration_and_snapshot_rebuild_derived_index(tmp_path):
    old, new = tmp_path / "old", tmp_path / "fresh"
    old.mkdir()
    with closing(sqlite3.connect(old / "study.sqlite")) as conn, conn:
        for step in (db.migrate_v2, db.migrate_v3, db.migrate_v4, db.migrate_v5):
            step(conn)
        conn.execute("PRAGMA user_version=5")
        page(conn, "机械振动与共振现象。")
        page(conn, "不应检索到的隐藏词")
        conn.execute("INSERT INTO paper_sealed VALUES(2,1)")
    with closing(db.connect(old)) as conn:
        assert ids(conn, "共振") == [1]
        assert not ids(conn, "隐藏")
    snapshots.restore(new, snapshots.backup(old))
    with closing(db.connect(new)) as conn, conn:
        assert ids(conn, "共振") == [1]
        assert not ids(conn, "隐藏")
        conn.execute("DELETE FROM pages WHERE id=1")
        assert not conn.execute("SELECT 1 FROM page_fts").fetchone()


def test_hops_keep_tail_evidence_and_leave_sqlite_cancellation_intact(tmp_path):
    with closing(db.connect(tmp_path)) as conn, conn:
        primary = page(conn, "碰撞题目", fid=1)
        parent = page(conn, "前文" * 1500 + "动量守恒" + "结论" * 500, fid=2)
        conn.execute(
            "INSERT INTO concepts(id,course,chapter,title,stars) VALUES(1,'A','力学','动量守恒',3)"
        )
        conn.execute(
            """INSERT INTO concepts(id,course,chapter,title,stars,prereqs)
            VALUES(2,'A','力学','碰撞',3,'[1]')"""
        )
        conn.executemany(
            "INSERT INTO concept_pages VALUES(?,?,1)", [(2, primary), (1, parent)]
        )
        calls = []
        conn.set_progress_handler(lambda: calls.append(1) or 0, 1)
        hops = []
        pages, _ = retrieval.recall(conn, "A", "碰撞", cid=2, budget=2400, hops=hops)
        before = len(calls)
        conn.execute("SELECT 1").fetchone()
        assert len(calls) > before
        assert [h["hop"] for h in hops] == [1, 2]
        excerpt = pages[1]["body"]
        assert "动量守恒" in excerpt and len(excerpt.encode()) > 384
        assert sum(len(p["body"]) for p in pages) <= 2400


@contextmanager
def gateway():
    seen = []

    class Mock(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send(self, value):
            raw = json.dumps(value).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            seen.append((self.path, self.headers.get("Authorization"), {}))
            self.send(
                {
                    "models": [
                        {"name": "chat"},
                        {"name": "embedding:cloud", "remote_host": "cloud"},
                        {"name": "nomic-embed-text:latest", "digest": "synthetic"},
                    ]
                }
            )

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append((self.path, self.headers.get("Authorization"), request))
            vectors = [
                [1, 0] if text == "trajectory" or "ballistic" in text else [0, 1]
                for text in request["input"]
            ]
            if self.path == "/api/embed":
                self.send({"embeddings": vectors})
            else:
                rows = [dict(index=i, embedding=v) for i, v in enumerate(vectors)]
                self.send({"data": rows[::-1]})

    with HTTPServer(("127.0.0.1", 0), Mock) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1", seen
        finally:
            server.shutdown()
            worker.join()


@pytest.mark.parametrize("transport", ["local", "openai"])
def test_auto_local_or_bound_api_hybrid_search_caches_and_isolates(
    tmp_path, monkeypatch, transport
):
    with closing(db.connect(tmp_path)) as conn, conn:
        target = page(conn, "A ballistic curve.")
        page(conn, "A triangle.")
        page(conn, "other course", course="B")
        hidden = page(conn, "withheld solution")
        paper = page(conn, "released exam stem")
        conn.executemany(
            "INSERT INTO paper_sealed VALUES(?,?)", [(hidden, 1), (paper, 0)]
        )

    def query(**options):
        return service.handle(
            tmp_path, "search_evidence", "A", query="trajectory", **options
        )

    with gateway() as (url, seen):
        token = token_hex(12)
        monkeypatch.setenv("CRAM_COACH_API_KEY", token)
        monkeypatch.setenv("CRAM_COACH_BASE_URL", url)
        if transport == "local":
            monkeypatch.setenv("CRAM_COACH_LOCAL_URL", url)
            monkeypatch.delenv("CRAM_COACH_EMBEDDING_PROVIDER")
        else:
            monkeypatch.setenv("CRAM_COACH_EMBEDDING_PROVIDER", "openai")
            monkeypatch.setenv("CRAM_COACH_EMBEDDING_MODEL", "synthetic-embedding")
        assert query(offline=True)["results"] == [] and not seen
        approved = "" if transport == "local" else url
        if transport != "local":
            for destination in ("", "https://different.invalid/v1"):
                assert query(embedding_destination=destination)["results"] == []
                assert not seen
        result = query(embedding_destination=approved)
        assert [p["id"] for p in result["results"]] == [target]
        if transport == "local":
            assert [item[0] for item in seen] == ["/api/tags", "/api/embed"]
            assert all(key is None for _, key, _ in seen)
            assert seen[-1][2]["model"] == "nomic-embed-text:latest"
        else:
            assert [item[0] for item in seen] == ["/v1/embeddings"]
            assert seen[0][1] == "Bearer " + token
        assert seen[-1][2]["input"] == [
            "trajectory",
            "A ballistic curve.",
            "A triangle.",
        ]
        requests = len(seen)
        assert query()["results"][0]["id"] == target and len(seen) == requests
        with closing(db.connect(tmp_path)) as conn, conn:
            conn.execute(
                "UPDATE pages SET body='A different curve.' WHERE id=?", (target,)
            )
        assert query()["results"] == []
        assert seen[-1][2]["input"] == ["A different curve."]
        raw = (tmp_path / "cache" / "embeddings.sqlite").read_bytes()
        assert (
            b"ballistic" not in raw
            and b"trajectory" not in raw
            and token.encode() not in raw
        )


def test_no_remote_discovery_or_vector_wait_under_a_writer(tmp_path, monkeypatch):
    monkeypatch.delenv("CRAM_COACH_EMBEDDING_PROVIDER")
    monkeypatch.setenv("CRAM_COACH_BASE_URL", "https://example.invalid/v1")
    monkeypatch.setenv("CRAM_COACH_CORE", "openai")
    probes = []

    def tags(target, path, timeout, **kw):
        assert target.hostname == "127.0.0.1" and path == "/api/tags"
        probes.append(path)
        return dict(models=[])

    monkeypatch.setattr(providers, "_probe_json", tags)
    monkeypatch.setattr(
        embeddings, "_request", lambda *a: pytest.fail("unexpected send")
    )
    with closing(db.connect(tmp_path)) as conn, conn:
        pid = page(conn, "振幅与频率")
        assert ids(conn, "振幅") == [pid] and not probes
        conn.commit()
        assert ids(conn, "振幅") == ids(conn, "频率") == [pid]
        assert probes == ["/api/tags"]
        assert not (tmp_path / "cache" / "embeddings.sqlite").exists()


def test_identical_concurrent_semantic_hits_share_batch_and_show_tail(
    tmp_path, monkeypatch
):
    with closing(db.connect(tmp_path)) as conn, conn:
        page(conn, "x" * (960 * 8 + 130) + " A ballistic curve.")
    with gateway() as (url, seen):
        monkeypatch.setenv("CRAM_COACH_LOCAL_URL", url)
        monkeypatch.setenv("CRAM_COACH_EMBEDDING_PROVIDER", "local")
        monkeypatch.setenv("CRAM_COACH_EMBEDDING_MODEL", "synthetic-embed")
        barrier = Barrier(6)

        def query(_):
            barrier.wait(timeout=10)
            result = service.handle(tmp_path, "search", "A", query="trajectory")
            return result["results"][0]["excerpt"]

        with ThreadPoolExecutor(max_workers=6) as pool:
            snippets = list(pool.map(query, range(6)))
        assert all("ballistic" in text for text in snippets)
        assert len(seen) == 1 and seen[0][0] == "/api/embed"


def test_malformed_embedding_is_a_lexical_fallback(tmp_path, monkeypatch):
    with closing(db.connect(tmp_path)) as conn, conn:
        pid = page(conn, "作用力与反作用力")
    monkeypatch.setenv("CRAM_COACH_EMBEDDING_PROVIDER", "local")
    monkeypatch.setenv("CRAM_COACH_EMBEDDING_MODEL", "mock-embed")
    calls = []

    def fail(*args):
        calls.append(1)
        raise TimeoutError("synthetic timeout")

    monkeypatch.setattr(embeddings, "_request", fail)
    with closing(db.connect(tmp_path)) as conn:
        assert ids(conn, "作用力") == ids(conn, "反作用力") == [pid]
        assert len(calls) == 1
    for bad in ([0, 0], [True, 1], [1, float("nan")], [float("inf")], None):
        with pytest.raises(ValueError):
            embeddings._unit(bad)


def test_concurrent_retrieval_with_offline_context(tmp_path, monkeypatch):
    with closing(db.connect(tmp_path)) as conn, conn:
        page(conn, "角速度决定旋转快慢。")
    monkeypatch.setattr(embeddings, "_route", lambda *a: pytest.fail("private lookup"))

    def query(_):
        result = service.handle(tmp_path, "search", "A", query="角速度", offline=True)
        return result["results"][0]["id"]

    with ThreadPoolExecutor(max_workers=6) as pool:
        assert list(pool.map(query, range(30))) == [1] * 30
    cancel = Event()
    cancel.set()
    with closing(db.connect(tmp_path)) as conn:

        @embeddings.retrieval_policy
        def recall(cancel):
            return retrieval.recall(conn, "A", "旋转")

        assert recall(cancel)[0][0]["id"] == 1
