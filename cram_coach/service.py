"""Shared application boundary. Each command owns a transaction."""

from pathlib import Path
from datetime import date
import threading
from contextlib import closing
from .db import connect, config
from .ingest import ingest
from .search import page, search
from . import learn, mock_exam, srs, tutor
from .graph import graph


def setup(db, course, args):
    if "exam_date" in args:
        args["exam"] = args["exam_date"]
    if not course.strip() or len(course) > 120 or not course.isprintable():
        raise ValueError("Invalid course")
    db.execute("INSERT OR IGNORE INTO courses(name) VALUES (?)", (course,))
    for key in ("template", "exam", "mode", "weights", "daily_hours"):
        if key not in args:
            continue
        value = args[key]
        if key == "daily_hours" and (
            type(value) not in (int, float) or not 0 < value <= 24
        ):
            raise ValueError("Invalid study hours")
        if key == "template" and value not in ("stem_formula", "domain_anchor"):
            raise ValueError("Unknown template")
        if key == "mode" and value not in ("open", "closed"):
            raise ValueError("Invalid exam mode")
        if key == "exam" and value:
            date.fromisoformat(value)
        db.execute(f"UPDATE courses SET {key}=? WHERE name=?", (value, course))
    if "exam" in args:
        srs.reschedule(db, course)


def anki_package(data, course):
    with closing(connect(data)) as db:
        db.execute("BEGIN")
        return srs.export_anki(db, course)


def check_course(db, course):
    if not db.execute("SELECT 1 FROM courses WHERE name=?", (course,)).fetchone():
        raise LookupError("Unknown course")


def handle(data, action, course="", **args):
    from . import providers

    if action == "settings":
        return providers.settings(data)
    if action == "save":
        return providers.save(data, args["values"], api_key=args.get("api_key"))
    if action == "doctor":
        return providers.doctor()
    with closing(connect(data)) as db, db:
        if action == "courses":
            return dict(
                courses=[
                    dict(r)
                    for r in db.execute(
                        "SELECT name,mode,exam,template,weights,daily_hours FROM courses ORDER BY name"
                    )
                ]
            )
        if action == "demo":
            from .demo_data import demo

            db.execute("BEGIN IMMEDIATE")
            return demo(db)
        if action in ("ingest", "setup"):
            db.execute("BEGIN IMMEDIATE")
            setup(db, course, args)
            if action == "setup":
                return dict(ok=True)
            if not args.get("path"):
                raise ValueError("Choose a source folder")
            root = Path(args["path"]).expanduser()
            if (
                not root.is_dir()
                or Path(data).resolve().is_relative_to(root.resolve())
                or root.resolve().is_relative_to(Path(data).resolve())
            ):
                raise ValueError("Use separate source and data folders")
            return ingest(db, root, course, config(data), safe=args.get("safe", False))
        if action == "search":
            rows = search(db, course, args["query"])
            if not rows:
                raise LookupError("未覆盖 / No coverage")
            return dict(results=rows)
        if action == "page":
            return page(db, course, int(args["id"]))
        if action == "info":
            anchors = [
                dict(r)
                for r in db.execute(
                    "SELECT min(id) id,anchor,filename,num FROM pages WHERE course=? AND anchor!='' GROUP BY anchor ORDER BY id LIMIT 200",
                    (course,),
                )
            ]
            issues = dict(
                db.execute(
                    "SELECT reason,count(*) FROM issues WHERE course=? GROUP BY reason",
                    (course,),
                )
            )
            return dict(anchors=anchors, issues=issues)
        if action == "issues":
            return dict(
                issues=[
                    dict(r)
                    for r in db.execute(
                        "SELECT path,reason FROM issues WHERE course=?", (course,)
                    )
                ]
            )
        from .engine import study

        check_course(db, course)
        if action in tutor.ACTIONS:
            return tutor.dispatch(db, data, course, action, args)
        if action in mock_exam.ACTIONS:
            return mock_exam.dispatch(db, course, action, args)
        db.execute("BEGIN IMMEDIATE")
        if action == "graph":
            return graph(db, course)
        if action in srs.ACTIONS:
            return srs.dispatch(db, course, action, args)
        if action in learn.ACTIONS:
            return learn.dispatch(db, data, course, action, args)
        return study(db, course, action, **args)


def model(data, task, course="", cancel=None, on_delta=None, **kwargs):
    from . import providers

    event = cancel or threading.Event()
    if task in tutor.ACTIONS:
        return tutor.request(data, course, task, event, on_delta=on_delta, **kwargs)
    if task in {"mock_create", "mock_submit"}:

        def ask(name, material, instruction):
            result = providers.run(data, name, material, event, instruction=instruction)
            if event.is_set():
                raise ValueError("Cancelled")
            if result["provider"] != "offline":
                return result["text"]

        with closing(connect(data)) as db, db:
            check_course(db, course)
            result = mock_exam.dispatch(
                db, course, task, kwargs, None if kwargs.get("offline") else ask
            )
            if event.is_set():
                db.rollback()
                return dict(error="Cancelled")
            return result
    if task in learn.TASKS:
        return learn.request(data, course, task, event, on_delta=on_delta, **kwargs)
    if task == "doctor":
        return providers.doctor(cancel=event)
    if task in ("test", "test_light"):
        material = {}
    else:
        if task not in ("bridge", "explain", "grade", "variant", "rubric", "diagnose"):
            raise ValueError("Invalid task")
        state = handle(data, "status", course, lang=kwargs.get("lang"))
        if state["step"] < 4:
            raise ValueError("Submit intuition first")
        material = {
            k: state.get(k)
            for k in (
                "stem",
                "options",
                "label",
                "cite",
                "intuition",
                "derivation",
                "anchor",
                "answer",
                "feedback",
                "status",
            )
        }
        if task in ("grade", "rubric", "variant") and state["step"] < 5:
            raise ValueError("Grade first")
        if state["step"] >= 5:
            with closing(connect(data)) as db:
                row = db.execute(
                    "SELECT response FROM attempts WHERE qid=? ORDER BY id DESC LIMIT 1",
                    (state["id"],),
                ).fetchone()
                if row:
                    material["response"] = row[0]
    return providers.run(
        data,
        task,
        material,
        event,
        on_delta=on_delta,
        offline=bool(kwargs.get("offline")),
    )
