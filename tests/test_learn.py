from contextlib import closing
from datetime import date, timedelta
import sqlite3
import json
import os
import pytest

from cram_coach.service import handle, model
from cram_coach.db import connect
from cram_coach import providers
from cram_coach.learn import conversation


def test_history_keeps_recent_exchanges_with_bounded_card():
    messages = [dict(role="user", content="old")] + [
        dict(role="assistant", content="a" * 20000 + str(i)) for i in range(13)
    ]
    section = dict(
        card=dict(example="b" * 12000, checks=[dict(hint="c" * 12000)]),
        messages=messages,
    )
    material = conversation(section)
    assert sum(len(m["content"]) for m in material["history"]) <= 6000
    assert material["history"][-1]["content"].endswith("12")
    assert len(material["card"]["example"]) == 1000
    assert len(material["card"]["checks"][0]["hint"]) <= 160
    assert len(section["card"]["example"]) == 12000


@pytest.fixture
def orbit(tmp_path, monkeypatch):
    for k in os.environ.copy():
        if k.startswith("CRAM_COACH_"):
            monkeypatch.delenv(k)
    handle(tmp_path, "demo")

    def call(action, **kw):
        return handle(tmp_path, action, "Orbit", **kw)

    call.cid = call("outline")["concepts"][0]["id"]
    call.data = tmp_path
    return call


def fake(monkeypatch, output):
    def run(data, task, material, cancel, **kw):
        return dict(provider="mock", text="⚠️ " + json.dumps(output, ensure_ascii=False))

    monkeypatch.setattr(providers, "run", run)


def test_migrate_existing(tmp_path):
    with closing(sqlite3.connect(tmp_path / "study.sqlite")) as db:
        db.executescript("""CREATE TABLE courses(name TEXT PRIMARY KEY,template TEXT,exam TEXT,mode TEXT,
             weights TEXT,current INTEGER,step INTEGER,intuition TEXT);
             INSERT INTO courses VALUES('Orbit','domain_anchor',NULL,'closed','',5,4,'larger');
             CREATE TABLE attempts(id INTEGER PRIMARY KEY,course TEXT,qid INTEGER,response TEXT,
              score INTEGER,mistake_tag TEXT,feedback TEXT);
             INSERT INTO attempts VALUES(2,'Orbit',3,'yes',100,'','[]')""")
    for _ in range(2):
        with closing(connect(tmp_path)) as db:
            assert tuple(
                db.execute("SELECT step,intuition,daily_hours FROM courses").fetchone()
            ) == (4, "larger", 2)
            assert tuple(
                db.execute("SELECT score,uncertain FROM attempts").fetchone()
            ) == (100, 0)


def test_offline(orbit):
    concepts = orbit("outline")["concepts"]
    assert len(concepts) == 2 and concepts[0]["question_count"] == 2
    first = orbit("concept", id=orbit.cid)
    assert [p["num"] for p in first["pages"]] == [3, 7]
    for task in ("teach", "merge", "rethink", "generate", "followup"):
        output = model(
            orbit.data, task, "Orbit", id=orbit.cid, message="Why?", offline=True
        )
        assert "<<<MATERIAL" in output["prompt"]
    assert not orbit("concept", id=orbit.cid)["messages"]
    with pytest.raises(LookupError):
        handle(orbit.data, "concept", "Harbor", id=orbit.cid)
    for k in range(4):
        assert orbit("mastery", id=orbit.cid, mastery=k)["mastery"] == k
    assert orbit("assess", id=orbit.cid, assessment=2)["assessment"] == 2
    with pytest.raises(ValueError):
        orbit("assess", id=orbit.cid, assessment=3)
    assert orbit("practice", id=orbit.cid)["practice_remaining"] == 1


def test_budget(orbit):
    with closing(connect(orbit.data)) as db, db:
        db.execute(
            "UPDATE pages SET body=? WHERE course='Orbit'", ("A" * 13000 + "HIDDEN",)
        )
    data = orbit("concept", id=orbit.cid)
    assert data["truncated"] and sum(len(p["body"]) for p in data["pages"]) == 12000
    (orbit.data / "config.toml").write_text("[web]\ncontext_limit=800\n")
    pid = data["pages"][-1]["id"]
    selected = orbit("concept", id=orbit.cid, pages=[pid])
    assert (
        selected["pages"][0]["id"] == pid and len(selected["pages"][0]["body"]) == 800
    )
    assert "A" * 201 not in model(orbit.data, "merge", "Orbit", offline=True)["prompt"]
    with pytest.raises(ValueError):
        orbit("concept", id=orbit.cid, pages=[999])


def test_graph(orbit, monkeypatch):
    orbit("setup", daily_hours=2, exam=(date.today() + timedelta(days=3)).isoformat())
    orbit("note", id=orbit.cid, note="Keep this")
    ids = [p["id"] for p in orbit("concept", id=orbit.cid)["pages"]]
    graph = [
        dict(chapter="A", title="base", stars=1, pages=ids, prereqs=[]),
        dict(chapter="A", title="core", stars=3, pages=ids, prereqs=["base"]),
        dict(chapter="A", title="extra", stars=2, pages=ids, prereqs=[]),
    ]
    fake(monkeypatch, {"concepts": graph})
    assert "data" in model(orbit.data, "merge", "Orbit")
    assert orbit("archive")["concepts"][0]["id"] == orbit.cid
    assert orbit("concept", id=orbit.cid, archived=True)["note"] == "Keep this"
    view = orbit("panorama")
    assert view["emergency"] and len(view["plan"]) == 3
    for day in view["plan"]:
        spent = sum(day[k] for k in ("learn", "reinforce", "sprint"))
        assert spent == sum(task["minutes"] for task in day["items"])
        assert spent + day["reserve"] == 120
    assert view["plan"][0]["learn"] > 0
    assert view["plan"][-1]["reserve"] == 120
    assert [n["title"] for n in view["concepts"] if n["origin"] == "model"] == [
        "base",
        "core",
        "extra",
    ]
    graph[0]["prereqs"] = ["core"]
    assert "error" in model(orbit.data, "merge", "Orbit")
    assert orbit("panorama") == view
    graph[0].update(prereqs=[], pages=[999])
    assert "error" in model(orbit.data, "merge", "Orbit")
    assert orbit("panorama") == view


def test_cards_chat_and_drill(orbit, monkeypatch):
    cid = orbit.cid
    p = orbit("concept", id=cid)["pages"][0]
    card = dict(
        intuition="Think tiles",
        definition=f"Area ({p['filename']} p.{p['num']})",
        reasoning="Count rows",
        example="Two rows of three",
        mistakes="Do not add",
        checks=[dict(question="How many?", hint="Rows", answer="6")],
    )
    fake(monkeypatch, card)
    for task in ("teach", "rethink"):
        assert (
            model(orbit.data, task, "Orbit", id=cid)["data"]["card"]["definition"]
            == card["definition"]
        )
    saved = orbit("note", id=cid, card={**card, "example": "Updated"}, note="Keep")
    fake(monkeypatch, {})
    assert "error" in model(orbit.data, "teach", "Orbit", id=cid)
    assert orbit("concept", id=cid) == saved
    for i in range(2):
        model(orbit.data, "followup", "Orbit", id=cid, message="How?")
    assert len(orbit("concept", id=cid)["messages"]) == 4
    harbor = handle(orbit.data, "outline", "Harbor")["concepts"][0]
    pid = handle(orbit.data, "concept", "Harbor", id=harbor["id"])["pages"][0]["id"]
    q = dict(stem="Color?", answer="Green", analysis="Look at the lamp", page_id=pid)
    fake(monkeypatch, dict(questions=[q]))
    assert "data" in model(orbit.data, "generate", "Harbor", id=harbor["id"])
    state = handle(orbit.data, "practice", "Harbor", id=harbor["id"])
    assert state["step"] == 1 and state["label"] == "⚠️ AI-generated"


def test_generate_replay_is_idempotent_without_replacing_originals(orbit, monkeypatch):
    pid = orbit("concept", id=orbit.cid)["pages"][0]["id"]
    q = dict(stem="3 × 4 = ?", answer="12", analysis="Three groups", page_id=pid)
    fake(monkeypatch, dict(questions=[q]))
    for _ in range(2):
        assert "data" in model(orbit.data, "generate", "Orbit", id=orbit.cid)
    with closing(connect(orbit.data)) as db:
        rows = db.execute(
            "SELECT label,analysis FROM questions WHERE course=? AND page_id=? AND stem=? ORDER BY id",
            ("Orbit", pid, q["stem"]),
        ).fetchall()
    assert [row["label"] for row in rows] == ["", "⚠️ AI-generated"]
    assert rows[0]["analysis"] != rows[1]["analysis"] == q["analysis"]
