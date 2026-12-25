"""Portable projections and transactional, append-only event replay."""

from datetime import UTC, datetime, timedelta
import json
import re

from . import digest, exports, mastery, sprint, srs


def snapshot(db, course):
    db.execute("BEGIN")
    sprint.guard(db, course, "mobile_snapshot", {})
    if not db.execute("SELECT 1 FROM courses WHERE name=?", (course,)).fetchone():
        raise LookupError("Unknown course")
    questions = digest.originals(db, course)
    history = digest.previous_lenses(db, course)
    nodes = [
        digest.node_digest(db, course, r[0], compact=True, history=history)
        for r in db.execute(
            "SELECT id FROM concepts WHERE course=? AND active ORDER BY id", (course,)
        )
    ]
    clozes = []
    for cid, front, back in db.execute(
        """SELECT id,front,back FROM available_cards c WHERE course=?
        AND (question_id IS NULL OR EXISTS(SELECT 1 FROM active_questions q WHERE q.course=c.course AND q.id=c.question_id))
        AND (concept_id IS NULL OR EXISTS(SELECT 1 FROM concepts m WHERE m.course=c.course AND m.id=c.concept_id AND m.active))
        ORDER BY id""",
        (course,),
    ):
        # Keep enough context for recall without displaying the missing phrase.
        passage = back.splitlines()[-1][:240] if back.strip() else ""
        target = re.search(
            r"[A-Za-z0-9]+(?:[.+*/-][A-Za-z0-9]+)*|[\u3400-\u9fff]{1,8}", passage[::-1]
        )
        if target:
            answer = target.group()[::-1]
            prompt = passage.replace(answer, "____")
            clozes.append(
                dict(
                    card_id=cid,
                    front=front.replace(answer, "____") + "\n" + prompt,
                    back=back,
                )
            )
        else:
            clozes.append(dict(card_id=cid, front=front + "\n____", back=back))
    for q in questions:
        if q["answer"]:
            clozes.append(
                dict(
                    qid=q["qid"],
                    front=q["stem"].replace(q["answer"], "____") + "\n____",
                    back=q["answer"],
                )
            )
    return dict(
        course=course,
        generated_at=datetime.now(UTC).isoformat(),
        t0_questions=questions,
        red_cards=[q for q in questions if q["red_card"]],
        clozes=clozes,
        nodes=nodes,
        cheatsheet=exports.print_sheet(db, course, reindex=False),
    )


def replay(db, event, course):
    sprint.guard(db, course, "mobile_sync", {})
    if not db.execute(
        "SELECT 1 FROM courses WHERE name=? AND status='active'", (course,)
    ).fetchone():
        raise LookupError("Inactive course")
    now = datetime.now(UTC)
    when = (
        datetime.fromisoformat(event["occurred_at"]) if "occurred_at" in event else now
    )
    if not when.tzinfo or when > now + timedelta(minutes=5) or when.year < 2000:
        raise ValueError("Invalid review time")
    options = {
        k: mastery.flag(event, k)
        for k in ("closed_book", "used_hint", "peeked_answer", "uncertain")
    }
    if event["kind"] == "t0_attempt":
        qid = event["qid"]
        if type(qid) is not int or type(event["correct"]) is not bool:
            raise ValueError("Invalid attempt")
        correct = event["correct"]
        mastery.record(db, course, qid, correct, options, now=when, required=True)
        level = (
            3
            if correct
            and options["closed_book"]
            and not any(options[k] for k in ("used_hint", "peeked_answer", "uncertain"))
            else 1
        )
        srs.record(db, course, None, qid, level, reviewed_at=when)
    elif event["kind"] == "review":
        row = srs._get(db, course, event["card_id"], visible=True)
        level = event["mastery_level"]
        if type(level) is not int or not 1 <= level <= 4:
            raise ValueError("Invalid level")
        srs._answer(db, course, row, level, reviewed_at=when)
        if row["question_id"]:
            mastery.record(
                db,
                course,
                row["question_id"],
                level >= 3,
                options,
                kind="review",
                now=when,
            )
    else:
        raise ValueError("Invalid event kind")


def sync_events(db, events):
    if not isinstance(events, list) or len(events) > 200:
        raise ValueError("Invalid batch")
    accepted, duplicates = [], []
    with db:
        db.execute("BEGIN IMMEDIATE")
        for event in events:
            if not isinstance(event, dict):
                raise ValueError("Expected event")
            key, course = event["event_id"], event["course"]
            if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", key) or not isinstance(
                course, str
            ):
                raise ValueError("Invalid identity")
            payload = json.dumps(
                event, sort_keys=True, allow_nan=False, separators=(",", ":")
            )
            prior = db.execute(
                "SELECT payload FROM mobile_events WHERE event_id=?", (key,)
            ).fetchone()
            if prior:
                if prior[0] != payload:
                    raise ValueError("Event id conflict")
                duplicates.append(key)
                continue
            replay(db, event, course)
            db.execute(
                "INSERT INTO mobile_events(event_id,course,payload) VALUES(?,?,?)",
                (key, course, payload),
            )
            accepted.append(key)
    return dict(accepted=accepted, duplicates=duplicates)
