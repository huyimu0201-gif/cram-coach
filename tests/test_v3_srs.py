"""Real scheduler, SQLite and packaged Anki collection, entirely offline."""

from collections import Counter
from contextlib import closing
from datetime import UTC, datetime, time, timedelta
from functools import partial
from io import BytesIO
import json
import sqlite3
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from fsrs import Card, State
import pytest

from cram_coach import srs
from cram_coach.db import connect
from cram_coach.service import anki_package, handle


@pytest.fixture
def run(tmp_path):
    handle(tmp_path, "demo")
    return partial(handle, tmp_path, course="Orbit")


def test_levels_and_durable_logs(run, tmp_path):
    card = run("flashcards")["cards"][0]
    for level in (0, 1, 2, 3, 4, 5, 1):
        current = run(
            "review",
            card_id=card["id"],
            mastery_level=level,
            timezone="Asia/Shanghai",
            duration_ms=250,
            note="keep units",
        )["card"]
        assert current["stability"] > 0 and 1 <= current["difficulty"] <= 10
    assert current["lapses"] == 1 and current["reps"] == 7
    assert Card.from_json(current["fsrs_state_json"]).state == State.Relearning
    with closing(connect(tmp_path)) as db:
        logs = db.execute("SELECT * FROM review_logs ORDER BY id").fetchall()
        assert [row["rating"] for row in logs] == [1, 1, 2, 2, 3, 4, 1]
        assert logs[0]["state"] == 0 and logs[-1]["state"] == 2
        assert logs[0]["review_time_ms"] > 10**12
        assert logs[0]["timezone"] == "Asia/Shanghai" and logs[0]["day_start"] == 4
        assert logs[0]["duration_ms"] == 250 and logs[0]["note"] == "keep units"


def test_exam_compression_is_reversible_and_timezone_aware(run, tmp_path):
    zone = ZoneInfo("America/New_York")
    tomorrow = datetime.now(zone).date() + timedelta(days=1)
    cutoff = datetime.combine(tomorrow, time.min, zone)
    card = run("flashcards")["cards"][0]
    result = run("review", card_id=card["id"], mastery_level=5, timezone=zone.key)[
        "card"
    ]
    raw = Card.from_json(result["fsrs_state_json"])
    assert raw.due > cutoff

    def due():
        with closing(connect(tmp_path)) as db:
            value = db.execute(
                "SELECT due_at FROM srs_cards WHERE id=?", (card["id"],)
            ).fetchone()[0]
            return datetime.fromisoformat(value)

    run("setup", exam_date=tomorrow.isoformat())
    before = due()
    assert raw.last_review <= before < cutoff
    run("setup", exam_date=tomorrow.isoformat())
    assert due() == before
    run("setup", exam="")
    assert due() == raw.due
    run("setup", exam="2020-01-01")
    assert due() == raw.due
    assert card["id"] not in {r["id"] for r in run("review_queue")["cards"]}
    reviewed = run("review", card_id=card["id"], mastery_level=5, timezone=zone.key)[
        "card"
    ]
    assert reviewed["post_exam"] and reviewed["evergreen"]
    assert reviewed["desired_retention"] == 0.8
    assert datetime.fromisoformat(reviewed["due_at"]) > datetime.now(UTC)


def test_queue_scope_and_validation_rollback(run, tmp_path):
    cards = run("flashcards")["cards"]
    first = cards[0]["id"]
    assert len(run("review_queue", limit=1)["cards"]) == 1
    with pytest.raises(LookupError):
        handle(tmp_path, "review", "Harbor", card_id=first, mastery_level=5)
    for invalid in (
        dict(mastery_level=True),
        dict(mastery_level=6),
        dict(mistake_tag="other"),
        dict(duration_ms=-1),
        dict(timezone="Not/AZone"),
        dict(day_start=24),
        dict(note=2),
    ):
        with pytest.raises(ValueError):
            run("review", card_id=first, **({"mastery_level": 4} | invalid))
    assert run("flashcards")["cards"] == cards
    run("review", card_id=first, mastery_level=5)
    assert first not in [r["id"] for r in run("review_queue")["cards"]]


def test_legacy_errors_radar_and_ranking(run, tmp_path):
    a, b = run("flashcards")["cards"]
    run("review", card_id=a["id"], mastery_level=0)
    run("review", card_id=b["id"], mastery_level=2)
    run("review", card_id=b["id"], mastery_level=1, mistake_tag="misread")
    with closing(connect(tmp_path)) as db, db:
        db.execute("""INSERT INTO attempts(course,qid,score,mistake_tag)
            SELECT course,id,0,'calculation' FROM questions WHERE course='Orbit' ORDER BY id LIMIT 1""")
    radar = run("mistake_radar")
    assert radar["by_chapter"] == {"questions.md": 4}
    assert radar["by_tag"] == {
        "misread": 1,
        "calc_error": 1,
        "no_idea": 1,
        "guessed": 1,
    }
    assert radar["weak_points"][1]["by_tag"] == {"guessed": 1, "misread": 1}
    run("review", card_id=b["id"], mastery_level=1, mistake_tag="too_slow")
    assert run("mistake_radar")["weak_points"][0]["concept_id"] == b["concept_id"]


def test_confidence_edit_replays_single_attempt(run, tmp_path):
    run("next")
    run("next")
    run("next")
    run("submit-intuition", intuition="count the rows")
    result = run("grade", answer="12", mastery_level=2, note="count again")
    assert result["srs"]["mistake_tag"] == "guessed"
    assert run("mistake_radar")["recent_notes"][0]["note"] == "count again"
    assert handle(tmp_path, "mistake_radar", "Harbor")["recent_notes"] == []
    assert run("mistake_radar")["by_tag"] == {"guessed": 1}
    run("confidence", uncertain=False)
    assert run("mistake_radar")["by_tag"] == {}
    with closing(connect(tmp_path)) as db:
        assert db.execute("SELECT rating,note FROM review_logs").fetchone()[:] == (
            3,
            "count again",
        )
        assert (
            db.execute("SELECT reps FROM srs_cards WHERE course='Orbit'").fetchone()[0]
            == 1
        )


def test_generated_cards_respect_chapter_budget_and_keep_ids(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES('Tiles')")
        db.executemany(
            """INSERT INTO pages(course,filename,num,anchor,body)
        VALUES('Tiles',?,?,?,'each extra row adds three squares')""",
            [(chapter, n, f"row {n}") for chapter in ("A", "B") for n in range(30)],
        )
    cards = handle(tmp_path, "flashcards", "Tiles")["cards"]
    assert len(cards) == 50
    assert Counter(r["card_type"] for r in cards) == {"transfer": 10, "reasoning": 40}
    assert all("three squares" in r["back"] for r in cards)
    assert handle(tmp_path, "flashcards", "Tiles")["cards"] == cards
    with closing(connect(tmp_path)) as db, db:
        db.execute(
            "UPDATE concepts SET chapter='C' WHERE id=?", (cards[1]["concept_id"],)
        )
    moved = handle(tmp_path, "flashcards", "Tiles")["cards"]
    changed = next(c for c in moved if c["concept_id"] == cards[1]["concept_id"])
    assert changed["card_type"] == "transfer" and changed["id"] == cards[1]["id"]


def unpack(package):
    with ZipFile(BytesIO(package)) as z, closing(sqlite3.connect(":memory:")) as db:
        assert json.loads(z.read("media")) == {}
        db.deserialize(z.read("collection.anki2"))
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        return db.execute("""SELECT n.guid,n.mid,c.did,n.flds FROM notes n
            JOIN cards c ON c.nid=n.id ORDER BY n.guid""").fetchall()


def test_anki_repeat_export_updates_without_new_identity(run, tmp_path):
    with pytest.raises(LookupError):
        anki_package(tmp_path, "Orbit")
    cards = run("flashcards")["cards"]
    first = unpack(anki_package(tmp_path, "Orbit"))
    with closing(connect(tmp_path)) as db, db:
        db.execute(
            "UPDATE srs_cards SET back='<title> & 4' WHERE id=?", (cards[0]["id"],)
        )
    second = unpack(anki_package(tmp_path, "Orbit"))
    assert len({r[0] for r in first}) == len(cards)
    assert [r[:3] for r in first] == [r[:3] for r in second]
    assert first != second and any("&lt;title&gt; &amp; 4" in r[3] for r in second)


def test_unrevealed_micro_quiz_not_in_queue_or_package(run, tmp_path):
    cid = run("outline")["concepts"][0]["id"]
    with closing(connect(tmp_path)) as db, db:
        sid = db.execute(
            """INSERT INTO tutor_sessions(course,concept_id,current_step,status,lesson_json)
            VALUES('Orbit',?,2,'active','{}')""",
            (cid,),
        ).lastrowid
        row = srs.record(
            db,
            "Orbit",
            cid,
            mastery_level=1,
            session_id=sid,
            back="not yet",
            flagged=True,
        )
        assert datetime.fromisoformat(row["due_at"]) <= datetime.now(UTC)
    assert run("review_queue")["cards"] == []
    with pytest.raises(LookupError):
        run("review", card_id=row["id"], mastery_level=5)
    with pytest.raises(LookupError):
        anki_package(tmp_path, "Orbit")
    with closing(connect(tmp_path)) as db, db:
        db.execute("UPDATE tutor_sessions SET current_step=3 WHERE id=?", (sid,))
    assert run("review_queue")["cards"][0]["back"] == "not yet"
    assert "not yet" in unpack(anki_package(tmp_path, "Orbit"))[0][3]
