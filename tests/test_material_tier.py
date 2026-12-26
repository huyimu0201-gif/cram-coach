"""All source directories and provider replies here are synthetic."""

from contextlib import closing
import json

import pytest

from cram_coach import db, material_tier, providers, service


def test_tier_preview_and_overrides_survive_replacement(tmp_path, monkeypatch):
    data, root = tmp_path / "db", tmp_path / "term"
    folder = root / "Atlas"
    folder.mkdir(parents=True)
    paths = {"老师划重点/概览": "T0", "实验/一": "T1", "slides": "T2", "exam": "T0"}
    for name in paths:
        source = folder / (name + ".md")
        source.parent.mkdir(exist_ok=True)
        source.write_text(name, "utf8")
    preview = service.handle(data, "ingest_preview", path=root)["courses"][0]
    assert {r["path"][:-3]: r["tier"] for r in preview["files"]} == paths
    assert all(0 < r["confidence"] <= 1 for r in preview["files"])
    assert not data.exists()
    monkeypatch.setattr(
        providers, "run", lambda *a, **k: pytest.fail("unexpected model")
    )

    def call(action, **kw):
        return service.handle(data, action, "Atlas", **kw)

    call("ingest", path=folder, index_mode="ai", offline=True)

    def slides():
        return next(r for r in call("file_tiers")["files"] if r["path"] == "slides.md")

    fid = slides()["file_id"]
    with pytest.raises(ValueError):
        call("file_tier", file_id=fid, tier="T9")
    call("file_tier", file_id=fid, tier="T0")
    call("sync")
    assert slides()["manual_override"] == 1
    for version in ("updated slides", "slides"):
        (folder / "slides.md").write_text(version, "utf8")
        call("sync", verify_hash=True)
        row = slides()
        assert row["tier"] == "T0" and row["source"] == "manual"
        assert row["file_id"] != fid
        fid = row["file_id"]
    with closing(db.connect(data)) as conn:
        with pytest.raises(LookupError):
            material_tier.set_tier(conn, "Sentinel", dict(file_id=fid, tier="T2"))


def test_review_one_batch_after_commit(tmp_path, monkeypatch):
    data = tmp_path / "db"
    folders = [tmp_path / "a", tmp_path / "b"]
    for i, path in enumerate(folders):
        path.mkdir()
        (path / f"{i}.md").write_text(f"期末必会提纲{i}\nQ: 3+4?\nAnswer: hidden", "utf8")
    seen = []

    def respond(data, task, payload, event, **kw):
        if payload["stage"] != "material_tier":
            return {"provider": "offline"}
        assert task == "index" and str(tmp_path) not in str(payload)
        assert "hidden" not in str(payload)
        assert all(
            0 < len(f["summary"]) <= 300 and f["question_density"] == 1
            for f in payload["files"]
        )
        seen.append(payload["files"])
        # Concurrent manual edits between prediction and review win.
        service.handle(
            data,
            "file_tier",
            "Atlas",
            file_id=payload["files"][0]["file_id"],
            tier="T1",
        )
        return dict(
            provider="cli",
            text=json.dumps(
                dict(
                    files=[
                        dict(
                            file_id=f["file_id"],
                            tier="T0",
                            reason="期末必会",
                            confidence=0.99,
                        )
                        for f in payload["files"]
                    ]
                )
            ),
        )

    monkeypatch.setattr(providers, "run", respond)
    service.handle(data, "ingest", "Atlas", paths=folders, index_mode="ai")
    assert len(seen) == 1 and len(seen[0]) == 2
    rows = service.handle(data, "file_tiers", "Atlas")["files"]
    assert [(r["tier"], r["source"]) for r in rows] == [("T1", "manual"), ("T0", "ai")]
    assert rows[1]["confidence"] == 0.99


def test_existing_v5_backfill_and_bad_review_fallback(tmp_path, monkeypatch):
    data = tmp_path / "db"
    folder = tmp_path / "Atlas"
    folder.mkdir()
    (folder / "final.md").write_text("Atlas exercise", "utf8")
    service.handle(data, "ingest", "Atlas", path=folder)
    with closing(db.connect(data)) as conn, conn:
        # Reproduce a v5 library without the extension and force a warm reopen
        # through the migration itself, independent of the per-process cache.
        conn.execute("BEGIN IMMEDIATE")
        for table in ("file_tiers", "t0_mastery", "t0_events"):
            conn.execute(f"DROP TABLE {table}")
        db.migrate(conn)
        db.migrate(conn)
        conn.commit()
        initial = material_tier.list_tiers(conn, "Atlas")["files"]
        assert len(initial) == 1 and initial[0]["tier"] == "T0"
        for reply in ({"provider": "offline"}, {"provider": "cli", "text": "invalid"}):
            monkeypatch.setattr(providers, "run", lambda *a, reply=reply, **kw: reply)
            material_tier.review(conn, data, "Atlas", [(1, "final.md")])
            assert material_tier.list_tiers(conn, "Atlas")["files"] == initial
