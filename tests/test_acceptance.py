import re
from cram_coach.engine import grade, lesson
from cram_coach.ingest import RULES, questions
from cram_coach.service import handle, model
from cram_coach.search import regular
from pathlib import Path
import pytest


def test_combined_bank():
    raw = """|序号|题干|A|B|参考答案|
|---|---|---|---|---|
|1|哪种颜色？|绿色|蓝色|**A、绿色**|
Q: 2 + 3
Answer: 5"""
    result = questions(raw, {k: re.compile(v, re.I) for k, v in RULES.items()}, True)
    assert len(result) == 2
    assert result[0][2] == "A" and "绿色" in result[0][3]
    assert result[1][2] == "5"


def test_review():
    q = dict(
        answer="登记；复查",
        options="",
        stem="步骤",
        filename="log.md",
        num=1,
        label="",
        analysis="参考解析",
        anchor="规则",
    )
    assert grade(q, "不要登记；不要复查", False)[0] == 0
    assert grade(q, "登记；复查", False)[0] == 100
    assert "参考解析" not in str(lesson(q, "要认真", False, True))


def test_boundaries(tmp_path, monkeypatch):
    data = tmp_path / "data"
    handle(data, "demo")
    handle(data, "next", "Orbit")
    with pytest.raises(ValueError):
        model(data, "explain", "Orbit")
    assert not regular(data, tmp_path / "file")
    assert not regular(data, data / ".." / "file")
    f = data / "file"
    f.touch()
    monkeypatch.setattr(Path, "is_symlink", lambda path: path == f)
    assert not regular(data, f)


def test_escape_html(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    (src / "paper.md").write_text("Anchor: <b>Plain text</b>", encoding="utf8")
    handle(tmp_path / "db", "ingest", "Paper", path=src)
    html = handle(tmp_path / "db", "cheatsheet", "Paper", format="html")["content"]
    assert "<b>" not in html and "&lt;b&gt;" in html


def test_restricted_preview(tmp_path):
    from cram_coach.db import connect
    from cram_coach.search import preview

    src = tmp_path / "questions"
    src.mkdir()
    (src / "sample.md").write_text("Q: 1 + 2\nAnswer: 3", encoding="utf8")
    (src / "sample.p1.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    handle(tmp_path / "data", "ingest", "Quiz", path=src, safe=True)
    db = connect(tmp_path / "data")
    assert preview(db, tmp_path / "data", "Quiz", 1) is None
    db.close()
