"""PDF paper ingestion. Only verified stem material enters the public page index."""

from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
from threading import Event
from unicodedata import normalize

from . import documents, media, search


V5_SCHEMA = """
CREATE TABLE paper_sources(
    file_id INTEGER PRIMARY KEY, role TEXT NOT NULL, answer_file_id INTEGER);
CREATE TABLE paper_sealed(page_id INTEGER PRIMARY KEY, hidden INTEGER NOT NULL);
CREATE TABLE paper_originals(
    page_id INTEGER NOT NULL, media_id INTEGER NOT NULL, PRIMARY KEY(page_id,media_id));
CREATE INDEX paper_original_media ON paper_originals(media_id);
CREATE TABLE paper_items(
    question_id INTEGER PRIMARY KEY, file_id INTEGER NOT NULL,
    number TEXT NOT NULL, points REAL, UNIQUE(file_id,number));
CREATE TABLE paper_batches(
    file_id INTEGER NOT NULL, source_id INTEGER NOT NULL,
    last_page INTEGER NOT NULL, state TEXT NOT NULL,
    PRIMARY KEY(file_id,source_id,last_page));
CREATE TABLE question_images(
    question_id INTEGER NOT NULL, media_id INTEGER NOT NULL, kind TEXT NOT NULL,
    PRIMARY KEY(question_id,media_id,kind));
CREATE INDEX question_image_media ON question_images(media_id);
CREATE TABLE paper_reveals(question_id INTEGER PRIMARY KEY);
WITH names AS (
    SELECT file_id,lower(min(filename)) AS name FROM pages
    WHERE file_id IS NOT NULL AND lower(filename) LIKE '%.pdf' GROUP BY file_id
), roles AS (
    SELECT file_id, CASE
    WHEN name LIKE '%含答案%' OR name LIKE '%附答案%' OR name LIKE '%及答案%'
        OR name LIKE '%with answers%' THEN 'candidate'
    WHEN name LIKE '%答案%' OR name LIKE '%题解%' OR name LIKE '%评分标准%'
        OR name LIKE '%试卷解析%' OR name LIKE '%真题解析%'
        OR name LIKE '%answer%' OR name LIKE '%solution%' OR name LIKE '%mark scheme%'
        THEN 'answer'
    WHEN name LIKE '%试卷%' OR name LIKE '%试题%' OR name LIKE '%真题%' OR name LIKE '%考卷%'
        OR (name LIKE '%exam%' AND name NOT LIKE '%example%')
        OR name LIKE '%midterm%' OR name LIKE '%past paper%' THEN 'candidate'
    END AS role FROM names
)
INSERT INTO paper_sources(file_id,role)
    SELECT file_id,role FROM roles WHERE role IS NOT NULL;
INSERT INTO paper_sealed SELECT p.id,1 FROM pages p JOIN paper_sources s ON s.file_id=p.file_id;
INSERT INTO paper_originals SELECT x.* FROM page_media x JOIN paper_sealed s ON s.page_id=x.page_id;
DROP VIEW active_questions;
DROP VIEW active_pages;
CREATE VIEW active_pages AS SELECT p.* FROM pages p
    WHERE NOT EXISTS (SELECT 1 FROM retired_files r WHERE r.id=p.file_id)
      AND NOT EXISTS (SELECT 1 FROM paper_sealed s WHERE s.page_id=p.id AND s.hidden);
CREATE VIEW active_questions AS SELECT q.* FROM questions q
    JOIN active_pages p ON p.id=q.page_id AND p.course=q.course
    WHERE q.label!='' OR q.parent IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM paper_sealed s WHERE s.page_id=q.page_id)
    OR EXISTS (SELECT 1 FROM paper_items i WHERE i.question_id=q.id);
"""


def sealed(db, pid):
    return bool(
        db.execute("SELECT 1 FROM paper_sealed WHERE page_id=?", (pid,)).fetchone()
    )


def reveal(db, course, question_id):
    db.execute(
        """INSERT OR IGNORE INTO paper_reveals SELECT id FROM questions
        WHERE course=? AND id=?""",
        (course, question_id),
    )


def can_read(db, course, media_id):
    """Authorization also applies to direct ID reads and vision inputs."""
    if db.execute(
        """SELECT 1 FROM paper_originals WHERE media_id=? AND NOT EXISTS(
        SELECT 1 FROM question_images WHERE media_id=? AND kind='answer')""",
        (media_id, media_id),
    ).fetchone():
        return False
    return not db.execute(
        """SELECT 1 FROM question_images i JOIN questions q ON q.id=i.question_id
        WHERE i.media_id=? AND q.course=? AND i.kind='answer'
        AND NOT EXISTS (SELECT 1 FROM paper_reveals r WHERE r.question_id=q.id)
        AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.course=q.course AND a.qid=q.id)""",
        (media_id, course),
    ).fetchone()


def question_media(db, course, question_id, reveal=False):
    return [
        dict(row)
        for row in db.execute(
            f"""SELECT {media.FIELDS},i.media_id,i.kind FROM question_images i
            JOIN media m ON m.id=i.media_id JOIN questions q ON q.id=i.question_id
            WHERE m.course=? AND q.course=m.course AND q.id=? AND
            (i.kind='question' OR ?) ORDER BY i.kind DESC,i.rowid""",
            (course, question_id, bool(reveal)),
        )
        if can_read(db, course, row["id"])
    ]


BATCH = 4
PAPER = re.compile(
    r"真题|试卷|试题|考卷|期末|期中|模拟卷|考试|(?:^|[^a-z])(?:exam(?:ination)?s?|finals?|midterm|papers?)(?![a-z])",
    re.I,
)
ANSWERS = re.compile(
    r"参考答案|标准答案|答案|题解|解析(?!几何)|解答|评分标准|(?:^|[^a-z])(?:answers?|solutions?|mark\s*scheme|keys?)(?![a-z])",
    re.I,
)
QUESTION = re.compile(
    r"^\s*(?:(?:第\s*([0-9]{1,4})\s*题|(?:question|q)\s*(\d{1,4})\b)"
    r"\s*[:.、)]?|(\d{1,4})(?:\s*题|\.(?!\d)|\s*[:、)]|\s*(?=[(【\[]\s*\d+\s*(?:分|points?|marks?|pts?))))\s*(.*)",
    re.I,
)
POINTS = re.compile(
    r"[\[【(]?\s*(?:本题\s*|满分\s*)?(\d{1,3}(?:\.\d+)?)\s*(?:分(?!钟|米|贝|子|母|之一)|pts?\b|points?\b|marks?\b)\s*[\]】)]?",
    re.I,
)
OPTION = re.compile(r"^[A-H]\s*[.、):]\s*\S")
ANSWER_HEADER = re.compile(
    r"^(?:参考|标准|试题|试卷)?(?:答案(?:与|及|和)?(?:解析|详解)?|解析|题解|解答|评分标准)"
    r"\s*[:：]?$|^(?:answer\s*key|answers|solutions|mark\s*scheme)\s*:?$",
    re.I,
)
KEY_PREFIX = re.compile(
    r"^(?:参考|标准|试题|试卷)?(?:答案(?:与|及|和)?(?:解析|详解)?|解析|题解|解答|评分标准|"
    r"answers?(?:\s*key)?|solutions?)\s*:?\s*(?=\d{1,4}(?:\.(?!\d)|[、:)]))",
    re.I,
)
KEY_NUMBER = re.compile(r"(?<!\S)(?=\d{1,4}(?:\.(?!\d)|[、:)]))")
LABEL = re.compile(
    r"[\[【(]?(?P<answer>(?:参考|标准|正确)?答案(?!解析)|(?:correct\s+)?answers?\b|答(?=\s*:))"
    r"[\]】)]?\s*[:：]?\s*|[\[【(]?(?P<analysis>(?:答案)?解析(?!几何)|详解|解答|解(?=\s*:)|"
    r"explanation\b|solution\b|analysis\b)[\]】)]?\s*[:：]?\s*",
    re.I,
)


def _clean(line):
    return normalize("NFKC", line).strip().strip("#* ").strip("【】")


def detect(filename, pages, marked=False):
    """Flag a suspected paper before raw pages, FTS or images become public."""
    title = Path(filename).stem
    if ANSWERS.search(title) and not re.search(
        r"含|附|with|(?:试题|真题|试卷|考卷)[和及与]|(?:paper|exam)[ _-]+and",
        title,
        re.I,
    ):
        return "answer"
    count, question_style = 0, False
    suspected = bool(PAPER.search(title))
    for page in pages:
        for line in page.splitlines():
            line = _clean(line)
            if QUESTION.match(line):
                count += 1
                suspected |= bool(POINTS.search(line))
                question_style |= "?" in line or line.startswith("第")
            if count and OPTION.match(line):
                question_style = True
            if ANSWER_HEADER.fullmatch(line) or KEY_PREFIX.match(line):
                if not count and not suspected:
                    return "answer"
                suspected = True
            if count and LABEL.search(line):
                suspected = True
            if PAPER.search(line[:60]):
                suspected = True
    if marked:
        return "paper"
    return "candidate" if suspected or (count >= 2 and question_style) else None


def is_answer(db, fid):
    return bool(
        db.execute(
            "SELECT 1 FROM paper_sources WHERE file_id=? AND role='answer'", (fid,)
        ).fetchone()
    )


def register(db, course, fid, path, role, size):
    """Create only opaque placeholders until a split batch is committed."""
    db.execute("INSERT INTO paper_sources(file_id,role) VALUES(?,?)", (fid, role))
    db.executemany(
        """INSERT INTO pages(course,file_id,filename,num,title,body,ocr,anchor)
        VALUES(?,?,?,?,?,'',0,?)""",
        (
            (course, fid, path.name, num, path.stem, path.stem)
            for num in range(1, size + 1)
        ),
    )
    db.execute(
        "INSERT INTO paper_sealed SELECT id,1 FROM pages WHERE file_id=?", (fid,)
    )


def seal_source(db, fid, role):
    """Reclassify a previously indexed document in a single transaction."""
    existing = db.execute(
        "SELECT role FROM paper_sources WHERE file_id=?", (fid,)
    ).fetchone()
    if existing:
        if existing[0] != role:
            db.execute("UPDATE paper_sources SET role=? WHERE file_id=?", (role, fid))
        return
    db.execute("INSERT INTO paper_sources(file_id,role) VALUES(?,?)", (fid, role))
    for pid, name in db.execute(
        "SELECT id,filename FROM pages WHERE file_id=?", (fid,)
    ):
        db.execute("INSERT INTO paper_sealed VALUES(?,1)", (pid,))
        db.execute("DELETE FROM idx WHERE rowid=?", (pid,))
        db.execute("DELETE FROM page_maps WHERE page_id=?", (pid,))
        db.execute(
            """INSERT OR IGNORE INTO paper_originals
            SELECT page_id,media_id FROM page_media WHERE page_id=?""",
            (pid,),
        )
        db.execute("DELETE FROM page_media WHERE page_id=?", (pid,))
        db.execute(
            "UPDATE pages SET body='',title=?,anchor=? WHERE id=?",
            (Path(name).stem, Path(name).stem, pid),
        )


def sources(db, course):
    rows = []
    for row in db.execute(
        """SELECT f.id file_id,f.path,coalesce(s.role,'document') role,s.answer_file_id,
        (SELECT count(*) FROM pages p WHERE p.file_id=f.id) pages,
        (SELECT count(*) FROM paper_items i WHERE i.file_id=f.id) questions,
        coalesce((SELECT max(b.last_page) FROM paper_batches b
          WHERE b.file_id=f.id AND b.source_id=f.id),0) completed_pages
        FROM files f LEFT JOIN paper_sources s ON s.file_id=f.id
        WHERE f.course=? AND lower(f.path) LIKE '%.pdf'
        AND NOT EXISTS (SELECT 1 FROM retired_files r WHERE r.id=f.id)
        AND NOT EXISTS (SELECT 1 FROM text_only x WHERE x.file_id=f.id)
        ORDER BY f.id""",
        (course,),
    ):
        info = dict(row)
        info["filename"] = PurePosixPath(info.pop("path")).name
        rows.append(info)
    return dict(
        sources=rows, paper_candidates=[r for r in rows if r["role"] != "document"]
    )


def _source(db, course, fid):
    if type(fid) is not int or not 0 < fid < 2**63:
        raise ValueError("Expected an integer file_id")
    row = db.execute(
        """SELECT f.*,s.role,s.answer_file_id FROM files f
        LEFT JOIN paper_sources s ON s.file_id=f.id
        WHERE f.id=? AND f.course=? AND lower(f.path) LIKE '%.pdf'
        AND NOT EXISTS (SELECT 1 FROM retired_files r WHERE r.id=f.id)
        AND NOT EXISTS (SELECT 1 FROM text_only t WHERE t.file_id=f.id)""",
        (fid, course),
    ).fetchone()
    if not row:
        raise LookupError("Unknown PDF")
    return row


def _paired(db, course, paper, requested):
    """Same directory only. Never guess between multiple plausible answer keys."""
    folder = PurePosixPath(paper["path"]).parent

    def matches(r):
        return r["root"] == paper["root"] and PurePosixPath(r["path"]).parent == folder

    if requested is None and paper["answer_file_id"]:
        # Folder sync may have retired the original key. Resolve the current
        # version of that same binding instead of referring to an obsolete id.
        latest = db.execute(
            """SELECT b.file_id FROM files f JOIN source_roots r ON r.root=f.root AND r.course=f.course
            JOIN bindings b ON b.root_id=r.id AND b.path=f.path
            WHERE f.course=? AND f.id=?""",
            (course, paper["answer_file_id"]),
        ).fetchone()
        if latest:
            requested = latest[0]
    if requested is not None:
        answer = _source(db, course, requested)
        if not matches(answer) or requested == paper["id"] or answer["role"] == "paper":
            raise ValueError("Invalid answer sheet")
        return answer
    candidates = [
        r
        for r in db.execute(
            """SELECT f.* FROM files f JOIN paper_sources s ON s.file_id=f.id
            WHERE f.course=? AND s.role='answer' AND NOT EXISTS
            (SELECT 1 FROM retired_files r WHERE r.id=f.id)""",
            (course,),
        )
        if matches(r)
    ]

    def key(row):
        title = ANSWERS.sub("", PurePosixPath(row["path"]).stem)
        return re.sub(
            r"[\W_]|试卷|试题|真题|考卷|卷|exams?|papers?|questions?", "", title.lower()
        )

    exact = [r for r in candidates if key(r) == key(paper)]
    if len(exact) == 1:
        return exact[0]
    if len(candidates) == 1:
        candidate = candidates[0]
        a, b = key(paper), key(candidate)
        years = [set(re.findall(r"(?:19|20)\d{2}", key)) for key in (a, b)]
        if years[0] and years[1] and years[0].isdisjoint(years[1]):
            return None
        others = db.execute(
            """SELECT f.* FROM files f JOIN paper_sources s ON s.file_id=f.id
            WHERE f.course=? AND s.role IN ('paper','candidate') AND f.id!=?
            AND NOT EXISTS (SELECT 1 FROM retired_files r WHERE r.id=f.id)""",
            (course, paper["id"]),
        )
        if not any(matches(row) for row in others):
            return candidate
    return None


def _load(db, src):
    # Recheck the digest from the bound, unrestricted source. Never parse a
    # replacement PDF using the offsets or progress of another version.
    for root, relative in db.execute(
        """SELECT r.root,b.path FROM bindings b JOIN source_roots r ON b.root_id=r.id
        WHERE b.file_id=? AND r.course=? AND NOT r.safe""",
        (src["id"], src["course"]),
    ):
        base = Path(root)
        path = base / relative
        try:
            if search.regular(base, path):
                raw = path.read_bytes()
                if raw.startswith(b"%PDF-") and sha256(raw).hexdigest() == src["hash"]:
                    return raw
        except OSError:
            pass
    raise ValueError("PDF unavailable or changed. Sync the original directory.")


def _item(db, fid, number):
    return db.execute(
        "SELECT question_id FROM paper_items WHERE file_id=? AND number=?",
        (fid, number),
    ).fetchone()


def _start(db, course, fid, pid, number, points):
    # Preserve historical questions, attempts and FSRS references. The active
    # view excludes legacy source questions after explicit reclassification.
    qid = db.execute(
        "INSERT INTO questions(course,page_id,stem) VALUES(?,?,'')", (course, pid)
    ).lastrowid
    db.execute("INSERT INTO paper_items VALUES(?,?,?,?)", (qid, fid, number, points))
    return qid


def _append(db, qid, key, text):
    # All field names are parser constants. Keep answer material out of the
    # checkpoint and the FTS documents, including cross-page continuations.
    if not qid or not text or key not in ("stem", "options", "answer", "analysis"):
        return
    db.execute(
        f"UPDATE questions SET {key}=trim({key}||char(10)||?,char(10)) WHERE id=?",
        (text, qid),
    )


def _replace_answer(db, qid):
    # Do not concatenate a corrected answer sheet with its previous revision.
    # Old image ids stay private even if they are no longer used in the UI.
    db.execute(
        """INSERT OR IGNORE INTO paper_originals
        SELECT q.page_id,i.media_id FROM question_images i JOIN questions q ON q.id=i.question_id
        WHERE i.question_id=? AND i.kind='answer'""",
        (qid,),
    )
    db.execute(
        "DELETE FROM question_images WHERE question_id=? AND kind='answer'", (qid,)
    )
    db.execute("UPDATE questions SET answer='',analysis='' WHERE id=?", (qid,))


def _labels(line):
    for match in LABEL.finditer(line):
        # Preserve ordinary question wording ("Which answer is correct?",
        # "请将答案填入...") unless there is an explicit answer delimiter.
        if match.start() and not any(c in match[0] for c in ":【["):
            if re.match(
                r"(?:is|are|works|to)\b|填入|填在|写在|是否", line[match.end() :], re.I
            ):
                continue
        if (
            match[0].startswith(("解:", "答:"))
            and match.start()
            and not line[match.start() - 1].isspace()
        ):
            continue
        yield match


def _table_lines(lines, bounds, external):
    """Normalize labeled table cells before numbers are interpreted as stems."""
    from . import ingest

    header = None
    for line in lines:
        if "|" not in line:
            header = None
            yield line
            continue
        cells = ingest.cells(line)
        if ingest.question_header(cells):
            header = cells
            # A full-width crop would expose adjacent answer columns.
            if bounds is not None:
                bounds.clear()
        elif not header:
            yield line
        elif row := ingest.question_row(header, cells):
            stem, options, answer, analysis = row
            number = next(
                (
                    value
                    for key, value in zip(header, cells)
                    if re.fullmatch(r"题号|序号|编号|#|no\.?|number", key, re.I)
                    and re.fullmatch(r"\d{1,4}", value)
                ),
                None,
            )
            if external and re.fullmatch(r"\d{1,4}", stem):
                number, stem = stem, ""
            if not stem and not number:
                continue
            if stem and QUESTION.match(_clean(stem)):
                yield stem
            else:
                yield (number + ". " if number else "Q: ") + stem
            yield from options.splitlines()
            if answer:
                yield "Answer: " + answer
            if analysis:
                yield "Explanation: " + analysis


def _parse(db, course, fid, pid, lines, state, bounds=None):
    """Return crop ownership per line. The cursor carries only ids and parser state."""
    owners = []
    dirty = set()
    for raw in _table_lines(lines, bounds, state.get("external")):
        line = _clean(raw)
        if not line or re.fullmatch(
            r"(?:第\s*)?\d+\s*页.*|page\s+\d+(?:\s+of\s+\d+)?", line, re.I
        ):
            owners.append(None)
            continue
        if ANSWER_HEADER.fullmatch(line) and not (
            state["qid"]
            and line.rstrip(":")
            in ("答案", "参考答案", "标准答案", "解析", "解答", "题解")
        ):
            state.update(tail=True, qid=None, field="answer")
            owners.append(None)
            continue
        # A compact answer key can occupy one line ("Answers: 1.A 2.B").
        # Parse assignments separately, never attach the shared strip to a
        # question: revealing one answer must not reveal the remaining ones.
        key = KEY_PREFIX.sub("", line)
        entries = [part.strip() for part in KEY_NUMBER.split(key) if part.strip()]
        first = re.match(r"^(\d{1,4})[.、:)]", key)
        if (
            first
            and (key != line or len(entries) > 1)
            and (state["tail"] or _item(db, fid, str(int(first[1]))))
        ):
            state.update(tail=True, qid=None, field="answer")
            _parse(db, course, fid, pid, entries, state)
            owners.append(None)
            continue
        if re.match(r"^(?:题干|题目|问题|Q(?:uestion)?)\s*:", line, re.I):
            line = re.sub(r"^[^:]+:", f"{state.get('next_number', 1)}. ", line, count=1)
        match = QUESTION.match(line)
        if match:
            number = str(int(next(n for n in match.groups()[:3] if n)))
            line = match[4].strip()
            saved = _item(db, fid, number)
            # In an unlabeled key a second pass over the same numbers belongs
            # in the private fields. Do not publish ambiguous repeated rows.
            if saved:
                state["tail"] = True
            if state["tail"]:
                state.update(qid=saved[0] if saved else None, field="answer")
                if saved and state.get("external"):
                    _replace_answer(db, saved[0])
            else:
                mark = POINTS.search(line)
                points = float(mark[1]) if mark else None
                if mark:
                    line = (line[: mark.start()] + " " + line[mark.end() :]).strip()
                qid = _start(db, course, fid, pid, number, points)
                state.update(qid=qid, field="stem", next_number=int(number) + 1)
        qid = state["qid"]
        if not qid:
            owners.append(None)
            continue
        field = state["field"]
        if field in ("stem", "options") and OPTION.match(line):
            field = "options"
        if field in ("stem", "options"):
            dirty.add(qid)
        if field == "answer" and re.match(r"^[A-H]{1,8}(?:[.、, ]+)\S", line, re.I):
            choice, line = re.split(r"[.、, ]+", line, 1)
            _append(db, qid, "answer", choice.upper())
            field = "analysis"
        offset = 0
        for label in _labels(line):
            _append(db, qid, field, line[offset : label.start()].strip().rstrip(";"))
            field = label.lastgroup
            offset = label.end()
        _append(db, qid, field, line[offset:].strip())
        state["field"] = field
        owner = (qid, "question" if field in ("stem", "options") else "answer")
        owners.append(owner)
    return dirty, owners


def _crops(page, bounds, owners):
    """Conservative one-column crops, including vector diagrams and equations."""
    if not bounds or len(bounds) != len(owners) or page.get_rotation():
        return
    if any(a[3] <= b[3] for a, b in zip(bounds, bounds[1:])):
        # A column break or overlapping text may put solutions next to a stem.
        return
    width, height = page.get_size()
    if min(width, height) <= 0:
        return
    scale = min(2.0, 2500 / max(width, height))
    for i, owner in enumerate(owners):
        if not owner or i and owner == owners[i - 1]:
            continue
        j = i + 1
        while j < len(owners) and owners[j] == owner:
            j += 1
        high = min(height, bounds[i][3] + 2)
        low = max(0, bounds[j][3] + 3) if j < len(bounds) else 0
        if high - low <= 1 or i and high > bounds[i - 1][1]:
            continue
        with closing(
            page.render(scale=scale, crop=(0, low, 0, height - high))
        ) as bitmap:
            image = bitmap.to_pil().convert("RGB")
            ink = image.convert("L").point(lambda p: 255 if p < 244 else 0).getbbox()
            if not ink:
                continue
            x, b, r, t = ink
            buf = BytesIO()
            image.crop(
                (
                    max(0, x - 3),
                    max(0, b - 3),
                    min(image.width, r + 3),
                    min(image.height, t + 3),
                )
            ).save(buf, format="PNG")
            yield owner, buf.getvalue()


def _publish(db, dirty):
    for pid, filename in db.execute(
        """SELECT DISTINCT p.id,p.filename FROM pages p JOIN questions q ON q.page_id=p.id
        JOIN json_each(?) j ON j.value=q.id""",
        (json.dumps(list(dirty)),),
    ):
        name = Path(filename).stem
        body = "\n".join(
            text
            for row in db.execute(
                """SELECT q.stem,q.options FROM questions q JOIN paper_items i ON i.question_id=q.id
                WHERE q.page_id=? ORDER BY q.id""",
                (pid,),
            )
            for text in row
            if text
        )
        if body:
            db.execute("UPDATE paper_sealed SET hidden=0 WHERE page_id=?", (pid,))
            db.execute(
                "UPDATE pages SET body=?,title=?,anchor=?,ocr=0 WHERE id=?",
                (body, name, name, pid),
            )
            db.execute("DELETE FROM idx WHERE rowid=?", (pid,))
            db.execute(
                "INSERT INTO idx(rowid,title,anchor,body) VALUES(?,?,?,?)",
                (pid, name, name, body),
            )
            db.execute("DELETE FROM page_maps WHERE page_id=?", (pid,))


def _needs_scan(page, pdfium, plain):
    count = sum(c.isalnum() for c in plain)
    if not count or plain.count("\ufffd") > count / 4:
        return True
    if count >= 40:
        return False
    width, height = page.get_size()
    for obj in page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE]):
        try:
            x, b, r, t = obj.get_bounds()
        except pdfium.PdfiumError:
            return True
        if (r - x) * (t - b) >= width * height * 0.25:
            return True
    return False


def _scan_images(raw, indices):
    """Render only pages missing a usable text layer. Do not hold PDFium
    while waiting for a vision provider or a database transaction.
    """
    import pypdfium2 as pdfium

    images = {}
    with documents.PDF_LOCK, pdfium.PdfDocument(raw) as doc:
        for i in indices:
            with closing(doc[i]) as page, closing(page.get_textpage()) as text:
                plain = text.get_text_bounded().strip()
                width, height = page.get_size()
                if min(width, height) <= 0 or not _needs_scan(page, pdfium, plain):
                    continue
                scale = min(2.2, 2200 / max(width, height))
                with closing(page.render(scale=scale)) as bitmap:
                    buffer = BytesIO()
                    bitmap.to_pil().save(buffer, format="PNG")
                    content, mime, *_ = media._normalize(buffer.getvalue(), None)
                    images[i] = (mime, content)
    return images


def _scans(db, data, course, src, raw, pages, indices, cancel, counts):
    from . import vision

    results = {}
    if data is None:
        return results
    for i, image in _scan_images(raw, indices).items():
        if cancel.is_set():
            raise InterruptedError("Cancelled")
        lines, cached = vision.paper_transcript(
            db, data, course, src["id"], pages[i]["id"], image, cancel
        )
        if lines:
            counts["recognized_pages"] = counts.get("recognized_pages", 0) + 1
            counts["cached_scans"] = counts.get("cached_scans", 0) + int(cached)
        results[i] = lines
    return results


def _retry_scans(db, data, course, fid, src, raw, pages, done, state, cancel, counts):
    """Fill previously skipped folios without reparsing or renumbering old items."""
    from . import sprint

    pending = state.get("pending_scans")
    # v5 checkpoints only carried a count. Detect their empty pages on demand.
    indices = range(done) if pending is None else list(pending)
    for first in range(0, len(indices), BATCH):
        scans = _scans(
            db,
            data,
            course,
            src,
            raw,
            pages,
            indices[first : first + BATCH],
            cancel,
            counts,
        )
        if not scans:
            continue
        with db:
            db.execute("BEGIN IMMEDIATE")
            sprint.guard(db, course, "paper_split", {})
            current = db.execute(
                """SELECT last_page,state FROM paper_batches WHERE file_id=? AND source_id=?
                ORDER BY last_page DESC LIMIT 1""",
                (fid, src["id"]),
            ).fetchone()
            if not current or current[0] != done or json.loads(current[1]) != state:
                raise ValueError("Paper progress changed")
            for i, lines in scans.items():
                if not lines:
                    continue
                external = src["id"] != fid
                cursor = dict(qid=None, tail=external, external=external, field="stem")
                dirty, owners = _parse(db, course, fid, pages[i]["id"], lines, cursor)
                if not any(owners):
                    continue
                _publish(db, dirty)
                if dirty and not external:
                    # Pair an already imported answer sheet with the new items.
                    db.execute(
                        "DELETE FROM paper_batches WHERE file_id=? AND source_id!=?",
                        (fid, fid),
                    )
                if pending is not None:
                    pending.remove(i)
                state["unreadable"] = max(0, state["unreadable"] - 1)
            db.execute(
                """UPDATE paper_batches SET state=? WHERE file_id=? AND source_id=? AND last_page=?""",
                (json.dumps(state), fid, src["id"], done),
            )


def _process(db, course, fid, src, progress, counts, data=None, cancel=None):
    import pypdfium2 as pdfium
    from . import sprint

    key = fid, src["id"]
    pages = db.execute(
        "SELECT id FROM pages WHERE file_id=? ORDER BY num,id", (src["id"],)
    ).fetchall()
    saved = db.execute(
        """SELECT last_page,state FROM paper_batches
        WHERE file_id=? AND source_id=? ORDER BY last_page DESC LIMIT 1""",
        key,
    ).fetchone()
    total = len(pages)
    done = saved["last_page"] if saved else 0
    retry = data is not None and saved and json.loads(saved["state"])["unreadable"]
    counts["reused_pages"] += done
    if done == total and not retry:
        if saved:
            counts["unreadable_pages"] += json.loads(saved["state"])["unreadable"]
        return
    stage = "split" if src["id"] == fid else "pair"
    name = PurePosixPath(src["path"]).name
    progress(stage, done, total, name)
    raw = _load(db, src)
    state = (
        json.loads(saved["state"])
        if saved
        else dict(
            qid=None,
            tail=src["id"] != fid,
            external=src["id"] != fid,
            field="stem",
            unreadable=0,
        )
    )
    if retry:
        _retry_scans(
            db, data, course, fid, src, raw, pages, done, state, cancel, counts
        )
    # Release both PDFium and SQLite before waiting for a pause or cancellation.
    # Never keep a live DB read snapshot around a progress callback.
    for start in range(done, total, BATCH):
        stop = min(total, start + BATCH)
        scans = _scans(
            db, data, course, src, raw, pages, range(start, stop), cancel, counts
        )
        db.execute("BEGIN IMMEDIATE")
        sprint.guard(db, course, "paper_split", {})
        current = db.execute(
            """SELECT last_page,state FROM paper_batches
            WHERE file_id=? AND source_id=? ORDER BY last_page DESC LIMIT 1""",
            key,
        ).fetchone()
        if current and current["last_page"] > start:
            # Another continuation may have finished this batch during pause.
            state = json.loads(current["state"])
            counts["reused_pages"] += stop - start
            db.commit()
            continue
        if (
            src["id"] != fid
            and not db.execute(
                "SELECT 1 FROM paper_sources WHERE file_id=? AND answer_file_id=?", key
            ).fetchone()
        ):
            raise ValueError("The selected answer sheet changed")
        dirty = set()
        with documents.PDF_LOCK, pdfium.PdfDocument(raw) as doc:
            if len(doc) != total:
                raise ValueError("PDF version changed")
            for i in range(start, stop):
                pid = pages[i]["id"]
                with closing(doc[i]) as page:
                    bounds = []
                    # OCR has no reliable crop ownership. Never attach a whole
                    # scan (which may contain solutions) to a public question.
                    if i in scans:
                        lines = scans[i]
                    else:
                        plain = documents._pdf_text(page, pdfium, bounds)
                        lines = (
                            []
                            if _needs_scan(page, pdfium, plain)
                            else plain.splitlines()
                        )
                    if not lines:
                        state["unreadable"] += 1
                        state.setdefault("pending_scans", []).append(i)
                        continue
                    changed, owners = _parse(db, course, fid, pid, lines, state, bounds)
                    dirty.update(changed)
                    for (qid, kind), image in _crops(page, bounds, owners):
                        mid = media._store(db, course, image)["id"]
                        db.execute(
                            "INSERT OR IGNORE INTO question_images VALUES(?,?,?)",
                            (qid, mid, kind),
                        )
                        if kind == "question":
                            db.execute(
                                """INSERT OR IGNORE INTO page_media SELECT page_id,?
                                FROM questions WHERE id=?""",
                                (mid, qid),
                            )
        _publish(db, dirty)
        db.execute(
            "INSERT INTO paper_batches VALUES(?,?,?,?)", (*key, stop, json.dumps(state))
        )
        db.commit()
        counts["new_batches"] += 1
        progress(stage, stop, total, name)
    counts["unreadable_pages"] += state["unreadable"]


def split(db, course, args, progress=None, *, data=None, cancel=None):
    """Mark one paper, or continue all already marked papers. Replays are idempotent."""
    from . import material_tier, vision

    progress = progress or (lambda *a: None)
    cancel = cancel or Event()
    scan_data = data if vision.scan_enabled(data, args, paper=True) else None
    if "answer_file_id" in args and "file_id" not in args:
        raise ValueError("Expected a paper file_id")
    ids = (
        [args["file_id"]]
        if "file_id" in args
        else [
            r["file_id"] for r in sources(db, course)["sources"] if r["role"] == "paper"
        ]
    )
    counts = dict(new_batches=0, reused_pages=0, unreadable_pages=0, new_questions=0)
    items, warnings = [], []
    for fid in ids:
        paper = _source(db, course, fid)
        if paper["role"] == "answer":
            raise ValueError("An answer sheet cannot be used as a question paper")
        answer = _paired(db, course, paper, args.get("answer_file_id"))
        # Validate previously public bindings before changing their visibility.
        if paper["role"] is None:
            _load(db, paper)
        if answer and "role" in answer.keys() and answer["role"] is None:
            _load(db, answer)
        seal_source(db, fid, "paper")
        material_tier.record(db, course, fid, paper["path"], "paper")
        if answer:
            seal_source(db, answer["id"], "answer")
            if paper["answer_file_id"] != answer["id"]:
                db.execute(
                    "DELETE FROM paper_batches WHERE file_id=? AND source_id!=?",
                    (fid, fid),
                )
            db.execute(
                "UPDATE paper_sources SET answer_file_id=? WHERE file_id=?",
                (answer["id"], fid),
            )
        db.commit()
        previous = db.execute(
            "SELECT count(*) FROM paper_items WHERE file_id=?", (fid,)
        ).fetchone()[0]
        _process(db, course, fid, paper, progress, counts, scan_data, cancel)
        if answer:
            _process(db, course, fid, answer, progress, counts, scan_data, cancel)
        found = [
            dict(row)
            for row in db.execute(
                """SELECT i.question_id,i.file_id,i.number,i.points,q.page_id,
                length(trim(q.answer))>0 AS has_answer FROM paper_items i
                JOIN questions q ON q.id=i.question_id WHERE i.file_id=? ORDER BY q.id""",
                (fid,),
            )
        ]
        if not found:
            warnings.append("未识别到可读取的题号，原页已隔离。")
        elif any(not r["has_answer"] for r in found):
            warnings.append("部分题目未配对到标准答案，可指定同目录答案卷重试。")
        items.extend(found)
        counts["new_questions"] += len(found) - previous
    if counts["unreadable_pages"]:
        warnings.append(
            "部分页面缺少可读取文字，已跳过。可启用视觉模型并选择扫描页识别，或提供带文本层的 PDF。"
        )
    if items:
        from .ingest import refresh_frequency

        refresh_frequency(db, course)
        db.commit()
    return dict(
        papers=len(ids),
        questions=len(items),
        items=items,
        trace=[
            dict(kind="page", page_id=i)
            for i in dict.fromkeys(r["page_id"] for r in items)
        ][:8],
        warning=" ".join(dict.fromkeys(warnings)),
        **counts,
    )
