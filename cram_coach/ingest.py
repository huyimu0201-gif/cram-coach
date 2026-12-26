"""Read-only import. Paths stored for subsequent page verification are root-relative."""

from __future__ import annotations

from collections import Counter
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
import re
import stat
from zipfile import ZipFile

from . import material_tier

SNIPPETS = {".http", ".log", ".sql", ".sh", ".py", ".c"}
TEXT = {".md", ".txt", ".csv", ".json"} | SNIPPETS
IMAGES = {".png", ".jpg", ".jpeg", ".webp"}
OCR_LABEL = "⚠️ 图片转写（待核对）"
DOCUMENT = {".pdf", ".pptx", ".docx", ".doc", ".ppt"} | IMAGES
BLOCKED = set(
    """
    .iso .zip .rar .db .sqlite .sqlite3 .7z .tar .gz .img .raw .dmg .dd .aff .e01
    .vmdk .vmem .vmsn .vmss .vmsd .vmx .vdi .vhd .vhdx .qcow .qcow2 .ova .ovf
    .exe .dll .msi .bin .sys .com .scr .so .o .a .obj .dylib .wasm .elf
    .apk .apks .aab .dex .odex .smali .pyc .pyo .pyd .class .jar .war .aar
    .pcap .pcapng .dmp .mem .zst .xz .bz2
    """.split()
)
SKIP_FILES = {"package-lock.json", "composer.lock", "thumbs.db"}
SKIP_DIRS = {
    ".git",
    ".svn",
    ".hg",
    ".venv",
    "venv",
    "node_modules",
    "site-packages",
    "__pycache__",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".gradle",
    ".idea",
    ".vscode",
    "__macosx",
    "smali",
    "apktool",
}
ROLES = {
    "question_bank": re.compile(
        r"题库|试卷|真题|习题|练习|试题|questions?|bank|papers?|exams?(?![a-z])|quizzes|quiz|exercise",
        re.I,
    ),
    "review": re.compile(r"复习|冲刺|提纲|考点|总结|review|revision|summary", re.I),
    "lab": re.compile(
        r"实训|实验|实操|实务|案例|上机|实践|(?<![a-z])labs?|cases?|workshop", re.I
    ),
    "lecture": re.compile(
        r"讲义|课件|教材|教案|授课|lecture|slides?|lessons?|ppt|courseware", re.I
    ),
}
OLE = bytes.fromhex("D0CF11E0A1B11AE1")
PAGE = r"^##[ \t]+(?:第[ \t]*(\d+)[ \t]*页|Page[ \t]+(\d+))[^\n]*$"
RULES = {
    "question": r"^(?:(?:题干|题目|问题|Q(?:uestion)?\b)\s*[:：]|(?:第\s*)?\d{1,5}(?:题|[.、．)）]))\s*[:：]?\s*(.*)",
    "option": r"^([A-H])\s*[.、．)）:：]\s*(.+)",
    "answer": r"^(?:【?(?:参考|标准|正确)?答案】?|Answer)\s*[:：]?\s*(.*)",
    "analysis": r"^(?:【?(?:答案)?解析】?|解答|Explanation|Analysis)\s*[:：]?\s*(.*)",
}


class Notice(Exception):
    """Reason code safe to expose without including exception text."""


def pdf(blob, *, probe=False):
    if re.search(rb"/Encrypt\b", blob):
        raise Notice("encrypted")
    if b"%%EOF" not in blob or not re.match(rb"%PDF-\d\.\d", blob):
        raise Notice("damaged")
    from .documents import pdf as extract

    return extract(blob, probe=True) if probe else extract(blob)


def word(blob):
    from .documents import word as extract

    return extract(blob)


def slides(blob):
    from .documents import slides as extract

    return extract(blob)


ADAPTERS = {"pdf": pdf, "word/document.xml": word, "ppt/presentation.xml": slides}


def decode(blob, ext, *, source=None):
    if ext in IMAGES:
        from . import media
        from .documents import Page

        # Reject malformed images and archive files renamed as pictures. The
        # regular media pipeline strips metadata before storage and model use.
        media._normalize(blob, None)
        return [Page("", [blob], ocr=True)]
    if blob.startswith(OLE):
        if "EncryptedPackage".encode("utf-16le") in blob:
            raise Notice("encrypted")
        if ext in (".doc", ".ppt"):
            from .documents import legacy_office

            return legacy_office(blob, ext, source)
        raise Notice("unsupported")
    if ext in SNIPPETS and blob.startswith((b"%PDF-", b"PK\x03\x04", b"\x7fELF")):
        raise Notice("blocked")
    if blob.startswith(b"%PDF-"):
        kind = "pdf"
    elif blob.startswith(b"PK\x03\x04"):
        with ZipFile(BytesIO(blob)) as z:
            entries = z.infolist()
            if any(e.flag_bits & 1 for e in entries):
                raise Notice("encrypted")
            if sum(e.file_size for e in entries) > 128 * 1024**2:
                raise Notice("oversize")
            kind = next((k for k in ADAPTERS if k in z.namelist() and "/" in k), None)
            if not kind:
                raise Notice("damaged")
    elif ext in TEXT:
        if blob.startswith((b"\xff\xfe", b"\xfe\xff")):
            text = blob.decode("utf-16")
        elif b"\x00" in blob:
            raise Notice("damaged")
        else:
            try:
                text = blob.decode("utf-8-sig")
            except UnicodeDecodeError:
                text = blob.decode("gb18030")
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        if ext in SNIPPETS:
            from .documents import snippets

            return snippets(text)
        return [text]
    else:
        raise Notice("damaged")
    return ADAPTERS[kind](blob)


def split_pages(parts, cfg):
    """Read scalar front matter and preserve explicit (possibly nonconsecutive) folios."""
    if not parts:
        raise Notice("damaged")
    if hasattr(parts[0], "images"):
        return dict(title="", ocr="", source=""), enumerate(parts, 1)
    meta = {}
    m = re.match(r"\A---[ \t]*\n(.*?)\n---[ \t]*(?:\n|$)", parts[0], re.S)
    if m:
        for line in m[1].splitlines():
            key, sep, value = line.partition(":")
            if sep:
                meta[key.strip()] = value.strip().strip("\"'")
        parts[0] = parts[0][m.end() :]
    mapped = {
        k: meta.get(cfg.get("keys", {}).get(k, k), "")
        for k in ("title", "ocr", "source")
    }
    if len(parts) == 1:
        text = parts[0]
        marks = list(re.finditer(cfg.get("page_pattern", PAGE), text, re.M | re.I))
        if marks:
            return mapped, [
                (
                    int(next(g for g in mark.groups() if g)),
                    text[mark.end() : nxt.start() if nxt else None],
                )
                for mark, nxt in zip(marks, marks[1:] + [None])
            ]
    return mapped, enumerate(parts, 1)


def cells(line):
    return [
        v.strip().replace("**", "") for v in re.split(r"(?<!\\)\|", line.strip("|"))
    ]


_ANSWER_COLUMN = re.compile(r"(?:标准|正确|参考)?答案|Answers?(?: key)?", re.I)
_STEM_COLUMN = re.compile(r"题干|题目|问题|question|stem", re.I)
_ANALYSIS_COLUMN = re.compile(r"解析|解释|说明|analysis|explanation", re.I)


def question_header(row):
    return any(_ANSWER_COLUMN.fullmatch(x) for x in row) or (
        any(_STEM_COLUMN.fullmatch(x) for x in row)
        and any(
            _ANALYSIS_COLUMN.fullmatch(x) or re.fullmatch("(?:选项)?A|选项", x, re.I)
            for x in row
        )
    )


def question_row(header, row):
    if len(row) != len(header) or all(re.fullmatch(r"[-: ]*", x) for x in row):
        return None
    stem = answer = analysis = ""
    options = []
    for name, value in zip(header, row):
        if _STEM_COLUMN.search(name):
            stem = value
        elif _ANSWER_COLUMN.fullmatch(name):
            answer = value
        elif _ANALYSIS_COLUMN.search(name):
            analysis = value
        elif match := re.fullmatch(r"(?:选项)?([A-H])(?:选项)?", name, re.I):
            if value:
                options.append(match[1] + ". " + value)
        elif name == "选项":
            options.append(value)
    if not stem and len(row) > 3 and "答案" in header[3]:
        stem = row[2]
    return stem, "\n".join(options), answer, analysis


def table_questions(lines):
    header = None
    for line in lines:
        if "|" not in line:
            header = None
            continue
        row = cells(line)
        if question_header(row):
            header = row
        elif header and (item := question_row(header, row)) and item[0]:
            yield item


def _marked_lines(body):
    """Keep fenced examples literal, even when they contain bank syntax."""
    lines = body.splitlines()
    start, fence = 0, ""
    for index, line in enumerate(lines):
        if fence:
            marker = line.strip()
            if marker.startswith(fence) and not marker.strip(fence[0]):
                for i in range(start, index + 1):
                    yield lines[i], True
                fence = ""
        elif marker := re.match(r"^\s*(```+|~~~+)", line):
            start, fence = index, marker[1]
        else:
            yield line, False
    if fence:
        # Never allow an unmatched opener to absorb a later answer into the stem.
        for i in range(start, len(lines)):
            yield lines[i], False


def questions(body, rules, bank):
    lines = [
        (
            line
            if code
            else re.sub(r"^(?:#+|[-*])\s+", "", line.strip().replace("**", "")),
            code,
        )
        for line, code in _marked_lines(body)
    ]
    rows = list(table_questions("" if code else line for line, code in lines))
    if rows:
        lines = [(x, code) for x, code in lines if code or "|" not in x]
    item = None
    field = 0

    def finish():
        if item and item[0] and (bank or item[1] or item[2]):
            rows.append(tuple("\n".join(lines).strip() for lines in item))

    for line, code in lines:
        if code:
            if item:
                item[field].append(line)
            continue
        if not line:
            continue
        for name in ("analysis", "answer", "option", "question"):
            if match := rules[name].match(line):
                break
        else:
            if item:
                item[field].append(line)
            continue
        if name == "question":
            finish()
            item = [[match[1]] if match[1] else [], [], [], []]
            field = 0
        elif item:
            field = {"option": 1, "answer": 2, "analysis": 3}[name]
            value = line if field == 1 else match[1]
            item[field].append(value)
    finish()
    result = []
    for stem, options, answer, analysis in rows:
        match = re.fullmatch(r"([A-H]{1,8})[、.．:：)）\s]+(.+)", answer, re.S)
        if match and (options or len(match[1]) == 1):
            analysis = "\n".join(filter(None, (analysis, answer)))
            answer = match[1]
        result.append((stem, options, answer, analysis))
    return result


def transcript(text):
    """Separate photographed questions from any printed solution before FTS."""
    rules = {key: re.compile(pattern, re.I) for key, pattern in RULES.items()}
    # Consume the entire marker once. A zero-width lookahead can split
    # 参考答案 into overlapping fragments and publish the prefix as a stem.
    text = re.sub(
        r"(?i)(?:【(?:(?:参考|标准|正确)?答案|(?:答案)?解析|解答)】|"
        r"(?:(?:参考|标准|正确)?答案(?:解析)?|解析|解答|\b(?:answer|explanation|analysis))\s*[:：])",
        r"\n\g<0>",
        text,
    ).strip()
    quiz = questions(text, rules, True)
    prefix = []
    for line in text.splitlines():
        clean = line.strip().lstrip("#* ")
        if rules["answer"].match(clean) or rules["analysis"].match(clean):
            if not quiz and any(line.strip() for line in prefix):
                # A photographed standalone problem may have no question
                # number. Preserve the solution separately and quarantine the
                # original picture via the same reveal guard as numbered items.
                quiz = questions("Q: " + text, rules, True)
                if quiz:
                    prefix.clear()
            break
        if quiz and (rules["question"].match(clean) or "|" in clean):
            break
        prefix.append(line)
    return "\n".join(prefix + [f"Q: {q[0]}\n{q[1]}" for q in quiz]).strip(), quiz


def anchor_for(body, template, title, cfg):
    defaults = {
        "stem_formula": r"=|公式|定理|theorem|∑|≈",
        "domain_anchor": r"第.{1,8}条|GB[-/ ]|步骤|命令|→|流程|rule|command",
        "cybersec_ops": r"核心流程|链路|流程|步骤|原理|特征|防护|第.{1,8}条|→|HTTP/\d|^#",
    }
    pattern = cfg.get("anchors", {}).get(template, defaults.get(template, r"^#"))
    for line in body.splitlines():
        if re.search(pattern, line, re.I):
            return line.strip()[:240]
    return title


def linked(path):
    return _link_info(path.lstat())


def _link_info(info):
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def roots(db, course):
    return db.execute(
        """SELECT r.*,count(b.path) AS files FROM source_roots r
        LEFT JOIN bindings b ON b.root_id=r.id WHERE r.course=? GROUP BY r.id ORDER BY r.id""",
        (course,),
    ).fetchall()


def source_dir(db, root):
    data = Path(db.execute("pragma database_list").fetchone()[2]).parent
    return _source_path(data, root)


def _source_path(data, root):
    if not isinstance(root, (str, Path)) or not str(root).strip():
        raise ValueError("Expected a source directory")
    path = Path(root).expanduser().absolute()
    if not path.is_dir() or any(linked(item) for item in (path, *path.parents)):
        raise ValueError("Expected a regular source directory")
    path = path.resolve()
    data = Path(data).expanduser().resolve()
    if data.is_relative_to(path) or path.is_relative_to(data):
        raise ValueError("Keep sources separate from study data")
    return path


def _skip_dir(name):
    return name in SKIP_DIRS or name.startswith("smali_classes")


def _entries(folder):
    """Prune noise before stat, per-file progress, hashing, or converter lookup."""
    if _skip_dir(folder.name.lower()) or linked(folder):
        return [], [], ["."]
    directories, files, blocked = [], [], []
    with os.scandir(folder) as entries:
        for entry in entries:
            name = entry.name
            key = name.lower()
            try:
                if entry.is_dir(follow_symlinks=False):
                    if not _skip_dir(key) and not _link_info(
                        entry.stat(follow_symlinks=False)
                    ):
                        directories.append(entry)
                        continue
                elif not entry.is_symlink():
                    ext = os.path.splitext(key)[1]
                    if (
                        ext not in BLOCKED
                        and not re.fullmatch(r"\.(?:ex?|lx?)\d{2,3}", ext)
                        and not key.startswith("~$")
                        and key not in SKIP_FILES
                    ):
                        files.append((entry, ext))
                        continue
            except OSError:
                pass
            blocked.append(name)
    return directories, files, blocked


def _scan(root, safe, limit):
    """One metadata-only walker for previews, imports and incremental sync."""
    from . import papers

    pending = [root]
    while pending:
        base = pending.pop()
        try:
            directories, files, blocked = _entries(base)
        except OSError:
            yield base, [], ["."], []
            continue
        pending.extend(sorted((base / d.name for d in directories), reverse=True))
        prefix = (Path(root.name) / base.relative_to(root)).as_posix() + "/"
        documents, oversize = [], []
        for entry, ext in files:
            name = entry.name
            relative = prefix + name
            bank = "题库" in relative or "question" in relative.lower()
            try:
                info = entry.stat(follow_symlinks=False)
                if _link_info(info) or not stat.S_ISREG(info.st_mode):
                    blocked.append(name)
                elif info.st_size > limit:
                    oversize.append(name)
                elif ext not in TEXT and ext not in DOCUMENT:
                    blocked.append(name)
                elif ext in IMAGES and (
                    re.search(r"\.p[0-9]+\.[^.]+$", name, re.I)
                    or papers.detect(name, []) == "answer"
                ):
                    # Previews belong to the referenced page. A standalone
                    # import could otherwise expose a sealed paper sidecar.
                    blocked.append(name)
                elif safe and (
                    ext not in {".md", ".txt"} or not (bank or "_知识库md" in relative)
                ):
                    blocked.append(name)
                else:
                    documents.append((name, bank))
            except OSError:
                blocked.append(name)
        yield base, documents, blocked, oversize


def _role(folder):
    for part in reversed(folder.parts):
        for role, pattern in ROLES.items():
            if pattern.search(part):
                return role
    return "other"


def ingest_preview(data_dir, path, safe=False, config=None):
    """Inspect first-level courses without opening materials or modifying the DB."""
    if type(safe) is not bool:
        raise ValueError("Expected boolean safe")
    root = _source_path(data_dir, path)
    cfg = (config or {}).get("ingest", {})
    limit = int(cfg.get("max_mb", 50) * 1024**2)
    folders, _, blocked = _entries(root)
    totals = dict(courses=[], documents=0, skipped_noise=len(blocked), oversize=0)
    for entry in sorted(folders, key=lambda item: item.name.casefold()):
        name = entry.name
        if not name.strip() or len(name) > 120 or not name.isprintable():
            totals["skipped_noise"] += 1
            continue
        attrs = getattr(entry.stat(follow_symlinks=False), "st_file_attributes", 0)
        hidden = (
            name.startswith(("_", "."))
            or attrs & stat.FILE_ATTRIBUTE_HIDDEN
            or re.search(r"备份|运维|backup|maintenance", name, re.I)
        )
        course = root / name
        item = dict(
            course=name, documents=0, skipped_noise=0, oversize=0, roles=[], files=[]
        )
        for base, files, skipped, large in _scan(course, safe, limit):
            item["documents"] += len(files)
            item["skipped_noise"] += len(skipped)
            item["oversize"] += len(large)
            if files:
                folder = base.relative_to(course)
                item["files"].extend(
                    material_tier.predict((folder / filename).as_posix())
                    for filename, _ in sorted(files)
                )
                item["roles"].append(
                    dict(
                        name=folder.as_posix(), role=_role(folder), documents=len(files)
                    )
                )
        item["selected"] = not hidden and item["documents"] > 0
        totals["courses"].append(item)
        for metric in ("documents", "skipped_noise", "oversize"):
            totals[metric] += item[metric]
    return totals


def _stamp(info):
    return f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"


def _relink(db, previous, current):
    """Versions are immutable. Preserve old sources for previous exams and cards."""
    if (
        not previous
        or previous == current
        or db.execute("SELECT 1 FROM bindings WHERE file_id=?", (previous,)).fetchone()
    ):
        return
    db.execute("INSERT OR IGNORE INTO retired_files VALUES(?)", (previous,))
    rows = db.execute(
        "SELECT id,num,anchor,body FROM pages WHERE file_id=?", (current,)
    ).fetchall()
    # Pair unchanged pages first so an inserted page cannot steal a saved topic.
    old = db.execute(
        "SELECT id,num,anchor,body FROM pages WHERE file_id=?", (previous,)
    ).fetchall()
    unmatched = {p["id"]: p for p in rows}
    pairs = {}
    for fields in (("body", "anchor"), ("anchor", "num"), ("anchor",), ("num",)):
        lookup = {}
        for p in unmatched.values():
            key = tuple(p[k] for k in fields)
            lookup[key] = p["id"] if key not in lookup else None
        for p in old:
            if p["id"] in pairs:
                continue
            pid = lookup.get(tuple(p[k] for k in fields))
            if pid in unmatched:
                pairs[p["id"]] = pid
                del unmatched[pid]
    for before, after in pairs.items():
        # A folio number alone does not identify a skill. If an automatic topic
        # changed, let the reducer match the new topic across all live files.
        db.execute(
            """INSERT OR IGNORE INTO concept_pages(concept_id,page_id,position)
            SELECT m.concept_id,?,m.position FROM concept_pages m JOIN concepts c
            ON c.id=m.concept_id JOIN pages old ON old.id=m.page_id
            JOIN pages fresh ON fresh.id=?
            WHERE m.page_id=? AND c.active AND (c.locked OR c.origin='model'
              OR (old.anchor=fresh.anchor AND (old.anchor!=old.title OR old.body=fresh.body)))""",
            (after, after, before),
        )


def _save_pages(db, course, fid, path, parts, template, cfg, bank, rules, issue, stats):
    from . import media

    meta, pages = split_pages(parts, cfg)
    title = meta["title"] or Path(meta["source"].replace("\\", "/")).stem or path.stem
    ocr = meta["ocr"].lower() not in {"", "false", "0", "no", "否", "none", "null"}
    literal = path.suffix.lower() in SNIPPETS
    for num, page in pages:
        text = page.rstrip("\n") if literal else page.strip()
        compact = "".join(text.split())
        scan = bool(getattr(page, "ocr", False))
        if len(compact) < 40 or scan:
            issue("scan" if scan else "low_density")
            stats["ocr"] += 1
        counts = Counter(
            line.strip() for line in text.splitlines() if len(line.strip()) >= 12
        )
        duplicated = sum(
            len(line) * (count - 1) for line, count in counts.items() if count >= 4
        )
        if not hasattr(page, "images") and (
            (len(compact) >= 40 and compact in (compact + compact)[1:-1])
            or duplicated > len(text) / 2
        ):
            issue("repeated_layer")
            continue
        explicit = re.search(r"(?im)^\s*(?:Anchor|锚点)\s*[:：]\s*(.+)$", text)
        main, marker, notes = text.partition("【演讲者备注】")
        quiz = [] if literal else questions(main, rules, bank)
        if quiz:
            # Keep lecture text around a bank, but never leak answers in page prompts.
            prefix = []
            for line, code in _marked_lines(main):
                if code:
                    prefix.append(line)
                    continue
                if rules["question"].match(line.strip().lstrip("# ")) or "|" in line:
                    break
                if not re.match(r"(?i)^\s*(?:Anchor|锚点)\s*[:：]", line):
                    prefix.append(line)
            text = "\n".join(prefix + [f"{q[0]}\n{q[1]}" for q in quiz])
            if marker:
                text += "\n" + marker + notes
        caption = getattr(page, "heading", "") or title
        anchor = (
            explicit[1][:240] if explicit else anchor_for(text, template, caption, cfg)
        )
        pid = db.execute(
            """INSERT INTO pages(course,file_id,filename,num,title,body,ocr,anchor)
            VALUES (?,?,?,?,?,?,?,?)""",
            (course, fid, path.name, num, caption, text, int(ocr or scan), anchor),
        ).lastrowid
        db.execute(
            "INSERT INTO idx(rowid,title,anchor,body) VALUES (?,?,?,?)",
            (pid, caption, anchor, text),
        )
        db.executemany(
            "INSERT INTO questions(course,page_id,stem,options,answer,analysis) VALUES (?,?,?,?,?,?)",
            [(course, pid, *q) for q in quiz],
        )
        for raw in getattr(page, "images", ()):
            if media.attach(db, course, pid, raw) is None:
                issue("unreadable_image")
        stats["pages"] += 1
        stats["questions"] += len(quiz)


def empty_stats():
    return dict.fromkeys(
        (
            "files",
            "pages",
            "questions",
            "duplicates",
            "oversize",
            "blocked",
            "skipped_noise",
            "missing_adapter",
            "issues",
            "ocr",
            "unchanged",
            "updated",
        ),
        0,
    )


def ingest(
    db,
    root,
    course,
    config=None,
    *,
    safe=None,
    verify_hash=False,
    progress=None,
    paper_source=False,
    tier_batch=None,
):
    from . import papers

    root = source_dir(db, root)
    if (
        safe is not None
        and type(safe) is not bool
        or type(verify_hash) is not bool
        or type(paper_source) is not bool
    ):
        raise ValueError("Expected boolean flags")
    cfg = (config or {}).get("ingest", {})
    limit = int(cfg.get("max_mb", 50) * 1024**2)
    rules = {k: re.compile(cfg.get(k + "_pattern", v), re.I) for k, v in RULES.items()}
    template = db.execute(
        "SELECT template FROM courses WHERE name=?", (course,)
    ).fetchone()[0]
    db.execute(
        "INSERT OR IGNORE INTO source_roots(course,root,safe) VALUES(?,?,?)",
        (course, str(root), int(bool(safe))),
    )
    rid, restricted = db.execute(
        "SELECT id,safe FROM source_roots WHERE course=? AND root=?",
        (course, str(root)),
    ).fetchone()
    if safe is None:
        safe = bool(restricted)
    elif safe != restricted:
        db.execute("UPDATE source_roots SET safe=? WHERE id=?", (safe, rid))
        db.execute("UPDATE bindings SET stamp='' WHERE root_id=?", (rid,))
    stats = empty_stats()

    def issue(reason):
        if not db.execute(
            "SELECT 1 FROM issues WHERE course=? AND path=? AND reason=?",
            (course, rel, reason),
        ).fetchone():
            db.execute("INSERT INTO issues VALUES (?,?,?)", (course, rel, reason))
        stats["issues"] += 1
        if reason.startswith("duplicate_"):
            stats["duplicates"] += 1
        if reason in ("oversize", "blocked", "missing_adapter"):
            stats[reason] += 1
        if reason == "blocked":
            stats["skipped_noise"] += 1

    scanned = 0
    rejected = set()
    for base, files, blocked, oversize in _scan(root, safe, limit):
        if blocked:
            # Keep the existing issues ledger without committing once per noise file.
            prefix = base.relative_to(root).as_posix() + "/" if base != root else ""
            db.executemany(
                """INSERT INTO issues SELECT :course,:path,'blocked'
                WHERE NOT EXISTS (
                    SELECT 1 FROM issues
                    WHERE course=:course AND path=:path AND reason='blocked'
                )""",
                (dict(course=course, path=prefix + name) for name in blocked),
            )
            for k in ("issues", "blocked", "skipped_noise"):
                stats[k] += len(blocked)
        for name in oversize:
            rel = (base / name).relative_to(root).as_posix()
            issue("oversize")
        for name, bank in sorted(files):
            if progress:
                db.commit()
                progress("scan", scanned, 0, name)
                db.execute("BEGIN IMMEDIATE")
            scanned += 1
            path = base / name
            rel = path.relative_to(root).as_posix()
            ext = path.suffix.lower()
            try:
                if (
                    linked(path)
                    or not path.is_file()
                    or not path.resolve().is_relative_to(root)
                ):
                    raise Notice("blocked")
                info = path.stat()
                if info.st_size > limit:
                    raise Notice("oversize")
                prior = db.execute(
                    "SELECT file_id,stamp FROM bindings WHERE root_id=? AND path=?",
                    (rid, rel),
                ).fetchone()
                stamp = _stamp(info)
                if prior and prior["stamp"] == stamp and not verify_hash:
                    if (
                        paper_source
                        and ext == ".pdf"
                        and not papers.is_answer(db, prior["file_id"])
                    ):
                        papers.seal_source(db, prior["file_id"], "paper")
                        material_tier.record(db, course, prior["file_id"], rel, "paper")
                    stats["unchanged"] += 1
                    continue
                with path.open("rb") as stream:
                    head = stream.read(8)
                    if safe and head.startswith((b"PK\x03\x04", b"%PDF-", OLE)):
                        raise Notice("blocked")
                    blob = head + stream.read(max(0, limit + 1 - len(head)))
                if len(blob) > limit:
                    raise Notice("oversize")
                if _stamp(path.stat()) != stamp:
                    raise Notice("changed_during_read")
                digest = sha256(blob).hexdigest()
                if digest in rejected:
                    raise Notice("duplicate_same")
                matches = dict(
                    db.execute("SELECT course,id FROM files WHERE hash=?", (digest,))
                )
                fid = matches.get(course)
                if not fid:
                    if matches:
                        issue("duplicate_cross")
                    # For an identified paper only probe the header and folio
                    # count here. PDF extraction itself belongs to the resumable
                    # split task, not a second full pass at folder-scan time.
                    if (
                        ext == ".pdf"
                        and blob.startswith(b"%PDF-")
                        and papers.detect(name, [], paper_source)
                    ):
                        parts = pdf(blob, probe=True)
                    elif ext in (".doc", ".ppt"):
                        parts = decode(blob, ext, source=root)
                    else:
                        parts = decode(blob, ext)
                    if not parts:
                        raise Notice("damaged")
                    if ext == ".log" or re.search(
                        r"日志|(?:^|[-_. ])log(?:[-_. ]|$)", name, re.I
                    ):
                        # Keep even a single structured log record; a bare word
                        # is still a fragment under the historical size limit.
                        line = parts[0].strip()
                        if len(line) < cfg.get("min_log_chars", 300) and not (
                            ext in SNIPPETS and re.search(r"[\s=:\[\],{}]", line)
                        ):
                            raise Notice("fragment")
            except Notice as ex:
                issue(str(ex))
                continue
            except ImportError:
                issue("missing_adapter")
                continue
            except Exception:
                issue("damaged")
                continue

            previous = prior["file_id"] if prior else None
            role = None
            if fid == previous and fid:
                stats["unchanged"] += 1
                if not paper_source:
                    if stamp != prior["stamp"]:
                        db.execute(
                            "UPDATE bindings SET stamp=? WHERE root_id=? AND path=?",
                            (stamp, rid, rel),
                        )
                    continue
            elif fid:
                issue("duplicate_same")
            else:
                fid = db.execute(
                    "INSERT INTO files(course,root,path,hash) VALUES(?,?,?,?)",
                    (course, str(root), rel, digest),
                ).lastrowid
                if safe:
                    db.execute("INSERT INTO text_only VALUES (?)", (fid,))
                before = stats["pages"]
                if ext == ".pdf" and blob.startswith(b"%PDF-"):
                    old = db.execute(
                        "SELECT role FROM paper_sources WHERE file_id=?", (previous,)
                    ).fetchone()
                    role = papers.detect(
                        name, parts, paper_source or (old and old[0] == "paper")
                    )
                if role:
                    # Do not pass unredacted pages through the lecture parser,
                    # even for a moment between import and splitting.
                    papers.register(db, course, fid, path, role, len(parts))
                    stats["pages"] += len(parts)
                else:
                    _save_pages(
                        db,
                        course,
                        fid,
                        path,
                        parts,
                        template,
                        cfg,
                        bank,
                        rules,
                        issue,
                        stats,
                    )
                if stats["pages"] == before:
                    rejected.add(digest)
                    db.execute("DELETE FROM files WHERE id=?", (fid,))
                    db.execute("DELETE FROM text_only WHERE file_id=?", (fid,))
                    continue
                stats["files"] += 1
            if paper_source and ext == ".pdf" and not papers.is_answer(db, fid):
                papers.seal_source(db, fid, "paper")
                role = "paper"
            material_tier.record(db, course, fid, rel, role, previous, tier_batch)
            if previous and previous != fid:
                stats["updated"] += 1
            db.execute(
                """INSERT INTO bindings VALUES(?,?,?,?) ON CONFLICT(root_id,path)
                        DO UPDATE SET file_id=excluded.file_id,stamp=excluded.stamp""",
                (rid, rel, fid, stamp),
            )
            if db.execute("DELETE FROM retired_files WHERE id=?", (fid,)).rowcount:
                db.execute(
                    """UPDATE page_maps SET applied=0
                    WHERE page_id IN (SELECT id FROM pages WHERE file_id=?)""",
                    (fid,),
                )
            _relink(db, previous, fid)
    if stats["questions"] or stats["updated"]:
        refresh_frequency(db, course)
    return stats


def refresh_frequency(db, course):
    db.execute(
        """WITH counts AS MATERIALIZED (
                SELECT id, count(*) OVER (PARTITION BY stem,options) AS appearances
                FROM active_questions WHERE course=? AND parent IS NULL AND label=''
            ) UPDATE questions SET frequency=appearances
            FROM counts WHERE questions.id=counts.id AND frequency!=appearances""",
        (course,),
    )
