"""Cross-component checks for local-only v5 navigation and role discovery."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
import json
from threading import Barrier, Thread

import pytest

from cram_coach import db, providers, retrieval, service, web


def test_rrf_term_expansion_and_command_pairs(tmp_path):
    with closing(db.connect(tmp_path)) as con, con:
        for i, (course, text) in enumerate(
            [
                ("A", "超文本传输协议"),
                ("A", "Git status reports the current state."),
                ("A", "Git log lists history."),
                ("B", "HTTP status"),
                ("A", "History of version control"),
                ("A", "Host header and script parameters"),
                ("A", "操作系统课程"),
                ("A", "网际协议"),
            ],
            1,
        ):
            con.execute(
                "INSERT INTO pages(id,course,title,anchor,body) VALUES(?,?,'','',?)",
                (i, course, text),
            )
            con.execute(
                "INSERT INTO idx(rowid,title,anchor,body) VALUES(?,'','',?)", (i, text)
            )

        def items(q):
            return [p["id"] for p in retrieval.recall(con, "A", q)[0]]

        assert items("HTTP") == [1]
        assert items("git status")[0] == 2
        assert items("提交历史") == [3]
        assert items("OS") == [7]
        assert items("IP") == [8]
        assert 4 not in items("HTTP status")
        # Ties on either side should not be resolved by SQLite row order.
        assert retrieval._rrf({1: 1, 2: 1}, {2: 1})[2] == pytest.approx(2 / 61)


def test_weak_chains_keep_paths_without_counting_a_diamond_twice(tmp_path):
    service.handle(tmp_path, "demo", "Sentinel")

    def call(action, **kw):
        return service.handle(tmp_path, action, "Sentinel", **kw)

    a, b, c = [n["id"] for n in call("graph")["nodes"]]
    call("concept_edit", id=c, prereqs=[a, b])
    weak = call("memory_save", layer="L2", text="Check request", concept_id=a)
    call("memory_save", layer="L2", text="Check record", concept_id=c)
    root = call("dashboard")["recommended"]
    assert root["path"] == [a, b, c]
    assert root["count"] == root["affected"] == 2
    assert call("graph")["weak_chains"] == [root]
    assert service.handle(tmp_path, "overview")["courses"][0]["recommended"] == root
    call("memory_master", id=weak["id"])
    assert call("dashboard")["recommended"]["concept_id"] == c
    service.handle(tmp_path, "setup", "Elsewhere")
    assert service.handle(tmp_path, "dashboard", "Elsewhere")["recommended"] is None
    call("mock_create", mode="closed", count=1)
    assert call("dashboard")["weak_chains"] == []
    assert call("dashboard")["recommended"] is None
    assert all(
        row["recommended"] is None
        for row in service.handle(tmp_path, "overview")["courses"]
    )


def test_doctor_loopback_only_and_bindable(tmp_path, monkeypatch):
    seen = []

    class Tags:
        status = 200

        def __init__(self, host, port, timeout):
            assert host == "127.0.0.1" and port == 11434 and timeout <= 1

        def request(self, method, path):
            seen.append((method, path))

        def getresponse(self):
            return self

        def read(self, size):
            return b'{"models":[{"name":"reader-vl:4b"},{"name":"base:7b"},{"name":"embed:1b"},{"name":"/private"},{"name":"base:7b"}]}'

        def close(self):
            pass

    monkeypatch.setattr(providers.http.client, "HTTPConnection", Tags)
    monkeypatch.setattr(providers.cli.shutil, "which", lambda _: None)
    report = service.handle(tmp_path, "doctor")
    assert seen == [("GET", "/api/tags")]
    assert report["ollama"]["models"] == ["base:7b", "embed:1b", "reader-vl:4b"]
    values = report["recommendation"]["values"]
    assert values["vision_model"] == "reader-vl:4b"
    assert values["reasoning_model"] == "base:7b"
    assert values["auxiliary_model"] != values["reasoning_model"]
    assert not (tmp_path / "config.toml").exists()
    assert service.handle(tmp_path, "save", values=values)["vision"] is False
    with pytest.raises(ValueError):
        providers._ollama("https://remote.example/v1")
    Tags.status = 302
    assert not service.handle(tmp_path, "doctor")["recommendation"]["available"]
    assert len(seen) == 2


def test_doctor_cli_fallback_without_auto_enabling_vision(tmp_path, monkeypatch):
    monkeypatch.setattr(
        providers, "_ollama", lambda url: dict(available=False, models=[])
    )
    monkeypatch.setattr(
        providers,
        "cli_doctor",
        lambda cancel: {
            name: {"available": name in {"codex", "claude"}}
            for name in providers.PRESETS
        },
    )
    values = service.handle(tmp_path, "doctor")["recommendation"]["values"]
    assert values["core"] == values["reasoning_provider"] == "codex"
    assert values["vision_provider"] == "codex" and "vision" not in values
    assert values["auxiliary_provider"] == "claude"


def test_concurrent_first_browser_open(tmp_path):
    ready = Barrier(4)
    pool = db.ConnectionPool(tmp_path)

    def open_view(action):
        ready.wait(timeout=10)
        return service.handle(tmp_path, action, _pool=pool)

    try:
        with ThreadPoolExecutor(max_workers=4) as workers:
            results = list(
                workers.map(open_view, ["courses", "lens_list", "overview", "courses"])
            )
        assert results[0] == results[3] == {"courses": []}
        assert len(results[1]["lenses"]) == 10
        assert not results[2]["courses"]
    finally:
        pool.close()


def test_pool_rolls_back_and_keeps_worksheet_reads_isolated(tmp_path):
    service.handle(tmp_path, "demo")
    pool = db.ConnectionPool(tmp_path)
    with pool.lease() as con:
        con.execute("INSERT INTO courses(name) VALUES('NotCommitted')")
    with pool.lease() as again:
        assert con is again
        assert not again.execute(
            "SELECT 1 FROM courses WHERE name='NotCommitted'"
        ).fetchone()
    pool.close()
    with web.server(tmp_path, 0) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()

        def query(course):
            with closing(
                HTTPConnection("127.0.0.1", server.server_port, timeout=10)
            ) as conn:
                for _ in range(3):
                    conn.request(
                        "POST",
                        "/api",
                        json.dumps(dict(action="dashboard", course=course)),
                        {"Content-Type": "application/json"},
                    )
                    res = conn.getresponse()
                    assert res.status == 200 and json.load(res)["course"] == course

        try:
            with ThreadPoolExecutor(max_workers=4) as workers:
                list(workers.map(query, ["Atlas", "Orbit", "Harbor"] * 4))
        finally:
            server.shutdown()
            thread.join()


def test_preview_does_not_write_and_batch_rechecks_name(tmp_path):
    data = tmp_path / "db"
    parent = tmp_path / "term"
    folder = parent / "Packet"
    folder.mkdir(parents=True)
    (folder / "request.http").write_text(
        "GET / HTTP/1.1\nHost: bulletin.example\n\n", encoding="utf8"
    )
    preview = service.handle(data, "ingest_preview", path=str(parent))
    assert preview["documents"] == 1 and not data.exists()
    service.handle(data, "setup", "Packet", template="stem_formula")
    with pytest.raises(ValueError):
        service.handle(
            data,
            "ingest",
            "Packet",
            path=folder,
            new_only=True,
            template="cybersec_ops",
        )
    assert service.handle(data, "courses")["courses"][0]["template"] == "stem_formula"
    assert service.handle(data, "folders", "Packet")["folders"] == []
