from cram_coach.db import connect
from cram_coach.ingest import ingest


def test_ledger_and_quiz(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    (src / "notes.md").write_text("星球 ABC 轨道测量。" * 8, encoding="utf8")
    (src / "copy.md").write_bytes((src / "notes.md").read_bytes())
    (src / "locked.txt").write_bytes(b"%PDF-1.4 /Encrypt")
    (src / "archive.iso").touch()
    (src / "questions.md").write_text(
        "题干：哪一站？\nA. 北\nB. 南\n答案：A\n解析：北站", encoding="utf8"
    )
    db = connect(tmp_path / "db")
    db.execute("insert into courses(name) values ('A')")
    result = ingest(db, src, "A")
    assert result["duplicates"] == 1
    assert {"encrypted", "blocked", "repeated_layer"} <= {
        r[0] for r in db.execute("select reason from issues")
    }
    assert db.execute("select answer from questions").fetchone()[0] == "A"
    assert "解析" not in db.execute("select body from pages").fetchone()[0]
