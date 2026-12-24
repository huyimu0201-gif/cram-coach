"""Confidence feedback and persisted, scoped practice batches."""

from contextlib import closing
from functools import partial

import pytest

from cram_coach.db import connect
from cram_coach.engine import study
from cram_coach.service import handle


@pytest.fixture
def practice(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute("insert into courses(name) values('Nova')")
        db.execute("""insert into concepts(id,course,chapter,title,stars)
            values(1,'Nova','Workshop','Tiles',3), (2,'Nova','Workshop','Ribbon',2)""")
        for n in (1, 2, 3):
            db.execute(
                """insert into pages(id,course,filename,num,title,anchor,body)
                values(?,'Nova','kite.md',?,'Workshop','Tiling','Two pieces and three pieces.')""",
                (n, n),
            )
            db.execute(
                """insert into questions(id,course,page_id,stem,answer)
                values(?,'Nova',?,'2 + 3','5')""",
                (n, n),
            )
            db.execute(
                "insert into concept_pages values(?,?,?)", (1 if n < 3 else 2, n, n)
            )
    return tmp_path


def grade_current(run, answer="5", **kw):
    assert run("next")["step"] == 2
    assert run("next")["step"] == 3
    assert run("submit-intuition", intuition="The total grows")["step"] == 4
    return run("grade", answer=answer, **kw)


def mastery(db):
    return [r[0] for r in db.execute("select mastery from concepts order by id")]


def test_practice_batch_and_confidence(practice):
    with closing(connect(practice)) as db, db:
        run = partial(study, db, "Nova")
        first = run("practice", concept_id=1, qids=[2, 1])
        assert (
            first["step"] == 1 and first["id"] == 2 and first["practice_remaining"] == 1
        )
        assert not first["answer"]
        with pytest.raises(ValueError):
            run("confidence", uncertain=True)
        assert grade_current(run)["graded_score"] == 100
        assert mastery(db) == [2, 0]
        flagged = run("confidence", uncertain=True)
        assert flagged["heat"] == {"uncertain": 1} and flagged["uncertain"]
        assert flagged["graded_score"] == 100 and mastery(db) == [1, 0]
        for mode in ("open", "closed"):
            content = run("cheatsheet", mode=mode)["content"]
            assert "蒙对/不确定 × 1 · Tiling (kite.md p.2)" in content
        assert run("next")["step"] == 6
    with closing(connect(practice)) as db, db:
        run = partial(study, db, "Nova")
        assert run("status")["uncertain"]
        second = run("next")
        assert second["id"] == 1 and second["practice_remaining"] == 0
        assert second["practice_concept"] == 1 and not second["uncertain"]
        grade_current(run)
        assert mastery(db) == [1, 0]
        run("next")
        assert run("next")["practice_concept"] is None
        run("practice", concept_id=1, qids=[2])
        grade_current(run)
        assert mastery(db) == [3, 0]


def test_unscoped_feedback_and_correction(practice):
    with closing(connect(practice)) as db, db:
        run = partial(study, db, "Nova")
        assert run("next")["id"] == 1
        assert grade_current(run, uncertain=True)["mistake_tag"] == "uncertain"
        assert mastery(db) == [1, 0]
        with pytest.raises(ValueError):
            run("confidence", uncertain="false")
        assert run("confidence", uncertain=False)["heat"] == {}
        assert mastery(db) == [3, 0]
        assert db.execute("select count(*) from attempts").fetchone()[0] == 1
        run("practice", concept_id=2, qids=[3])
        grade_current(run, "7", uncertain=True)
        run("tag", tag="units")
        assert run("confidence", uncertain=False)["heat"] == {"units": 1}
        assert mastery(db) == [3, 1]


def test_shared_page_needs_explicit_concept(practice):
    with closing(connect(practice)) as db, db:
        run = partial(study, db, "Nova")
        db.execute("insert into concept_pages values(2,1,4)")
        run("next")
        grade_current(run)
        assert mastery(db) == [0, 0]
        run("practice", concept_id=2, qids=[1])
        grade_current(run, uncertain=True)
        assert mastery(db) == [0, 1]


def test_practice_before_outline_and_variant_retry(practice):
    with closing(connect(practice)) as db, db:
        db.execute("delete from concept_pages")
        db.execute("delete from concepts")
        run = partial(study, db, "Nova")
        run("next")
        grade_current(run, uncertain=True)
        assert mastery(db) == [1]
        assert run("variant")["stem"] == "3 + 3"
        grade_current(run, "6")
        assert mastery(db) == [3]


def test_service_filters_batch_and_prefers_originals(practice):
    with closing(connect(practice)) as db, db:
        db.execute("""insert into questions(course,page_id,stem,answer,label,concept_id,frequency)
        values('Nova',1,'2 + 4','6','⚠️ AI-generated',1,100),
              ('Nova',1,'1 + 2','3','⚠️ AI-generated',2,101)""")
    run = partial(handle, practice, course="Nova")
    chosen = run("concept", id=1)["questions"]
    assert [q["id"] for q in chosen] == [1, 2, 4]
    first = run("practice", id=1)
    assert first["id"] == 1 and first["practice_remaining"] == 2
    grade_current(run, uncertain=True)
    assert run("concept", id=1)["concept"]["mastery"] == 1
    with pytest.raises(LookupError):
        handle(practice, "practice", "Hidden", id=1)
