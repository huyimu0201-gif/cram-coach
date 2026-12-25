import gzip
from contextlib import closing
from http.client import HTTPConnection
import json
from threading import Thread
import pytest
from cram_coach import service, web, db
from audit_release import audit, RULES


def test_http_release(tmp_path):
    service.handle(tmp_path, "demo", "Atlas")
    with (
        web.server(tmp_path, 0) as app,
        closing(HTTPConnection("127.0.0.1", app.server_port, timeout=10)) as client,
    ):
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()

        def request(path="/api", body=None, **headers):
            if isinstance(body, dict):
                headers["Content-Type"] = "application/json"
                body = json.dumps(body).encode()
            client.request("GET" if body is None else "POST", path, body, headers)
            res = client.getresponse()
            data = res.read()
            return res, data

        try:
            body = {"action": "lens_list"}
            plain, raw = request(body=body, **{"Accept-Encoding": "gzip;q=0, *;q=1"})
            assert len(raw) > 1024 and not plain.getheader("Content-Encoding")
            headers = {"Accept-Encoding": "gzip"}
            packed, data = request(body=body, **headers)
            assert (
                packed.getheader("Content-Encoding") == "gzip"
                and gzip.decompress(data) == raw
            )
            assert packed.getheader("ETag") != plain.getheader("ETag")
            headers["If-None-Match"] = packed.getheader("ETag")
            cached, data = request(body=body, **headers)
            assert cached.status == 304 and data == b""
            assert cached.getheader("Content-Length") is None
            asset, _ = request("/assets/hero-dark.webp")
            assert (
                asset.getheader("Cache-Control")
                == "public, max-age=31536000, immutable"
            )
            home, data = request("/api/home-summary")
            info = json.loads(data)
            assert info["doctor"]["offline_available"]
            assert info["courses"][0]["t0_mastery"]["total"] == 0
            fid = json.loads(
                request(body=dict(action="file_tiers", course="Atlas"))[1]
            )["files"][0]["file_id"]
            changed, data = request(
                "/api/course/file-tier", dict(course="Atlas", file_id=fid, tier="T0")
            )
            assert changed.status == 200 and json.loads(data)["manual_override"] == 1
            package, raw = request("/export/course/Atlas")
            assert ".cram.zip" in package.getheader("Content-Disposition")
            restored, data = request(
                "/restore/course/Atlas?replace=1",
                raw,
                **{"Content-Type": "application/zip"},
            )
            assert restored.status == 200 and json.loads(data)["ok"]
            changed, data = request(
                "/api/home-summary", **{"If-None-Match": home.getheader("ETag")}
            )
            assert (
                changed.status == 200
                and json.loads(data)["courses"][0]["t0_mastery"]["total"] > 0
            )
        finally:
            app.shutdown()
            worker.join()


def test_db_hot_path(tmp_path, monkeypatch):
    class NoLock:
        def __enter__(self):
            pytest.fail("warm open took journal lock")

        def __exit__(self, *args):
            pass

    with closing(db.connect(tmp_path)) as conn:
        assert conn.execute("pragma journal_mode").fetchone()[0] == "wal"
    monkeypatch.setattr(db, "_journal_lock", NoLock())
    with closing(db.connect(tmp_path)) as conn:
        assert [
            conn.execute("PRAGMA " + key).fetchone()[0]
            for key in ("synchronous", "temp_store", "cache_size", "mmap_size")
        ] == [1, 2, -64000, 268435456]
    assert db.ConnectionPool(tmp_path).capacity == 8


def test_release_audit():
    assert RULES["suspected_key"].search(b"sk-" + b"x" * 30)
    assert RULES["personal_path"].search(b"/home/" + b"Atlas/doc")
    assert RULES["external_cdn"].search(b"https://" + b"cdn.jsdelivr.net/example.js")
    assert RULES["private_identifier"].search(b"student_id=" + b"12345678")
    assert audit()["issues"] == []
