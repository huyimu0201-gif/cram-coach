"""Audit boundaries, exact paper construction, snapshots and FSRS recovery."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
import json
import sqlite3

import pytest

from cram_coach import db, exam_plan, memory, mock_exam, outline, srs
from cram_coach.service import handle


@pytest.fixture
def orbit(tmp_path):
    handle(tmp_path, "demo")

    def run(action, course="Orbit", **args):
        return handle(tmp_path, action, course, **args)

    return run


def test_scoped_history_master_and_explicit_preferences(orbit, tmp_path):
    weak = orbit("memory_save", layer="L2", concept_id=1, text="私有错因")
    trace = orbit("memory_save", layer="L1", text="私有笔记")
    pref = orbit("memory_save", layer="L3", kind="analogy", text="用拼图解释")
    assert pref["course"] is None
    assert orbit("memory_list", "Harbor")["items"] == [pref]
    for action, data in (
        ("memory_get", {}),
        ("memory_history", {}),
        ("memory_save", {"text": "跨课程覆盖"}),
        ("memory_master", {}),
    ):
        for row in (trace, weak):
            with pytest.raises(LookupError):
                orbit(action, "Harbor", id=row["id"], **data)
    with pytest.raises(LookupError):
        orbit("memory_save", "Harbor", layer="L2", concept_id=1, text="外课")
    with pytest.raises(ValueError):
        orbit("memory_save", id=weak["id"], text="泄漏", layer="L3", kind="analogy")
    with pytest.raises(ValueError):
        orbit("memory_save", layer="L3", kind="style", concept_id=1, text="非法关联")
    with pytest.raises(ValueError):
        orbit("memory_save", layer="L3", kind="review", text="非法偏好")
    edited = orbit("memory_save", id=weak["id"], text="易混单位", revision=1)
    with pytest.raises(ValueError):
        orbit("memory_master", id=weak["id"], revision=1)
    done = orbit("memory_master", id=weak["id"], revision=2)
    assert done["mastered"]
    with closing(db.connect(tmp_path)) as conn:
        profile = memory.context(conn, "Harbor")
        assert profile["preferences"] == [{"kind": "analogy", "text": "用拼图解释"}]
        assert not profile["recent"] and not profile["weaknesses"]
        assert not memory.context(conn, "Orbit")["weaknesses"]
    history = orbit("memory_history", id=weak["id"], limit=2)
    assert history == {"items": [done, edited], "next_before_revision": 2}
    assert orbit("memory_history", id=weak["id"], before_revision=2)["items"] == [weak]
    assert not orbit("memory_master", id=weak["id"], mastered=False)["mastered"]
    first = orbit("memory_list", limit=1)
    assert first["items"] == [pref]
    second = orbit("memory_list", limit=1, before_id=first["next_before_id"])
    assert second["items"] == [trace]


def test_review_correction_recounts_and_respects_edits(orbit, tmp_path):
    for _ in range(3):
        orbit("next")
    orbit("submit-intuition", intuition="每组同样多")
    orbit("grade", answer="12", uncertain=True, note="记得换算")
    (original,) = orbit("memory_list", layer="L1")["items"]
    assert "记得换算" in original["text"] and "12" in original["text"]
    (guessed,) = orbit("memory_list", layer="L2")["items"]
    assert guessed["kind"] == "guessed" and guessed["source_id"] == original["id"]
    orbit("confidence", uncertain=False)
    assert not orbit("memory_list", layer="L2", mastered=False)["items"]
    assert orbit("memory_get", id=guessed["id"])["count"] == 0
    orbit("confidence", uncertain=True)
    assert len(orbit("memory_list", layer="L1")["items"]) == 1
    orbit("memory_save", id=guessed["id"], text="找不到单位时会蒙")
    orbit("memory_master", id=guessed["id"])
    with closing(db.connect(tmp_path)) as conn:
        assert "guessed" not in str(memory.context(conn, "Orbit"))
    cid = orbit("status")["srs"]["card_id"]
    orbit("review", card_id=cid, mastery_level=2)
    again = orbit("memory_get", id=guessed["id"])
    assert (
        again["count"] == 2
        and not again["mastered"]
        and again["text"] == "找不到单位时会蒙"
    )
    with closing(db.connect(tmp_path)) as conn, conn:
        memory.review(conn, "Orbit", 1)
        memory.review(conn, "Orbit", 2)
        memory.trace(conn, "Orbit", "feynman_miss", "遗漏适用条件", 1)
    assert orbit("memory_get", id=guessed["id"]) == again
    assert orbit("memory_list", concept_id=1, kind="guessed")["items"] == [again]
    assert "遗漏适用条件" in orbit("memory_list", layer="L2")["items"][0]["text"]


def test_v3_review_backfill_retains_time_and_deduplicates(tmp_path):
    with closing(sqlite3.connect(tmp_path / "study.sqlite")) as conn, conn:
        db.migrate_v2(conn)
        db.migrate_v3(conn)
        conn.executescript("""
        INSERT INTO courses(name) VALUES('Old');
        INSERT INTO concepts(id,course,chapter,title,stars) VALUES(1,'Old','A','Area',3);
        INSERT INTO pages(id,course,filename,num,body) VALUES(1,'Old','example.md',1,'Area');
        INSERT INTO concept_pages VALUES(1,1,1);
        INSERT INTO questions(id,course,page_id,stem) VALUES(1,'Old',1,'2+2');
        INSERT INTO attempts(id,course,qid,response,score,mistake_tag)
            VALUES (1,'Old',1,'5',0,'calculation'),(2,'Old',1,'3',0,'calculation');
        INSERT INTO srs_cards(id,course,concept_id,question_id,card_type,front,back,source_ref,
            fsrs_state_json,due_at,created_at)
            VALUES(1,'Old',1,1,'question','2+2','4','example.md','{}','2030','2029');
        INSERT INTO review_logs(card_id,rating,state,review_time_ms,duration_ms,timezone,
            day_start,mastery_level,mistake_tag,note,flagged,attempt_id)
            VALUES(1,1,0,1893456001000,0,'UTC',4,1,'calc_error','memo',0,2);
        """)
    for _ in range(2):
        with closing(db.connect(tmp_path)) as conn:
            assert (
                len(conn.execute("SELECT id FROM memories WHERE layer='L1'").fetchall())
                == 2
            )
            assert (
                conn.execute(
                    "SELECT created_at FROM memories WHERE kind='review'"
                ).fetchone()[0]
                == "2030-01-01 00:00:01"
            )
            assert memory.context(conn, "Old")["weaknesses"][0]["count"] == 2


def test_blueprint_exact_points_snapshot_and_recovery(orbit, tmp_path):
    blueprint = [
        dict(type="choice", count=1, points=13),
        dict(type="short", count=1, points=47),
        dict(type="calculation", count=1, points=37),
    ]
    orbit("flashcards")
    paper = orbit("mock_create", blueprint=blueprint)
    assert paper["blueprint"] == blueprint and paper["total_points"] == 97
    assert [q["type"] for q in paper["items"]] == ["choice", "short", "calculation"]
    assert [q["points"] for q in paper["items"]] == [13, 47, 37]
    assert all("answer" not in q and "snapshot_json" not in q for q in paper["items"])
    eid = paper["exam_id"]
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("UPDATE questions SET stem='Revised', answer='changed' WHERE id=2")
    assert orbit("mock_get", exam_id=eid)["items"] == paper["items"]
    for q, a in zip(paper["items"], ["C", "数出每排格数", "11"]):
        orbit("mock_save", exam_id=eid, item_id=q["item_id"], student_answer=a)
    graded = orbit("mock_submit", exam_id=eid)
    report = graded["report"]
    assert report["score"] == 36.5 and report["review_count"] == 2
    pack = report["sprint_pack"]
    assert [p["lost_points"] for p in pack] == [23.5, 37]
    assert "乘以排数" in pack[0]["missed"][0]
    assert pack[1]["comparison"][0]["label"].startswith("S =")
    assert pack[1]["comparison"][1]["label"].startswith("P =")
    assert all(p["retry"] and p["mistake_tag"] for p in pack)
    queue = orbit("review_queue", limit=2)["cards"]
    assert {p["card_id"] for p in pack} == {q["id"] for q in queue}
    assert orbit("mock_submit", exam_id=eid) == graded
    assert len(orbit("memory_list", layer="L2")["items"]) == 2
    with closing(db.connect(tmp_path)) as conn:
        assert conn.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 2
        assert (
            conn.execute("SELECT count(*) FROM memories WHERE kind='mock'").fetchone()[
                0
            ]
            == 3
        )


def test_blueprint_invalid_and_shortages_rollback(orbit, tmp_path):
    row = dict(type="choice", count=1, points=10)
    for bad in (
        None,
        [],
        [1],
        [{}],
        [row | dict(count=True)],
        [row | dict(points=2.5)],
        [row | dict(type="unknown")],
        [row | dict(points=10001)],
    ):
        with pytest.raises(ValueError):
            orbit("mock_create", blueprint=bad)
    for extra in (dict(count=2), dict(total_points=11), dict(count=True)):
        with pytest.raises(ValueError):
            orbit("mock_create", blueprint=[row], **extra)
    with pytest.raises(LookupError):
        orbit("mock_create", blueprint=[row | dict(count=2)])
    with closing(db.connect(tmp_path)) as conn:
        assert not conn.execute("SELECT * FROM mock_exams").fetchone()


def test_weighted_priorities_and_integer_allocation(orbit, tmp_path):
    now = datetime.now(UTC)
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("UPDATE concepts SET stars=2,mastery=3")
        conn.execute("""INSERT INTO attempts(course,qid,response,score,mistake_tag)
            VALUES ('Orbit',2,'A',0,'choice'),('Orbit',2,'C',100,'')""")
        chosen, _ = exam_plan.draw(conn, "Orbit", now.isoformat(), 3, None)
        assert chosen[0]["id"] == 2 and chosen[0]["weight"] == 2 * chosen[1]["weight"]
        conn.execute("UPDATE concepts SET stars=3 WHERE id=1")
        card = srs._ensure(conn, "Orbit", 1, None, "reasoning", "front", "back", "test")
        conn.execute(
            "UPDATE srs_cards SET due_at=? WHERE id=?",
            ((now - timedelta(days=10)).isoformat(), card["id"]),
        )
        chosen, _ = exam_plan.draw(conn, "Orbit", now.isoformat(), 3, None)
        assert chosen[0]["id"] == 1 and chosen[0]["weight"] == 3 * 300 * 100
        for total in (3, 4, 17, 99, 100, 10000):
            values = exam_plan.points(chosen, total, None)
            assert min(values) > 0 and sum(values) == total
    paper = orbit("mock_create", count=3, total_points=97)
    points = [q["points"] for q in paper["items"]]
    assert sum(points) == 97 and points[0] > points[-1]


def test_targeted_supplement_reaches_late_material_and_honors_scope(tmp_path):
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES ('Nova'),('Other')")
        conn.executemany(
            """INSERT INTO pages(id,course,filename,num,title,anchor,body)
             VALUES(?,'Nova','notes.md',?,'T',?,?)""",
            [(i, i, f"topic {i}", f"example {i}") for i in range(1, 41)],
        )
        outline.index(conn, "Nova")
        conn.execute(
            "UPDATE concepts SET stars=CASE WHEN title='topic 40' THEN 3 ELSE 1 END"
        )
        memory.dispatch(
            conn, "Nova", "memory_save", dict(layer="L3", kind="style", text="逐步提问")
        )
        memory.dispatch(conn, "Other", "memory_save", dict(layer="L2", text="私有弱点"))
    calls = []

    def ask(task, material, instruction):
        assert task == "generate" and "逐步提问" in str(material)
        assert "私有弱点" not in str(material)
        assert sum(len(page["body"]) for page in material["pages"]) == 17
        if not calls:
            assert material["pages"][0]["id"] == 40
        calls.append(material["types"])
        # An independent writer can save while generation is running.
        with closing(db.connect(tmp_path)) as other, other:
            other.execute("UPDATE courses SET daily_hours=3 WHERE name='Nova'")
        return json.dumps(
            dict(
                questions=[
                    dict(
                        page_id=material["pages"][0]["id"],
                        stem=f"Prompt {len(calls)} {i}",
                        answer="42",
                        analysis="Read the example.",
                    )
                    for i in range(material["count"])
                ]
            )
        )

    with closing(db.connect(tmp_path)) as conn, conn:
        paper = mock_exam.dispatch(
            conn,
            "Nova",
            "mock_create",
            dict(blueprint=[dict(type="calculation", count=4, points=15)]),
            ask,
            context_limit=17,
        )
    assert calls == [["calculation"] * 3, ["calculation"]]
    assert paper["total_points"] == 60 and len(paper["items"]) == 4


def test_course_text_only_sampling_and_single_concept_recap(tmp_path):
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES ('Solo')")
        conn.executemany(
            """INSERT INTO pages(id,course,filename,num,title,anchor,body)
               VALUES(?,'Solo','notes.md',?,'T','Rule',?)""",
            [(i, i, f"rule {i}") for i in range(1, 41)],
        )
    paper = handle(tmp_path, "mock_create", "Solo", count=3, total_points=11)
    assert sum(i["points"] for i in paper["items"]) == 11
    assert all(i["type"] == "short" for i in paper["items"])
    graded = handle(tmp_path, "mock_submit", "Solo", exam_id=paper["exam_id"])
    assert max(q["page_id"] for q in graded["items"]) > 12
    panel = graded["report"]["sprint_pack"][0]["comparison"]
    assert panel[1]["page_id"] is None and panel[1]["evidence"] == "未作答"


def test_failed_generation_leaves_no_partial_questions(tmp_path):
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES ('Lab')")
        conn.execute("""INSERT INTO pages(id,course,filename,num,title,anchor,body)
                     VALUES(1,'Lab','guide.md',1,'T','Rule','Intro')""")

    def ask(task, material, instruction):
        return json.dumps(
            dict(
                questions=[
                    dict(
                        page_id=1,
                        stem="Prompt",
                        answer="42",
                        analysis="Grounded explanation.",
                    )
                ]
            )
        )

    with closing(db.connect(tmp_path)) as conn:
        with pytest.raises(LookupError), conn:
            mock_exam.dispatch(
                conn,
                "Lab",
                "mock_create",
                dict(blueprint=[dict(type="calculation", count=2, points=5)]),
                ask,
            )
        assert not conn.execute("SELECT * FROM questions").fetchone()
        assert not conn.execute("SELECT * FROM mock_exams").fetchone()
