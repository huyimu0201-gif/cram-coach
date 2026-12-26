"""Guided study. Never hold the SQLite writer lock during model I/O."""

import json
from datetime import date
from contextlib import closing
from . import (
    mastery,
    drill_filters,
    media,
    memory,
    priority,
    providers,
    retrieval,
    sprint,
)
from .db import connect
from .engine import study, required, GENERATED

ACTIONS = {
    "outline",
    "panorama",
    "priority_queue",
    "concept",
    "assess",
    "mastery",
    "note",
    "practice",
    "archive",
}
TASKS = {"merge", "teach", "rethink", "followup", "generate"}


def topic(db, course, cid, active=True):
    row = db.execute(
        "SELECT * FROM concepts WHERE course=? AND id=? AND active=?",
        (course, cid, int(active)),
    ).fetchone()
    if not row:
        raise LookupError("Unknown concept")
    return {**row, "prereqs": json.loads(row["prereqs"])}


def questions(
    db, course, cid, only_mistakes=False, cram=False, *, timezone=None, question_id=None
):
    rows = priority.ranked(
        db, course, cid=cid, mistakes=only_mistakes, cram=cram, timezone=timezone
    )
    if question_id is not None:
        rows = [priority.target(rows, question_id)]
    return [
        dict(r)
        for r in db.execute(
            """SELECT q.id,q.stem,q.label FROM json_each(?) j JOIN active_questions q
               ON q.id=j.value AND q.course=? ORDER BY j.key""",
            (json.dumps([r.question_id for r in rows[:3]]), course),
        )
    ]


def detail(db, data, node, selected=None):
    cid = node["id"]
    budget = providers.settings(data)["context_limit"]
    pages = [
        dict(r)
        for r in db.execute(
            """SELECT p.id,p.filename,p.num,coalesce(p.body,'') body,p.title,p.anchor
        FROM pages p JOIN concept_pages m ON p.id=m.page_id WHERE m.concept_id=? AND p.course=?
        AND NOT EXISTS (SELECT 1 FROM paper_sealed x WHERE x.page_id=p.id AND x.hidden)
        AND (?=0 OR NOT EXISTS (SELECT 1 FROM retired_files r WHERE r.id=p.file_id))
        ORDER BY m.position""",
            (cid, node["course"], node["active"]),
        )
    ]
    if selected is not None:
        if not isinstance(selected, list) or any(type(x) is not int for x in selected):
            raise ValueError("Select page ids")
        priority = set(selected)
        if priority.difference(p["id"] for p in pages):
            raise ValueError("Unrelated page")
        pages.sort(key=lambda p: p["id"] not in priority)
    truncated = False
    for p in pages:
        p["media"] = media.for_page(db, node["course"], p["id"])
        p["partial"] = len(p["body"]) > budget
        truncated |= p["partial"]
        p["body"] = p["body"][:budget]
        budget -= len(p["body"])
    saved = db.execute(
        "SELECT * FROM concept_notes WHERE concept_id=?", (cid,)
    ).fetchone()
    messages = [
        dict(r)
        for r in db.execute(
            "SELECT role,content FROM concept_messages WHERE concept_id=? ORDER BY id",
            (cid,),
        )
    ]
    return dict(
        concept=node,
        pages=pages,
        truncated=truncated,
        card=json.loads(saved["card"]) if saved and saved["card"] else None,
        note=saved["note"] if saved else "",
        messages=messages,
        questions=questions(db, node["course"], cid),
    )


def dispatch(db, data, course, action, args):
    if action == "priority_queue":
        return priority.build(db, course, args)
    if action == "archive":
        return dict(
            concepts=[
                dict(r)
                for r in db.execute(
                    """
             SELECT c.id,c.chapter,c.title FROM concepts c WHERE c.course=? AND NOT active
             AND (EXISTS(SELECT 1 FROM concept_notes WHERE concept_id=c.id)
              OR EXISTS(SELECT 1 FROM concept_messages WHERE concept_id=c.id))""",
                    (course,),
                )
            ]
        )
    node = topic(
        db, course, args["id"], not (action == "concept" and args.get("archived"))
    )
    cid = node["id"]
    if action in ("assess", "mastery"):
        field = "assessment" if action == "assess" else "mastery"
        level = args[field]
        if type(level) is not int or not 0 <= level <= (2 if action == "assess" else 3):
            raise ValueError("Invalid level")
        db.execute(f"UPDATE concepts SET {field}=? WHERE id=?", (level, cid))
        if action == "mastery":
            db.execute("UPDATE concepts SET mastery_level=NULL WHERE id=?", (cid,))
        return topic(db, course, cid)
    if action == "practice":
        mistakes, stars = drill_filters.parse(args)
        if stars and (node["stars"] or 1) < stars:
            raise LookupError("No matching concept")
        items = questions(
            db,
            course,
            cid,
            mistakes,
            mastery.flag(args, "cram_24h_mode"),
            timezone=args.get("timezone"),
            question_id=args.get("question_id"),
        )
        if not items:
            raise LookupError("No questions")
        return study(
            db,
            course,
            "practice",
            concept_id=cid,
            qids=[q["id"] for q in items],
            lang=args.get("lang"),
            timezone=args.get("timezone"),
        )
    if action == "note":
        from .cards import validate_card

        db.execute("INSERT OR IGNORE INTO concept_notes(concept_id) VALUES(?)", (cid,))
        if "note" in args:
            if not isinstance(args["note"], str) or len(args["note"]) > 30000:
                raise ValueError("Invalid note")
            db.execute(
                "UPDATE concept_notes SET note=? WHERE concept_id=?",
                (args["note"], cid),
            )
        if "card" in args:
            pages = detail(db, data, node)["pages"]
            card = validate_card(args["card"], pages)
            db.execute(
                "UPDATE concept_notes SET card=? WHERE concept_id=?",
                (json.dumps(card, ensure_ascii=False), cid),
            )
    return detail(db, data, node, args.get("pages"))


def conversation(section):
    """Keep a short excerpt of every card section and the most recent exchanges."""
    card = section["card"]
    if card:
        card = {k: v[:1000] for k, v in card.items() if k != "checks"} | {
            "checks": [
                {k: v[:160] for k, v in check.items()} for check in card["checks"]
            ]
        }
    history = []
    remaining = 6000
    for message in reversed(section["messages"][-12:]):
        if not remaining:
            break
        content = message["content"][-remaining:]
        remaining -= len(content)
        history.append(dict(role=message["role"], content=content))
    return dict(card=card, history=history[::-1])


def prepare(db, data, course, task, args):
    settings = db.execute(
        "SELECT template,exam FROM courses WHERE name=?", (course,)
    ).fetchone()
    if not settings:
        raise LookupError("Unknown course")
    node = topic(db, course, args["id"])
    pages, _ = retrieval.recall(
        db,
        course,
        args.get("message", node["title"]),
        cid=node["id"],
        linked_only=task == "generate",
        selected=args.get("pages"),
        budget=providers.settings(data)["context_limit"],
    )
    days = (
        (date.fromisoformat(settings["exam"]) - date.today()).days
        if settings["exam"]
        else None
    )
    material = dict(
        concept_id=node["id"],
        topic=node["title"],
        chapter=node["chapter"],
        assessment=node["assessment"],
        days=days,
        template=settings["template"],
        pages=pages,
        memory=memory.context(db, course),
    )
    if not material["pages"]:
        raise LookupError("No text")
    if task in ("rethink", "followup"):
        material.update(conversation(detail(db, data, node)))
    if task == "followup":
        material["message"] = required(args.get("message"))
    return material


def apply(db, data, course, task, args, material, text):
    from .cards import parse_json, validate_card, validate_questions

    pages = material["pages"]
    node = topic(db, course, args["id"])
    cid = node["id"]
    if task == "followup":
        db.execute("UPDATE concept_notes SET digest='' WHERE concept_id=?", (cid,))
        db.executemany(
            "INSERT INTO concept_messages(concept_id,role,content) VALUES(?,?,?)",
            [(cid, "user", material["message"]), (cid, "assistant", text)],
        )
    elif task == "generate":
        items = validate_questions(parse_json(text)["questions"], pages)
        # A cache hit, retry or concurrent request may replay the same result.
        # Recheck ownership under the writer lock and leave originals intact.
        for q in items:
            values = dict(q, course=course, cid=cid, label=GENERATED)
            if not db.execute(
                """SELECT 1 FROM active_pages p JOIN concept_pages cp ON cp.page_id=p.id
                WHERE p.course=:course AND p.id=:page_id AND cp.concept_id=:cid""",
                values,
            ).fetchone():
                raise ValueError("Source page changed")
            db.execute(
                """INSERT INTO questions(course,concept_id,page_id,stem,answer,analysis,options,label)
                SELECT :course,:cid,:page_id,:stem,:answer,:analysis,:options,:label
                WHERE NOT EXISTS (
                    SELECT 1 FROM questions WHERE course=:course AND concept_id=:cid
                    AND page_id=:page_id AND stem=:stem AND label=:label AND parent IS NULL
                )""",
                values,
            )
    else:
        card = validate_card(parse_json(text), pages)
        db.execute(
            """INSERT INTO concept_notes(concept_id,card) VALUES(?,?)
            ON CONFLICT(concept_id) DO UPDATE SET card=excluded.card""",
            (cid, json.dumps(card, ensure_ascii=False)),
        )
    return detail(db, data, node, args.get("pages"))


def request(data, course, task, cancel, on_delta=None, **args):
    from .cards import INSTRUCTIONS

    if task == "merge":
        from .indexing import merge

        return merge(data, course, cancel, args)

    with closing(connect(data)) as db:
        material = prepare(db, data, course, task, args)
    options = dict(instruction=INSTRUCTIONS[task], offline=bool(args.get("offline")))
    if on_delta:
        options["on_delta"] = on_delta
    result = providers.run(data, task, material, cancel, **options)
    if result["provider"] == "offline" or cancel.is_set():
        return result
    try:
        with closing(connect(data)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            sprint.guard(db, course, task, args)
            if cancel.is_set():
                return dict(error="Cancelled")
            result["data"] = apply(
                db, data, course, task, args, material, result["text"]
            )
            if cancel.is_set():
                db.rollback()
                return dict(error="Cancelled")
    except (ValueError, TypeError, LookupError, AttributeError):
        result["error"] = "生成内容不完整、引用无效或知识点已变更，请补全后重试。"
    return result
