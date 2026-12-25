"""End-to-end incremental import, versioned evidence, migration and event flow."""

from contextlib import closing
from hashlib import sha256
import json
import sqlite3
import threading
from urllib.request import Request, urlopen

import pytest

from cram_coach import db, indexing, ingest, media, providers, service, web


def test_atomic_v3_upgrade_preserves_history_and_roots(tmp_path, monkeypatch):
    src = tmp_path / "questions"
    src.mkdir()
    data = tmp_path / "study"
    data.mkdir()
    payload = b"Anchor: speed\nQ: 2 + 3\nAnswer: 5"
    (src / "a.md").write_bytes(payload)
    path = data / "study.sqlite"
    with closing(sqlite3.connect(path)) as old, old:
        db.migrate_v2(old)
        db.migrate_v3(old)
        old.execute(
            "INSERT INTO files VALUES(1,'C',?,'a.md',?)",
            (str(src), sha256(payload).hexdigest()),
        )
        old.executescript("""
        INSERT INTO courses(name) VALUES('C');
        INSERT INTO text_only VALUES(1);
        INSERT INTO pages VALUES(1,'C',1,'a.md',1,'A','2 + 3',0,'speed');
        INSERT INTO idx(rowid,title,anchor,body) VALUES(1,'A','speed','2 + 3');
        INSERT INTO concepts(course,chapter,title,stars) VALUES('C','Custom','Saved',2);
        INSERT INTO concept_pages VALUES(1,1,1);
        INSERT INTO concept_notes VALUES(1,NULL,'memo');
        INSERT INTO srs_cards(course,concept_id,card_type,front,back,source_ref,fsrs_state_json,due_at,created_at,reps)
          VALUES('C',1,'check','Front','Back','(a.md p.1)','{"card_id":1}','2030-01-01','2020-01-01',1);
        INSERT INTO review_logs VALUES(1,1,1,0,1600000000000,0,'UTC',4,1,'misread','units',0,NULL);
        """)
    with monkeypatch.context() as patch:
        patch.setattr(media, "SCHEMA", media.SCHEMA + " INVALID;")
        with pytest.raises(sqlite3.OperationalError):
            db.connect(data)
    with closing(sqlite3.connect(path)) as old:
        assert old.execute("PRAGMA user_version").fetchone()[0] == 3
        assert not old.execute(
            "SELECT 1 FROM sqlite_master WHERE name='bindings'"
        ).fetchone()
    for _ in range(2):
        with closing(db.connect(data)) as upgraded:
            assert upgraded.execute("PRAGMA user_version").fetchone()[0] == 5
            assert upgraded.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            assert tuple(
                upgraded.execute(
                    "SELECT reps,fsrs_state_json FROM srs_cards"
                ).fetchone()
            ) == (1, '{"card_id":1}')
        assert service.handle(data, "folders", "C")["folders"][0]["safe"]
        assert service.handle(data, "sync", "C")["unchanged"] == 1
        topic = service.handle(data, "concept", "C", id=1)
        assert topic["note"] == "memo" and topic["concept"]["chapter"] == "Custom"
        assert (
            service.handle(data, "memory_list", "C", layer="L2")["items"][0]["count"]
            == 1
        )


def fixture(tmp_path):
    data = tmp_path / "data"
    a, b = tmp_path / "lectures", tmp_path / "bank"
    a.mkdir()
    b.mkdir()
    return data, a, b


def test_sync_revisions_do_not_reset_exam_or_notes(tmp_path, monkeypatch):
    data, a, b = fixture(tmp_path)
    (a / "a.md").write_text("Anchor: velocity\nQ: 6 + 7\nAnswer: 13", "utf8")
    (b / "b.md").write_text("Anchor: distance\nA different concept.", "utf8")

    def run(action, **args):
        return service.handle(data, action, "A", **args)

    assert run("ingest", path=a)["files"] == 1
    assert run("ingest", path=b)["files"] == 1
    assert [r["name"] for r in run("folders")["folders"]] == ["lectures", "bank"]
    run(
        "concept_edit", id=1, chapter="Mine", section="First", title="My topic", stars=1
    )
    run("note", id=1, note="handwritten")
    card = next(c for c in run("flashcards")["cards"] if c["concept_id"] == 1)
    current = run("review", card_id=card["id"], mastery_level=5)["card"]
    exam = run("mock_create", count=1)
    decoded = []
    original = ingest.decode

    def decode(blob, ext):
        decoded.append(blob)
        return original(blob, ext)

    monkeypatch.setattr(ingest, "decode", decode)
    assert run("sync")["unchanged"] == 2
    assert run("sync", verify_hash=True)["index"]["pages"] == 0
    assert decoded == []
    (a / "a.md").write_text("Anchor: velocity\nQ: 11 + 12\nAnswer: 23", "utf8")
    (b / "c.md").write_text("Anchor: energy\nThird topic.", "utf8")
    result = run("sync")
    assert result["files"] == 2 and result["updated"] == 1 and result["unchanged"] == 1
    assert len(decoded) == 2 and result["index"]["pages"] == 2
    detail = run("concept", id=1)
    assert detail["note"] == "handwritten" and detail["concept"]["chapter"] == "Mine"
    assert detail["concept"]["stars"] == 1 and detail["concept"]["section"] == "First"
    assert len(detail["pages"]) == 1 and "11 + 12" in detail["pages"][0]["body"]
    assert not run("page", id=1)["current"]
    with pytest.raises(LookupError):
        run("search", query="6 + 7")
    assert run("search", query="11 + 12")["results"]
    assert run("mock_get", exam_id=exam["exam_id"])["items"][0]["stem"] == "6 + 7"
    assert run("mock_create", count=1)["items"][0]["stem"] == "11 + 12"
    assert run("practice", id=1)["stem"] == "11 + 12"
    with closing(db.connect(data)) as conn:
        saved = conn.execute(
            "SELECT * FROM srs_cards WHERE id=?", (card["id"],)
        ).fetchone()
        assert all(saved[k] == current[k] for k in saved.keys())
    (a / "a.md").write_bytes(b"%PDF-1.4")
    assert run("sync")["updated"] == 0
    assert run("search", query="11 + 12")["results"]


def test_content_aliases_and_folder_scope(tmp_path):
    data, a, b = fixture(tmp_path)
    for root in (a, b):
        (root / "same.md").write_text("Anchor: alpha\nEvidence shared across folders")
    result = service.handle(data, "ingest", "A", paths=[a, b])
    assert result["files"] == result["duplicates"] == 1
    service.handle(data, "ingest", "B", path=b)
    with pytest.raises(ValueError):
        service.handle(data, "sync", "B", folder_ids=[1])
    (a / "same.md").write_text("Anchor: beta\nEvidence changed")
    assert service.handle(data, "sync", "A", folder_ids=[1])["updated"] == 1
    assert service.handle(data, "search", "A", query="alpha")["results"]
    with pytest.raises(LookupError):
        service.handle(data, "search", "B", query="beta")
    (b / "same.md").write_text("Anchor: beta\nEvidence changed")
    assert service.handle(data, "sync", "A")["duplicates"] == 1
    with pytest.raises(LookupError):
        service.handle(data, "search", "A", query="alpha")


def test_map_batches_and_model_merge_are_bounded(tmp_path, monkeypatch):
    data, a, b = fixture(tmp_path)
    n = 2 * indexing.BATCH + 3
    for i in range(n):
        content = (
            f"Source {i} "
            + ("long discussions. " * 100)
            + f"\n考点：term {i}\n重点：conclusion {i}"
        )
        (a / f"{i:03}.md").write_text(content, "utf8")
    (b / "other.md").write_text(
        "考点：term 0\nSame concept in a problem sheet.", "utf8"
    )
    calls = []

    def fake(data, task, material, event, **options):
        assert task == "merge"
        pages = material["pages"]
        calls.append(pages)
        return dict(
            provider="local",
            text=json.dumps(
                dict(
                    concepts=[
                        dict(
                            title="Merged",
                            chapter="One",
                            section="Review",
                            stars=3,
                            pages=[p["id"] for p in pages],
                            prereqs=[],
                        )
                    ]
                )
            ),
        )

    monkeypatch.setattr(providers, "run", fake)
    result = service.handle(data, "ingest", "A", paths=[a, b])
    assert not calls and result["index"]["batches"] == 3
    tree = service.handle(data, "tree", "A")
    topics = [
        q
        for chapter in tree["chapters"]
        for s in chapter["sections"]
        for q in s["concepts"]
    ]
    assert {pid for q in topics for pid in q["pages"]} == set(range(1, n + 2))
    assert len(next(q for q in topics if q["title"] == "term 0")["pages"]) == 2
    merged = service.model(data, "merge", "A")
    assert len(calls) == 3 and all(len(batch) <= indexing.BATCH for batch in calls)
    assert "conclusion 0" in str(calls[0][0]["summary"])
    assert len(merged["data"]["concepts"]) == 1
    assert merged["data"]["concepts"][0]["section"] == "Review"


def test_directory_then_index_and_dependencies(tmp_path, monkeypatch):
    data, a, b = fixture(tmp_path)
    chapter = a / "Ch1"
    chapter.mkdir()
    (chapter / "first.md").write_text("Anchor: Area\n面积是平面所占的大小。", "utf8")
    (chapter / "second.md").write_text(
        "Anchor: Volume\n先修：Area\n体积需要用到底面积。", "utf8"
    )
    monkeypatch.setattr(providers, "run", lambda *a, **kw: pytest.fail("not local"))
    output = service.handle(data, "ingest", "A", path=a, index_mode="directory")
    assert output["index"]["mode"] == "directory"
    assert service.handle(data, "tree", "A")["chapters"][0]["title"] == "Ch1"
    assert service.handle(data, "index", "A")["index"]["pages"] == 2
    assert service.handle(data, "graph", "A")["edges"] == [dict(source=1, target=2)]
    with pytest.raises(ValueError):
        service.handle(data, "concept_edit", "A", id=1, prereqs=[2])
    assert service.handle(data, "graph", "A")["edges"] == [dict(source=1, target=2)]


def test_directory_tree_distinguishes_same_filename_in_two_roots(tmp_path):
    data, a, b = fixture(tmp_path)
    for i, root in enumerate((a, b)):
        (root / "week.md").write_text(f"Anchor: Unit {i}\nLecture {i}.", "utf8")
    service.handle(data, "ingest", "A", paths=[a, b], index_mode="directory")
    tree = service.handle(data, "tree", "A")
    assert {ch["title"] for ch in tree["chapters"]} == {a.name, b.name}
    assert str(tmp_path) not in str(tree)


def test_sse_pause_and_resume_without_writer_lock(tmp_path, monkeypatch):
    data, a, b = fixture(tmp_path)
    service.handle(data, "demo")
    for i in range(4):
        (a / f"{i}.md").write_text(f"Anchor: New {i}\nSubject {i}")
    reached, release = threading.Event(), threading.Event()
    original = indexing.map_page

    def block(row, directory):
        reached.set()
        assert release.wait(10)
        return original(row, directory)

    monkeypatch.setattr(indexing, "map_page", block)
    with web.server(data, 0) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        root = f"http://127.0.0.1:{server.server_port}"

        def post(action, **kw):
            request = Request(
                root + "/api",
                json.dumps(dict(action=action, course="Orbit", **kw)).encode(),
                {"Content-Type": "application/json"},
            )
            with urlopen(request, timeout=5) as reply:
                return json.load(reply)

        try:
            job = post("ingest", path=str(a))["job"]
            assert reached.wait(5)
            assert post("pause", job=job)["state"] == "paused"
            release.set()
            assert post("note", id=1, note="during pause")["note"] == "during pause"
            assert post("poll", job=job)["state"] == "paused"
            post("resume", job=job)
            with urlopen(root + "/events/" + job, timeout=5) as stream:
                frames = [
                    json.loads(line[6:])
                    for line in stream
                    if line.startswith(b"data: ")
                ]
            assert any(frame["state"] == "paused" for frame in frames)
            assert {"map", "reduce", "publish"} <= {
                r["progress"]["stage"] for r in frames if "progress" in r
            }
            assert str(a) not in str(frames)
            assert (
                frames[-1]["state"] == "done"
                and frames[-1]["result"]["index"]["pages"] >= 4
            )
            more = post("start", task="sync")["job"]
            with urlopen(root + "/events/" + more, timeout=5) as stream:
                frames = [
                    json.loads(line[6:])
                    for line in stream
                    if line.startswith(b"data: ")
                ]
            assert any(f.get("progress", {}).get("stage") == "scan" for f in frames)
            assert frames[-1]["result"]["unchanged"] >= 4
        finally:
            release.set()
            server.shutdown()
            worker.join()


def test_replaced_folio_does_not_inherit_an_unrelated_topic(tmp_path):
    data, src, _ = fixture(tmp_path)
    file = src / "lecture.md"
    original = "## Page 1\nAnchor: Volume\nVolume depends on area.\n## Page 2\nAnchor: Energy\nEnergy in joules."
    file.write_text(original, "utf8")
    service.handle(data, "ingest", "A", path=src)
    file.write_text("## Page 1\nAnchor: Speed\nSpeed is distance over time.", "utf8")
    service.handle(data, "sync", "A")
    topics = service.handle(data, "outline", "A")["concepts"]
    assert [t["title"] for t in topics] == ["Speed"]
    assert (
        service.handle(data, "concept", "A", id=topics[0]["id"])["pages"][0]["anchor"]
        == "Speed"
    )
    file.write_text(original, "utf8")
    assert service.handle(data, "sync", "A")["files"] == 0
    assert {q["title"] for q in service.handle(data, "outline", "A")["concepts"]} == {
        "Volume",
        "Energy",
    }


def test_merge_rejects_cross_batch_references_and_preserves_manual_chain(
    tmp_path, monkeypatch
):
    data, src, _ = fixture(tmp_path)
    (src / "book.md").write_text(
        "\n".join(
            f"## Page {i}\nAnchor: theorem {i}\nDefinition {i}." for i in range(1, 20)
        ),
        "utf8",
    )
    service.handle(data, "ingest", "A", path=src)
    service.handle(data, "concept_edit", "A", id=2, title="Custom", prereqs=[1])
    before = service.handle(data, "tree", "A")

    def run(data, task, material, cancel, **kw):
        ids = [p["id"] for p in material["pages"]]
        if invalid and ids[0] > 1:
            ids.append(1)
        out = dict(
            concepts=[
                dict(chapter="Merged", title="New", pages=ids, stars=2, prereqs=[])
            ]
        )
        return dict(provider="local", text=json.dumps(out))

    invalid = True
    monkeypatch.setattr(providers, "run", run)
    assert "error" in service.model(data, "merge", "A")
    assert service.handle(data, "tree", "A") == before
    invalid = False
    after = service.model(data, "merge", "A")["data"]["concepts"]
    assert {n["title"] for n in after} == {"Custom", "theorem 1", "New"}
    assert service.handle(data, "graph", "A")["edges"] == [dict(source=1, target=2)]


def test_offline_folder_retains_last_good_version(tmp_path):
    data, root, _ = fixture(tmp_path)
    (root / "source.md").write_text("Anchor: exponent\nA useful property.", "utf8")
    service.handle(data, "ingest", "A", path=root)
    root.rename(root.with_name("disconnected"))
    result = service.handle(data, "sync", "A")
    assert result["files"] == result["pages"] == 0 and result["missing_folders"] == 1
    assert service.handle(data, "search", "A", query="exponent")["results"]


def test_contract_json_samples_are_well_formed():
    import re
    from pathlib import Path

    contract = (Path(__file__).parents[1] / "API_V5_CONTRACT.md").read_text("utf8")
    examples = re.findall(r"\x60{3}json\n(.*?)\n\x60{3}", contract, re.S)
    assert examples
    for sample in examples:
        assert isinstance(json.loads(sample), dict)
    for name in (
        service.memory.ACTIONS
        | service.vision.ACTIONS
        | service.little.ACTIONS
        | service.INDEX_TASKS
    ):
        assert name in contract
