from contextlib import closing
from datetime import UTC, datetime, timedelta
from http.client import HTTPConnection
import json
import sys
from threading import Thread

import pytest
from cram_coach import cli, db, lan, providers, service, web


@pytest.fixture
def atlas(tmp_path, monkeypatch):
    folder = tmp_path / "Atlas"
    folder.mkdir()
    (folder / "final.md").write_text(
        "Anchor: velocity = distance / time\nQ: 6 + 7\nAnswer: 13", encoding="utf8"
    )
    service.handle(tmp_path / "data", "ingest", "Atlas", path=folder)
    service.handle(tmp_path / "data", "file_tier", "Atlas", file_id=1, tier="T0")
    service.handle(tmp_path / "data", "flashcards", "Atlas")
    monkeypatch.setattr(lan, "addresses", lambda: ["192.168.1.2"])
    with web.server(tmp_path / "data", 0, lan=True) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def request(path, body=None, remote=False, cookie=""):
            host = "192.168.1.2" if remote else "127.0.0.1"
            headers = {
                "Host": f"{host}:{server.server_port}",
                "Content-Type": "application/json",
                "Cookie": cookie,
            }
            with closing(
                HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            ) as client:
                client.request(
                    "POST" if body is not None else "GET",
                    path,
                    json.dumps(body) if body is not None else None,
                    headers,
                )
                res = client.getresponse()
                raw = res.read()
                return (
                    res.status,
                    json.loads(raw) if "json" in res.getheader("Content-Type") else raw,
                    res.getheader("Set-Cookie"),
                )

        try:
            yield request
        finally:
            server.shutdown()
            thread.join()


def test_lan_pairing(atlas, tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["cram-coach", "serve", "--lan"])
    assert cli.arguments()["lan"]
    with web.server(tmp_path / "data", 0) as local:
        assert local.server_address[0] == "127.0.0.1" and not local.pairing
        local_thread = Thread(target=local.serve_forever, daemon=True)
        local_thread.start()
        try:
            with closing(
                HTTPConnection("127.0.0.1", local.server_port, timeout=5)
            ) as client:
                headers = {"Host": f"127.0.0.1:{local.server_port}"}
                client.request("GET", "/api/lan/info", headers=headers)
                res = client.getresponse()
                assert res.status == 200
                assert json.loads(res.read()) == dict(
                    enabled=False, urls=[], qr_svg="", pin=None
                )
                client.request("GET", "/api/home-summary", headers=headers)
                home_res = client.getresponse()
                assert home_res.status == 200
                assert json.loads(home_res.read())["lan_enabled"] is False
        finally:
            local.shutdown()
            local_thread.join()
    path = "/api/mobile/snapshot/Atlas"
    assert atlas("/api/lan/info", remote=True)[0] == 403
    info = atlas("/api/lan/info")[1]
    assert info["enabled"] is True
    assert atlas("/api/home-summary")[1]["lan_enabled"] is True
    pin = info["pin"]
    assert len(pin) == 6 and pin.isdigit() and info["qr_svg"].startswith("<svg")
    assert atlas("/manifest.webmanifest", remote=True)[1]["display"] == "standalone"
    assert atlas("/sw.js", remote=True)[0] == 200
    assert atlas(path, remote=True)[0] == 403
    pair = "/api/lan/pair"
    assert atlas(pair, dict(pin=f"{(int(pin) + 1) % 1000000:06}"), True)[0] == 403
    status, _, cookie = atlas(pair, dict(pin=pin), True)
    assert status == 200 and "HttpOnly" in cookie
    assert atlas(pair, dict(pin=pin), True)[0] == 403
    cookie = cookie.split(";")[0]
    assert atlas(path, None, True, cookie)[0] == 200
    assert atlas("/api", dict(action="courses"), True, cookie)[0] == 403
    assert atlas("/api/course/node-digest/summarize", {}, True, cookie)[0] == 403
    assert atlas("/api/mobile/sync-events", dict(events=[]), True, cookie)[0] == 200


def test_mobile_replay(atlas, tmp_path):
    path = "/api/mobile/snapshot/Atlas"
    snap = atlas(path)[1]
    assert snap["nodes"] and snap["cheatsheet"]["print_layout"] and snap["clozes"]
    qid = snap["t0_questions"][0]["qid"]
    assert any(c.get("qid") == qid and "____" in c["front"] for c in snap["clozes"])
    event = dict(
        course="Atlas", kind="t0_attempt", event_id="a", qid=qid, correct=False
    )
    url = "/api/mobile/sync-events"
    assert (
        atlas(url, dict(events=[event, dict(event, event_id="b", qid=999)]))[0] == 404
    )
    assert not atlas(path)[1]["red_cards"]
    batch = [
        event,
        dict(
            course="Atlas",
            kind="review",
            event_id="c",
            card_id=snap["clozes"][0]["card_id"],
            mastery_level=4,
        ),
    ]
    assert atlas(url, dict(events=batch))[1] == dict(accepted=["a", "c"], duplicates=[])
    assert atlas(url, dict(events=batch))[1] == dict(accepted=[], duplicates=["a", "c"])
    assert atlas(url, dict(events=[dict(event, correct=True)]))[0] == 400
    assert atlas(path)[1]["red_cards"][0]["qid"] == qid
    with closing(db.connect(tmp_path / "data")) as conn:
        assert conn.execute("select count(*) from review_logs").fetchone()[0] == 2
        assert conn.execute("select count(*) from t0_events").fetchone()[0] == 1
    now = datetime.now(UTC)
    passes = [
        dict(
            event,
            event_id=str(h),
            correct=True,
            closed_book=True,
            occurred_at=(now - timedelta(hours=h)).isoformat(),
        )
        for h in (6, 1)
    ]
    assert atlas(url, dict(events=passes))[0] == 200
    assert atlas(path)[1]["red_cards"]
    body = dict(course="Atlas", status="archived", term="2026-Fall")
    assert atlas("/api/course/status", body)[1]["status"] == "archived"
    assert atlas(url, dict(events=batch))[1]["duplicates"] == ["a", "c"]
    assert atlas(url, dict(events=[dict(event, event_id="new")]))[0] == 404


def test_node_digest(atlas, tmp_path, monkeypatch):
    target = dict(course="Atlas", concept_id=1)
    assert atlas("/api/course/evergreen", dict(target, evergreen=True))[1]["evergreen"]
    service.handle(tmp_path / "data", "note", "Atlas", id=1, note="remember")
    service.handle(
        tmp_path / "data", "lens_run", **target, lens_id="explain_twice", offline=True
    )
    with closing(db.connect(tmp_path / "data")) as conn, conn:
        conn.executemany(
            "insert into concept_messages(concept_id,role,content) values(1,?,?)",
            [("user", "why"), ("assistant", "because")],
        )
    calls = []

    def answer(*args, **kwargs):
        calls.append(args[1])
        return dict(
            provider="cli", text=json.dumps(dict(points=["one", "two", "three"]))
        )

    monkeypatch.setattr(providers, "run", answer)
    path = "/api/course/node-digest"
    url = path + "?course=Atlas&concept_id=1"
    node = atlas(url)[1]
    assert (
        node["core"]
        and node["note"] == "remember"
        and node["t0_questions"]
        and node["lenses"]
    )
    assert (
        node["conversation"]["rounds"] == 1
        and node["conversation"]["collapsed"]
        and not calls
    )
    assert atlas(path + "?course=Sentinel&concept_id=1")[0] == 404
    for _ in range(2):
        assert atlas(path + "/summarize", target)[1]["summary"] == [
            "one",
            "two",
            "three",
        ]
    assert calls == ["node_digest"] and atlas(url)[1]["note"] == "remember"
