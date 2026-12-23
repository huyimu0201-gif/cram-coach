"""Course-scoped text index and optional, read-only page verification."""

from pathlib import Path
import hashlib
import os
import tempfile


def search(db, course, query, limit=20):
    term = query.strip()
    if not term or len(term) > 500 or "\0" in term:
        return []
    cols = "p.id,p.title,p.anchor,p.filename,p.num,p.ocr,p.body"
    boost = "(instr(lower(p.title),lower(?))>0)*4+(instr(lower(p.anchor),lower(?))>0)*2"
    if len(term) < 3:
        sql = f"""SELECT {cols} FROM pages p WHERE p.course=? AND
          (instr(lower(p.title),lower(?)) OR instr(lower(p.anchor),lower(?)) OR instr(lower(p.body),lower(?)))
          ORDER BY ({boost}) DESC,p.id LIMIT ?"""
        args = (course, term, term, term, term, term, limit)
    else:
        sql = f"""SELECT {cols} FROM idx JOIN pages p ON p.id=idx.rowid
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
        raise ValueError("Unknown page")
    return dict(r)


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
    p = page(db, course, pid)
    if db.execute(
        "SELECT 1 FROM text_only WHERE file_id=?", (p["file_id"],)
    ).fetchone():
        return None
    f = db.execute(
        "SELECT root,path FROM files WHERE course=? AND id=?", (course, p["file_id"])
    ).fetchone()
    if not f:
        return None
    root = Path(f["root"])
    src = root / f["path"]
    n = int(p["num"])
    try:
        if not regular(root, src):
            return None
        for pic in (src.with_suffix(f".p{n}.png"), src.with_suffix(f".p{n}.jpg")):
            if pic.exists() and regular(root, pic):
                raw = pic.read_bytes()
                if raw.startswith(b"\x89PNG\r\n\x1a\n"):
                    return "image/png", raw
                if raw.startswith(b"\xff\xd8\xff"):
                    return "image/jpeg", raw
        pdf = src.with_suffix(".pdf") if src.suffix.lower() != ".pdf" else src
        if not regular(root, pdf):
            return None
        key = hashlib.sha256(f"{pdf}:{pdf.stat().st_mtime_ns}:{n}".encode()).hexdigest()
        folder = Path(data).resolve() / "cache"
        folder.mkdir(exist_ok=True)
        if folder.resolve() != folder:
            return None
        cached = folder / (key + ".png")
        if cached.exists() and regular(folder, cached):
            return "image/png", cached.read_bytes()
        import pypdfium2 as pdfium

        with pdfium.PdfDocument(str(pdf)) as doc:
            if not 1 <= n <= len(doc):
                return None
            sheet = doc[n - 1]
            scale = min(1.8, 2200 / max(sheet.get_size()))
            image = sheet.render(scale=scale).to_pil()
            with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
                image.save(tmp, format="PNG")
            os.replace(tmp.name, cached)
            return "image/png", cached.read_bytes()
    except Exception:
        return None
