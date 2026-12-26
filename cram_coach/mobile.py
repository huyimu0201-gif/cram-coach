"""Portable projections and transactional, append-only event replay."""

from datetime import UTC, datetime, timedelta
import json
import re

from . import digest, engine, exports, mastery, priority, rubric, sprint, srs


def ensure_scopes(db):
    """Local course identities survive renames, never a delete/reimport or restore.

    The web server installs this side table once. It is deliberately outside
    snapshots.SCOPE: SQLite fires the destination triggers inside the existing
    restore transaction, including for a restore from the CLI. No change to
    historical archives, course IDs or the shared database version is needed.
    """
    if db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_scopes'"
    ).fetchone():
        return
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            """CREATE TABLE IF NOT EXISTS mobile_scopes(
               name TEXT PRIMARY KEY,
               scope_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))))"""
        )
        db.execute("INSERT OR IGNORE INTO mobile_scopes(name) SELECT name FROM courses")
        db.execute(
            """CREATE TRIGGER IF NOT EXISTS mobile_scope_create AFTER INSERT ON courses
               BEGIN INSERT INTO mobile_scopes(name) VALUES(new.name); END"""
        )
        db.execute(
            """CREATE TRIGGER IF NOT EXISTS mobile_scope_remove AFTER DELETE ON courses
               BEGIN DELETE FROM mobile_scopes WHERE name=old.name; END"""
        )
        db.execute(
            """CREATE TRIGGER IF NOT EXISTS mobile_scope_move AFTER UPDATE OF name ON courses
               BEGIN UPDATE mobile_scopes SET name=new.name WHERE name=old.name; END"""
        )


def courses(db):
    """Small paired-device directory. No paths, settings, material or answer keys."""
    return dict(
        courses=[
            dict(name=name, scope_id=scope, locked=bool(locked))
            for name, scope, locked in db.execute(
                """SELECT c.name,s.scope_id, EXISTS(
                   SELECT 1 FROM mock_exams m WHERE m.course=c.name
                   AND m.status='active' AND m.mode='closed')
                   FROM courses c JOIN mobile_scopes s ON s.name=c.name
                   WHERE c.status='active' ORDER BY c.name"""
            )
        ]
    )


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


def _daily(db, course, questions, cards, timezone):
    """Project the desktop queue without creating cards, advancing lessons or grading."""
    plan = priority.build(db, course, {"timezone": timezone})
    originals = {q["qid"] for q in questions}
    refs = [
        task["question_id"]
        for task in plan["queue"]
        if task["question_id"] and task["question_id"] not in originals
    ]
    extra = {
        q["id"]: q
        for q in db.execute(
            """SELECT id,stem,options,answer,analysis,label FROM active_questions
            WHERE course=? AND id IN (SELECT value FROM json_each(?))""",
            (course, json.dumps(refs)),
        )
    }
    # A quick-captured screenshot has only a generated title. The handset
    # deliberately receives no media, so it has nothing to review on that page.
    image_only = {
        row[0]
        for row in db.execute(
            """SELECT p.id FROM active_pages p JOIN files f ON f.id=p.file_id
               WHERE p.course=? AND f.hash LIKE 'capture:%'
               AND p.title='截图 '||substr(f.hash,9,10) AND p.body=p.title
               AND EXISTS (SELECT 1 FROM page_media m WHERE m.page_id=p.id)""",
            (course,),
        )
    }
    items = []
    for task in plan["queue"]:
        qid, cid, card = task["question_id"], task["concept_id"], task["card_id"]
        if not qid and task["page_id"] in image_only:
            continue
        item = {
            key: task[key] for key in ("tier", "minutes", "first_step_only", "source")
        }
        if qid in originals:
            item.update(kind="t0_attempt", qid=qid)
        else:
            # The priority hint may refer to a variant or a different card on
            # the same concept. Only rate the exact card that was shown.
            if card in cards and (
                cards[card][0] == qid and (qid is not None or cards[card][1] == cid)
            ):
                item.update(kind="review", card_id=card)
            elif qid:
                item.update(kind="daily_review", qid=qid)
            else:
                item.update(kind="daily_review", concept_id=cid)
            if qid:
                q = extra[qid]
                if not q["stem"].strip():
                    continue
                answer, label = engine.reference(q)
                item["question"] = dict(
                    qid=qid,
                    stem=q["stem"],
                    options=q["options"],
                    answer=answer,
                    analysis=q["analysis"],
                    label=label,
                )
        items.append(item)
    return dict(
        date=plan["date"],
        timezone=plan["timezone"],
        postponed_count=plan["postponed_count"],
        items=items,
    )


def snapshot(db, course, *, timezone=None, scoped=False):
    db.execute("BEGIN")
    sprint.guard(db, course, "mobile_snapshot", {})
    catalog = db.execute(
        "SELECT mode FROM courses WHERE name=? AND status='active'", (course,)
    ).fetchone()
    if not catalog:
        raise LookupError("Unknown course")
    questions = [q for q in digest.originals(db, course) if q["stem"].strip()]
    zone = mastery.user_zone(timezone)
    retests = {
        qid: dict(closed_book_passes=passes, **mastery._deadline(last, zone))
        for qid, passes, last in db.execute(
            """SELECT qid,closed_book_passes,last_pass_at FROM t0_mastery
               WHERE course=? AND closed_book_passes>0""",
            (course,),
        )
    }
    for q in questions:
        q.update(retests.get(q["qid"], {}))
    history = digest.previous_lenses(db, course)
    nodes = [
        digest.node_digest(db, course, r[0], compact=True, history=history)
        for r in db.execute(
            "SELECT id FROM concepts WHERE course=? AND active ORDER BY id", (course,)
        )
    ]
    clozes = []
    cards = {}
    originals = {q["qid"] for q in questions}
    for row in db.execute(
        """SELECT c.id,c.front,c.back,c.question_id,c.concept_id,q.answer
        FROM available_cards c
        LEFT JOIN active_questions q ON q.course=c.course AND q.id=c.question_id
        WHERE c.course=? AND (c.question_id IS NULL OR q.id IS NOT NULL)
        AND (c.concept_id IS NULL OR EXISTS(SELECT 1 FROM concepts m
            WHERE m.course=c.course AND m.id=c.concept_id AND m.active))
        ORDER BY c.due_at,c.id""",
        (course,),
    ):
        cid, front, back, qid, concept, key = row
        cards[cid] = (qid, concept)
        if qid in originals:
            # The T0 entry below carries the original question identity and
            # retest rules. A second rating via the FSRS card would be wrong.
            continue
        if qid is not None:
            # Question backs concatenate answer and analysis. Neither the
            # analysis nor an instruction to self-check is a recall target.
            item = dict(card_id=cid, front=front + "\n____", back=back)
            if key and key.strip():
                item.update(target=key.strip(), front=_hide_copies(front, key.strip()) + "\n____")
            clozes.append(item)
            continue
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
        if q["answer"] and q["answer"].strip():
            stem = _hide_copies(q["stem"], q["answer"])
            clozes.append(
                dict(
                    qid=q["qid"],
                    masked_stem=stem,
                    front=stem
                    + ("\n" + q["options"] if q["options"] else "")
                    + "\n____",
                    back=q["answer"],
                    target=q["answer"],
                )
            )
    snapshot = dict(
        course=course,
        mode=catalog[0],
        generated_at=datetime.now(UTC).isoformat(),
        daily=_daily(db, course, questions, cards, zone.key),
        t0_questions=questions,
        red_cards=[q for q in questions if q["red_card"]],
        clozes=clozes,
        nodes=nodes,
        cheatsheet=exports.print_sheet(db, course, reindex=False),
    )
    if scoped:
        snapshot["scope_id"] = db.execute(
            "SELECT scope_id FROM mobile_scopes WHERE name=?", (course,)
        ).fetchone()[0]
    return snapshot


def _daily_review(db, course, event, when):
    """Materialize an uncarded daily task only when an attempt is committed."""
    qid, cid = event.get("qid"), event.get("concept_id")
    if (qid is None) == (cid is None):
        raise ValueError("One daily target required")
    target = qid if qid is not None else cid
    if type(target) is not int or not 0 < target < 2**63:
        raise ValueError("Invalid daily target")
    if qid is not None:
        # An original T0 must always go through mastery.record_manual, even
        # when the course has been retiered while the handset was away.
        row = db.execute(
            f"""SELECT coalesce({mastery.ORIGINAL},0) AS is_t0
                FROM active_questions q JOIN pages p ON p.id=q.page_id
                {mastery.JOIN} WHERE q.course=? AND q.id=? AND q.parent IS NULL""",
            (course, qid),
        ).fetchone()
        if not row or row["is_t0"]:
            raise LookupError("Daily question changed")
    level = event["mastery_level"]
    if type(level) is not int or not 1 <= level <= 4:
        raise ValueError("Invalid level")
    closed = db.execute(
        "SELECT mode='closed' FROM courses WHERE name=?", (course,)
    ).fetchone()[0]
    flags = dict(event, closed_book=bool(closed) and mastery.flag(event, "closed_book"))
    effective = mastery.conservative_level(level, flags)
    score = event.get("recall_score")
    if score is None:
        score = float(effective >= 2)
    elif type(score) not in (int, float) or not 0 <= score <= 1:
        raise ValueError("Invalid recall score")
    elif score < 1 and level >= 2:
        raise ValueError("Partial recall cannot count as a successful review")
    srs.record(
        db,
        course,
        cid,
        qid,
        effective,
        reviewed_at=when,
        accuracy=score,
        **{k: event[k] for k in srs.MEASURES if k in event},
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
    elif event["kind"] == "daily_review":
        _daily_review(db, course, event, when)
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
            # Wave 1 events have no scope. New clients bind each rating to the
            # pack it came from, never a same-name course in a restored library.
            # Compare inside BEGIN IMMEDIATE so restore and replay cannot race.
            if "scope_id" in event:
                scope_id = event["scope_id"]
                if not isinstance(scope_id, str) or not re.fullmatch(
                    "[0-9a-f]{32}", scope_id
                ):
                    raise ValueError("Invalid mobile course scope")
                owner = db.execute(
                    "SELECT name FROM mobile_scopes WHERE scope_id=?", (scope_id,)
                ).fetchone()
                if not owner:
                    raise LookupError("Review pack replaced")
                # A lost ACK must retry the exact payload, including an old
                # name. Only resolve it if the name has not been reassigned.
                if (
                    owner[0] != course
                    and db.execute(
                        "SELECT 1 FROM courses WHERE name=?", (course,)
                    ).fetchone()
                ):
                    raise LookupError("Review pack changed")
                course = owner[0]
            replay(db, event, course)
            db.execute(
                "INSERT INTO mobile_events(event_id,course,payload) VALUES(?,?,?)",
                (key, course, payload),
            )
            accepted.append(key)
    return dict(accepted=accepted, duplicates=duplicates)
