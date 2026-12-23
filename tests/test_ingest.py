import io
from pathlib import Path
import zipfile
import pytest

from cram_coach.db import connect
from cram_coach.ingest import ingest, ADAPTERS


@pytest.fixture()
def library(tmp_path):
    source = tmp_path / "materials"
    source.mkdir()
    db = connect(tmp_path / "database")
    db.execute("insert into courses(name,template) values ('A','stem_formula')")
    db.execute("insert into courses(name) values ('B')")
    yield db, source
    db.close()


def reasons(db):
    return {r[0] for r in db.execute("select reason from issues")}


def test_pages_table_bank_and_dedup(library):
    db, src = library
    text = """---
title: "Ring"
ocr: true
---
## 第 4 页
R = 2u
## 第 9 页
|序号|题干|A|B|参考答案|解析|
|---|---|---|---|---|---|
|1|环数|五|六|**A**|隐藏解释|
"""
    for name in ("a.md", "b.md"):
        (src / name).write_text(text, "utf8")
    result = ingest(db, src, "A")
    assert (
        result["pages"] == 2 and result["questions"] == 1 and result["duplicates"] == 1
    )
    assert tuple(
        db.execute("select title,ocr,num,anchor from pages order by id").fetchone()
    ) == ("Ring", 1, 4, "R = 2u")
    assert tuple(
        db.execute("select stem,options,answer,analysis from questions").fetchone()
    ) == ("环数", "A. 五\nB. 六", "A", "隐藏解释")
    assert (
        "隐藏解释" not in db.execute("select body from pages where num=9").fetchone()[0]
    )
    assert db.execute("select count(*) from idx").fetchone()[0] == 2
    assert ingest(db, src, "B")["pages"] == 2
    assert reasons(db) >= {"duplicate_same", "duplicate_cross", "low_density"}
    assert (src / "a.md").read_text("utf8") == text


def test_custom_rules_and_numbered_bank(library):
    db, src = library
    (src / "题库.txt").write_text(
        "---\nscan: yes\ncaption: Queue\n---\n@12\n!How?\n*X\n@14\n1. Example\n答案：B\n解析：Blue",
        "utf8",
    )
    cfg = {
        "ingest": {
            "keys": {"ocr": "scan", "title": "caption"},
            "page_pattern": r"^@(\d+)$",
            "question_pattern": r"^(?:!|\d\. )(.+)",
            "answer_pattern": r"^(?:\*|答案：)(.+)",
        }
    }
    assert ingest(db, src, "A", cfg)["questions"] == 2
    assert [
        tuple(r)
        for r in db.execute(
            "select num,title,ocr,stem,answer from pages join questions on questions.page_id=pages.id order by num"
        )
    ] == [(12, "Queue", 1, "How?", "X"), (14, "Queue", 1, "Example", "B")]


def test_blacklist_size_and_ocr(library, monkeypatch):
    db, src = library
    with (src / "huge.md").open("wb") as f:
        f.truncate(50 * 1024**2 + 1)
    for ext in ("zip", "exe", "iso", "e01", "rar", "vmdk", "db"):
        (src / ("skip." + ext)).touch()
    (src / "short.log").write_text("brief")
    (src / "bad.pdf").write_bytes(b"%PDF-1.7")
    (src / "locked.docx").write_bytes(b"%PDF-1.7\n/Encrypt 3 0 R")
    (src / "repeat.md").write_text("sample hidden text\n" * 5)
    original = Path.open
    opened = []

    def log_open(self, *args, **kwargs):
        opened.append(self.name)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "open", log_open)
    result = ingest(db, src, "A")
    assert result["oversize"] == 1 and result["blocked"] == 7
    assert set(opened) == {"short.log", "bad.pdf", "locked.docx", "repeat.md"}
    assert reasons(db) >= {"damaged", "encrypted", "repeated_layer", "fragment"}


def test_magic_and_optional_adapters(library, monkeypatch):
    db, src = library
    (src / "renamed.docx").write_bytes(b"%PDF-1.7\n%%EOF")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("ppt/presentation.xml", "<slides/>")
    (src / "renamed.pdf").write_bytes(buf.getvalue())

    def missing(blob):
        raise ImportError

    monkeypatch.setitem(ADAPTERS, "pdf", missing)
    monkeypatch.setitem(
        ADAPTERS, "ppt/presentation.xml", lambda _: ["Slide one", "Slide two"]
    )
    assert ingest(db, src, "A")["pages"] == 2
    assert "missing_adapter" in reasons(db)
    assert db.execute("select body from pages where num=2").fetchone()[0] == "Slide two"


def test_safe_and_text_channels(library):
    db, src = library
    (src / "_知识库md").mkdir()
    (src / "_知识库md" / "sample.md").write_text("Anchor: First\nUse blue light")
    (src / "题库.txt").write_text("1. Which?\nA. Both\nB. None\n答案：B", "utf8")
    (src / "misc.csv").write_text("A,B\n3,4")
    (src / "list.json").write_text('{"count":3}')
    (src / "notes.md").write_text("hello")
    assert ingest(db, src, "A", safe=True)["files"] == 2
    assert db.execute("select count(*) from questions").fetchone()[0] == 1
    assert ingest(db, src, "B")["files"] == 5
    assert (
        db.execute("select anchor from pages where filename='sample.md'").fetchone()[0]
        == "First"
    )
