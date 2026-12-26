"""A lesson is a sequence of persisted, server-authorized public turns."""

from contextlib import closing
import json
import threading

import pytest

from cram_coach import providers, service
from cram_coach.db import connect


@pytest.fixture
def lesson(tmp_path):
    service.handle(tmp_path, "demo")

    def call(action, **args):
        if action != "start":
            args.setdefault("session_id", call.sid)
        state = service.handle(
            tmp_path, "tutor_" + action, "Orbit", offline=True, **args
        )
        call.sid = state["session"]["id"]
        return state

    call.path = tmp_path
    call.cid = service.handle(tmp_path, "outline", "Orbit")["concepts"][0]["id"]
    return call


def test_gates_hints_and_reteach(lesson):
    first = lesson("start", id=lesson.cid)
    assert first["step_name"] == "intuition" and "<<<MATERIAL" in first["prompt"]
    assert "a × b" not in str(first)
    for action in ("hint", "reveal", "next", "reply"):
        with pytest.raises(ValueError):
            lesson(action, message=" ")
    with pytest.raises(ValueError):
        service.handle(lesson.path, "practice", "Orbit", id=lesson.cid)
    second = lesson("reply", message="猜想改变组数")
    assert (
        second["session"]["current_step"] == 2
        and "p.3" in second["turns"][-2]["content"]
    )
    with pytest.raises(ValueError):
        lesson("reply", message="bad", last_turn_id=first["turns"][-1]["id"])
    assert lesson("followup", message="说答案")["session"]["hint_tier"] == 0
    for tier in (1, 2):
        state = lesson(
            "reply", message="错", mistake_tag="misread", note="再想想", timezone="UTC"
        )
        assert state["session"]["hint_tier"] == tier
        assert state["turns"][-1]["kind"] == "hint"
        assert "reveal" not in str(state) and "将矩形光帆" not in str(state)
        with closing(connect(lesson.path)) as db:
            assert not db.execute(
                "SELECT 1 FROM available_cards WHERE course='Orbit'"
            ).fetchone()
    third = lesson("reply", message="错")
    with closing(connect(lesson.path)) as db:
        assert (
            db.execute(
                "SELECT back FROM available_cards WHERE course='Orbit'"
            ).fetchone()[0]
            == "3"
        )
    assert third["turns"][-3]["kind"] == "reveal"
    assert third["step_name"] == "worked_example" and third["session"]["hint_tier"] == 0
    assert "关键词" in third["turns"][-2]["content"] and "将矩形光帆" not in str(third)
    for action in ("next", "reveal", "reply"):
        with pytest.raises(ValueError):
            lesson(action, message="12")
    fourth = lesson("reply", message="先找条件")
    assert fourth["step_name"] == "pitfalls"
    assert "将矩形光帆" in fourth["turns"][-2]["content"]
    contrasts = fourth["turns"][-1]["content"]
    assert (
        "先找条件" in contrasts
        and "猜想改变组数" in contrasts
        and contrasts.count("❌") == 3
    )
    fifth = lesson("next")
    assert fifth["step_name"] == "feynman_gate"
    weak = lesson("reply", message="不清楚")
    assert 1 <= weak["session"]["feynman_score"] < 8 and not weak["practice_unlocked"]
    assert 0 < len(weak["turns"][-1]["meta"]["reteach"]) <= 100
    wrong = lesson(
        "reply",
        message="当长为 a 宽为 b，因为每排数量相同，所以 S = a + b。例如三行四列。",
    )
    assert not wrong["practice_unlocked"] and "运算符" in wrong["turns"][-1]["content"]
    done = lesson(
        "reply",
        message="当矩形长为 a 宽为 b，因为每排数量相同，所以 S = a × b。例如三行四列共十二格。",
    )
    assert done["practice_unlocked"] and done["session"]["status"] == "completed"
    assert lesson("state")["turns"] == done["turns"]
    with pytest.raises(ValueError):
        lesson("reply", message="再试")
    with pytest.raises(LookupError):
        service.handle(lesson.path, "tutor_state", "Harbor", session_id=lesson.sid)
    assert service.handle(lesson.path, "practice", "Orbit", id=lesson.cid)["step"] == 1
    with closing(connect(lesson.path)) as db:
        assert tuple(
            db.execute(
                "SELECT mastery,mastery_level FROM concepts WHERE id=?", (lesson.cid,)
            ).fetchone()
        ) == (3, 5)
        assert db.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 3


def test_copy_offline_prompt_preserves_active_lesson(lesson):
    lesson("start", id=lesson.cid)
    lesson("reply", message="无影响")
    lesson("reply", message="3")
    lesson("reply", message="先找条件")
    before = lesson("next")
    assert before["session"]["current_step"] == 5
    for _ in range(2):
        exported = lesson("start", id=lesson.cid, mode="interactive")
        assert "feynman_gate" in exported["prompt"]
        assert before["turns"][-1]["content"] in exported["prompt"]
        restored = service.handle(lesson.path, "tutor_state", "Orbit", id=lesson.cid)
        for state in (exported, restored):
            assert state["session"] == before["session"]
            assert state["turns"] == before["turns"]
    with closing(connect(lesson.path)) as db:
        assert db.execute("SELECT count(*) FROM tutor_sessions").fetchone()[0] == 1


def test_quick_card_and_check(lesson):
    q = lesson("start", id=lesson.cid, mode="quick_card")
    assert q["session"]["status"] == "completed"
    assert q["turns"][0]["meta"]["card"]["checks"][0]["answer"] == "3"
    lesson("start", id=lesson.cid)
    assert (
        service.handle(lesson.path, "tutor_state", "Orbit", id=lesson.cid)["session"][
            "id"
        ]
        == lesson.sid
    )
    lesson("reply", message="无影响")
    with pytest.raises(ValueError):
        lesson("reply", message="错", mastery_level=5)
    third = lesson("reply", message="3", mastery_level=2)
    assert third["step_name"] == "worked_example" and not third["practice_unlocked"]
    assert not any(t["kind"] == "reveal" for t in third["turns"])
    with closing(connect(lesson.path)) as db:
        assert tuple(
            db.execute("SELECT rating,mistake_tag FROM review_logs").fetchone()
        ) == (2, "guessed")


def test_priority_page_and_distinct_checks_retain_history(lesson):
    first = lesson("start", id=lesson.cid, pages=[3])
    assert first["pages"][0] == 3
    lesson("reply", message="先看边长")
    lesson("reply", message="3")
    with closing(connect(lesson.path)) as db:
        card = db.execute(
            "SELECT * FROM available_cards WHERE course='Orbit'"
        ).fetchone()
        assert card["source_ref"] == "(questions.md p.7)"
    with closing(connect(lesson.path)) as db, db:
        db.execute("UPDATE pages SET anchor='S = width * height' WHERE id=1")
    lesson("start", id=lesson.cid, pages=[1])
    lesson("reply", message="输入影响结果")
    lesson("reply", message="150")
    with closing(connect(lesson.path)) as db:
        cards = db.execute(
            "SELECT * FROM available_cards WHERE course='Orbit' ORDER BY id"
        ).fetchall()
        assert len(cards) == 2
        assert dict(cards[0]) == dict(card)
        assert cards[1]["source_ref"] == "(questions.md p.3)"
        assert cards[1]["back"] == "150"


def test_model_evaluation_and_validation(lesson, monkeypatch):
    lesson("start", id=lesson.cid)
    lesson("reply", message="有影响")
    assert lesson("reveal")["step_name"] == "worked_example"
    lesson("reply", message="按行数格")
    fifth = lesson("next")
    grade = dict(
        score=7, passed=False, gaps=["遗漏单位"], reteach="使用同样大小的方格。"
    )

    def run(*args, **kwargs):
        return dict(provider="local", text=json.dumps(value))

    monkeypatch.setattr(providers, "run", run)

    def evaluate():
        return service.model(
            lesson.path,
            "tutor_reply",
            "Orbit",
            session_id=lesson.sid,
            message="我的解释",
        )

    for invalid in [
        dict(score=True),
        dict(score=0),
        dict(passed=True),
        dict(gaps="x"),
        dict(reteach="x" * 101),
        dict(extra=True),
    ]:
        value = grade | invalid
        with pytest.raises(ValueError):
            evaluate()
        assert lesson("state")["turns"] == fifth["turns"]
    value = grade
    assert evaluate()["turns"][-1]["meta"] == grade
    value = dict(score=8, passed=True, gaps=[], reteach="")
    assert evaluate()["practice_unlocked"]


def test_private_model_output_budget_and_cancel(lesson, monkeypatch):
    dbpath = lesson.path
    pages = service.handle(dbpath, "concept", "Orbit", id=lesson.cid)["pages"]
    with closing(connect(dbpath)) as db, db:
        db.execute("UPDATE pages SET body=? WHERE course='Orbit'", ("x" * 13000,))
    monkeypatch.setenv("CRAM_COACH_CONTEXT_LIMIT", "90000")
    p = pages[-1]
    chunks = []
    cancel = threading.Event()
    card = dict(
        intuition="比作方格纸",
        definition=f"面积 ({p['filename']} p.{p['num']})",
        reasoning="数每一排",
        example="hidden_example",
        mistakes="跳过单位",
        checks=[
            dict(question="有几组？", hint="hidden_answer", answer="hidden_answer")
        ],
    )

    def run(data, action, material, event, **kw):
        assert material["pages"][0]["id"] == p["id"]
        assert sum(len(x["body"]) for x in material["pages"]) == 12000
        assert not kw.get("on_delta")
        return dict(provider="codex", text=json.dumps(card), prompt="hidden_prompt")

    monkeypatch.setattr(providers, "run", run)

    def start():
        return service.model(
            dbpath,
            "tutor_start",
            "Orbit",
            id=lesson.cid,
            pages=[p["id"]],
            cancel=cancel,
            on_delta=chunks.append,
        )

    cancel.set()
    assert start() == dict(error="Cancelled") and not chunks
    cancel.clear()
    state = start()
    assert state["truncated"] and state["session"]["id"] == 1
    assert chunks and "hidden_" not in str(chunks) + str(state)
    lesson.sid = state["session"]["id"]
    lesson("reply", message="好")
    lesson("hint")
    assert "hidden_" not in str(lesson("hint"))
    assert "hidden_answer" in str(lesson("reveal"))
    with pytest.raises(ValueError):
        lesson("start", id=lesson.cid, pages=[9999])


def test_concurrent_hint_wins_over_stale_grading(lesson, monkeypatch):
    lesson("start", id=lesson.cid)
    lesson("reply", message="猜想")

    def run(*args, **kw):
        # Provider is still grading when a second client requests a hint.
        lesson("hint")
        return dict(provider="agy", text='{"correct":true}')

    monkeypatch.setattr(providers, "run", run)
    with pytest.raises(ValueError, match="stale"):
        service.model(
            lesson.path, "tutor_reply", "Orbit", session_id=lesson.sid, message="3"
        )
    state = lesson("state")
    assert state["session"]["hint_tier"] == 1 and state["session"]["current_step"] == 2
    with closing(connect(lesson.path)) as db:
        assert not db.execute("SELECT 1 FROM review_logs").fetchone()


@pytest.mark.parametrize("route", ["doubao", "claude", "codex", "agy", "local"])
def test_provider_routing_never_streams_private_lesson(lesson, monkeypatch, route):
    monkeypatch.setenv("CRAM_COACH_CORE", route)
    monkeypatch.setenv("CRAM_COACH_LOCAL_URL", "http://127.0.0.1:11434/v1")
    calls = []

    def complete(self, prompt, cancel, on_delta=None):
        calls.append(prompt)
        assert on_delta is None
        return json.dumps(
            dict(
                intuition="把面积想成铺砖",
                definition="每排一样长 (questions.md p.3)",
                reasoning="数出排数再相乘",
                example="private-solution",
                mistakes="单位要一致",
                checks=[
                    dict(
                        question="几排？",
                        hint="private-key",
                        answer="private-key (questions.md p.3)",
                    )
                ],
            )
        )

    monkeypatch.setattr(
        providers.CliSubprocessProvider, "__init__", lambda self, *args: None
    )
    monkeypatch.setattr(providers.CliSubprocessProvider, "complete", complete)
    monkeypatch.setattr(providers.LocalProvider, "complete", complete)
    lesson("start", id=lesson.cid)
    assert not calls
    chunks = []
    result = service.model(
        lesson.path, "tutor_start", "Orbit", id=lesson.cid, on_delta=chunks.append
    )
    assert len(calls) == 1 and result["provider"] == route
    assert chunks and "private-" not in str(chunks) + str(result)
    lesson.sid = result["session"]["id"]
    lesson("reply", message="先看排数")
    lesson("hint")
    assert "private-key" not in str(lesson("hint"))
