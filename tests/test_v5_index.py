"""Explicit semantic indexing, fallbacks, validation and durable progress."""

from contextlib import closing
import json

import pytest
from cram_coach import ai_index, indexing, providers, service
from cram_coach.db import connect


def source(tmp_path, n):
    directory = tmp_path / "private-lectures"
    directory.mkdir()
    (directory / "pages.txt").write_text(
        "\n".join(
            f"## Page {i}\nAnchor: topic {i}\nTheorem {i} and its consequences"
            for i in range(1, n + 1)
        ),
        "utf8",
    )
    return directory


def result(payload):
    return dict(
        provider="cli",
        prompt="SECRET",
        text=json.dumps(
            dict(
                concepts=[
                    dict(
                        title="Forces" if payload["stage"] == "map" else "Dynamics",
                        chapter="Mechanics",
                        section="Skills",
                        stars=3,
                        prereqs=[],
                        pages=[p["id"] for p in payload["pages"]],
                    )
                ]
            )
        ),
    )


def test_ai_reuses_map_and_reduce_after_failure_and_restart(tmp_path, monkeypatch):
    data = tmp_path / "study"
    monkeypatch.setattr(indexing, "BATCH", 2)
    service.handle(
        data, "ingest", "C", path=source(tmp_path, 7), index_mode="directory"
    )
    service.handle(data, "concept_edit", "C", id=1, title="Do not replace")
    calls = []

    def run(data, task, material, event, **kw):
        assert task == "index"
        assert str(tmp_path) not in str(material)
        calls.append((material["stage"], material["pages"][0]["id"]))
        if len(calls) == 6:
            raise TimeoutError("SECRET")
        return result(material)

    monkeypatch.setattr(providers, "run", run)
    first = service.handle(data, "index", "C", index_mode="ai")
    assert first["index"]["mode"] == "auto" and first["warning"]
    assert "SECRET" not in str(first)
    with closing(connect(data)) as db:
        assert db.execute("SELECT count(*) FROM ai_batches").fetchone()[0] == 5
        assert not db.execute(
            "SELECT 1 FROM ai_batches WHERE nodes LIKE '%SECRET%'"
        ).fetchone()
    second = service.handle(data, "index", "C", index_mode="ai")
    assert second["index"]["mode"] == "ai" and second["index"]["reused_batches"] == 5
    assert calls == [
        ("map", 1),
        ("map", 3),
        ("map", 5),
        ("map", 7),
        ("reduce", 1),
        ("reduce", 5),
        ("reduce", 5),
    ]
    nodes = service.handle(data, "outline", "C")["concepts"]
    assert {n["title"] for n in nodes} == {"Do not replace", "Dynamics"}
    assert second["trace"] and str(tmp_path) not in str(second)
    third = service.handle(data, "index", "C", index_mode="ai")
    assert third["index"]["new_batches"] == 0 and len(calls) == 7


def test_pause_after_map_commits_without_retaining_writer_lock(tmp_path, monkeypatch):
    data = tmp_path / "data"
    monkeypatch.setattr(indexing, "BATCH", 2)
    service.handle(data, "ingest", "C", path=source(tmp_path, 3))
    monkeypatch.setattr(providers, "run", lambda d, t, p, e, **kw: result(p))

    def checkpoint(stage, done, total, name):
        if (stage, done) == ("map", 2):
            with closing(connect(data)) as other, other:
                other.execute("BEGIN IMMEDIATE")
                assert (
                    other.execute("SELECT count(*) FROM ai_batches").fetchone()[0] == 1
                )
            raise InterruptedError

    with closing(connect(data)) as db, pytest.raises(InterruptedError):
        ai_index.build(db, data, "C", {}, checkpoint)
    resumed = service.run_index(data, "C", "index", index_mode="ai")
    assert resumed["index"]["reused_batches"] == 1
    assert resumed["index"]["new_batches"] == 2


@pytest.mark.parametrize(
    "response",
    [
        dict(provider="offline", warning="private/path"),
        dict(provider="cli", text="bad json"),
        dict(
            provider="cli",
            text=json.dumps(
                dict(
                    concepts=[
                        dict(
                            title="Invalid",
                            chapter="No",
                            stars=2,
                            prereqs=[],
                            pages=[1000],
                        )
                    ]
                )
            ),
        ),
    ],
)
def test_offline_and_invalid_model_output_preserve_local_mode(
    tmp_path, monkeypatch, response
):
    data = tmp_path / "study"
    monkeypatch.setattr(
        providers, "run", lambda *a, **kw: pytest.fail("offline called provider")
    )
    offline = service.handle(
        data, "ingest", "C", path=source(tmp_path, 2), index_mode="ai", offline=True
    )
    assert offline["index"]["mode"] == "auto" and "offline" in offline["warning"]
    monkeypatch.setattr(providers, "run", lambda *a, **kw: response)
    failed = service.handle(data, "index", "C", index_mode="ai")
    assert failed["index"]["mode"] == "auto" and failed["warning"]
    assert "private/path" not in str(failed)
    assert len(service.handle(data, "outline", "C")["concepts"]) == 2
    with closing(connect(data)) as db:
        assert not db.execute("SELECT * FROM ai_batches").fetchone()


def test_background_real_cli_route_and_resume_in_new_job_server(tmp_path, monkeypatch):
    """Use a local process with the real CLI bridge, independently of HTTP providers."""
    import sys
    from cram_coach import web

    data = tmp_path / "study"
    data.mkdir()
    cli = tmp_path / "index-cli.py"
    cli.write_text(
        """import sys, json
raw = sys.stdin.buffer.read().decode("utf8")
body = raw.split("<<<MATERIAL ", 1)[1].split("\\n",1)[1].split("\\nMATERIAL ",1)[0]
payload = json.loads(body)
ids = [p['id'] for p in payload['pages']]
print(json.dumps({'concepts':[dict(title=payload['stage'],chapter='CLI grouped',
    stars=3, pages=ids, prereqs=[])]}))
""",
        "utf8",
    )
    (data / "config.toml").write_text(
        f"[cli]\ncommand={json.dumps(sys.executable)}\nargs=[{json.dumps(str(cli))}]\n",
        "utf8",
    )
    monkeypatch.setenv("CRAM_COACH_CORE", "offline")
    monkeypatch.setenv("CRAM_COACH_INDEX_PROVIDER", "cli")
    jobs = web.Jobs(data)
    queued = service.run_index(
        data,
        "C",
        "ingest",
        path=source(tmp_path, 2),
        index_mode="ai",
        background=jobs.start,
    )
    frames = list(jobs.events(jobs.table[queued["job"]]))
    assert frames[-1]["state"] == "done"
    assert frames[-1]["result"]["index"]["mode"] == "ai", frames[-1]
    assert {f["progress"]["stage"] for f in frames if "progress" in f} == {
        "map",
        "reduce",
        "publish",
    }
    assert str(tmp_path) not in str(frames)
    assert service.handle(data, "outline", "C")["concepts"][0]["title"] == "reduce"
    monkeypatch.setattr(
        providers, "run", lambda *a, **kw: pytest.fail("checkpoint not reused")
    )
    fresh = web.Jobs(data)
    job = fresh.start(dict(task="index", course="C", index_mode="ai"))
    last = list(fresh.events(fresh.table[job["job"]]))[-1]
    assert last["result"]["index"]["reused_batches"] == 2


def test_semantic_checkpoints_survive_snapshot_id_translation(tmp_path, monkeypatch):
    from cram_coach import snapshots

    first, second = tmp_path / "first", tmp_path / "second"
    monkeypatch.setattr(providers, "run", lambda d, t, p, e, **kw: result(p))
    service.handle(first, "ingest", "C", path=source(tmp_path, 2), index_mode="ai")
    service.handle(second, "demo")
    payload = snapshots.backup(first, "C")
    assert snapshots.restore(second, payload, "C")["remapped"]

    def reject(*args, **kwargs):
        raise AssertionError("Model called again")

    monkeypatch.setattr(providers, "run", reject)
    result_after = service.handle(second, "index", "C", index_mode="ai")
    assert result_after["index"]["reused_batches"] == 2
    assert result_after["index"]["mode"] == "ai"
    with closing(connect(second)) as db:
        assert (
            db.execute("""SELECT count(*) FROM concept_pages cp
            JOIN concepts c ON c.id=cp.concept_id JOIN pages p ON p.id=cp.page_id
            WHERE c.active AND c.course='C' AND p.course='C'""").fetchone()[0]
            == 2
        )
