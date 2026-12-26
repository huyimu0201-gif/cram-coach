"""Reversible local library operations, serialized with other course writes."""

from datetime import UTC, datetime
import secrets

from . import snapshots, sprint
from .time_machine import RETENTION

ACTIONS = {"course_rename", "course_delete", "course_undo", "course_trash"}


def validate_name(name):
    if (
        not isinstance(name, str)
        or not name.strip()
        or len(name) > 120
        or not name.isprintable()
    ):
        raise ValueError("Invalid course")


def _rename(db, course, new_name):
    validate_name(new_name)
    if new_name.strip() != new_name:
        raise ValueError("Unexpected whitespace")
    if new_name != course:
        if db.execute("SELECT 1 FROM courses WHERE name=?", (new_name,)).fetchone():
            raise ValueError("Course already exists")
        # An administrative change must not create a new memory revision. Leave
        # immutable event payloads unchanged so retries still deduplicate.
        with snapshots._copying(db):
            db.execute("UPDATE courses SET name=? WHERE name=?", (new_name, course))
            for table in snapshots.DIRECT:
                db.execute(
                    f"UPDATE {table} SET course=? WHERE course=?", (new_name, course)
                )
            if db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_demos'"
            ).fetchone():
                db.execute(
                    "UPDATE local_demos SET course=? WHERE course=?", (new_name, course)
                )
    return dict(ok=True, previous_name=course, course=new_name)


def dispatch(db, data, action, course, args):
    now = datetime.now(UTC)
    if action == "course_trash":
        return dict(
            courses=[
                dict(row)
                for row in db.execute(
                    """SELECT undo_id,course,deleted_at,expires_at FROM course_trash
                   WHERE expires_at>? ORDER BY deleted_at DESC""",
                    (now.isoformat(),),
                )
            ]
        )
    validate_name(course)
    db.execute("BEGIN IMMEDIATE")
    sprint.guard(db, course, action, args)
    if action == "course_undo":
        row = db.execute(
            """SELECT payload FROM course_trash WHERE undo_id=? AND course=? AND expires_at>?""",
            (args["undo_id"], course, now.isoformat()),
        ).fetchone()
        if not row:
            raise LookupError("Unknown or expired deletion")
        # Never overwrite a replacement course. The normal restore remaps any
        # IDs that were reused by other courses since deletion.
        result = snapshots._restore(
            data, row["payload"], course, False, False, connection=db
        )
        db.execute("DELETE FROM course_trash WHERE undo_id=?", (args["undo_id"],))
        return result
    if not db.execute("SELECT 1 FROM courses WHERE name=?", (course,)).fetchone():
        raise LookupError("Unknown course")
    if action == "course_rename":
        return _rename(db, course, args["new_name"])
    if action != "course_delete" or args.get("confirm") != course:
        raise ValueError("Confirm deletion with the exact course name")
    # Store just this course, including bindings, inside the same transaction.
    # The trash is never in a portable export and never touches source files.
    payload = snapshots._backup(data, course, False, connection=db)
    if len(payload) > snapshots.MAX_BYTES:
        raise ValueError("Course exceeds undo limit")
    key, expiry = secrets.token_hex(16), (now + RETENTION).isoformat()
    db.execute(
        "INSERT INTO course_trash VALUES(?,?,?,?,?)",
        (key, course, now.isoformat(), expiry, payload),
    )
    snapshots.clear_scope(db, course)
    return dict(ok=True, course=course, undo_id=key, expires_at=expiry)
