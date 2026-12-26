from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

import pytest

from cram_coach import db, mock_exam, outline
from cram_coach.service import handle
from cram_coach.web import server


def test_atomic_v2_upgrade(tmp_path, monkeypatch):
    path = tmp_path / "study.sqlite"
    with closing(sqlite3.connect(path)) as conn, conn:
        db.migrate_v2(conn)
        conn.executescript("""
        INSERT INTO courses(name,current,step,intuition) VALUES('Cloud',1,5,'bigger');
        INSERT INTO pages(id,course,filename,num,title,body,anchor) VALUES(1,'Cloud','notes.md',2,'Area','Rectangle','Area');
        INSERT INTO idx(rowid,title,body,anchor) VALUES(1,'Area','Rectangle','Area');
        INSERT INTO concepts(id,course,chapter,title,stars,mastery) VALUES(1,'Cloud','A','Area',3,2);
        INSERT INTO concept_pages VALUES(1,1,1);
        INSERT INTO concept_notes VALUES(1,NULL,'memo');
        INSERT INTO concept_messages VALUES(1,1,'user','why');
        INSERT INTO questions(id,course,page_id,stem,answer) VALUES(1,'Cloud',1,'2+3','5');
        INSERT INTO attempts VALUES(1,'Cloud',1,'5',100,'uncertain','[]',1);
        """)
    with monkeypatch.context() as patch:
        patch.setattr(mock_exam, "SCHEMA", mock_exam.SCHEMA + " INVALID STATEMENT;")
        with pytest.raises(sqlite3.OperationalError):
            db.connect(tmp_path)
    with closing(sqlite3.connect(path)) as conn:
        assert conn.execute("pragma user_version").fetchone()[0] == 2
        assert not conn.execute(
            "select 1 from sqlite_master where name='tutor_sessions'"
        ).fetchone()
        assert "mastery_level" not in {
            r[1] for r in conn.execute("pragma table_info(concepts)")
        }
    for _ in range(2):
        with closing(db.connect(tmp_path)) as conn:
            assert conn.execute("pragma user_version").fetchone()[0] == 5
            assert conn.execute("pragma integrity_check").fetchone()[0] == "ok"
        assert handle(tmp_path, "status", "Cloud")["uncertain"]
        concept = handle(tmp_path, "concept", "Cloud", id=1)
        assert concept["messages"][0]["content"] == "why" and concept["note"] == "memo"
        assert (
            handle(tmp_path, "search", "Cloud", query="Rectangle")["results"][0]["id"]
            == 1
        )
        assert handle(tmp_path, "graph", "Cloud")["nodes"][0]["mastery_level"] == 3


@pytest.fixture
def orbit(tmp_path):
    handle(tmp_path, "demo")

    def run(action, **kw):
        return handle(tmp_path, action, "Orbit", **kw)

    return run


def test_graph_escaping_cycles_and_isolation(tmp_path, orbit):
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute(
            "UPDATE concepts SET title=? WHERE id=1", ('Line "a":(b)\n[#] <tag>',)
        )
        conn.execute("UPDATE concepts SET prereqs='[1,1]' WHERE id=2")
    result = orbit("graph")
    assert result == orbit("graph")
    assert result["edges"] == [{"source": 1, "target": 2}]
    assert 'n1["Line #quot;a#quot;:(b) #91;#35;#93; #60;tag#62;"]' in result["mermaid"]
    assert "n1 --> n2" in result["mermaid"]
    assert (
        result["markmap_md"].count("\n### ") == 2
        and "<tag>" not in result["markmap_md"]
    )
    for invalid in ("[2]", "[999]", "[true]"):
        with closing(db.connect(tmp_path)) as conn, conn:
            conn.execute("UPDATE concepts SET prereqs=? WHERE id=1", (invalid,))
        with pytest.raises(ValueError):
            orbit("graph")


def test_graph_after_topic_rename(tmp_path, orbit):
    orbit("flashcards")
    session = orbit("tutor_start", id=1, offline=True)["session"]
    with closing(db.connect(tmp_path)) as conn, conn:
        outline.replace(
            conn,
            "Orbit",
            [dict(title="New", chapter="A", pages=[1, 3], stars=2, prereqs=[])],
            {1, 2, 3},
        )
    node = next(n for n in orbit("graph")["nodes"] if n["title"] == "New")
    assert (
        node["tutor_step"] == 1
        and node["status"] == "learning"
        and node["fsrs_due_count"] == 1
    )
    assert (
        orbit("tutor_state", session_id=session["id"])["session"]["concept_id"]
        == node["id"]
    )


def test_practice_rescore_is_atomic(tmp_path, orbit):
    for _ in range(3):
        orbit("next")
    orbit("submit-intuition", intuition="面积变大")
    with pytest.raises(ValueError):
        orbit("grade", answer="12", mastery_level=6)
    assert orbit("status")["step"] == 4
    graded = orbit(
        "grade",
        answer="12",
        mastery_level=2,
        note="retry",
        timezone="UTC",
        duration_ms=800,
    )
    assert graded["srs"]["mistake_tag"] == "guessed" and graded["uncertain"]
    assert orbit("graph")["nodes"][0]["status"] == "weak"
    assert orbit("mistake_radar")["by_tag"] == {"guessed": 1}
    corrected = orbit("confidence", uncertain=False)
    assert (
        corrected["srs"]["mastery_level"] == 4 and corrected["srs"]["note"] == "retry"
    )
    assert orbit("mistake_radar")["by_tag"] == {}
    with closing(db.connect(tmp_path)) as conn:
        assert [
            tuple(r)
            for r in conn.execute("SELECT rating,timezone,duration_ms FROM review_logs")
        ] == [(3, "UTC", 800)]
        assert (
            conn.execute("select reps from srs_cards where course='Orbit'").fetchone()[
                0
            ]
            == 1
        )


def test_http_anki_sse_and_graph(tmp_path, orbit):
    with server(tmp_path, 0) as srv:
        worker = threading.Thread(target=srv.serve_forever, daemon=True)
        worker.start()
        root = f"http://127.0.0.1:{srv.server_port}"

        def post(**args):
            req = Request(
                root + "/api",
                json.dumps(args).encode(),
                {"Content-Type": "application/json"},
            )
            with urlopen(req, timeout=5) as response:
                return json.load(response)

        try:
            assert post(course="Orbit", action="graph") == orbit("graph")
            course = "光学 + A"
            post(course=course, action="setup")
            assert post(course="Orbit", action="page", id=1)["id"] == 1
            for action in ("page", "preview"):
                for fields, status in (
                    ({"id": 1}, 404),
                    ({"id": 99999}, 404),
                    ({"id": "invalid"}, 400),
                    ({}, 400),
                ):
                    with pytest.raises(HTTPError) as exc:
                        post(course=course, action=action, **fields)
                    assert exc.value.code == status
            url = root + "/export/anki/" + quote(course)
            with pytest.raises(HTTPError) as exc:
                urlopen(url, timeout=5)
            assert exc.value.code == 404
            source = tmp_path.parent / (tmp_path.name + "-source")
            source.mkdir()
            (source / "notes.md").write_text(
                "Anchor: Area\nQ: 3 × 4 = ?\nAnswer: 12", encoding="utf-8"
            )
            post(action="ingest", course=course, path=str(source))
            assert post(action="flashcards", course=course)["cards"]
            with urlopen(url, timeout=5) as response:
                assert (
                    response.read().startswith(b"PK")
                    and 'filename="naiwa-coach.apkg"' in response.headers["Content-Disposition"]
                )
            job = post(
                action="start", course="Orbit", task="tutor_start", id=1, offline=True
            )["job"]
            with urlopen(root + "/events/" + job, timeout=5) as stream:
                events = [
                    json.loads(line[6:])
                    for line in stream
                    if line.startswith(b"data: ")
                ]
            assert any("delta" in e for e in events)
            assert events[-1]["state"] == "done"
            assert events[-1]["result"]["session"]["current_step"] == 1
            assert "lesson_json" not in str(events)
        finally:
            srv.shutdown()
            worker.join()


def test_v3_cli(tmp_path, orbit):
    def call(*args):
        out = subprocess.check_output(
            [
                sys.executable,
                "-m",
                "cram_coach.cli",
                "--data-dir",
                str(tmp_path),
                *args,
                "-c",
                "Orbit",
                "--json",
            ],
            timeout=10,
        )
        return json.loads(out)

    assert call("graph") == orbit("graph")
    assert call("tutor_start", "1", "--offline")["step_name"] == "intuition"
    call("flashcards")
    out = tmp_path / "deck.apkg"
    info = call("export-anki", "-o", str(out))
    assert Path(info["file"]).read_bytes().startswith(b"PK")
