"""Rehearse recovery on synthetic campuses, never on the user's library."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
from functools import partial
from http.client import HTTPConnection
import json
from pathlib import Path
import sqlite3
from threading import Thread
import tomllib
from unittest.mock import patch

import pytest

from cram_coach import (
    cli,
    db,
    mcp_server,
    service,
    snapshots,
    sprint,
    time_machine,
    web,
)


def test_default_directory_resolution_retains_legacy_library(tmp_path):
    old, new = tmp_path / ".cram-coach", tmp_path / ".naiwa-coach"
    assert db.default_data_dir(tmp_path) == new
    assert not new.exists()
    old.mkdir()
    assert db.default_data_dir(tmp_path) == old
    service.handle(old, "setup", "Old campus")
    new.mkdir()
    assert (
        service.handle(db.default_data_dir(tmp_path), "courses")["courses"][0]["name"]
        == "Old campus"
    )
    service.handle(new, "setup", "New campus")
    assert db.default_data_dir(tmp_path) == new
    assert service.handle(old, "courses")["courses"][0]["name"] == "Old campus"


def test_brand_entrypoints_and_anki_filename(tmp_path, monkeypatch, capsys):
    root = Path(__file__).resolve().parents[1]
    project = tomllib.loads((root / "pyproject.toml").read_text("utf8"))["project"]
    assert project["name"] == "naiwa-coach"
    scripts = project["scripts"]
    assert scripts["naiwa-coach"] == scripts["cram-coach"] == "cram_coach.cli:main"
    reply = mcp_server.dispatch(
        tmp_path, dict(jsonrpc="2.0", method="initialize", id=1)
    )
    assert reply["result"]["serverInfo"]["name"] == "naiwa-coach"
    monkeypatch.chdir(tmp_path)
    for name, action in (("naiwa-coach", "demo"), ("cram-coach", "export-anki")):
        monkeypatch.setattr(
            "sys.argv", [name, action, "-c", "Atlas", "--json", "--data-dir", "state"]
        )
        assert cli.main() == 0
        result = json.loads(capsys.readouterr().out)
    assert result["file"] == "naiwa-coach-Atlas.apkg"
    assert Path(result["file"]).read_bytes().startswith(b"PK")
    assert 'name="NaiWa-Coach"' in (root / "packaging/naiwa-coach.spec").read_text(
        "utf8"
    )
    for script in (root / "build_exe.ps1", root / ".github/workflows/ci.yml"):
        assert "NaiWa-Coach.exe" in script.read_text("utf8")


def test_cli_can_resume_a_prioritized_question_and_record_delayed_recall(
    tmp_path, monkeypatch, capsys
):
    def command(name, *args):
        monkeypatch.setattr(
            "sys.argv",
            [
                "cram-coach",
                name,
                "-c",
                "Orbit",
                "--json",
                "--data-dir",
                str(tmp_path),
                "--timezone",
                "Asia/Tokyo",
                *args,
            ],
        )
        assert cli.main() == 0
        return json.loads(capsys.readouterr().out)

    service.handle(tmp_path, "demo")
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("UPDATE file_tiers SET tier='T0' WHERE course='Orbit'")
    pack = command("priority_queue", "--energy", "rescue")
    qid = next(row["question_id"] for row in pack["queue"] if row["question_id"])
    assert command("drill", "--question-id", str(qid))["id"] == qid
    result = command(
        "t0_attempt",
        str(qid),
        "--no-correct",
        "--closed-book",
        "--confidence",
        "0.9",
        "--duration-ms",
        "5000",
    )
    assert result["red_card"] == 1
    assert command("t0_mastery", "--limit", "1")["timezone"] == "Asia/Tokyo"
    metrics = command("exam_readiness")["metrics"]
    assert metrics["mean_solve_ms"] == 5000 and metrics["calibration_gap"] == 0.9


def test_failed_backup_is_visible_redacted_and_recoverable(tmp_path, caplog):
    run = partial(service.handle, tmp_path)
    folder = tmp_path / "backups"
    folder.write_bytes(b"unavailable")
    assert run("setup", "Orbit")["ok"]
    info = run("backup_health")
    assert not info["healthy"] and info["error_code"]
    assert "daily backup failed" in caplog.text
    assert str(tmp_path) not in str(info) + caplog.text
    folder.unlink()
    assert run("backup_health", retry=True)["healthy"]
    with closing(sqlite3.connect(folder / f"study-{date.today()}.sqlite")) as src:
        assert src.execute("SELECT name FROM courses").fetchall() == [("Orbit",)]


def test_backup_health_detects_damage_and_missing_file(tmp_path):
    run = partial(service.handle, tmp_path)
    assert run("backup_health")["healthy"]
    target = tmp_path / "backups" / f"study-{date.today()}.sqlite"
    target.write_bytes(b"damaged snapshot")
    assert run("backup_health")["error_code"] == "invalid_daily"
    assert run("setup", "Live")["ok"]
    # Do not replace the only damaged copy with a new one behind the user's back.
    assert target.read_bytes() == b"damaged snapshot"
    target.unlink()
    assert run("backup_health", retry=True)["healthy"]
    target.unlink()
    assert run("backup_health")["error_code"] == "missing_daily"
    assert run("backup_health")["healthy"]


def test_rollover_on_reused_pool_connection_and_retention(tmp_path):
    pool = db.ConnectionPool(tmp_path)
    today = date.today()
    try:
        with pool.lease() as conn, conn:
            conn.execute("INSERT INTO courses(name) VALUES('Campus')")
        folder = tmp_path / "backups"
        reserved = folder / "study-2020-99-99.sqlite"
        reserved.touch()
        for index in range(1, 10):
            day = today + timedelta(days=index)
            with patch.object(db, "date") as clock:
                clock.today.return_value = day
                with pool.lease() as reopened:
                    assert reopened is conn
                    assert time_machine.health(tmp_path, day)["healthy"]
        assert reserved.exists()
        rows = time_machine.health(tmp_path, day)["snapshots"]
        assert {r["day"] for r in rows} == {
            (day - timedelta(days=n)).isoformat() for n in range(7)
        }
    finally:
        pool.close()


def test_mock_grading_uses_learner_zone_in_both_projections(tmp_path):
    run = partial(service.handle, tmp_path)
    run("demo", "Atlas")
    run("file_tier", "Atlas", file_id=1, tier="T0")
    exam = run("mock_create", "Atlas", count=1, mode="closed")
    with pytest.raises(ValueError, match="timezone"):
        run("mock_submit", "Atlas", exam_id=exam["exam_id"], timezone="bad-zone")
    run("mock_submit", "Atlas", exam_id=exam["exam_id"], timezone="Asia/Tokyo")
    with closing(db.connect(tmp_path)) as conn:
        for table in ("t0_events", "review_logs"):
            assert (
                conn.execute(
                    f"SELECT timezone FROM {table} ORDER BY id DESC LIMIT 1"
                ).fetchone()[0]
                == "Asia/Tokyo"
            )


def test_atomic_snapshot_restore_undo_and_pool_visibility(tmp_path):
    run = partial(service.handle, tmp_path)
    run("demo", "Atlas")
    pool = db.ConnectionPool(tmp_path)
    try:
        # Hold an old WAL read snapshot across the restore.
        snap = run("snapshot_create")["snapshot"]
        run("course_rename", "Atlas", new_name="Orbit")
        with pool.lease() as reader:
            reader.execute("BEGIN")
            assert reader.execute("SELECT name FROM courses").fetchone()[0] == "Orbit"
            restored = run(
                "snapshot_restore", snapshot_id=snap["snapshot_id"], confirm=True
            )
            assert restored["media"] == 3
            assert reader.execute("SELECT name FROM courses").fetchone()[0] == "Orbit"
        assert run("courses", _pool=pool)["courses"][0]["name"] == "Atlas"
        assert run(
            "snapshot_restore", snapshot_id=restored["undo_snapshot_id"], confirm=True
        )["ok"]
        assert run("courses", _pool=pool)["courses"][0]["name"] == "Orbit"
        with pool.lease() as conn:
            assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    finally:
        pool.close()


def test_invalid_or_expired_snapshot_never_changes_live_data(tmp_path, monkeypatch):
    run = partial(service.handle, tmp_path)
    run("setup", "Keep")
    snap = run("snapshot_create")["snapshot"]["snapshot_id"]
    run("setup", "After")
    with pytest.raises(ValueError):
        run("snapshot_restore", snapshot_id=snap)
    expired = (date.today() - timedelta(days=7)).isoformat()
    folder = tmp_path / "backups"
    (folder / f"study-{expired}.sqlite").touch()
    for invalid in ("../study.sqlite", "study.sqlite", expired):
        with pytest.raises(LookupError):
            run("snapshot_restore", snapshot_id=invalid, confirm=True)
    with monkeypatch.context() as m:

        def fail(*args):
            raise OSError("no space")

        m.setattr(time_machine, "_checkpoint", fail)
        with pytest.raises(OSError):
            run("snapshot_restore", snapshot_id=snap, confirm=True)
    with closing(sqlite3.connect(folder / f"study-{snap}.sqlite")) as backup, backup:
        backup.execute("ALTER TABLE review_logs ADD COLUMN unknown_value TEXT")
    with pytest.raises(ValueError, match="Unexpected columns"):
        run("snapshot_restore", snapshot_id=snap, confirm=True)
    (folder / f"study-{snap}.sqlite").write_bytes(b"invalid database")
    with pytest.raises(ValueError):
        run("snapshot_restore", snapshot_id=snap, confirm=True)
    assert [row["name"] for row in run("courses")["courses"]] == ["After", "Keep"]


def test_course_identity_history_delete_undo_and_collisions(tmp_path):
    data = tmp_path / "library"
    folder = tmp_path / "input"
    folder.mkdir()
    source = folder / "final.md"
    source.write_text("Anchor: vectors\nQ: 2 + 3\nAnswer: 5", encoding="utf8")
    run = partial(service.handle, data)
    run("ingest", "Alpha", path=folder)
    run("file_tier", "Alpha", file_id=1, tier="T0")
    run("t0_attempt", "Alpha", qid=1, correct=False)
    card = run("flashcards", "Alpha")["cards"][0]
    run("review", "Alpha", card_id=card["id"], mastery_level=1, confidence=0.9)
    run("setup", "Other")
    for bad in ("Other", "", "  ", " padded ", "A\nB", "x" * 121):
        with pytest.raises(ValueError):
            run("course_rename", "Alpha", new_name=bad)
    for old, new in (("Alpha", "Beta"), ("Beta", "Gamma")):
        assert run("course_rename", old, new_name=new)["course"] == new
        with closing(db.connect(data)) as conn:
            for table in snapshots.DIRECT:
                assert not conn.execute(
                    f"SELECT 1 FROM {table} WHERE course=?", (old,)
                ).fetchone()
            assert not conn.execute("PRAGMA foreign_key_check").fetchone()
    run("course_status", "Gamma", status="archived")
    with pytest.raises(ValueError):
        run("course_delete", "Gamma", confirm=True)
    deleted = run("course_delete", "Gamma", confirm="Gamma")
    assert source.is_file()
    assert run("course_trash")["courses"][0]["undo_id"] == deleted["undo_id"]
    assert not run("search", query="vectors")["results"]
    run("setup", "Gamma")
    with pytest.raises(ValueError):
        run("course_undo", "Gamma", undo_id=deleted["undo_id"])
    run("course_rename", "Gamma", new_name="Neutral")
    run("demo", "Atlas")
    restored = run("course_undo", "Gamma", undo_id=deleted["undo_id"])
    assert restored["remapped"]
    assert run("t0_mastery", "Gamma")["red_card"] == 1
    assert run("search", "Gamma", query="vectors")["results"]
    assert run("course_trash") == {"courses": []}
    with closing(db.connect(data)) as conn:
        assert (
            conn.execute("SELECT status FROM courses WHERE name='Gamma'").fetchone()[0]
            == "archived"
        )
        assert (
            conn.execute(
                """SELECT l.confidence FROM review_logs l JOIN srs_cards c ON c.id=l.card_id
            WHERE c.course='Gamma' ORDER BY l.id DESC LIMIT 1"""
            ).fetchone()[0]
            == 0.9
        )
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    with pytest.raises(LookupError):
        run("course_undo", "Gamma", undo_id=deleted["undo_id"])


def test_deletion_is_atomic_expires_and_honors_exam_lock(tmp_path, monkeypatch):
    run = partial(service.handle, tmp_path)
    run("demo", "Atlas")
    with monkeypatch.context() as m:

        def fail_after_clear(conn, course):
            conn.execute("DELETE FROM courses WHERE name=?", (course,))
            raise ValueError("storage unavailable")

        m.setattr(snapshots, "clear_scope", fail_after_clear)
        with pytest.raises(ValueError):
            run("course_delete", "Atlas", confirm="Atlas")
    assert run("courses")["courses"][0]["name"] == "Atlas"
    assert not run("course_trash")["courses"]
    key = run("course_delete", "Atlas", confirm="Atlas")["undo_id"]
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute(
            "UPDATE course_trash SET expires_at=?", (datetime.now(UTC).isoformat(),)
        )
    assert not run("course_trash")["courses"]
    with pytest.raises(LookupError):
        run("course_undo", "Atlas", undo_id=key)
    run("backup_health", retry=True)
    with closing(db.connect(tmp_path)) as conn:
        assert not conn.execute("SELECT 1 FROM course_trash").fetchone()
    run("demo", "Sentinel")
    run("mock_create", "Sentinel", mode="closed", count=1)
    with pytest.raises(sprint.ExamLocked):
        run("course_delete", "Sentinel", confirm="Sentinel")
    with pytest.raises(sprint.ExamLocked):
        run("course_rename", "Sentinel", new_name="After")
    with pytest.raises(sprint.ExamLocked):
        run("snapshot_restore", snapshot_id=date.today().isoformat(), confirm=True)


def test_archiving_pauses_all_study_paths_until_explicit_resume(tmp_path):
    service.handle(tmp_path, "demo")
    run = partial(service.handle, tmp_path)
    sid = run("lesson_start", "Orbit", id=1)["session"]["id"]
    for _ in range(3):
        run("next", "Orbit")
    state = run("submit-intuition", "Orbit", intuition="S=ab")
    run("course_status", "Orbit", status="archived")
    for action, payload in (
        ("grade", dict(answer="12")),
        ("next", {}),
        ("practice", dict(id=1)),
        ("drill", dict(question_id=1)),
        ("lesson_start", dict(id=1)),
        ("tutor_reply", dict(session_id=sid, message="S=ab")),
        ("mock_create", dict(mode="closed", count=1)),
        ("flashcards", {}),
    ):
        with pytest.raises(ValueError, match="Archived"):
            run(action, "Orbit", **payload)
    assert run("status", "Orbit")["step"] == state["step"] == 4
    assert run("tutor_state", "Orbit", session_id=sid)["phase"] == "intuition"
    assert run("search", "Orbit", query="光帆")["results"]
    assert run("exam_readiness", "Orbit")["reviewed"] == 0
    run("course_status", "Orbit", status="active")
    assert run("grade", "Orbit", answer="12")["step"] == 5


def test_indexed_views_read_the_last_commit_while_another_writer_is_busy(tmp_path):
    service.handle(tmp_path, "demo")
    service.handle(tmp_path, "tree", "Orbit")
    pool = db.ConnectionPool(tmp_path)
    try:
        with pool.lease() as viewer:
            viewer.execute("PRAGMA busy_timeout=50")
        with closing(db.connect(tmp_path)) as writer:
            writer.execute("BEGIN IMMEDIATE")
            writer.execute("UPDATE courses SET status='archived' WHERE name='Orbit'")
            for action in (
                "status",
                "tree",
                "outline",
                "graph",
                "panorama",
                "priority_queue",
                "dashboard",
                "exam_readiness",
                "review_queue",
            ):
                result = service.handle(tmp_path, action, "Orbit", _pool=pool)
                assert result
                if action == "priority_queue":
                    assert result["queue"]
            writer.rollback()
    finally:
        pool.close()


def test_time_machine_http_and_active_jobs(tmp_path):
    with web.server(tmp_path, 0) as app:
        thread = Thread(target=app.serve_forever, daemon=True)
        thread.start()

        def call(path, expected=200, **args):
            with closing(HTTPConnection(*app.server_address, timeout=10)) as conn:
                conn.request(
                    "POST" if args else "GET",
                    "/api/" + path,
                    json.dumps(args) if args else None,
                    {"Content-Type": "application/json"},
                )
                res = conn.getresponse()
                result = json.loads(res.read())
                assert res.status == expected, result
                return result

        try:
            assert call("backups/health")["healthy"]
            with ThreadPoolExecutor(8) as pool:
                assert all(
                    item["snapshots"]
                    for item in pool.map(call, ["backups/snapshots"] * 24)
                )
            service.handle(tmp_path, "setup", "Atlas")
            snap = call("backups/create", source="manual")["snapshot"]
            call("course/rename", course="Atlas", new_name="Beta")
            item = call("course/delete", course="Beta", confirm="Beta")
            assert call("course/trash")["courses"]
            call("course/undo", course="Beta", undo_id=item["undo_id"])
            app.jobs.table["test"] = web.Job(course="Beta")
            call("course/status", 409, course="Beta", status="archived")
            call("course/delete", 409, course="Beta", confirm="Beta")
            call("backups/restore", 409, snapshot_id=snap["snapshot_id"], confirm=True)
            app.jobs.table["test"].result = {"ok": True}
            assert call(
                "backups/restore", snapshot_id=snap["snapshot_id"], confirm=True
            )["ok"]
            assert not app.jobs.table
        finally:
            app.shutdown()
            thread.join()
