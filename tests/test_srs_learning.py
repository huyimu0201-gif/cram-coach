"""Offline coverage for calibration, forecasts, and current FSRS scheduling."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from functools import partial
from hashlib import sha256
from io import BytesIO
import json
import sqlite3
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from fsrs import Card
import genanki
import pytest

from cram_coach import srs, srs_fit
from cram_coach.db import connect
from cram_coach.service import anki_package, handle


@pytest.fixture
def run(tmp_path):
    handle(tmp_path, "demo")
    return partial(handle, tmp_path, course="Orbit")


def test_calibration_uses_observed_grade_and_preserves_original_time(run, tmp_path):
    for _ in range(3):
        run("next")
    run("submit-intuition", intuition="Count rows")
    for invalid in (True, "0.8", -0.1, 1.1, float("nan")):
        with pytest.raises(ValueError, match="confidence"):
            run("grade", answer="11", confidence=invalid)
        assert run("status")["step"] == 4
    result = run(
        "grade",
        answer="11",
        duration_ms=12345,
        confidence=0.9,
        timezone="Asia/Shanghai",
    )
    assert result["srs"]["duration_ms"] == 12345
    assert result["srs"]["calibration_gap"] == 0.9
    assert run("confidence", uncertain=True)["srs"]["confidence"] == 0.9
    with closing(connect(tmp_path)) as db:
        assert db.execute("SELECT count(*) FROM review_logs").fetchone()[0] == 1
    review = run(
        "review",
        card_id=result["srs"]["card_id"],
        mastery_level=4,
        duration_ms=567,
        confidence=0.35,
        timezone="Asia/Shanghai",
    )
    assert review["metrics"]["calibration_gap"] == pytest.approx(-0.65)
    stats = run("exam_readiness")["metrics"]
    assert stats["timed_reviews"] == stats["calibrated_reviews"] == 2
    assert stats["mean_solve_ms"] == (12345 + 567) / 2
    assert stats["calibration_gap"] == pytest.approx((0.9 - 0.65) / 2)
    assert stats["mean_absolute_gap"] == pytest.approx((0.9 + 0.65) / 2)


def test_first_three_levels_preserve_failures_and_have_distinct_due_times(
    run, tmp_path
):
    with closing(connect(tmp_path)) as db, db:
        cid = run("outline")["concepts"][0]["id"]
        at = datetime.now(UTC).replace(microsecond=0)
        rows = [
            srs.record(
                db,
                "Orbit",
                cid,
                mastery_level=level,
                front=f"What is rule {level}?",
                reviewed_at=at,
            )
            for level in (0, 1, 2, 3)
        ]
        assert [
            tuple(row)
            for row in db.execute(
                "SELECT rating,mistake_tag FROM review_logs ORDER BY id"
            )
        ] == [(1, "no_idea"), (1, "wrong_method"), (2, "guessed"), (2, None)]
        intervals = [
            (datetime.fromisoformat(row["due_at"]) - at).total_seconds() for row in rows
        ]
        assert 0 < intervals[0] < intervals[1] < intervals[2] < intervals[3]


def test_fuzzed_compression_has_spread_but_no_drift():
    assert all(
        scheduler.enable_fuzzing
        for scheduler in (srs.SCHEDULER, srs.EVERGREEN, *srs.SCHEDULERS.values())
    )
    now = datetime(2026, 4, 2, 14, tzinfo=UTC)
    zone = ZoneInfo("UTC")
    exam = now.date() + timedelta(days=1)
    values = set()
    for cid in range(1, 51):
        card = Card(card_id=cid, last_review=now, due=now + timedelta(days=400))
        due = srs._due(card, exam, zone, tier="T0")
        assert due == srs._due(card, exam, zone, tier="T0")
        assert now < datetime.fromisoformat(due) < datetime(2026, 4, 3, tzinfo=UTC)
        assert srs._due(card, exam, zone, flagged=True, tier="T0") == now.isoformat()
        assert srs._due(card, now.date(), zone, tier="T0") == card.due.isoformat()
        values.add(due)
    assert len(values) > 30


def test_post_exam_is_per_user_not_a_permanent_evergreen_override(run, tmp_path):
    west, east = ZoneInfo("Pacific/Pago_Pago"), ZoneInfo("Pacific/Kiritimati")
    exam = datetime.now(west).date()
    run("setup", exam_date=exam.isoformat())
    a, b = run("flashcards")["cards"]
    expected = run("review", card_id=a["id"], mastery_level=5, timezone=east.key)[
        "card"
    ]
    assert expected["evergreen"] and expected["post_exam"]
    assert expected["desired_retention"] == 0.8
    assert not run("review", card_id=b["id"], mastery_level=5, timezone=west.key)[
        "card"
    ]["evergreen"]
    assert run("exam_readiness", timezone=east.key)["state"] == "post_exam"
    assert run("exam_readiness", timezone=west.key)["state"] == "today"
    with closing(connect(tmp_path)) as db:
        assert not db.execute("SELECT 1 FROM srs_cards WHERE evergreen").fetchone()
    run("setup", exam_date=(exam + timedelta(days=10)).isoformat())
    assert not run("review", card_id=a["id"], mastery_level=5, timezone=east.key)[
        "card"
    ]["evergreen"]


def test_projection_includes_unseen_cards_and_uses_fractional_days(run, tmp_path):
    now = datetime(2026, 4, 3, 12, tzinfo=UTC)
    card, _ = run("flashcards")["cards"]
    run("setup", exam_date="")
    assert run("exam_readiness")["projected_exam_readiness"] is None
    run("setup", exam_date="2026-04-04")
    with closing(connect(tmp_path)) as db, db:
        row = srs._get(db, "Orbit", card["id"])
        srs._answer(db, "Orbit", row, 5, timezone="UTC", reviewed_at=now)
        row = srs._get(db, "Orbit", card["id"])
        readiness = srs.exam_readiness(db, "Orbit", timezone="UTC", now=now)
        assert readiness["coverage"] == 0.5
        assert readiness["reviewed"] == readiness["unseen"] == 1
        assert 0 < readiness["projected_retention"] < readiness["current_retention"]
        assert readiness["projected_exam_readiness"] == pytest.approx(
            readiness["projected_retention"] / 2
        )
        assert sum(x["cards"] for x in readiness["by_tier"].values()) == 2
        raw = Card.from_json(row["fsrs_state_json"])
        future = now + timedelta(days=2)
        assert srs.retrievability(row, future) == pytest.approx(
            srs.SCHEDULER.get_card_retrievability(raw, future)
        )
        past = srs.exam_readiness(db, "Orbit", timezone="UTC", now=future)
        assert past["projected_exam_readiness"] is None and past["state"] == "post_exam"
    with pytest.raises(ValueError, match="timezone"):
        run("exam_readiness", timezone="NoSuchZone")


def seed_logs(db, cid):
    # Synthetic learner with frequent long-term recall failures.
    start = datetime(2024, 1, 1, tzinfo=UTC)
    for i in range(65):
        correct = i % 4 == 0
        db.execute(
            """INSERT INTO review_logs(
                   card_id,rating,state,review_time_ms,duration_ms,timezone,
                   day_start,mastery_level,note,flagged)
               VALUES(?,?,2,?,0,'UTC',4,?,'',0)""",
            (
                cid,
                3 if correct else 1,
                int((start + timedelta(days=2 * i)).timestamp() * 1000),
                4 if correct else 1,
            ),
        )


def test_local_fit_persists_only_a_better_model_and_keeps_logs(run, tmp_path):
    assert run("srs_optimize")["status"] == "insufficient_history"
    first, second = run("flashcards")["cards"]
    with closing(connect(tmp_path)) as db, db:
        seed_logs(db, first["id"])
        original = db.execute("SELECT * FROM review_logs ORDER BY id").fetchall()
    fit = run("srs_optimize")
    assert fit["status"] == "optimized" and fit["applied"]
    assert fit["sample_count"] == 64
    assert 0 < fit["optimized_loss"] < fit["baseline_loss"]
    assert run("srs_optimize")["status"] == "no_improvement"
    assert run("exam_readiness")["personalized"]
    with closing(connect(tmp_path)) as db:
        assert (
            db.execute("SELECT * FROM review_logs ORDER BY id").fetchall() == original
        )
        assert srs.parameters(db, "Orbit") == tuple(fit["parameters"])
        assert srs.parameters(db, "Harbor") == srs.SCHEDULER.parameters
    result = run("review", card_id=second["id"], mastery_level=4)["card"]
    assert result["stability"] == pytest.approx(fit["parameters"][2])


def test_same_day_reviews_never_train_as_delayed_recall():
    events, samples = srs_fit._samples(
        [(i, 1, 3, 4, i * 60_000) for i in range(64, 0, -1)]
    )
    assert len(events) == 64 and not samples


def test_recover_damaged_projection_without_touching_legacy_logs(run, tmp_path, caplog):
    first, second = run("flashcards")["cards"]
    card = run("review", card_id=first["id"], mastery_level=4)["card"]
    with closing(connect(tmp_path)) as db, db:
        db.execute("UPDATE courses SET exam='2020-01-01' WHERE name='Orbit'")
        db.execute("UPDATE review_logs SET timezone='Missing/Zone',duration_ms=-4")
        db.execute(
            """INSERT INTO review_logs(
               card_id,rating,state,review_time_ms,duration_ms,timezone,
               day_start,mastery_level,note,flagged)
               VALUES(?,3,2,?,5,'UTC',4,4,'',0)""",
            (card["id"], 2**63 - 1),
        )
        db.execute("""INSERT INTO srs_parameters VALUES('Orbit','[0]',99,12,1.0,0.8)""")
        db.execute(
            "UPDATE srs_cards SET fsrs_state_json='{}', created_at='broken' WHERE course='Orbit'"
        )
        db.execute(
            "UPDATE srs_cards SET fsrs_state_json='[oops' WHERE id=?", (card["id"],)
        )
        original = db.execute("SELECT * FROM review_logs ORDER BY id").fetchall()
        report = srs.exam_readiness(db, "Orbit")
        assert not report["personalized"] and report["reviewed"] == 0
        assert srs_fit._samples(srs_fit._history(db, "Orbit"))[1] == []
        srs.refresh_legacy(db, "Orbit")
        repaired = srs._get(db, "Orbit", card["id"])
        assert repaired["reps"] == 1 and repaired["stability"] == card["stability"]
        assert (
            Card.from_json(repaired["fsrs_state_json"]).last_review
            == Card.from_json(card["fsrs_state_json"]).last_review
        )
        assert (
            Card.from_json(
                srs._get(db, "Orbit", second["id"])["fsrs_state_json"]
            ).last_review
            is None
        )
        assert (
            db.execute("SELECT * FROM review_logs ORDER BY id").fetchall() == original
        )
        assert "Rebuilding invalid stored FSRS card" in caplog.text
        assert "Skipping invalid stored review timestamp" in caplog.text
        assert "Invalid stored timezone" in caplog.text
        assert "Invalid stored FSRS weights" in caplog.text
        db.execute(
            "UPDATE srs_cards SET fsrs_state_json='null' WHERE id=?", (card["id"],)
        )
    assert run("review", card_id=card["id"], mastery_level=1)["card"]["reps"] == 2


def test_cloze_fraction_calibrates_without_claiming_full_recall(run):
    first = run("flashcards")["cards"][0]["id"]
    partial = dict(card_id=first, recall_score=0.5, confidence=0.75, closed_book=True)
    with pytest.raises(ValueError, match="Partial"):
        run("review", mastery_level=4, **partial)
    result = run("review", mastery_level=1, **partial)
    assert result["metrics"]["calibration_gap"] == 0.25
    assert result["card"]["reps"] == 1


def test_due_queue_uses_exam_weight_before_limit(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES('Exam')")
        for qid in (1, 2, 3):
            db.execute(
                """INSERT INTO pages(id,course,filename,num,body,anchor)
                   VALUES(?,'Exam','notes.md',?,'example','recall')""",
                (qid, qid),
            )
            db.execute(
                """INSERT INTO questions(id,course,page_id,stem,answer,frequency)
                   VALUES(?,'Exam',?,'Name','Answer',?)""",
                (qid, qid, qid),
            )
            srs.record(db, "Exam", None, qid, 4)
        db.execute("UPDATE srs_cards SET due_at='2000'")
    result = handle(tmp_path, "review_queue", "Exam", limit=1)
    assert result["cards"][0]["question_id"] == 3


def test_anki_brand_preserves_v5_deck_model_and_note_identity(run, tmp_path):
    local_card = run("flashcards")["cards"][0]
    with (
        ZipFile(BytesIO(anki_package(tmp_path, "Orbit"))) as archive,
        closing(sqlite3.connect(":memory:")) as db,
    ):
        db.deserialize(archive.read("collection.anki2"))
        decks, models = db.execute("SELECT decks, models FROM col").fetchone()

        def old_id(kind):
            key = f"cram-coach/{kind}/Orbit".encode()
            return str(int.from_bytes(sha256(key).digest()[:6], "big") or 2)

        assert json.loads(decks)[old_id("deck")]["name"] == "NaiWa Coach::Orbit"
        assert json.loads(models)[old_id("model")]["name"] == "NaiWa Coach · Orbit"
        ids = {row[0] for row in db.execute("SELECT guid FROM notes")}
        assert genanki.guid_for("cram-coach", "Orbit", str(local_card["id"])) in ids
