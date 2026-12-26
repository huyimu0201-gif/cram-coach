"""Portable projections and transactional, append-only event replay."""

from datetime import UTC, datetime, timedelta
import json
import re

from . import digest, exports, mastery, rubric, sprint, srs


def _hide_copies(text, answer):
    """Hide exact copies and equivalent printed equations without changing option labels."""
    key = rubric.math_key(answer) if "=" in answer or "＝" in answer else None
    masked = []
    for line in text.splitlines():
        if re.fullmatch("[A-H]", answer) and re.match(r"^\s*[A-H][.、)）]", line):
            masked.append(line)
            continue
        line = line.replace(answer, "____")
        visible = re.sub(r"[\s*$·×⋅\x60]", "", rubric._math_text(line))
        if key and key.replace("*", "") in visible:
            line = "____"
        masked.append(line)
    return "\n".join(masked)


def _recall_target(back):
    evidence = re.split(r"(?:^|\n)\s*原页依据[:：]\s*", back, maxsplit=1)[-1].strip()
    if not evidence:
        return "", None
    passage = evidence.splitlines()[-1][:240].strip()
    equation = re.search(r"[A-Za-zΑ-ω][\w^_{}]*\s*[=＝]\s*[^，。；;、\n$]+", passage)
    if equation and rubric.math_key(equation[0]):
        return passage, equation[0].strip()
    target = re.search(
        r"[A-Za-z0-9]+(?:[.+*/-][A-Za-z0-9]+)*|[\u3400-\u9fff]{1,8}", passage[::-1]
    )
    return passage, target.group()[::-1] if target else None


def snapshot(db, course):
    db.execute("BEGIN")
    sprint.guard(db, course, "mobile_snapshot", {})
    catalog = db.execute("SELECT mode FROM courses WHERE name=?", (course,)).fetchone()
    if not catalog:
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
        passage, answer = _recall_target(back)
        if answer:
            clozes.append(
                dict(
                    card_id=cid,
                    front=_hide_copies(front + "\n" + passage, answer),
                    back=back,
                    target=answer,
                )
            )
        else:
            clozes.append(dict(card_id=cid, front=front + "\n____", back=back))
    for q in questions:
        if q["answer"]:
            clozes.append(
                dict(
                    qid=q["qid"],
                    front=_hide_copies(q["stem"], q["answer"])
                    + ("\n" + q["options"] if q["options"] else "")
                    + "\n____",
                    back=q["answer"],
                    target=q["answer"],
                )
            )
    return dict(
        course=course,
        mode=catalog[0],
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
    if event["kind"] == "t0_attempt":
        # Old clients supplied no evidence of a closed-book attempt.
        mastery.record_manual(
            db,
            course,
            dict(event, closed_book=event.get("closed_book", False)),
            when=when,
        )
    elif event["kind"] == "review":
        level = event["mastery_level"]
        if type(level) is not int or not 1 <= level <= 4:
            raise ValueError("Invalid level")
        srs.review(db, course, event, when=when)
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
