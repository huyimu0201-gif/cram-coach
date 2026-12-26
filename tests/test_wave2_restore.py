"""An uploaded library and a time-machine restore share the same undo guarantee."""

from contextlib import closing
from functools import partial
from http.client import HTTPConnection
import json
import sqlite3
from threading import Thread

import pytest

from cram_coach import service, snapshots, time_machine, web


def test_zip_undo_includes_writes_committed_while_uploading(tmp_path, monkeypatch):
    run = partial(service.handle, tmp_path)
    run("setup", "Before")
    archive = snapshots.backup(tmp_path)
    checkpoint = time_machine._checkpoint

    def reserved(reader, folder, kind):
        assert kind == "undo"
        with closing(sqlite3.connect(tmp_path / "study.sqlite", timeout=0)) as db:
            with pytest.raises(sqlite3.OperationalError, match="locked"):
                db.execute("BEGIN IMMEDIATE")
        return checkpoint(reader, folder, kind)

    with web.server(tmp_path, 0) as app:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        try:
            with closing(HTTPConnection(*app.server_address, timeout=10)) as conn:
                conn.putrequest("POST", "/restore/snapshot?replace=1")
                conn.putheader("Content-Type", "application/zip")
                conn.putheader("Content-Length", str(len(archive)))
                conn.endheaders()
                conn.send(archive[:-1])
                run("setup", "During")
                with monkeypatch.context() as patch:
                    patch.setattr(time_machine, "_checkpoint", reserved)
                    conn.send(archive[-1:])
                    response = conn.getresponse()
                    result = json.loads(response.read())
                assert response.status == 200, result
                assert "-undo-" in result["undo_snapshot_id"]
        finally:
            app.shutdown()
            worker.join()
    assert {c["name"] for c in run("courses")["courses"]} == {"Before"}
    run("snapshot_restore", snapshot_id=result["undo_snapshot_id"], confirm=True)
    assert {c["name"] for c in run("courses")["courses"]} == {"Before", "During"}


def test_unavailable_undo_aborts_whole_library_zip(tmp_path, monkeypatch):
    run = partial(service.handle, tmp_path)
    run("setup", "Old")
    archive = snapshots.backup(tmp_path)
    run("setup", "Keep")

    def fail(*_args):
        raise OSError("no space")

    monkeypatch.setattr(time_machine, "_checkpoint", fail)
    with pytest.raises(OSError):
        snapshots.restore(tmp_path, archive, replace=True)
    assert {c["name"] for c in run("courses")["courses"]} == {"Old", "Keep"}
