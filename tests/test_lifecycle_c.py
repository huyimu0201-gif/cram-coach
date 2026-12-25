"""Synthetic cross-semester fixtures, no personal workspace or providers."""

from contextlib import closing
from datetime import date, timedelta
from functools import partial
import sqlite3

import pytest

from cram_coach import db, ingest, mcp_server, service, snapshots


@pytest.fixture
def atlas(tmp_path):
    folder = tmp_path / "Atlas"
    folder.mkdir()
    (folder / "final.md").write_text(
        "Anchor: velocity\nQ: 6 + 7\nAnswer: 13", encoding="utf8"
    )
    run = partial(service.handle, tmp_path / "data", course="Atlas")
    run("ingest", path=folder, term="2026-Fall")
    return run


def test_archive_and_resume(atlas, tmp_path):
    data = tmp_path / "data"
    card = atlas("flashcards")["cards"][0]
    assert atlas("review_queue")["cards"]
    assert atlas("course_status", status="archived") == dict(
        ok=True, course="Atlas", status="archived", term="2026-Fall"
    )
    assert atlas("review_queue")["cards"] == []
    assert atlas("dashboard")["due_count"] == 0
    assert atlas("home_summary")["courses"] == []
    assert atlas("graph")["nodes"]
    assert atlas("courses")["courses"][0]["status"] == "archived"
    with pytest.raises(ValueError, match="Archived"):
        atlas("review", card_id=card["id"], mastery_level=4)
    result = mcp_server.call(
        data, dict(name="search_evidence", arguments=dict(query="velocity"))
    )
    assert result["structuredContent"]["results"][0]["term"] == "2026-Fall"
    assert (
        service.handle(data, "search", query="velocity")["results"][0]["course"]
        == "Atlas"
    )
    with pytest.raises(ValueError):
        atlas("course_status", status="deleted")
    atlas("course_status", status="active", term="2027-Spring")
    assert atlas("overview")["courses"][0]["term"] == "2027-Spring"
    assert atlas("review_queue")["cards"][0]["id"] == card["id"]


def test_global_search_does_not_reveal_locked_courses(atlas, tmp_path):
    data = tmp_path / "data"
    source = tmp_path / "Sentinel"
    source.mkdir()
    (source / "final.md").write_text(
        "Anchor: velocity\nQ: 8 + 9\nAnswer: 17", encoding="utf8"
    )
    service.handle(data, "ingest", "Sentinel", path=source)
    atlas("course_status", status="archived")

    def matches():
        return {
            r["course"]
            for r in service.handle(data, "search", query="velocity")["results"]
        }

    assert matches() == {"Atlas", "Sentinel"}
    service.handle(data, "mock_create", "Sentinel", count=1, mode="closed")
    assert matches() == {"Atlas"}


def test_v5_extension_is_atomic(tmp_path, monkeypatch):
    path = tmp_path / "study.sqlite"
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.execute("BEGIN IMMEDIATE")
        for migrate in (db.migrate_v2, db.migrate_v3, db.migrate_v4, db.migrate_v5):
            migrate(conn)
        conn.execute("PRAGMA user_version=5")
        db.apply_schema(conn, db.LENS_SCHEMA)
        db.apply_schema(conn, db.MASTERY_SCHEMA)
        conn.execute("INSERT INTO courses(name) VALUES('Atlas')")
    with monkeypatch.context() as patch:
        patch.setattr(db, "LIFECYCLE_SCHEMA", db.LIFECYCLE_SCHEMA + " INVALID;")
        with pytest.raises(sqlite3.OperationalError):
            db.connect(tmp_path)
    with closing(sqlite3.connect(path)) as conn:
        assert "status" not in {
            r[1] for r in conn.execute("PRAGMA table_info(courses)")
        }
        assert not conn.execute(
            "SELECT 1 FROM sqlite_master WHERE name='mobile_events'"
        ).fetchone()
    with closing(db.connect(tmp_path)) as conn:
        assert tuple(conn.execute("SELECT status,term FROM courses").fetchone()) == (
            "active",
            "",
        )
        assert (tmp_path / "backups" / f"study-{date.today()}.sqlite").is_file()


def test_evergreen_and_snapshot(atlas, tmp_path):
    atlas("evergreen", concept_id=1, evergreen=True)
    card = atlas("flashcards")["cards"][0]
    assert card["evergreen"] and card["desired_retention"] == 0.8
    assert atlas("graph")["nodes"][0]["evergreen"]
    atlas("evergreen", concept_id=1, evergreen=False)
    assert atlas("review_queue")["cards"][0]["desired_retention"] == 0.94
    atlas("evergreen", card_id=card["id"], evergreen=True)
    assert (
        atlas("review", card_id=card["id"], mastery_level=5)["card"][
            "desired_retention"
        ]
        == 0.8
    )
    with pytest.raises(ValueError):
        atlas("evergreen", card_id=card["id"], evergreen="false")
    with closing(db.connect(tmp_path / "data")) as conn, conn:
        conn.execute("INSERT INTO mobile_events VALUES('demo','Atlas','{}')")
    atlas("course_status", status="archived")
    payload = snapshots.backup(tmp_path / "data", "Atlas")
    snapshots.restore(tmp_path / "restored", payload, "Atlas")
    with closing(db.connect(tmp_path / "restored")) as conn:
        assert (
            conn.execute("SELECT event_id FROM mobile_events").fetchone()[0] == "demo"
        )
        assert conn.execute("SELECT evergreen FROM srs_cards").fetchone()[0] == 1
        assert conn.execute("SELECT status FROM courses").fetchone()[0] == "archived"


def test_daily_backup_and_failure(tmp_path):
    folder = tmp_path / "backups"
    with closing(db.connect(tmp_path)) as conn:
        conn.execute("INSERT INTO courses(name) VALUES('Atlas')")
        conn.commit()
        for i in range(1, 10):
            db.daily_backup(conn, tmp_path, date.today() + timedelta(days=i))
        assert len(list(folder.glob("study-*.sqlite"))) == 7
        day = date.today() + timedelta(days=9)
        conn.execute("INSERT INTO courses(name) VALUES('Sentinel')")
        conn.commit()
        db.daily_backup(conn, tmp_path, day)
        with closing(sqlite3.connect(folder / f"study-{day}.sqlite")) as copy:
            assert copy.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            assert copy.execute("SELECT name FROM courses").fetchall() == [("Atlas",)]
    other = tmp_path / "Sentinel"
    other.mkdir()
    (other / "backups").write_text("blocked", encoding="utf8")
    assert service.handle(other, "setup", "Sentinel")["ok"]


def test_strict_sync_hash_and_new_t0(atlas, tmp_path, monkeypatch):
    card = atlas("flashcards")["cards"][0]
    atlas("review", card_id=card["id"], mastery_level=4)
    atlas("note", id=1, note="remember")
    atlas("file_tier", file_id=1, tier="T0")
    atlas("t0_attempt", qid=1, correct=False)

    def saved():
        with closing(db.connect(tmp_path / "data")) as conn:
            return [
                tuple(
                    conn.execute(
                        f"SELECT * FROM {table} ORDER BY rowid LIMIT 1"
                    ).fetchone()
                )
                for table in (
                    "file_tiers",
                    "t0_mastery",
                    "concept_notes",
                    "srs_cards",
                    "review_logs",
                )
            ]

    before = saved()
    file = tmp_path / "Atlas" / "final.md"
    stamp = ingest._stamp(file.stat())
    monkeypatch.setattr(ingest, "_stamp", lambda _: stamp)
    with monkeypatch.context() as patch:
        patch.setattr(ingest, "decode", lambda *_: pytest.fail("unchanged file parsed"))
        assert not atlas("sync")["new_t0_detected"]
    (file.parent / "final2.md").write_text(
        "Anchor: force\nQ: 4 + 7\nAnswer: 11", encoding="utf8"
    )
    assert atlas("sync")["new_t0_detected"]
    assert not atlas("sync")["new_t0_detected"]
    file.write_text("Anchor: velocity\nQ: 6 + 8\nAnswer: 14", encoding="utf8")
    assert atlas("sync")["updated"] == 1
    assert before == saved()
