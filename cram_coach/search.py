"""Course-scoped text index and optional, read-only page verification."""

from pathlib import Path
import hashlib
import os
import tempfile

from . import media
from .documents import PDF_LOCK


def search(db, course, query, limit=20):
    term = query.strip()
    if not term or len(term) > 500 or "\0" in term:
        return []
    cols = "p.id,p.title,p.anchor,p.filename,p.num,p.ocr,p.body"
    boost = "(instr(lower(p.title),lower(?))>0)*4+(instr(lower(p.anchor),lower(?))>0)*2"
    if len(term) < 3:
        sql = f"""SELECT {cols} FROM active_pages p WHERE p.course=? AND
          (instr(lower(p.title),lower(?)) OR instr(lower(p.anchor),lower(?)) OR instr(lower(p.body),lower(?)))
          ORDER BY ({boost}) DESC,p.id LIMIT ?"""
        args = (course, term, term, term, term, term, limit)
    else:
        sql = f"""SELECT {cols} FROM idx JOIN active_pages p ON p.id=idx.rowid
            WHERE idx MATCH ? AND p.course=? ORDER BY ({boost}) DESC,bm25(idx,5,3,1),p.id LIMIT ?"""
        args = ('"' + term.replace('"', '""') + '"', course, term, term, limit)
    results = []
    for row in db.execute(sql, args):
        doc = dict(row)
        body = doc.pop("body")
        pos = max(0, body.lower().find(term.lower()) - 70)
        doc.update(
            excerpt=body[pos : pos + 200], cite=f"({row['filename']} p.{row['num']})"
        )
        results.append(doc)
    return results


def page(db, course, pid):
    r = db.execute(
        "SELECT * FROM pages WHERE course=? AND id=?", (course, pid)
    ).fetchone()
    if not r:
        raise LookupError("Unknown page")
    if db.execute(
        "SELECT 1 FROM paper_sealed WHERE page_id=? AND hidden", (pid,)
    ).fetchone():
        # A v4 upgrade preserves every old record in place. Never return a
        # legacy mixed page or an answer-only folio through direct id access.
        label = Path(r["filename"]).stem
        return dict(r, title=label, anchor=label, body="", media=[], current=False)
    current = db.execute("SELECT 1 FROM active_pages WHERE id=?", (pid,)).fetchone()
    return dict(r, current=bool(current), media=media.for_page(db, course, pid))


def regular(root, path):
    if not path.is_relative_to(root) or ".." in path.parts:
        return False
    for node in (path, *path.parents):
        if node.is_symlink() or getattr(node.lstat(), "st_file_attributes", 0) & 1024:
            return False
        if node == root:
            break
    return (
        path.is_file()
        and path.resolve().is_relative_to(root)
        and path.stat().st_size <= 50 * 1024**2
    )


def preview(db, data, course, pid):
    from . import papers

    p = page(db, course, pid)
    if not p["current"] or papers.sealed(db, pid):
        return None
    if db.execute(
        "SELECT 1 FROM questions WHERE page_id=? AND label='' AND (answer!='' OR analysis!='')",
        (pid,),
    ).fetchone():
        return None
    if db.execute(
        "SELECT 1 FROM text_only WHERE file_id=?", (p["file_id"],)
    ).fetchone():
        return None
    f = db.execute(
        """SELECT r.root,b.path,f.hash FROM files f JOIN bindings b ON b.file_id=f.id
        JOIN source_roots r ON r.id=b.root_id AND r.course=f.course
        WHERE f.course=? AND f.id=? AND NOT r.safe LIMIT 1""",
        (course, p["file_id"]),
    ).fetchone()
    if not f:
        f = db.execute(
            """SELECT root,path,hash FROM files WHERE course=? AND id=?
            AND NOT EXISTS(SELECT 1 FROM bindings WHERE file_id=files.id)""",
            (course, p["file_id"]),
        ).fetchone()
    if not f:
        return None
    root = Path(f["root"])
    src = root / f["path"]
    n = int(p["num"])
    try:
        # A text transcript may have a PDF or image sidecar with the same
        # basename as a sealed paper. Keep that raw preview private too.
        sibling = Path(f["path"]).with_suffix(".pdf").as_posix()
        if db.execute(
            """SELECT 1 FROM bindings b JOIN source_roots r ON r.id=b.root_id
            JOIN paper_sources s ON s.file_id=b.file_id
            WHERE r.course=? AND r.root=? AND lower(b.path)=lower(?)""",
            (course, f["root"], sibling),
        ).fetchone():
            return None
        if not regular(root, src):
            return None
        if (
            len(f["hash"]) == 64
            and hashlib.sha256(src.read_bytes()).hexdigest() != f["hash"]
        ):
            return None
        for pic in (src.with_suffix(f".p{n}.png"), src.with_suffix(f".p{n}.jpg")):
            if pic.exists() and regular(root, pic):
                raw = pic.read_bytes()
                mime = "image/png" if pic.suffix == ".png" else "image/jpeg"
                return mime, media._normalize(raw, mime)[0]
        pdf = src.with_suffix(".pdf") if src.suffix.lower() != ".pdf" else src
        if not regular(root, pdf):
            return None
        key = hashlib.sha256(
            f"{pdf}:{pdf.stat().st_mtime_ns}:{f['hash']}:{n}".encode()
        ).hexdigest()
        folder = Path(data).resolve() / "cache"
        folder.mkdir(exist_ok=True)
        if folder.resolve() != folder:
            return None
        cached = folder / (key + ".png")
        if cached.exists() and regular(folder, cached):
            return "image/png", media._normalize(cached.read_bytes(), "image/png")[0]
        import pypdfium2 as pdfium

        with PDF_LOCK, pdfium.PdfDocument(str(pdf)) as doc:
            if not 1 <= n <= len(doc):
                return None
            sheet = doc[n - 1]
            scale = min(1.8, 2200 / max(sheet.get_size()))
            bitmap = sheet.render(scale=scale)
            image = bitmap.to_pil()
            with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
                image.save(tmp, format="PNG")
            os.replace(tmp.name, cached)
            return "image/png", cached.read_bytes()
    except Exception:
        return None
