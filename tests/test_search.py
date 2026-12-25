from cram_coach.db import connect
from cram_coach.search import search, preview, page
import pytest


def test_search(tmp_path):
    db = connect(tmp_path)
    db.execute("insert into files values (1,'C',?,'notes.md','xyz')", (str(tmp_path),))
    for i, title in enumerate(["Intro", "星球ABC"], 1):
        db.execute(
            "insert into pages values (?,'C',1,'notes.md',?,?,'星球ABC 轨道',1,'rule')",
            (i, i, title),
        )
        db.execute("insert into idx values (?,'rule','星球ABC 轨道')", (title,))
    for word in ("星", "星球", "星球ab", "ABC"):
        assert search(db, "C", word)[0]["id"] == 2
    assert not search(db, "D", "星球ABC")
    assert not search(db, "C", '" xyz')
    with pytest.raises(LookupError):
        page(db, "D", 1)
    (tmp_path / "notes.md").touch()
    assert preview(db, tmp_path, "C", 1) is None
    pic = tmp_path / "notes.p1.png"
    from PIL import Image

    Image.new("RGB", (2, 2)).save(pic)
    assert preview(db, tmp_path, "C", 1)[0] == "image/png"
    assert page(db, "C", 1)["ocr"] == 1
