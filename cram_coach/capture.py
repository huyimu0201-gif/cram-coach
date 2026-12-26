"""Save a clipboard item as a searchable, course-owned source without disk I/O."""

from hashlib import sha256
import json

from . import media, outline


def _text(value, limit):
    if not isinstance(value, str) or "\0" in value or len(value) > limit:
        raise ValueError("Invalid capture text")
    return value.strip()


def save_capture(db, course, args):
    """Called inside a guarded writer transaction. Never use clipboard text as a path."""
    body = _text(args.get("text", ""), 32_000)
    answer = _text(args.get("answer", ""), 12_000)
    mid = args.get("media_id")
    image = None
    if mid is not None:
        if not media.is_upload(db, course, mid):
            raise ValueError("Expected an uploaded course image")
        image = db.execute(
            "SELECT digest FROM media WHERE id=? AND course=?", (mid, course)
        ).fetchone()[0]
    if not body and not image:
        raise ValueError("Empty clipboard item")
    if answer and not body:
        raise ValueError("Provide a question for this answer")
    # The normalized image digest remains stable after a backup remaps IDs.
    key = json.dumps([body, answer, image], ensure_ascii=False).encode()
    digest = "capture:" + sha256(key).hexdigest()
    row = db.execute(
        """SELECT p.id page_id, q.id question_id FROM files f
           JOIN active_pages p ON p.file_id=f.id AND p.course=f.course
           LEFT JOIN active_questions q ON q.page_id=p.id AND q.course=p.course AND q.parent IS NULL
           WHERE f.course=? AND f.hash=?""",
        (course, digest),
    ).fetchone()
    if row:
        return dict(row, course=course, existing=True)
    # A virtual text-only file participates in search, backups and the outline
    # but has no source binding or path that a future sync could dereference.
    filename = "Clip-" + digest[8:18] + ".md"
    fid = db.execute(
        "INSERT INTO files(course,root,path,hash) VALUES(?,'',?,?)",
        (course, filename, digest),
    ).lastrowid
    db.execute("INSERT INTO text_only VALUES(?)", (fid,))
    db.execute(
        """INSERT INTO file_tiers(file_id,course,tier,source,confidence,reason)
           VALUES(?,?,'T1','rule',1,'快速收录')""",
        (fid, course),
    )
    title = body.splitlines()[0][:96] if body else "截图 " + filename[5:15]
    pid = db.execute(
        """INSERT INTO pages(course,file_id,filename,num,title,body,ocr,anchor)
           VALUES(?,?,?,1,?,?,0,?)""",
        (course, fid, filename, title, body or title, title),
    ).lastrowid
    db.execute(
        "INSERT INTO idx(rowid,title,anchor,body) VALUES(?,?,?,?)",
        (pid, title, title, body or title),
    )
    if image:
        db.execute("INSERT INTO page_media VALUES(?,?)", (pid, mid))
    qid = None
    if answer:
        # A private practice item is not evidence of past exam frequency.
        qid = db.execute(
            """INSERT INTO questions(course,page_id,stem,answer,label)
               VALUES(?,?,?,?,'自测')""",
            (course, pid, body, answer),
        ).lastrowid
        if image:
            db.execute("INSERT INTO question_images VALUES(?,?,'question')", (qid, mid))
    outline.index(db, course)
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_demos'").fetchone():
        db.execute("DELETE FROM local_demos WHERE course=?", (course,))
    return dict(course=course, existing=False, page_id=pid, question_id=qid)
