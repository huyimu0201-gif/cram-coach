from cram_coach.db import connect
from cram_coach.search import search, page
from cram_coach.ingest import ingest


def test_readback(tmp_path):
    src = tmp_path / "library"
    src.mkdir()
    f = src / "lecture.md"
    f.write_text(
        "---\ntitle: 星环实验\nocr: true\n---\n## 第 17 页\n"
        + "星环 ABC 在稳态下做匀速运动，轨道总长可测量。观察周期、速度与半径的关系，随后记录刻度。",
        encoding="utf8",
    )
    db = connect(tmp_path / "state")
    db.execute("insert into courses(name) values ('A')")
    ingest(db, src, "A")
    hit = search(db, "A", "星环 abc")[0]
    assert hit["cite"] == "(lecture.md p.17)"
    assert page(db, "A", hit["id"])["ocr"]
