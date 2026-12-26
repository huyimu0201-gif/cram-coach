from datetime import date, timedelta
from functools import partial
import pytest
from cram_coach.db import connect
from cram_coach.engine import study, ADAPTED, GENERATED, RUBRIC


@pytest.fixture
def session(tmp_path):
    db = connect(tmp_path)
    db.execute(
        "insert into courses(name,exam) values('lab',?)",
        ((date.today() + timedelta(days=1)).isoformat(),),
    )
    db.execute(
        "insert into pages values(1,'lab',null,'atlas.md',17,'Lattice','S = a × b',0,'S = a × b')"
    )
    db.execute(
        "insert into questions(course,page_id,stem,answer) values('lab',1,'3 × 4 = ?','12')"
    )
    yield db, partial(study, db, "lab")
    db.close()


def unlock(run):
    for n in range(1, 4):
        state = run("next")
        assert state["step"] == n
    return run("submit-intuition", intuition="It will grow")


def test_all_stages(session):
    db, run = session
    assert run("status")["step"] == 0
    for n in range(1, 4):
        s = run("next")
        assert s["step"] == n
        assert s["sprint"] and s["days"] == 1
        assert s["cite"] == "(atlas.md p.17)"
        assert not s["derivation"] and not s["answer"] and not s["exam_sentence"]
        assert "📍" in s["status"]
        if n >= 2:
            assert 2 <= len(s["keywords"]) <= 5
        with pytest.raises(ValueError):
            run("grade", answer="12")
        with pytest.raises(ValueError):
            run("variant")
    with pytest.raises(ValueError):
        run("next")
    for bad in ("", "3 × 4", "x=3", "4+4"):
        with pytest.raises(ValueError):
            run("submit-intuition", intuition=bad)
    s = run("submit-intuition", intuition="larger")
    assert s["step"] == 4 and "起始公式" in s["derivation"][0]
    assert "S = a × b" not in str(s) and not s["anchor"]
    with pytest.raises(ValueError):
        run("next")
    s = run("grade", answer="11")
    assert "S = a × b" in s["derivation"][0]
    assert s["step"] == 5 and s["graded_score"] == 0 and "✗" in s["feedback"][0]
    assert s["mistake_tag"] == "calculation" and s["mistakes"] == 1
    assert s["answer"] == "12" and "larger" in s["review"]
    with pytest.raises(ValueError):
        run("grade", answer="12")
    assert run("tag", tag="units")["heat"] == {"units": 1}
    s = run("next")
    assert s["step"] == 6 and "12" in s["exam_sentence"]
    s = run("variant")
    assert s["stem"] == "3 × 5 = ?" and s["label"] == ADAPTED and s["step"] == 1
    assert not s["answer"] and not s["intuition"]
    assert (
        db.execute("select answer from questions where parent=1").fetchone()[0] == "15"
    )
    run("next")
    run("next")
    assert (
        "Reuse"
        in run("submit-intuition", intuition="larger", lang="en")["derivation"][0]
    )
    s = run("grade", answer="15")
    assert "✓" in s["feedback"][-1] and s["score"] == 50 and s["graded_score"] == 100


def test_rubric_and_sheets(session):
    db, run = session
    db.execute("update questions set stem='说明顺序', answer='取样；编号；封存'")
    db.execute("update pages set anchor='<i>取样</i>'")
    unlock(run)
    s = run("grade", answer="取样\n编号")
    assert s["rubric_label"] == RUBRIC and s["graded_score"] == 67
    assert s["feedback"][-1].startswith("✗") and "封存" in s["feedback"][-1]
    assert "✓" in s["feedback"][1]
    opened = run("cheatsheet", mode="open", format="md")["content"]
    closed = run("cheatsheet", mode="closed", format="html")["content"]
    assert "(atlas.md p.17)" in opened and "omission" not in opened
    assert "omission" in closed and "&lt;i&gt;" in closed and "<i>" not in closed
    assert run("variant")["label"] == ADAPTED


def test_diagnosis(session):
    db, run = session
    db.execute("delete from questions")
    assert run("next")["label"] == GENERATED


def test_unknown_and_missing_answers(session):
    db, run = session
    db.execute("update questions set answer='',stem='未知题目'")
    assert "⚠️" in unlock(run)["label"]
    assert run("grade", answer="未覆盖")["graded_score"] is None
    with pytest.raises(ValueError):
        run("variant")
    with pytest.raises(LookupError):
        study(db, "missing", "next")


def test_priority(session):
    db, run = session
    db.execute(
        "insert into questions(course,page_id,stem,answer,frequency) values ('lab',1,'5 + 6','11',4)"
    )
    assert run("next")["stem"] == "5 + 6"


def test_multi_choice(session):
    db, run = session
    db.execute(
        "update questions set stem='Color',options='A. Blue\nB. Green\nC. Yellow',answer='AC'"
    )
    unlock(run)
    assert run("grade", answer="c,a")["graded_score"] == 100


def test_inconsistent_reference_cannot_spawn_calculation(session):
    db, run = session
    db.execute("update questions set answer='19'")
    unlock(run)
    run("grade", answer="19")
    with pytest.raises(ValueError):
        run("variant")


def test_choice_variant_changes_selection_only(session):
    db, run = session
    db.execute(
        "update questions set stem='Color',options='A. Blue\nB. Green\nC. Yellow',answer='AC'"
    )
    unlock(run)
    original = run("grade", answer="C")
    revised = run("variant")
    assert revised["options"] == original["options"] and not revised["answer"]
    assert (
        db.execute("select answer from questions where parent=1").fetchone()[0] == "B"
    )


def test_review_first_omission(session):
    db, run = session
    db.execute("update questions set stem='顺序', answer='取样；编号；封存'")
    unlock(run)
    run("grade", answer="取样；封存")
    revised = run("variant")
    assert "第 2 个" in revised["stem"]
    assert (
        db.execute("select answer from questions where parent=1").fetchone()[0]
        == "编号"
    )
