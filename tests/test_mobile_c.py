from contextlib import closing
from datetime import UTC, datetime, timedelta
from http.client import HTTPConnection
import json
import sys
from threading import Thread

import pytest
from cram_coach import cli, db, lan, media, mobile, providers, service, web
from cram_coach.demo_data import diagram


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


def test_idle_disconnect_is_quiet_but_inflight_reset_is_not(monkeypatch):
    handler = object.__new__(web.Handler)

    def reset(self):
        raise ConnectionResetError

    monkeypatch.setattr(web.BaseHTTPRequestHandler, "handle_one_request", reset)
    handler.handle_one_request()
    assert handler.close_connection

    def inflight(self):
        self.raw_requestline = b"GET / HTTP/1.1"
        raise ConnectionResetError

    monkeypatch.setattr(web.BaseHTTPRequestHandler, "handle_one_request", inflight)
    with pytest.raises(ConnectionResetError):
        handler.handle_one_request()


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
    assert atlas("/api/mobile/courses", remote=True)[0] == 403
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
    zoned = atlas(path + "?timezone=Asia%2FTokyo", None, True, cookie)[1]
    assert len(zoned["scope_id"]) == 32
    assert atlas("/api/mobile/courses", None, True, cookie)[1] == {
        "courses": [{"name": "Atlas", "locked": False, "scope_id": zoned["scope_id"]}]
    }
    assert zoned["daily"]["timezone"] == "Asia/Tokyo"
    assert zoned["daily"]["items"][0]["kind"] == "t0_attempt"
    assert atlas(path + "?timezone=Unknown%2FZone", None, True, cookie)[0] == 400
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
    assert atlas("/api/mobile/courses")[1] == {"courses": []}
    assert atlas(path)[0] == 404
    assert atlas(url, dict(events=batch))[1]["duplicates"] == ["a", "c"]
    assert atlas(url, dict(events=[dict(event, event_id="new")]))[0] == 404


def test_daily_snapshot_is_read_only_and_replays_uncarded_tasks_once(tmp_path):
    service.handle(tmp_path, "demo")
    queue = service.handle(tmp_path, "priority_queue", "Orbit", timezone="UTC")
    with closing(db.connect(tmp_path)) as conn:
        before = tuple(
            conn.execute("SELECT * FROM courses WHERE name='Orbit'").fetchone()
        )
        changes = conn.total_changes
        snap = mobile.snapshot(conn, "Orbit", timezone="UTC")
        assert conn.total_changes == changes
        conn.rollback()
        assert snap["daily"]["date"] == queue["date"]
        items = snap["daily"]["items"]
        assert [x["qid"] for x in items] == [x["question_id"] for x in queue["queue"]]
        assert all(x["kind"] == "daily_review" for x in items)
        event = dict(
            kind="daily_review",
            event_id="pocket-1",
            qid=items[0]["qid"],
            course="Orbit",
            mastery_level=4,
            closed_book=True,
            confidence=0.75,
            duration_ms=1234,
            recall_score=1,
            timezone="UTC",
            occurred_at=(datetime.now(UTC) - timedelta(minutes=3)).isoformat(),
        )
        with pytest.raises(ValueError):
            mobile.sync_events(
                conn, [event, dict(event, event_id="x", recall_score=0.3)]
            )
        with pytest.raises(LookupError):
            mobile.sync_events(conn, [event, dict(event, event_id="x", course="Atlas")])
        assert conn.execute("SELECT count(*) FROM mobile_events").fetchone()[0] == 0
        assert mobile.sync_events(conn, [event]) == dict(
            accepted=["pocket-1"], duplicates=[]
        )
        assert mobile.sync_events(conn, [event]) == dict(
            accepted=[], duplicates=["pocket-1"]
        )
        rows = conn.execute(
            """SELECT l.mastery_level,duration_ms,confidence,calibration_gap,timezone
               FROM review_logs l JOIN srs_cards s ON s.id=l.card_id WHERE s.course='Orbit'"""
        ).fetchall()
        assert [tuple(row) for row in rows] == [(4, 1234, 0.75, -0.25, "UTC")]
        assert before == tuple(
            conn.execute("SELECT * FROM courses WHERE name='Orbit'").fetchone()
        )
        fresh = mobile.snapshot(conn, "Orbit")
        assert any(
            x["kind"] == "review" and x["question"]["qid"] == event["qid"]
            for x in fresh["daily"]["items"]
        )
        conn.rollback()
        with conn:
            conn.execute("UPDATE file_tiers SET tier='T0' WHERE course='Orbit'")
        with pytest.raises(LookupError):
            mobile.sync_events(conn, [dict(event, event_id="wrong-path")])
        assert conn.execute("SELECT count(*) FROM t0_events").fetchone()[0] == 0


def test_mobile_scope_moves_on_rename_and_rotates_on_restore(atlas):
    path = "/api/mobile/snapshot/"
    first = atlas(path + "Atlas")[1]
    scope = first["scope_id"]
    event = dict(
        kind="t0_attempt",
        course="Atlas",
        scope_id=scope,
        qid=first["t0_questions"][0]["qid"],
        correct=False,
        event_id="before-rename",
    )
    sync = "/api/mobile/sync-events"
    assert atlas(sync, dict(events=[event]))[0] == 200
    assert atlas("/api/course/rename", dict(course="Atlas", new_name="Orion"))[0] == 200
    assert atlas(path + "Orion")[1]["scope_id"] == scope
    # Lost acknowledgement vs unknown outcomes: both preserve the original payload.
    assert atlas(sync, dict(events=[event]))[1]["duplicates"] == ["before-rename"]
    assert atlas(sync, dict(events=[dict(event, course="Orion")]))[0] == 400
    late = dict(event, event_id="late")
    assert atlas(sync, dict(events=[late]))[1]["accepted"] == ["late"]
    snapshot = atlas("/api/backups/create", {})[1]["snapshot"]
    restored = atlas(
        "/api/backups/restore", dict(snapshot_id=snapshot["snapshot_id"], confirm=True)
    )[1]
    assert restored["undo_snapshot_id"]
    scope2 = atlas(path + "Orion")[1]["scope_id"]
    assert scope != scope2
    assert atlas(sync, dict(events=[late]))[1]["duplicates"] == ["late"]
    stale = dict(event, course="Orion", event_id="offline")
    fresh = dict(stale, event_id="fresh", scope_id=scope2)
    assert atlas(sync, dict(events=[fresh, stale]))[0] == 404
    assert atlas(sync, dict(events=[fresh]))[1]["accepted"] == ["fresh"]
    # A v1 event remains valid without the new field.
    del stale["scope_id"]
    assert atlas(sync, dict(events=[stale]))[1]["accepted"] == ["offline"]


def test_phone_concept_review_respects_book_mode_and_course_scope(tmp_path):
    folder = tmp_path / "notes"
    folder.mkdir()
    (folder / "notes.md").write_text(
        "# Volume\nThe unit cube has six faces.", encoding="utf8"
    )
    data = tmp_path / "data"
    service.handle(data, "ingest", "Volume", path=folder)
    service.handle(data, "setup", "Volume", mode="open")
    with closing(db.connect(data)) as conn:
        snap = mobile.snapshot(conn, "Volume")
        conn.rollback()
        item = snap["daily"]["items"][0]
        assert item["kind"] == "daily_review" and item["concept_id"]
        event = dict(
            kind="daily_review",
            course="Volume",
            concept_id=item["concept_id"],
            event_id="concept",
            closed_book=True,
            mastery_level=4,
        )
        with pytest.raises(ValueError):
            mobile.sync_events(conn, [dict(event, qid=1)])
        mobile.sync_events(conn, [event])
        assert conn.execute("SELECT mastery_level FROM review_logs").fetchone()[0] == 1


def test_daily_capture_only_exposes_prompts_that_can_be_read_offline(tmp_path):
    service.handle(tmp_path, "setup", "Notes")
    with closing(db.connect(tmp_path)) as conn, conn:
        image = media.upload(conn, "Notes", "image/png", diagram("question"))
    service.handle(tmp_path, "quick_capture", "Notes", media_id=image["id"])
    with closing(db.connect(tmp_path)) as conn:
        assert mobile.snapshot(conn, "Notes")["daily"]["items"] == []
    item = service.handle(tmp_path, "quick_capture", "Notes", text="7+5", answer="12")
    with closing(db.connect(tmp_path)) as conn:
        [task] = mobile.snapshot(conn, "Notes")["daily"]["items"]
        assert task["qid"] == item["question_id"]
        assert task["question"]["label"] == "自测"
        assert task["question"]["answer"] == "12"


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
