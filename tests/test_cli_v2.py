"""CLI JSON contracts exercised against isolated, synthetic courses."""

import json
import os
import signal
import subprocess
import sys
from urllib.request import urlopen

import pytest

from cram_coach import cli


@pytest.fixture
def run(tmp_path, monkeypatch, capsys):
    for key in list(os.environ):
        if key.startswith("CRAM_COACH_"):
            monkeypatch.delenv(key)

    def call(*args, code=0):
        argv = ["cram-coach", "--data-dir", str(tmp_path), *map(str, args), "--json"]
        monkeypatch.setattr(sys, "argv", argv)
        status = cli.main()
        outputs = capsys.readouterr()
        assert not outputs.err
        assert status == code, outputs.out
        return json.loads(outputs.out)

    call("demo")
    return call


def test_commands_and_source_pages(run, tmp_path):
    run("setup", "--daily-hours", "1.5")
    graph = run("outline")
    topic = graph["concepts"][0]["id"]
    assert graph["daily_hours"] == 1.5
    assert run("assess", topic, 2)["assessment"] == 2
    assert run("mastery", topic, 1)["mastery"] == 1
    plan = run("panorama")["plan"]
    assert len(plan) == 7 and plan == run("plan")["plan"]
    assert run("panorama", "--offset", 2)["plan"] == plan[2:]
    assert run("plan", "--offset", -1, code=2)["error"]
    assert sum(plan[0][k] for k in ("learn", "reinforce", "sprint", "reserve")) == 90
    assert sum(task["minutes"] for task in plan[0]["items"]) == 90 - plan[0]["reserve"]
    page = run("concept", topic)["pages"][-1]
    assert run("page", page["id"])["body"] == page["body"]
    assert run("concept", topic, "--pages", page["id"])["pages"][0] == page
    citation = f"({page['filename']} p.{page['num']})"
    card = dict(
        intuition="Moving tiles",
        definition="Area " + citation,
        reasoning="Rows are equal",
        example="Three by four",
        mistakes="Edges and faces differ",
        checks=[dict(question="Count?", hint="Rows", answer="Twelve")],
    )
    path = tmp_path / "example.json"
    path.write_text(json.dumps(card), encoding="utf8")
    updated = run("note", topic, "Revisit", "--card", path)
    assert updated["note"] == "Revisit" and citation in updated["card"]["definition"]
    assert run("archive") == {"concepts": []}
    assert run("concept", topic, "--archived", code=4)["error"]


def test_offline_tasks_and_confidence(run, monkeypatch):
    monkeypatch.setenv("CRAM_COACH_CORE", "openai")
    topic = run("outline")["concepts"][0]["id"]
    page = run("concept", topic)["pages"][0]["id"]
    for args in (
        ("merge",),
        ("teach", topic, "--pages", page),
        ("rethink", topic),
        ("followup", topic, "Which units?"),
        ("generate", topic),
    ):
        reply = run(*args, "--offline")
        assert reply["provider"] == "offline" and "<<<MATERIAL" in reply["prompt"]
        assert not reply["warning"] and "data" not in reply
    assert not run("concept", topic)["messages"]
    assert run("practice", topic)["step"] == 1
    run("next")
    run("next")
    run("submit-intuition", "The total should grow")
    assert run("grade", "12", "--uncertain")["uncertain"]
    assert run("confidence", "--certain")["heat"] == {}
    assert run("confidence", "--uncertain")["heat"] == {"uncertain": 1}


def test_json_rejections(run, monkeypatch):
    assert run("page", 9999, code=4)["error"]
    assert run("concept", 9999, code=4)["error"]
    assert run("setup", "--daily-hours", 25, code=2)["error"]
    assert run("confidence", code=2)["error"]
    assert run("assess", 1, 3, code=2)["error"]
    assert "private-sentinel" not in str(run("mastery", 1, "private-sentinel", code=2))
    monkeypatch.setattr(cli, "model", lambda *a, **kw: dict(error="Incomplete card"))
    assert run("teach", 1, code=2)["error"] == "Incomplete card"


def test_cancel_model(run, monkeypatch):
    previous = signal.getsignal(signal.SIGINT)

    def interrupt(data, cancel, **kwargs):
        signal.getsignal(signal.SIGINT)(signal.SIGINT, None)
        assert cancel.is_set()
        return {}

    monkeypatch.setattr(cli, "model", interrupt)
    assert run("merge", code=130) == {"error": "Cancelled"}
    assert signal.getsignal(signal.SIGINT) == previous


def test_serve_demo_preserves_existing_courses(tmp_path, run):
    run("setup", "--daily-hours", 3)
    with subprocess.Popen(
        [
            sys.executable,
            "-m",
            "cram_coach.cli",
            "--json",
            "serve",
            "--no-open",
            "--demo",
            "--port",
            "0",
            "--data-dir",
            str(tmp_path),
        ],
        stdout=subprocess.PIPE,
        encoding="utf8",
    ) as proc:
        try:
            url = json.loads(proc.stdout.readline())["url"]
            with urlopen(url, timeout=5) as resp:
                assert resp.status == 200
        finally:
            proc.terminate()
            proc.wait(timeout=10)
    assert run("outline")["daily_hours"] == 3
