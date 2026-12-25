"""Lens persistence across an existing v5 install and snapshot restore."""

from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
import sqlite3
from zipfile import ZipFile

import pytest

from cram_coach import db, snapshots


def _old_v5(path):
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.execute("BEGIN IMMEDIATE")
        for migration in (db.migrate_v2, db.migrate_v3, db.migrate_v4, db.migrate_v5):
            migration(conn)
        conn.execute("PRAGMA user_version=5")
        conn.execute("INSERT INTO courses(name) VALUES('C')")
        conn.execute(
            """INSERT INTO little_threads(course,source,selection,excerpt)
            VALUES('C','text','a','a')"""
        )
        conn.execute(
            """INSERT INTO little_turns(thread_id,message,answer,sources_json,provider,warning)
            VALUES(1,'question','saved','[]','offline','')"""
        )


def test_existing_v5_upgrade_atomic_and_idempotent(tmp_path, monkeypatch):
    path = tmp_path / "study.sqlite"
    _old_v5(path)
    with monkeypatch.context() as patch:
        patch.setattr(db, "LENS_SCHEMA", db.LENS_SCHEMA + " INVALID;")
        with pytest.raises(sqlite3.OperationalError):
            db.connect(tmp_path)
    with closing(sqlite3.connect(path)) as conn:
        assert not conn.execute(
            "SELECT 1 FROM sqlite_master WHERE name IN ('lens_topics','custom_lenses','lens_probes')"
        ).fetchone()
        assert "lens_json" not in {
            r[1] for r in conn.execute("PRAGMA table_info(little_turns)")
        }
    for _ in range(2):
        with closing(db.connect(tmp_path)) as conn:
            assert conn.execute("PRAGMA user_version").fetchone()[0] == 5
            assert tuple(
                conn.execute("SELECT answer,lens_json FROM little_turns").fetchone()
            ) == ("saved", "{}")
            assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


@pytest.mark.parametrize("scope", [None, "C"])
def test_old_v5_snapshot(tmp_path, scope):
    path = tmp_path / "previous.sqlite"
    _old_v5(path)
    raw = path.read_bytes()
    payload = BytesIO()
    manifest = dict(
        format="cram-coach",
        version=5,
        course=scope,
        database_sha256=sha256(raw).hexdigest(),
    )
    with ZipFile(payload, "w") as archive:
        archive.writestr("study.sqlite", raw)
        archive.writestr("manifest.json", json.dumps(manifest))
    assert snapshots.restore(tmp_path, payload.getvalue(), scope)["ok"]
    with closing(db.connect(tmp_path)) as conn:
        assert tuple(
            conn.execute("SELECT answer,lens_json FROM little_turns").fetchone()
        ) == ("saved", "{}")
        assert not conn.execute("SELECT 1 FROM lens_topics").fetchone()


def test_template_scope_and_topic_trace_restore(tmp_path):
    src, dst = tmp_path / "src", tmp_path / "dst"
    for folder, name in ((src, "C"), (dst, "D")):
        with closing(db.connect(folder)) as conn, conn:
            conn.execute("INSERT INTO courses(name) VALUES(?)", (name,))
            conn.execute(
                "INSERT INTO custom_lenses VALUES(?, 'Title','Description','Test',?,'[]')",
                (name, "PRIVATE_TEMPLATE_" + name),
            )
            conn.execute("INSERT INTO lens_topics VALUES(?,'Area',123)", (name,))
            conn.execute("INSERT INTO pages(course,body) VALUES(?,'Area')", (name,))
            conn.execute(
                "INSERT INTO concepts(course,chapter,title) VALUES(?,'Study','Area')",
                (name,),
            )
            conn.execute(
                "INSERT INTO questions(course,page_id,stem) VALUES(?,1,'Area?')",
                (name,),
            )
            conn.execute(
                "INSERT INTO lens_probes VALUES(1,?,1,1,'Area',?)",
                (name, json.dumps([dict(role="user", content=f"{name} example")])),
            )
            conn.execute(
                "INSERT INTO memories(course,layer,kind,text) VALUES(?,'L2','manual','units')",
                (name,),
            )
    with closing(db.connect(src)) as conn, conn:
        conn.execute(
            """INSERT INTO little_threads(course,source,source_id,selection,excerpt,page_id)
            VALUES('C','page',1,'Area','Area',1)"""
        )
        meta = dict(
            lens_id="C",
            trace=[
                dict(kind="page", page_id=1),
                dict(kind="memory", layer="L2", ids=[1], count=1),
            ],
        )
        conn.execute(
            """INSERT INTO little_turns(thread_id,message,answer,sources_json,provider,warning,lens_json)
            VALUES(1,'why','units','[]','offline','',?)""",
            (json.dumps(meta),),
        )
    single = snapshots.backup(src, "C")
    with ZipFile(BytesIO(single)) as archive:
        assert b"PRIVATE_TEMPLATE_C" not in archive.read("study.sqlite")
    assert snapshots.restore(dst, single, "C")["remapped"]
    with closing(db.connect(dst)) as conn:
        assert [r[0] for r in conn.execute("SELECT id FROM custom_lenses")] == ["D"]
        assert {tuple(r) for r in conn.execute("SELECT * FROM lens_topics")} == {
            ("C", "Area", 123),
            ("D", "Area", 123),
        }
        stored = json.loads(
            conn.execute("SELECT lens_json FROM little_turns").fetchone()[0]
        )
        assert stored["trace"][0]["page_id"] == 2
        assert stored["trace"][1]["ids"] == [2]
        assert stored["trace"][1]["count"] == 1
        probe = conn.execute("SELECT * FROM lens_probes WHERE course='C'").fetchone()
        assert probe["id"] == probe["concept_id"] == probe["question_id"] == 2
        assert json.loads(probe["history_json"])[0]["content"] == "C example"
    snapshots.restore(dst, snapshots.backup(src), replace=True)
    with closing(db.connect(dst)) as conn:
        assert [r[0] for r in conn.execute("SELECT template FROM custom_lenses")] == [
            "PRIVATE_TEMPLATE_C"
        ]
        assert [tuple(r) for r in conn.execute("SELECT * FROM lens_topics")] == [
            ("C", "Area", 123)
        ]
