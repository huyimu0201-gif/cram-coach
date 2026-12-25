"""Course-scoped raster images. Expose only opaque IDs, never paths or filenames."""

from hashlib import sha256
from io import BytesIO

SCHEMA = """
CREATE TABLE media(
    id INTEGER PRIMARY KEY, course TEXT NOT NULL, digest TEXT NOT NULL,
    mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
    content BLOB NOT NULL, UNIQUE(course,digest));
CREATE TABLE page_media(
    page_id INTEGER NOT NULL, media_id INTEGER NOT NULL, PRIMARY KEY(page_id,media_id));
CREATE TABLE card_media(
    card_id INTEGER NOT NULL, media_id INTEGER NOT NULL, PRIMARY KEY(card_id,media_id));
"""

MAX_BYTES = 6 * 1024**2
MAX_PIXELS = 24_000_000
MIMES = {"PNG": "image/png", "JPEG": "image/jpeg"}
FIELDS = "m.id,m.mime,m.width,m.height"


class PillowUnavailable(ImportError):
    """The server cannot load its image decoder."""


def _normalize(raw, mime):
    try:
        from PIL import Image, ImageOps
    except ImportError as exc:
        raise PillowUnavailable(
            "无法处理图片。请在服务端 Python 环境中安装或修复 Pillow (PIL) 后重启服务。"
        ) from exc

    if not isinstance(raw, bytes) or not 0 < len(raw) <= (
        MAX_BYTES if mime else 4 * MAX_BYTES
    ):
        raise ValueError("Invalid image size")
    formats = ("PNG", "JPEG", "GIF", "BMP", "WEBP", "TIFF")
    if mime:
        formats = tuple(
            fmt for fmt, content_type in MIMES.items() if content_type == mime
        )
        # Pillow can decode the last row of pixels even if a PNG stream is
        # truncated. Require a full container and verify chunk CRCs on uploads.
        end = {"image/png": b"\0\0\0\0IEND\xaeB\x60\x82", "image/jpeg": b"\xff\xd9"}
        if mime not in end or not raw.endswith(end[mime]):
            raise ValueError("Incomplete image")
    try:
        # Decode fully, check dimensions before loading pixels, preserve orientation
        # and drop EXIF, comments, text chunks and trailing bytes before storage.
        if mime == "image/png":
            with Image.open(BytesIO(raw), formats=formats) as check:
                check.verify()
        with Image.open(BytesIO(raw), formats=formats) as im:
            if max(im.size) > 8192 or im.width * im.height > MAX_PIXELS:
                raise ValueError("Invalid dimensions")
            if mime and getattr(im, "is_animated", False):
                raise ValueError("Animated image")
            fmt = "JPEG" if im.format == "JPEG" else "PNG"
            im.load()
            image = ImageOps.exif_transpose(im).convert(
                "RGB" if fmt == "JPEG" else "RGBA"
            )
            image.info.clear()
    except (
        Image.DecompressionBombError,
        OSError,
        SyntaxError,
        EOFError,
        OverflowError,
        IndexError,
        TypeError,
    ) as exc:
        raise ValueError("Unreadable image") from exc
    while True:
        buffer = BytesIO()
        image.save(buffer, format=fmt, quality=94)
        if buffer.tell() <= MAX_BYTES:
            return buffer.getvalue(), MIMES[fmt], image.width, image.height
        image.thumbnail((image.width * 3 // 4, image.height * 3 // 4))


def _store(db, course, raw, mime=None):
    data, mime, width, height = _normalize(raw, mime)
    digest = sha256(data).hexdigest()
    db.execute(
        """INSERT OR IGNORE INTO media(course,digest,mime,width,height,content)
           VALUES(?,?,?,?,?,?)""",
        (course, digest, mime, width, height, data),
    )
    return dict(
        db.execute(
            f"SELECT {FIELDS} FROM media m WHERE course=? AND digest=?",
            (course, digest),
        ).fetchone()
    )


def upload(db, course, mime, raw):
    if mime not in MIMES.values():
        raise ValueError("Unsupported image type")
    if not db.execute("SELECT 1 FROM courses WHERE name=?", (course,)).fetchone():
        raise LookupError("Unknown course")
    image = _store(db, course, raw, mime)
    db.execute("INSERT OR IGNORE INTO media_uploads VALUES(?)", (image["id"],))
    return image


def is_upload(db, course, mid):
    return (
        type(mid) is int
        and 0 < mid < 2**63
        and bool(
            db.execute(
                """SELECT 1 FROM media m JOIN media_uploads u ON u.media_id=m.id
        WHERE m.course=? AND m.id=?""",
                (course, mid),
            ).fetchone()
        )
    )


def attach(db, course, pid, raw):
    """An unreadable embedded graphic must not cost a whole page of text."""
    if not db.execute(
        "SELECT 1 FROM pages WHERE course=? AND id=?", (course, pid)
    ).fetchone():
        raise LookupError("Unknown page")
    try:
        image = _store(db, course, raw)
    except (ValueError, ImportError):
        return None
    db.execute("INSERT OR IGNORE INTO page_media VALUES(?,?)", (pid, image["id"]))
    return image


def read(db, course, media_id):
    from . import papers

    if type(media_id) is not int or not 0 < media_id < 2**63:
        raise ValueError("Invalid media id")
    if not papers.can_read(db, course, media_id):
        raise LookupError("Hidden media")
    image = db.execute(
        "SELECT mime,content FROM media WHERE course=? AND id=?", (course, media_id)
    ).fetchone()
    if not image:
        raise LookupError("Unknown image")
    return tuple(image)


def for_page(db, course, pid):
    from . import papers

    return [
        dict(row)
        for row in db.execute(
            f"""SELECT {FIELDS} FROM page_media x JOIN media m ON m.id=x.media_id
            JOIN pages p ON p.id=x.page_id AND p.course=m.course
            WHERE m.course=? AND x.page_id=? ORDER BY x.rowid""",
            (course, pid),
        )
        if papers.can_read(db, course, row["id"])
    ]


def for_card(db, course, card_id):
    from . import papers

    # An original question is tied to a page. A concept card is tied to the
    # cited page(s), not all media across every source in the chapter.
    return [
        dict(row)
        for row in db.execute(
            f"""WITH card AS (SELECT * FROM srs_cards WHERE course=? AND id=?),
            sources AS (
                SELECT q.page_id FROM card c JOIN questions q
                ON q.course=c.course AND q.id=c.question_id
                WHERE NOT EXISTS(SELECT 1 FROM paper_sealed ps WHERE ps.page_id=q.page_id)
                UNION
                SELECT p.id FROM card c JOIN concept_pages cp ON cp.concept_id=c.concept_id
                JOIN active_pages p ON p.id=cp.page_id AND p.course=c.course
                WHERE c.question_id IS NULL AND c.card_type!='vision' AND
                c.source_ref='('||p.filename||' p.'||p.num||')'
            )
            SELECT {FIELDS} FROM media m WHERE m.course=? AND m.id IN (
                SELECT media_id FROM card_media x JOIN card c ON c.id=x.card_id
                UNION
                SELECT media_id FROM page_media x JOIN sources s ON s.page_id=x.page_id
                UNION
                SELECT i.media_id FROM question_images i JOIN card c ON c.question_id=i.question_id
            ) ORDER BY m.id""",
            (course, card_id, course),
        )
        if papers.can_read(db, course, row["id"])
    ]
