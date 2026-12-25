"""All course and CLI data here are generated in the pytest workspace."""

from contextlib import closing
from http.client import HTTPConnection
import json
import sys
from threading import Event, Thread
import time

import pytest

from cram_coach import retrieval, service, web
from cram_coach.db import connect
from cram_coach.providers import cli


def test_live_cli_gate(tmp_path):
    gate = tmp_path / "gate"
    args = [
        sys.executable,
        "-u",
        "-c",
        "import pathlib,sys,time\n"
        "print('Atlas')\n"
        "while not pathlib.Path(sys.argv[1]).exists(): time.sleep(.01)\n"
        "print('Sentinel')",
        str(gate),
    ]
    parts = []

    def publish(part):
        parts.append(part.strip())
        gate.touch()

    result = cli.invoke(
        args, b"", tmp_path, cli.environment([]), 5, Event(), on_delta=publish
    )
    assert parts == result.splitlines() == ["Atlas", "Sentinel"]


def test_cli_to_http_without_buffering(tmp_path, monkeypatch):
    for key in ("CORE", "CORE_MODEL", "API_KEY"):
        monkeypatch.delenv("CRAM_COACH_" + key, raising=False)
    gate = tmp_path / "ack"
    args = [
        "-u",
        "-c",
        "import sys,time,pathlib\n"
        "print('Atlas')\n"
        "while not pathlib.Path(sys.argv[1]).exists(): time.sleep(.01)\n"
        "print('Sentinel')",
        str(gate),
    ]
    (tmp_path / "config.toml").write_text(
        '[providers]\ncore="cli"\n[cli]\ntimeout=5\n'
        f"command={json.dumps(sys.executable)}\nargs={json.dumps(args)}",
        encoding="utf8",
    )
    with web.server(tmp_path, 0) as app:
        thread = Thread(target=app.serve_forever, daemon=True)
        thread.start()
        try:
            job = app.jobs.start(dict(task="test"))["job"]
            with closing(HTTPConnection(*app.server_address, timeout=6)) as conn:
                conn.request("GET", f"/events/{job}?format=sse")
                response = conn.getresponse()

                def read():
                    kind = response.readline().decode().strip()
                    payload = json.loads(response.readline()[6:])
                    assert response.readline() == b"\n"
                    return kind, payload

                assert read()[0] == "event: status"
                kind, first = read()
                assert kind == "event: delta" and first["delta"].strip() == "Atlas"
                assert app.jobs.poll(job, False)["state"] == "running"
                gate.touch()
                assert read()[1]["delta"].strip() == "Sentinel"
                assert read()[0] == "event: done"
        finally:
            gate.touch()
            app.shutdown()
            thread.join()


def test_cancel_cli_tree(tmp_path):
    marker = tmp_path / "survived"
    cancel = Event()
    args = [
        sys.executable,
        "-u",
        "-c",
        "import sys,time,subprocess\n"
        "subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]])\n"
        "print('Atlas')\ntime.sleep(20)",
        "import pathlib,sys,time;time.sleep(.8);pathlib.Path(sys.argv[1]).touch()",
        str(marker),
    ]
    start = time.monotonic()
    with pytest.raises(cli.Failed, match="Cancelled"):
        cli.invoke(
            args,
            b"",
            tmp_path,
            cli.environment([]),
            5,
            cancel,
            on_delta=lambda _: cancel.set(),
        )
    assert time.monotonic() - start < 4
    time.sleep(1)
    assert not marker.exists()


@pytest.fixture
def atlas(tmp_path):
    sample = service.handle(tmp_path, "demo", "Atlas")["Atlas"]["sample"]
    with closing(connect(tmp_path)) as db, db:
        db.execute(
            """INSERT OR REPLACE INTO file_tiers(file_id,course,tier,source)
        SELECT file_id,course,'T0','manual' FROM pages WHERE id=?""",
            (sample["page_id"],),
        )
        fid = db.execute(
            "INSERT INTO files(course,path) VALUES('Atlas','basis.md')"
        ).lastrowid
        db.execute(
            "INSERT INTO file_tiers(file_id,course,tier,source) VALUES(?,'Atlas','T1','manual')",
            (fid,),
        )
        pid = db.execute(
            """INSERT INTO pages(course,file_id,filename,num,title,anchor,body)
            VALUES('Atlas',?,'basis.md',1,'单位格','面积',?)""",
            (fid, "单位格" * 400),
        ).lastrowid
        db.execute(
            "INSERT INTO idx(rowid,title,anchor,body) SELECT id,title,anchor,body FROM pages WHERE id=?",
            (pid,),
        )
        cid = db.execute(
            "INSERT INTO concepts(course,chapter,title,stars) VALUES('Atlas','A','单位格',2)"
        ).lastrowid
        db.execute("INSERT INTO concept_pages VALUES(?,?,0)", (cid, pid))
        db.execute(
            "UPDATE concepts SET prereqs=? WHERE id=?",
            (json.dumps([cid]), sample["concept_id"]),
        )
    return sample


def test_two_hops(tmp_path, atlas):
    cid = atlas["concept_id"]
    with closing(connect(tmp_path)) as db:
        hops = []
        pages, _ = retrieval.recall(db, "Atlas", "面积", cid=cid, budget=300, hops=hops)
        assert sum(len(p["body"]) for p in pages) <= 300
        assert [h["hop"] for h in hops] == [1, 2]
        assert hops[0]["authority"] == "T0_final_review"
        assert pages[1]["tier"] == "T1" and len(pages[1]["body"].encode()) <= 384
    lens = service.handle(
        tmp_path, "lens_run", "Atlas", concept_id=cid, lens_id="explain_twice"
    )
    assert lens["evidence_hops"] == hops
    assert lens["sources"][1]["quote"].startswith("单位格")
    lesson = service.handle(tmp_path, "lesson_start", "Atlas", id=cid)
    assert lesson["evidence_hops"] == hops


def test_rrf_and_cross_course_filter(tmp_path, atlas):
    service.handle(tmp_path, "demo", "Sentinel")
    with closing(connect(tmp_path)) as db, db:
        primary = atlas["page_id"]
        other = db.execute("SELECT id FROM pages WHERE filename='basis.md'").fetchone()[
            0
        ]
        for pid in (primary, other):
            db.execute(
                "UPDATE idx SET title='matching',anchor='',body='matching' WHERE rowid=?",
                (pid,),
            )
        db.execute("UPDATE file_tiers SET tier='T2' WHERE course='Atlas'")
        db.execute(
            "UPDATE file_tiers SET tier='T0' WHERE file_id=(SELECT file_id FROM pages WHERE id=?)",
            (other,),
        )
        pages, _ = retrieval.recall(db, "Atlas", "matching")
        assert pages[0]["id"] == other and pages[0]["authority"] == "T0_final_review"
        foreign = db.execute(
            "SELECT id FROM concepts WHERE course='Sentinel' LIMIT 1"
        ).fetchone()[0]
        db.execute(
            "UPDATE concepts SET prereqs=? WHERE id=?",
            (json.dumps([foreign]), atlas["concept_id"]),
        )
        context = retrieval.question_context(db, "Atlas", atlas["question_id"], 300)
        assert not context["sources"] and len(context["evidence_hops"]) == 1


def test_named_sse(tmp_path, atlas):
    with web.server(tmp_path, 0) as app:
        thread = Thread(target=app.serve_forever, daemon=True)
        thread.start()

        def frames(task, **kwargs):
            job = app.jobs.start(
                dict(course="Atlas", task=task, offline=True, **kwargs)
            )
            with closing(HTTPConnection(*app.server_address, timeout=5)) as conn:
                conn.request(
                    "GET",
                    "/events/" + job["job"] + "?format=sse",
                    headers={"Accept-Encoding": "gzip"},
                )
                response = conn.getresponse()
                assert response.status == 200 and not response.getheader(
                    "Content-Encoding"
                )
                result = []
                for frame in response.read().decode().strip().split("\n\n"):
                    event, data = frame.split("\n")
                    result.append(
                        (
                            event.removeprefix("event: "),
                            json.loads(data.removeprefix("data: ")),
                        )
                    )
                return result

        try:
            for task, args in [
                (
                    "lens_run",
                    dict(lens_id="explain_twice", concept_id=atlas["concept_id"]),
                ),
                (
                    "little_ask",
                    dict(
                        source="page",
                        source_id=atlas["page_id"],
                        selection="每排格数",
                        message="什么意思？",
                    ),
                ),
                ("lesson_start", dict(id=atlas["concept_id"])),
            ]:
                events = frames(task, **args)
                assert events[0][0] == "status" and events[-1][0] == "done"
                assert sum(kind == "delta" for kind, _ in events) > 1
                if task != "little_ask":
                    assert any(
                        item.get("evidence_hops")
                        for kind, item in events
                        if kind == "status"
                    )
            assert frames("lens_run", lens_id="invalid")[-1][0] == "error"
        finally:
            app.shutdown()
            thread.join()
