"""Portable SQLite snapshots. Only copy known rows, never install archive SQL or paths."""

from contextlib import closing, contextmanager, nullcontext
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sqlite3
import stat
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED, ZIP_STORED

from . import db as storage, material_tier, media, sprint

MAX_BYTES = 1024**3
# A fresh destination prevents deleted rows, other courses' FTS segments and
# unallocated SQLite pages from leaking into a course-only export.
DIRECT = (
    "files pages questions attempts taught issues concepts source_roots "
    "tutor_sessions srs_cards mock_exams little_threads memories memory_history "
    "vision_solutions media ai_batches study_resume lens_topics lens_probes "
    "file_tiers t0_mastery t0_events mobile_events srs_parameters"
).split()
SCOPE = {"courses": "name=?", **{t: "course=?" for t in DIRECT}}
# Global templates travel only with full snapshots. A course restore must
# neither replace local templates nor accept a payload containing them.
SCOPE["custom_lenses"] = "? IS NULL"
for parent, children in {
    "files": "text_only:file_id retired_files:id bindings:file_id paper_sources:file_id paper_batches:file_id",
    "pages": "page_maps:page_id page_media:page_id transcriptions:page_id paper_sealed:page_id paper_originals:page_id",
    "concepts": "concept_pages:concept_id concept_notes:concept_id concept_messages:concept_id",
    "tutor_sessions": "tutor_turns:session_id",
    "srs_cards": "review_logs:card_id card_media:card_id",
    "mock_exams": "mock_items:exam_id",
    "little_threads": "little_turns:thread_id",
    "questions": "paper_items:question_id question_images:question_id paper_reveals:question_id",
    "attempts": "practice_details:attempt_id",
    "media": "media_uploads:media_id",
}.items():
    for binding in children.split():
        table, column = binding.split(":")
        SCOPE[table] = f"{column} IN (SELECT id FROM {parent} WHERE course=?)"


def _filter(table, course):
    if course is None:
        return "", ()
    return " WHERE " + SCOPE[table], (course,)


def _member(mid, mime):
    if mime not in media.MIMES.values():
        raise ValueError("Invalid media")
    return f"assets/{mid}." + ("png" if mime == "image/png" else "jpg")


def _check_scope(db, course):
    if course is not None:
        sprint.guard(db, course, "snapshot", {})
    else:
        locked = db.execute(
            "SELECT course FROM mock_exams WHERE mode='closed' AND status='active'"
        ).fetchone()
        if locked:
            sprint.guard(db, locked[0], "snapshot", {})


@contextmanager
def _copying(db):
    # Avoid recording a new 'last activity' for historical reviews and turns.
    triggers = db.execute("""SELECT name,sql FROM sqlite_master WHERE type='trigger'
        AND name IN ('resume_review','resume_practice','resume_tutor','memory_audit')""").fetchall()
    for name, _ in triggers:
        db.execute(f"DROP TRIGGER {name}")
    yield
    for _, sql in triggers:
        db.execute(sql)


def _columns(db, table):
    return [row[1] for row in db.execute(f"PRAGMA table_info({table})")]


def backup(data, course=None):
    return _backup(data, course, False)


def export_course(data, course):
    """Explicit .cram.zip export includes private templates but no source bindings."""
    if not isinstance(course, str) or not course.strip():
        raise ValueError("Expected course")
    return _backup(data, course, True)


def _backup(data, course, portable, *, connection=None):
    output = BytesIO()
    with (
        TemporaryDirectory() as temp,
        (closing(storage.connect(data)) if connection is None else nullcontext(connection)) as src,
        closing(storage.connect(temp)) as dest,
        ZipFile(output, "w", ZIP_DEFLATED, compresslevel=3) as archive,
    ):
        if not src.in_transaction:
            src.execute("BEGIN")
        _check_scope(src, course)
        if (
            course is not None
            and not src.execute(
                "SELECT 1 FROM courses WHERE name=?", (course,)
            ).fetchone()
        ):
            raise LookupError("Unknown course")
        dest.execute("PRAGMA journal_mode=DELETE")
        dest.execute("BEGIN IMMEDIATE")
        with _copying(dest):
            for table in SCOPE:
                if portable and table in ("source_roots", "bindings"):
                    continue
                where, args = _filter(table, course)
                fields = _columns(dest, table)
                if portable and table == "custom_lenses":
                    where, args = "", ()
                if portable and table == "files":
                    fields[fields.index("root")] = "''"
                if table == "media":
                    for row in src.execute("SELECT * FROM media" + where, args):
                        name = _member(row["id"], row["mime"])
                        archive.writestr(name, row["content"], compress_type=ZIP_STORED)
                    fields[fields.index("content")] = "X''"
                rows = src.execute(
                    f"SELECT {','.join(fields)} FROM {table}" + where, args
                )
                dest.executemany(
                    f"INSERT INTO {table} VALUES({','.join('?' for _ in fields)})", rows
                )
            where = (
                ""
                if course is None
                else " WHERE rowid IN (SELECT id FROM pages WHERE course=?)"
            )
            rows = src.execute(
                "SELECT rowid,title,anchor,body FROM idx" + where,
                () if course is None else (course,),
            )
            dest.executemany(
                "INSERT INTO idx(rowid,title,anchor,body) VALUES(?,?,?,?)", rows
            )
        dest.commit()
        raw = (Path(temp) / "study.sqlite").read_bytes()
        manifest = dict(
            format="cram-course" if portable else "naiwa-coach",
            version=storage.VERSION,
            course=course,
            database_sha256=sha256(raw).hexdigest(),
        )
        archive.writestr("study.sqlite", raw)
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
        if sum(z.file_size for z in archive.infolist()) > MAX_BYTES:
            raise ValueError("Snapshot exceeds restore limit")
    return output.getvalue()


# Integer IDs are global in v4. If a different library already uses a range,
# translate a whole entity's IDs together to preserve ordering and all links.
ENTITIES = (
    "files pages questions attempts concepts concept_messages source_roots media "
    "tutor_sessions tutor_turns srs_cards review_logs mock_exams mock_items "
    "little_threads little_turns memories vision_solutions lens_probes t0_events"
).split()
LINKS = dict(
    file_id="files",
    answer_file_id="files",
    root_id="source_roots",
    page_id="pages",
    concept_id="concepts",
    practice_concept="concepts",
    question_id="questions",
    parent="questions",
    current="questions",
    qid="questions",
    media_id="media",
    card_id="srs_cards",
    attempt_id="attempts",
    session_id="tutor_sessions",
    review_log_id="review_logs",
    dispute_priority_log_id="review_logs",
    exam_id="mock_exams",
    item_id="mock_items",
    thread_id="little_threads",
    probe_id="lens_probes",
    question_page="pages",
    rule_page="pages",
    turn_id="tutor_turns",
    pages="pages",
    prereqs="concepts",
    repaired="concepts",
    practice_queue="questions",
    ids="memories",
)
JSON_FIELDS = {
    "prereqs",
    "practice_queue",
    "lesson_json",
    "meta_json",
    "fsrs_state_json",
    "report_json",
    "snapshot_json",
    "result_json",
    "sources_json",
    "lens_json",
    "summary",
    "nodes",
}


def _offsets(src, dest, expected):
    offsets = {}
    for table in ENTITIES:
        if table not in expected:
            continue
        low = src.execute(f"SELECT min(id) FROM {table}").fetchone()[0]
        high = dest.execute(f"SELECT max(id) FROM {table}").fetchone()[0]
        if low is not None and high is not None and low <= high:
            ids = {
                r[0]
                for r in src.execute(f"SELECT id FROM {table} WHERE id<=?", (high,))
            }
            if any(
                r[0] in ids
                for r in dest.execute(f"SELECT id FROM {table} WHERE id>=?", (low,))
            ):
                offsets[table] = high
    return offsets


def _translate(row, table, offsets):
    if not offsets:
        return tuple(row)

    def change(value, key, context):
        if isinstance(value, list):
            return [change(item, key, context) for item in value]
        if isinstance(value, dict):
            return {k: change(v, k, key) for k, v in value.items()}
        if type(value) is not int:
            return value
        target = LINKS.get(key)
        if key == "id":
            target = {
                "memory_history": "memories",
                "retired_files": "files",
                "summary": "pages",
                "question": "questions",
                "media": "media",
            }.get(context, context)
        elif key == "source_id":
            if table == "t0_events":
                target = {"grade": "attempts", "mock": "mock_items"}.get(row["kind"])
            elif table == "paper_batches":
                target = "files"
            elif table == "little_threads":
                target = {
                    "page": "pages",
                    "tutor": "tutor_turns",
                    "mock": "mock_items",
                }.get(row["source"])
            elif table in ("memories", "memory_history"):
                target = (
                    "memories"
                    if row["layer"] == "L2"
                    else {
                        "mock": "mock_items",
                        "review": "review_logs",
                        "attempt": "attempts",
                    }.get(row["kind"])
                )
        elif key == "target_id":
            target = {
                "practice": "questions",
                "tutor": "tutor_sessions",
                "review": "srs_cards",
            }[row["kind"]]
        return value + offsets.get(target, 0)

    values = []
    for key in row.keys():
        value = row[key]
        if value and (
            key in JSON_FIELDS or (table == "paper_batches" and key == "state")
        ):
            value = json.dumps(
                change(json.loads(value), key, table), ensure_ascii=False
            )
        else:
            value = change(value, key, table)
        values.append(value)
    return values


def clear_scope(dest, course):
    """Delete children before parents inside the caller's write transaction."""
    _, args = _filter("courses", course)
    dest.execute(
        "DELETE FROM idx"
        + (
            ""
            if course is None
            else " WHERE rowid IN (SELECT id FROM pages WHERE course=?)"
        ),
        args,
    )
    for table in reversed(SCOPE):
        where, params = _filter(table, course)
        dest.execute(f"DELETE FROM {table}" + where, params)


def _merge_templates(src, dest):
    from . import lenses

    imported = 0
    for row in src.execute("SELECT * FROM custom_lenses"):
        key = lenses._text(row["id"], 80)
        if key in lenses.BUILTINS or key != row["id"]:
            raise ValueError("Invalid template id")
        if dest.execute("SELECT 1 FROM custom_lenses WHERE id=?", (key,)).fetchone():
            continue
        template = lenses._custom(row)
        lenses._save(dest, {k: template[k] for k in lenses.PORTABLE}, {"id": key})
        imported += 1
    return imported


def _replace(src, dest, archive, course, replace, portable, *, undo_dir=None):
    if not dest.in_transaction:
        dest.execute("BEGIN IMMEDIATE")
    _check_scope(dest, course)
    where, args = _filter("courses", course)
    if not replace and (
        dest.execute("SELECT 1 FROM courses" + where, args).fetchone()
        or (course is None and dest.execute("SELECT 1 FROM custom_lenses").fetchone())
    ):
        raise ValueError("Existing data requires explicit replace")
    tables = {
        r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    # Read old v5 snapshots through explicit columns without ever running
    # migration DDL or triggers against the archive's SQLite schema.
    additions = {"custom_lenses", "lens_topics", "lens_probes"}
    legacy = tables.isdisjoint(additions)
    expected = set(SCOPE) - additions if legacy else set(SCOPE)
    pre_lifecycle = "mobile_events" not in tables
    if pre_lifecycle:
        expected.remove("mobile_events")
    if "srs_parameters" not in tables:
        expected.remove("srs_parameters")
    mastery_tables = {"file_tiers", "t0_mastery", "t0_events"}
    if not portable and tables.isdisjoint(mastery_tables):
        expected -= mastery_tables
    if (
        not expected <= tables
        or src.execute("PRAGMA user_version").fetchone()[0] != storage.VERSION
    ):
        raise ValueError("Unknown snapshot schema")
    if src.execute("PRAGMA quick_check").fetchone()[0] != "ok":
        raise ValueError("Corrupt snapshot")
    if course is not None and [
        r[0] for r in src.execute("SELECT name FROM courses")
    ] != [course]:
        raise ValueError("Wrong course")
    members = {"manifest.json", "study.sqlite"}
    imported = 0
    # The upload may have taken minutes. Include edits committed during it,
    # and abort the replacement if the local undo image cannot be published.
    undo = None
    if undo_dir is not None:
        from .time_machine import undo_checkpoint

        undo = undo_checkpoint(dest, undo_dir)
    with _copying(dest):
        clear_scope(dest, course)
        offsets = _offsets(src, dest, expected) if course is not None else {}
        for table in SCOPE:
            if table not in expected:
                continue
            fields = _columns(dest, table)
            if pre_lifecycle:
                additions = {
                    "courses": ("status", "term"),
                    "concepts": ("evergreen",),
                    "srs_cards": ("evergreen",),
                    "concept_notes": ("digest", "lens_summaries"),
                }
                fields = [key for key in fields if key not in additions.get(table, ())]
            if legacy and table == "little_turns":
                fields.remove("lens_json")
            if "srs_parameters" not in tables:
                # Pre-Wave 1 v5 archives predate these nullable columns.
                added = {
                    "questions": ("variant_change",),
                    "t0_events": ("timezone",),
                    "review_logs": ("confidence", "calibration_gap"),
                }
                fields = [key for key in fields if key not in added.get(table, ())]
            provided = set(_columns(src, table))
            # Earlier snapshots have neither durable assistance bit. Keep the
            # destination defaults and never trust unknown extra columns.
            new_flag = {"questions": "pending_hint", "attempts": "assisted"}.get(table)
            if new_flag in fields and new_flag not in provided:
                fields.remove(new_flag)
            if set(fields) != provided:
                raise ValueError("Unexpected columns")
            if portable and table == "custom_lenses":
                imported = _merge_templates(src, dest)
                continue
            if (
                portable
                and table in ("bindings", "source_roots")
                and src.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone()
            ):
                raise ValueError("Unexpected source bindings")
            if (
                course is not None
                and src.execute(
                    f"SELECT 1 FROM {table} WHERE ({SCOPE[table]}) IS NOT TRUE LIMIT 1",
                    args,
                ).fetchone()
            ):
                raise ValueError("Foreign course data")
            sql = f"INSERT INTO {table}({','.join(fields)}) VALUES({','.join('?' for _ in fields)})"
            rows = src.execute(f"SELECT {','.join(fields)} FROM {table} ORDER BY rowid")
            if table != "media":
                dest.executemany(sql, (_translate(row, table, offsets) for row in rows))
            else:
                for row in rows:
                    name = _member(row["id"], row["mime"])
                    members.add(name)
                    blob = row["content"] if archive is None else archive.read(name)
                    if (
                        not 0 < len(blob) <= media.MAX_BYTES
                        or sha256(blob).hexdigest() != row["digest"]
                    ):
                        raise ValueError("Invalid asset")
                    values = list(_translate(row, table, offsets))
                    values[fields.index("content")] = blob
                    dest.execute(sql, values)
        if archive is not None and members != set(archive.namelist()):
            raise ValueError("Unexpected assets")
        if portable:
            # Disable legacy unbound-file preview fallback on the receiving machine.
            dest.execute("UPDATE files SET root='' WHERE course=?", (course,))
            dest.execute(
                """INSERT OR IGNORE INTO text_only
                SELECT id FROM files WHERE course=?""",
                (course,),
            )
        if "file_tiers" not in expected:
            material_tier.backfill(dest)
        if "srs_parameters" not in tables:
            from . import srs

            srs.refresh_legacy(dest, course)
        # FTS is derived from public page text, never from imported executable schema.
        dest.execute(
            """INSERT INTO idx(rowid,title,anchor,body)
            SELECT id,title,anchor,body FROM pages
            WHERE NOT EXISTS(SELECT 1 FROM paper_sealed s WHERE s.page_id=pages.id AND s.hidden)"""
            + ("" if course is None else " AND course=?"),
            args,
        )
        if dest.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Invalid snapshot references")
    result = dict(
        ok=True, course=course, media=len(members) - 2, remapped=bool(offsets)
    )
    if portable:
        result["imported_lenses"] = imported
    if undo:
        result["undo_snapshot_id"] = undo
    return result


def restore(data, payload, course=None, *, replace=False):
    return _restore(data, payload, course, replace, False)


def import_course(data, payload, course, *, replace=False):
    if not isinstance(course, str) or not course.strip():
        raise ValueError("Expected course")
    return _restore(data, payload, course, replace, True)


def _restore(data, payload, course, replace, portable, *, connection=None):
    if (
        type(replace) is not bool
        or not isinstance(payload, bytes)
        or not 0 < len(payload) <= MAX_BYTES
    ):
        raise ValueError("Invalid request")
    try:
        with ZipFile(BytesIO(payload)) as archive:
            # Never extract members. Reject ambiguous paths, links and duplicate
            # names before opening a single member or creating a destination.
            for member in archive.infolist():
                if (
                    not re.fullmatch(
                        r"manifest\.json|study\.sqlite|assets/[0-9]+\.(png|jpg)",
                        member.orig_filename,
                    )
                    or member.orig_filename != member.filename
                    or stat.S_ISLNK(member.external_attr >> 16)
                ):
                    raise ValueError("Invalid archive member")
            if (
                len(set(archive.namelist())) != len(archive.infolist())
                or sum(z.file_size for z in archive.infolist()) > MAX_BYTES
                or archive.getinfo("manifest.json").file_size > 65536
            ):
                raise ValueError("Invalid archive")
            manifest = json.loads(archive.read("manifest.json"))
            raw = archive.read("study.sqlite")
            if (
                manifest["format"] not in (("cram-course",) if portable else ("naiwa-coach", "cram-coach"))
                or manifest["version"] != storage.VERSION
                or manifest["course"] != course
                or sha256(raw).hexdigest() != manifest["database_sha256"]
            ):
                raise ValueError("Wrong scope or digest")
            with (
                closing(sqlite3.connect(":memory:")) as src,
                (closing(storage.connect(data)) if connection is None else nullcontext(connection)) as dest,
                (dest if connection is None else nullcontext()),
            ):
                src.deserialize(raw)
                src.row_factory = sqlite3.Row
                src.execute("PRAGMA trusted_schema=OFF")
                src.execute("PRAGMA query_only=ON")
                return _replace(
                    src, dest, archive, course, replace, portable,
                    undo_dir=data if replace and course is None else None,
                )
    except (
        BadZipFile,
        KeyError,
        TypeError,
        sqlite3.Error,
        RuntimeError,
        OverflowError,
    ) as exc:
        raise ValueError("Invalid snapshot") from exc
