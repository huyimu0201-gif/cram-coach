from contextlib import closing
from io import BytesIO
from zipfile import ZipFile

import pytest

from cram_coach import db, mastery, service, snapshots, srs


def _seed(data, folder, course):
    folder.mkdir()
    (folder / "final.md").write_text(f"{course}\nQ: 3+2?\nAnswer: 5", "utf8")
    service.handle(data, "ingest", course, path=folder)
    service.handle(data, "file_tier", course, file_id=1, tier="T0")
    service.handle(
        data,
        "lens_save",
        title=course,
        summary="Practice",
        template=f"Review with {course} carefully",
    )
    with closing(db.connect(data)) as conn, conn:
        conn.execute("INSERT INTO attempts(course,qid,score) VALUES(?,1,0)", (course,))
        mastery.record(
            conn, course, 1, False, {}, kind="grade", source_id=1, required=True
        )
        srs._ensure(conn, course, None, 1, "question", "3+2?", "5", "final.md")


def test_single_course_package(tmp_path):
    src, dest = tmp_path / "src", tmp_path / "dest"
    _seed(src, tmp_path / "a", "Atlas")
    _seed(dest, tmp_path / "b", "Sentinel")
    payload = snapshots.export_course(src, "Atlas")
    with ZipFile(BytesIO(payload)) as archive:
        assert str(tmp_path).encode() not in archive.read("study.sqlite")
    with pytest.raises(ValueError):
        snapshots.restore(dest, payload, "Atlas")
    result = snapshots.import_course(dest, payload, "Atlas")
    assert result["imported_lenses"] == 1 and result["remapped"]
    with closing(db.connect(dest)) as conn:
        assert {r[0] for r in conn.execute("SELECT title FROM custom_lenses")} == {
            "Atlas",
            "Sentinel",
        }
        assert tuple(
            conn.execute("""SELECT f.manual_override,m.red_card,e.source_id,c.question_id
          FROM file_tiers f JOIN pages p ON f.file_id=p.file_id
          JOIN questions q ON p.id=q.page_id JOIN t0_mastery m ON q.id=m.qid
          JOIN t0_events e ON q.id=e.qid JOIN attempts a ON e.source_id=a.id AND a.qid=q.id
          JOIN srs_cards c ON q.id=c.question_id WHERE f.course='Atlas'""").fetchone()
        ) == (1, 1, 2, 2)
    assert (
        snapshots.import_course(dest, payload, "Atlas", replace=True)["imported_lenses"]
        == 0
    )


def test_reject_zip_slip_before_writing(tmp_path):
    src, dest = tmp_path / "src", tmp_path / "dest"
    service.handle(src, "setup", "Atlas")
    raw = snapshots.export_course(src, "Atlas")
    for name in (
        "../sentinel",
        r"assets\..\sentinel",
        "/sentinel",
        "assets/../../sentinel",
        "X:/sentinel",
    ):
        payload = BytesIO(raw)
        with ZipFile(payload, "a") as archive:
            archive.writestr(name, b"synthetic")
        with pytest.raises(ValueError, match="Invalid archive member"):
            snapshots.import_course(dest, payload.getvalue(), "Atlas")
        assert not dest.exists()
