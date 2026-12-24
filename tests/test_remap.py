"""Progress follows unambiguous graph replacements without moving source notes."""

from contextlib import closing
from datetime import date, timedelta
from functools import partial

import pytest

from cram_coach import outline
from cram_coach.db import connect
from cram_coach.engine import study
from cram_coach.learn import questions


@pytest.fixture
def session(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute(
            "INSERT INTO courses(name,exam) VALUES('Nova',?)",
            ((date.today() + timedelta(days=2)).isoformat(),),
        )
        for pid in (1, 2):
            db.execute(
                """INSERT INTO pages(id,course,filename,num,title,anchor,body)
                VALUES(?,'Nova','deck.md',?,'Arrays','Tiles','Three rows of two')""",
                (pid, pid),
            )
        outline.index(db, "Nova")
        db.execute("UPDATE concepts SET assessment=2, mastery=2 WHERE id=1")
        db.execute("INSERT INTO concept_notes(concept_id,note) VALUES(1,'keep this')")
        db.execute("""INSERT INTO questions(id,course,page_id,stem,answer,label,concept_id)
                      VALUES(1,'Nova',1,'3 × 2','6','⚠️ AI-generated',1),
                            (2,'Nova',2,'3 × 3','9','',NULL)""")
        run = partial(study, db, "Nova")
        run("practice", concept_id=1, qids=[1, 2])
        run("next")
        run("next")
        run("submit-intuition", intuition="Count tiles by rows")
        yield db, run


def node(title, pages, stars=2, prereqs=None):
    return dict(
        title=title, chapter="Workshop", pages=pages, stars=stars, prereqs=prereqs or []
    )


def test_rename_during_practice(session):
    db, run = session
    merged = outline.replace(db, "Nova", [node("Area", [2, 1])], {1, 2})
    (topic,) = merged["concepts"]
    assert topic["id"] != 1 and topic["assessment"] == topic["mastery"] == 2
    assert [q["id"] for q in questions(db, "Nova", topic["id"])] == [2, 1]
    assert tuple(
        db.execute("SELECT concept_id,note FROM concept_notes").fetchone()
    ) == (1, "keep this")
    assert db.execute("SELECT active FROM concepts WHERE id=1").fetchone()[0] == 0
    current = run("status")
    assert (
        current["practice_concept"] == topic["id"]
        and current["practice_remaining"] == 1
    )
    assert current["step"] == 4 and current["id"] == 1
    assert run("grade", answer="6")["graded_score"] == 100
    run("confidence", uncertain=True)
    assert outline.overview(db, "Nova")["concepts"][0]["mastery"] == 1
    run("next")
    assert run("next")["id"] == 2
    run("next")
    run("next")
    run("submit-intuition", intuition="Count all tiles")
    run("grade", answer="9")
    assert outline.overview(db, "Nova")["concepts"][0]["mastery"] == 1


def test_split_batch_uses_current_page(session):
    db, run = session
    nodes = [node("Area", [1]), node("Squares", [2])]
    outline.replace(db, "Nova", nodes, {1, 2})
    assert run("status")["practice_concept"] is None
    run("grade", answer="6", uncertain=True)
    topics = outline.overview(db, "Nova")["concepts"]
    assert {n["title"]: n["mastery"] for n in topics} == {"Area": 1, "Squares": 0}


def test_resume_archived_batch_from_older_database(session):
    db, run = session
    (topic,) = outline.replace(db, "Nova", [node("Area", [1, 2])], {1, 2})["concepts"]
    # Reproduce a previously saved session from before owner migration.
    db.execute("UPDATE courses SET practice_concept=1 WHERE name='Nova'")
    db.execute("UPDATE questions SET concept_id=1 WHERE id=1")
    run("grade", answer="6", uncertain=True)
    assert outline.overview(db, "Nova")["concepts"][0]["mastery"] == 1
    assert {q["id"] for q in questions(db, "Nova", topic["id"])} == {1, 2}


def test_ambiguous_replacement_never_guesses(session):
    db, run = session
    nodes = [node("Area", [1, 2]), node("Squares", [1, 2])]
    outline.replace(db, "Nova", nodes, {1, 2})
    assert run("status")["practice_concept"] is None
    run("grade", answer="6", uncertain=True)
    assert all(
        n["mastery"] == n["assessment"] == 0
        for n in outline.overview(db, "Nova")["concepts"]
    )


def test_emergency_without_three_stars(session):
    db, _ = session
    view = outline.replace(
        db, "Nova", [node("Area", [1]), node("Squares", [2])], {1, 2}
    )
    assert view["emergency"] and all(n["core"] for n in view["concepts"])
    nodes = [
        node("Area", [1], prereqs=["Base"]),
        node("Base", [1], 1),
        node("Other", [2], 1),
    ]
    view = outline.replace(db, "Nova", nodes, {1, 2})
    assert [n["title"] for n in view["concepts"] if n["core"]] == ["Base", "Area"]
