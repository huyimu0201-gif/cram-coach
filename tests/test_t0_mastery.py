"""Synthetic final-review drills, including corrected attempts and time boundaries."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo
import pytest
from cram_coach import engine, exam_plan, learn, mastery, mobile, mock_exam, sprint, srs
from cram_coach.db import connect


@pytest.fixture
def db(tmp_path):
    with closing(connect(tmp_path)) as conn:
        conn.execute("INSERT INTO courses(name) VALUES('Atlas')")
        for i, tier in enumerate(("T2", "T1", "T0", "T0"), 1):
            conn.execute(
                "INSERT INTO files(id,course,path) VALUES(?,'Atlas',?)", (i, str(i))
            )
            conn.execute(
                "INSERT INTO file_tiers(file_id,course,tier,source) VALUES(?,'Atlas',?,'manual')",
                (i, tier),
            )
            conn.execute(
                "INSERT INTO pages VALUES(?,'Atlas',?,'Atlas',1,'Sum','Add',0,'Sum')",
                (i, i),
            )
            conn.execute(
                "INSERT INTO questions(id,course,page_id,stem,answer,frequency) VALUES(?,'Atlas',?,?,?,?)",
                (i, i, f"{i}+1", str(i + 1), 10 - i),
            )
            conn.execute(
                "INSERT INTO concepts(id,course,chapter,title) VALUES(?,'Atlas','Arithmetic',?)",
                (i, str(i)),
            )
            conn.execute("INSERT INTO concept_pages VALUES(?,?,1)", (i, i))
        conn.execute(
            "INSERT INTO questions(course,page_id,stem,answer,parent) VALUES('Atlas',4,'5+1','6',4)"
        )
        conn.commit()
        yield conn


def test_successive_relearning(db, monkeypatch):
    monkeypatch.setattr(mastery, "get_localzone_name", lambda: "UTC")
    now = datetime(2026, 1, 1, 12, tzinfo=UTC)

    def attempt(minutes, correct=True, **args):
        mastery.record(
            db, "Atlas", 4, correct, args, now=now + timedelta(minutes=minutes)
        )
        return mastery.progress(db, "Atlas")

    assert attempt(0, used_hint=True)["recommendations"][1]["closed_book_passes"] == 0
    assert attempt(5, closed_book=False)["mastered"] == 0
    assert attempt(10)["mastered"] == 0
    assert mastery.progress(db, "Atlas", True)["green"] == 1
    assert attempt(249)["mastered"] == 0
    assert attempt(489)["mastered"] == 1
    assert attempt(490, peeked_answer=True)["red_card"] == 1
    assert attempt(491)["red_card"] == 1
    assert attempt(492, used_hint=True)["red_card"] == 1
    assert attempt(493)["red_card"] == 1
    assert attempt(494)["red_card"] == 1
    # Crossing midnight cannot turn a 226-minute interval into four hours.
    assert attempt(720)["mastered"] == 0
    assert attempt(960)["mastered"] == 1
    assert attempt(961, False)["mastered"] == 0


def test_priority_and_scope(db):
    plan = mastery.progress(db, "Atlas")
    assert plan["total"] == 2
    preview = plan["recommendations"][0]["variant"]
    assert preview["stem"] == "4+1" and "answer" not in preview
    assert db.execute("SELECT count(*) FROM questions").fetchone()[0] == 5
    db.execute("INSERT INTO concept_pages VALUES(3,1,2)")
    assert [q["id"] for q in learn.questions(db, "Atlas", 3)] == [3]
    for qid in (1, 2, 5):
        with pytest.raises(LookupError):
            mastery.submit(db, "Atlas", dict(qid=qid, correct=True))
    with pytest.raises(LookupError):
        mastery.submit(db, "Sentinel", dict(qid=4, correct=True))
    mastery.submit(db, "Atlas", dict(qid=4, peeked_answer=True))
    assert engine.choose(db, "Atlas", True, False, True) == 4
    plan = sprint.dashboard(db, "Atlas")["t0_mastery"]
    assert plan["recommendations"][0]["variant_qid"] == 5
    rows, _ = exam_plan.draw(db, "Atlas", datetime.now(UTC).isoformat(), 4, None)
    assert [r["id"] for r in rows] == [4, 3, 2]
    for qid in (1, 2, 3, 4):
        card = srs.record(db, "Atlas", qid, qid, 5)
        assert card["desired_retention"] == [0.83, 0.88, 0.94, 0.94][qid - 1]
    db.execute("UPDATE srs_cards SET due_at='2000'")
    assert [
        c["question_id"] for c in srs.due_cards(db, "Atlas", datetime.now(UTC), 10)
    ] == [4, 3, 2]
    raw = srs.Card.from_json(card["fsrs_state_json"])
    exam = raw.last_review.date() + timedelta(days=2)
    zone = ZoneInfo("UTC")
    assert srs._due(raw, exam, zone, tier="T0") < srs._due(raw, exam, zone, tier="T1")


def test_practice_and_corrections(db):
    def run(action, **args):
        return engine.study(db, "Atlas", action, **args)

    for _ in range(3):
        assert run("next")["id"] == 3
    run("submit-intuition", intuition="Add numbers")
    run("grade", answer="4")
    assert mastery.progress(db, "Atlas", True)["green"] == 1
    run("confidence", uncertain=True)
    assert mastery.progress(db, "Atlas", True)["green"] == 0
    run("confidence", uncertain=False)
    assert db.execute("SELECT closed_book_passes FROM t0_mastery").fetchone()[0] == 1


def test_closed_mock(db):
    def run(action, **args):
        with db:
            return mock_exam.dispatch(db, "Atlas", action, args)

    paper = run("mock_create", count=1, mode="closed")
    row = db.execute("SELECT id,exam_id,question_id FROM mock_items").fetchone()
    run(
        "mock_save",
        exam_id=row["exam_id"],
        item_id=row["id"],
        student_answer=str(row["question_id"] + 1),
    )
    assert not sprint.dashboard(db, "Atlas")["t0_mastery"]["recommendations"]
    run("mock_submit", exam_id=paper["exam_id"])
    assert mastery.progress(db, "Atlas", True)["green"] == 1


def test_cram_projection_and_red_pool(db, tmp_path):
    from cram_coach import service

    def record(**args):
        return service.handle(
            tmp_path, "t0_attempt", "Atlas", qid=3, cram_24h_mode=True, **args
        )

    assert record(peeked_answer=True)["red_card"] == 1
    result = record(correct=True)
    assert (result["green"], result["red_card"], result["mastered"]) == (1, 1, 0)
    assert result["recommendations"][0]["qid"] == 4
    assert engine.choose(db, "Atlas", True, False, cram=True) == 4
    assert record(correct=True)["red_card"] == 1
    assert service.handle(tmp_path, "t0_mastery", "Atlas")["green"] == 0
    with pytest.raises(ValueError):
        record(correct="yes")
    with pytest.raises(ValueError):
        record(correct=True, used_hint=1)
    assert db.execute("SELECT count(*) FROM t0_events").fetchone()[0] == 3


def test_real_fsrs_intervals_and_explicit_review(db):
    cards = [srs.record(db, "Atlas", qid, qid, 5) for qid in (3, 2, 1)]
    raw = [srs.Card.from_json(c["fsrs_state_json"]) for c in cards]
    t0, t1, t2 = [c.due - c.last_review for c in raw]
    assert t0 < t1 < t2

    def review(**args):
        srs.dispatch(
            db, "Atlas", "review", dict(card_id=cards[0]["id"], mastery_level=4, **args)
        )
        return mastery.progress(db, "Atlas", True)

    assert review()["green"] == 0
    assert review(closed_book=True, used_hint=True)["green"] == 0
    assert review(closed_book=True)["green"] == 1
    assert review(peeked_answer=True)["red_card"] == 1


def test_hint_reply_applies_only_before_same_attempt(db, tmp_path):
    from cram_coach import service

    def run(action, **args):
        return service.handle(tmp_path, action, "Atlas", **args)

    for _ in range(3):
        run("next")
    run("submit-intuition", intuition="Add numbers")
    assert service.model(tmp_path, "explain", "Atlas", offline=True)["text"]
    run("grade", answer="4")
    run("confidence", uncertain=False)
    assert run("t0_mastery", cram_24h_mode=True)["green"] == 0
    assert [r[0] for r in db.execute("SELECT outcome FROM t0_events ORDER BY id")] == [
        "assisted",
        "assisted",
    ]
    mastery.used_hint(db, "Atlas", 3, None)
    assert db.execute("SELECT count(*) FROM t0_events").fetchone()[0] == 2


@pytest.mark.parametrize(
    ("timezone", "local", "expected"),
    [
        ("Asia/Shanghai", "2026-01-01T23:58", "2026-01-02T03:58:00+08:00"),
        ("America/New_York", "2026-03-08T00:30", "2026-03-08T05:30:00-04:00"),
        ("America/New_York", "2026-11-01T00:30", "2026-11-01T03:30:00-05:00"),
    ],
)
def test_four_real_hours_through_midnight_and_dst(db, timezone, local, expected):
    start = (
        datetime.fromisoformat(local).replace(tzinfo=ZoneInfo(timezone)).astimezone(UTC)
    )

    def attempt(offset, correct=True, **options):
        mastery.record(
            db,
            "Atlas",
            4,
            correct,
            dict(timezone=timezone, **options),
            now=start + timedelta(minutes=offset),
        )
        return mastery.progress(db, "Atlas", timezone=timezone)

    assert attempt(-1, False)["red_card"] == 1
    first = attempt(0)["recommendations"][0]
    deadline = mastery.retest_info(db, "Atlas", 4, timezone)
    assert first["retest_local"] == deadline["retest_local"] == expected
    assert datetime.fromisoformat(deadline["retest_at"]) == start + timedelta(hours=4)
    assert attempt(3)["red_card"] == 1
    assert attempt(243, used_hint=True)["red_card"] == 1
    assert attempt(244)["red_card"] == 1
    assert attempt(484, uncertain=True)["red_card"] == 1
    assert attempt(485)["red_card"] == 1
    final = attempt(725)
    assert final["red_card"] == 0 and final["mastered"] == 1
    assert (
        db.execute("SELECT DISTINCT timezone FROM t0_events").fetchone()[0] == timezone
    )


def test_legacy_projection_repaired_and_cached_variant_retains_change(db):
    for minute, outcome in enumerate(("red", "clean", "clean")):
        db.execute(
            """INSERT INTO t0_events(course,qid,kind,at,outcome)
               VALUES('Atlas',4,'manual',?,?)""",
            (
                (
                    datetime(2026, 1, 1, 23, 58, tzinfo=UTC) + timedelta(minutes=minute)
                ).isoformat(),
                outcome,
            ),
        )
    db.execute(
        """INSERT INTO t0_mastery(course,qid,mastered,red_card,closed_book_passes,spaced_passes)
           VALUES('Atlas',4,1,0,2,1)"""
    )
    db.execute("DROP TABLE srs_parameters")
    srs.migrate(db)
    srs.migrate(db)
    info = mastery.progress(db, "Atlas")
    assert info["mastered"] == 0 and info["red_card"] == 1
    assert db.execute("SELECT count(*) FROM t0_events").fetchone()[0] == 3
    old = info["recommendations"][0]["variant"]
    assert old["change"] == {"before": "4", "after": "5"}
    original = db.execute("SELECT * FROM questions WHERE id=3").fetchone()
    item = engine.change_condition(db, original, False, {})
    qid = engine.insert_variant(db, original, item)
    cached = mastery._variant(db, "Atlas", 3, qid)
    assert cached["change"] == item["change"]
    assert set(cached) == {"stem", "options", "change"}


def test_retest_validation_and_self_assessments(db):
    for zone in ("Asia/Fiction", "", True, "../UTC"):
        with pytest.raises(ValueError, match="timezone"):
            mastery.submit(db, "Atlas", dict(qid=4, correct=True, timezone=zone))
    assert not db.execute("SELECT 1 FROM t0_events").fetchone()
    db.execute("UPDATE courses SET mode='open'")
    assert (
        mastery.submit(db, "Atlas", dict(qid=4, correct=True, cram_24h_mode=True))[
            "green"
        ]
        == 0
    )
    assert (
        mastery.submit(
            db, "Atlas", dict(qid=4, correct=True, closed_book=True, cram_24h_mode=True)
        )["green"]
        == 0
    )
    card = db.execute("SELECT id FROM srs_cards WHERE question_id=4").fetchone()[0]
    for level in (2, 3):
        srs.dispatch(
            db,
            "Atlas",
            "review",
            dict(card_id=card, mastery_level=level, closed_book=True),
        )
    assert not mastery.progress(db, "Atlas", True)["green"]


def test_choice_retest_in_status_is_scoped_and_does_not_fetch_progress(db, monkeypatch):
    db.execute("UPDATE questions SET options='A. one B. two', answer='A' WHERE id=3")
    db.execute("UPDATE courses SET current=3,step=1 WHERE name='Atlas'")
    mastery.record(db, "Atlas", 3, True, {}, now=datetime.now(UTC) - timedelta(hours=5))
    monkeypatch.setattr(
        mastery, "progress", lambda *_: pytest.fail("Full mastery fetch")
    )
    state = engine.study(db, "Atlas", "status", timezone="Asia/Shanghai")
    assert state["retest"]["qid"] == state["id"] == 3
    assert state["retest"]["closed_book_passes"] == 1
    assert state["retest"]["timezone"] == "Asia/Shanghai"
    assert not mastery.retest_info(db, "Other", 3)


@pytest.mark.parametrize(
    ("flags", "outcome", "level"),
    [
        (dict(used_hint=True), "assisted", 1),
        (dict(closed_book=False), "assisted", 1),
        (dict(peeked_answer=True), "red", 1),
        (dict(uncertain=True), "uncertain", 2),
        (dict(mastery_level=1), "red", 1),
        (dict(mastery_level=3), "uncertain", 3),
        (dict(mistake_tag="guessed"), "uncertain", 2),
    ],
)
def test_offline_self_rating_cannot_clear_red_with_assistance(
    db, flags, outcome, level
):
    start = datetime.now(UTC) - timedelta(days=2)
    mastery.record(db, "Atlas", 3, False, {}, now=start)
    mastery.record(db, "Atlas", 3, True, {}, now=start + timedelta(hours=4))
    card = srs.record(db, "Atlas", 3, 3, 4, reviewed_at=start)
    db.commit()
    event = dict(
        kind="review",
        course="Atlas",
        card_id=card["id"],
        mastery_level=4,
        event_id="offline-review",
        closed_book=True,
        confidence=0.75,
        duration_ms=502,
        timezone="America/Los_Angeles",
        occurred_at=(start + timedelta(hours=8)).isoformat(),
    )
    event.update(flags)
    assert mobile.sync_events(db, [event])["accepted"] == ["offline-review"]
    assert mobile.sync_events(db, [event])["duplicates"] == ["offline-review"]
    assert mastery.progress(db, "Atlas")["red_card"] == 1
    assert (
        db.execute("SELECT outcome FROM t0_events ORDER BY id DESC LIMIT 1").fetchone()[
            0
        ]
        == outcome
    )
    assert db.execute(
        "SELECT mastery_level,confidence,duration_ms,timezone FROM review_logs ORDER BY id DESC LIMIT 1"
    ).fetchone()[:] == (level, 0.75, 502, "America/Los_Angeles")


def test_old_mobile_sync_keeps_pending_hint_and_latest_concept_level(db):
    start = datetime.now(UTC) - timedelta(days=1)
    card = srs.record(db, "Atlas", 3, 3, 1, reviewed_at=start + timedelta(hours=9))
    mastery.record(db, "Atlas", 3, False, {}, now=start + timedelta(hours=9))
    mastery.record(
        db, "Atlas", 3, None, {}, kind="hint", now=start + timedelta(hours=10)
    )
    db.commit()
    events = [
        dict(
            kind="t0_attempt",
            event_id=f"prior-{n}",
            course="Atlas",
            qid=3,
            correct=True,
            closed_book=True,
            timezone="UTC",
            occurred_at=(start + timedelta(hours=n)).isoformat(),
        )
        for n in (5, 0)
    ]
    assert mobile.sync_events(db, events)["accepted"] == ["prior-5", "prior-0"]
    assert [r[0] for r in db.execute("SELECT outcome FROM t0_events ORDER BY at")] == [
        "clean",
        "clean",
        "red",
        "assisted",
    ]
    assert (
        mastery.record(
            db,
            "Atlas",
            3,
            True,
            {},
            kind="grade",
            source_id=15,
        )
        == "assisted"
    )
    latest = srs._get(db, "Atlas", card["id"])
    assert latest["reps"] == 3
    assert (
        srs.Card.from_json(latest["fsrs_state_json"]).last_review
        == srs.Card.from_json(card["fsrs_state_json"]).last_review
    )
    assert (
        db.execute("SELECT mastery_level FROM concepts WHERE id=3").fetchone()[0] == 1
    )
    assert (
        srs.due_cards(db, "Atlas", datetime.now(UTC), 10, True)[0]["id"] == card["id"]
    )
    assert mastery.progress(db, "Atlas")["red_card"] == 1
    # A review of another card on the same concept must not overwrite the
    # most recent, independent evidence merely because it was synced last.
    srs.record(db, "Atlas", 3, None, 5, front="Other", reviewed_at=start)
    assert (
        db.execute("SELECT mastery_level FROM concepts WHERE id=3").fetchone()[0] == 1
    )
    db.commit()
    with pytest.raises(ValueError, match="timezone"):
        mobile.sync_events(
            db,
            [
                dict(events[0], event_id="rollback"),
                dict(events[1], event_id="invalid", timezone="Missing/Region"),
            ],
        )
    assert db.execute("SELECT count(*) FROM mobile_events").fetchone()[0] == 2


def test_invalid_history_time_never_clears_red(db, caplog):
    db.executemany(
        """INSERT INTO t0_events(course,qid,kind,outcome,at)
           VALUES('Atlas',3,'manual',?,?)""",
        [
            ("red", "2026-01-01T00:00:00+00:00"),
            ("clean", "2026-01-02T00:00:00+00:00"),
            ("clean", "invalid"),
        ],
    )
    srs.refresh_legacy(db)
    assert "Invalid stored T0 attempt time" in caplog.text
    assert mastery.progress(db, "Atlas")["red_card"] == 1
    assert db.execute("SELECT count(*) FROM t0_events").fetchone()[0] == 3


def test_unverified_flip_breaks_independent_pair_but_retains_its_fsrs_grade(db):
    start = datetime.now(UTC) - timedelta(days=1)
    card = srs.record(db, "Atlas", 4, 4, 1, reviewed_at=start)
    mastery.record(db, "Atlas", 4, False, {}, now=start)
    mastery.record(db, "Atlas", 4, True, {}, now=start + timedelta(hours=1))
    srs.review(
        db,
        "Atlas",
        {"card_id": card["id"], "mastery_level": 5},
        when=start + timedelta(hours=5),
    )
    assert (
        db.execute(
            "SELECT rating FROM review_logs ORDER BY id DESC LIMIT 1"
        ).fetchone()[0]
        == 4
    )
    mastery.record(db, "Atlas", 4, True, {}, now=start + timedelta(hours=5, minutes=1))
    assert mastery.progress(db, "Atlas")["red_card"] == 1
    mastery.record(db, "Atlas", 4, True, {}, now=start + timedelta(hours=9, minutes=1))
    assert mastery.progress(db, "Atlas")["red_card"] == 0
