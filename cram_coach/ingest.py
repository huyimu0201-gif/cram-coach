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


TEXT = {".md", ".txt", ".csv", ".json", ".log"}
DOCUMENT = {".pdf", ".pptx", ".docx"}
BLOCKED = set(
    ".iso .exe .zip .rar .e01 .vmdk .db .sqlite .sqlite3 .7z .tar .gz .img .raw .vhd .vhdx .dmg .dll .msi".split()
)
PAGE = r"^##[ \t]+(?:第[ \t]*(\d+)[ \t]*页|Page[ \t]+(\d+))[^\n]*$"
RULES = {
    "question": r"^(?:(?:题干|题目|问题|Q(?:uestion)?\b)\s*[:：]|(?:第\s*)?\d{1,5}(?:题|[.、．)）]))\s*[:：]?\s*(.*)",
    "option": r"^([A-H])\s*[.、．)）:：]\s*(.+)",
    "answer": r"^(?:【?(?:参考|标准|正确)?答案】?|Answer)\s*[:：]?\s*(.*)",
    "analysis": r"^(?:【?(?:答案)?解析】?|解答|Explanation|Analysis)\s*[:：]?\s*(.*)",
}


class Notice(Exception):
    """Reason code safe to expose without including exception text."""


def pdf(blob):
    if re.search(rb"/Encrypt\b", blob):
        raise Notice("encrypted")
    if b"%%EOF" not in blob or not re.match(rb"%PDF-\d\.\d", blob):
        raise Notice("damaged")
    from pypdf import PdfReader

    reader = PdfReader(BytesIO(blob))
    if reader.is_encrypted:
        raise Notice("encrypted")
    return [page.extract_text() or "" for page in reader.pages]


def word(blob):
    from docx import Document

    doc = Document(BytesIO(blob))
    lines = [p.text for p in doc.paragraphs]
    lines.extend(
        " | ".join(c.text for c in row.cells) for t in doc.tables for row in t.rows
    )
    return ["\n".join(lines)]


def slides(blob):
    from pptx import Presentation

    return [
        "\n".join(s.text for s in slide.shapes if s.has_text_frame)
        for slide in Presentation(BytesIO(blob)).slides
    ]


ADAPTERS = {"pdf": pdf, "word/document.xml": word, "ppt/presentation.xml": slides}


def decode(blob, ext):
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
    elif blob.startswith(bytes.fromhex("D0CF11E0A1B11AE1")):
        raise Notice(
            "encrypted"
            if "EncryptedPackage".encode("utf-16le") in blob
            else "unsupported"
        )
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
        return [text.replace("\r\n", "\n").replace("\r", "\n")]
    else:
        raise Notice("damaged")
    return ADAPTERS[kind](blob)


def split_pages(parts, cfg):
    """Read scalar front matter and preserve explicit (possibly nonconsecutive) folios."""
    if not parts:
        raise Notice("damaged")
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


def table_questions(lines):
    header = None
    for line in lines:
        if line.count("|") < 2:
            header = None
            continue
        row = cells(line)
        if any(
            re.fullmatch(r"(?:标准|正确|参考)?答案|Answer", x, re.I) for x in row
        ) or (
            any(re.fullmatch("题干|题目|问题|question|stem", x, re.I) for x in row)
            and any(re.fullmatch("(?:选项)?A|选项", x, re.I) for x in row)
        ):
            header = row
            continue
        if (
            not header
            or len(row) != len(header)
            or all(re.fullmatch(r"[-: ]*", x) for x in row)
        ):
            continue
        stem = answer = analysis = ""
        options = []
        for name, value in zip(header, row):
            if re.search(r"题干|题目|问题|question|stem", name, re.I):
                stem = value
            elif re.fullmatch(r"(?:标准|正确|参考)?答案|Answer", name, re.I):
                answer = value
            elif re.search(r"解析|解释|说明|analysis|explanation", name, re.I):
                analysis = value
            elif match := re.fullmatch(r"(?:选项)?([A-H])(?:选项)?", name, re.I):
                if value:
                    options.append(match[1] + ". " + value)
            elif name == "选项":
                options.append(value)
        if not stem and len(row) > 3 and "答案" in header[3]:
            stem = row[2]
        if stem:
            yield stem, "\n".join(options), answer, analysis


def questions(body, rules, bank):
    lines = [
        re.sub(r"^(?:#+|[-*])\s+", "", line.strip().replace("**", ""))
        for line in body.splitlines()
    ]
    rows = list(table_questions(lines))
    if rows:
        lines = [x for x in lines if x.count("|") < 2]
    item = None
    field = 0

    def finish():
        if item and item[0] and (bank or item[1] or item[2]):
            rows.append(tuple("\n".join(lines).strip() for lines in item))

    for line in lines:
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


def anchor_for(body, template, title, cfg):
    defaults = {
        "stem_formula": r"=|公式|定理|theorem|∑|≈",
        "domain_anchor": r"第.{1,8}条|GB[-/ ]|步骤|命令|→|流程|rule|command",
    }
    pattern = cfg.get("anchors", {}).get(template, defaults.get(template, r"^#"))
    for line in body.splitlines():
        if re.search(pattern, line, re.I):
            return line.strip()[:240]
    return title


def linked(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def ingest(db, root, course, config=None, *, safe=False):
    root = Path(root).expanduser().absolute()
    if linked(root) or not root.is_dir():
        raise ValueError("Expected a regular source directory")
    root = root.resolve()
    data = Path(db.execute("pragma database_list").fetchone()[2]).parent.resolve()
    if data.is_relative_to(root):
        raise ValueError("Keep the data directory outside the course")
    cfg = (config or {}).get("ingest", {})
    limit = int(cfg.get("max_mb", 50) * 1024**2)
    rules = {k: re.compile(cfg.get(k + "_pattern", v), re.I) for k, v in RULES.items()}
    template = db.execute(
        "select template from courses where name=?", (course,)
    ).fetchone()[0]
    stats = dict.fromkeys(
        (
            "files",
            "pages",
            "questions",
            "duplicates",
            "oversize",
            "blocked",
            "issues",
            "ocr",
        ),
        0,
    )

    def issue(reason):
        db.execute("insert into issues values (?,?,?)", (course, rel, reason))
        stats["issues"] += 1
        if reason.startswith("duplicate_"):
            stats["duplicates"] += 1
        if reason in ("oversize", "blocked"):
            stats[reason] += 1

    for folder, dirs, names in os.walk(root):
        base = Path(folder)
        for name in list(dirs):
            path = base / name
            if name in {".git", ".venv", "__pycache__"} or linked(path):
                rel = path.relative_to(root).as_posix()
                issue("blocked")
                dirs.remove(name)
        dirs.sort()
        for name in sorted(names):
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
                if path.stat().st_size > limit:
                    raise Notice("oversize")
                if ext in BLOCKED or ext not in TEXT | DOCUMENT:
                    raise Notice("blocked")
                relative = root.name + "/" + rel
                bank = "题库" in relative or "question" in relative.lower()
                if safe and (
                    ext not in {".md", ".txt"}
                    or not (bank or "_知识库md" in (root.name + "/" + rel))
                ):
                    raise Notice("blocked")
                with path.open("rb") as stream:
                    head = stream.read(8)
                    if safe and head.startswith(
                        (b"PK\x03\x04", b"%PDF-", bytes.fromhex("D0CF11E0A1B11AE1"))
                    ):
                        raise Notice("blocked")
                    blob = head + stream.read(max(0, limit + 1 - len(head)))
                if len(blob) > limit:
                    raise Notice("oversize")
                digest = sha256(blob).hexdigest()
                matches = {
                    r[0]
                    for r in db.execute(
                        "select course from files where hash=?", (digest,)
                    )
                }
                if course in matches:
                    raise Notice("duplicate_same")
                if matches:
                    issue("duplicate_cross")
                meta, pages = split_pages(decode(blob, ext), cfg)
                if (
                    ext == ".log"
                    or re.search(r"日志|(?:^|[-_. ])log(?:[-_. ]|$)", name, re.I)
                ) and len(blob.decode("utf8", "ignore").strip()) < cfg.get(
                    "min_log_chars", 300
                ):
                    raise Notice("fragment")
            except Notice as ex:
                issue(str(ex))
                continue
            except ImportError:
                issue("missing_adapter")
                continue
            except Exception:
                # Optional binary parsers have independent, version-specific errors.
                issue("damaged")
                continue

            fid = db.execute(
                "insert into files(course,root,path,hash) values (?,?,?,?)",
                (course, str(root), rel, digest),
            ).lastrowid
            stats["files"] += 1
            if safe:
                db.execute("INSERT INTO text_only VALUES (?)", (fid,))
            title = (
                meta["title"]
                or Path(meta["source"].replace("\\", "/")).stem
                or path.stem
            )
            ocr = int(
                meta["ocr"].lower()
                not in {"", "false", "0", "no", "否", "none", "null"}
            )
            for num, text in pages:
                text = text.strip()
                compact = "".join(text.split())
                if len(compact) < 40:
                    issue("low_density")
                    stats["ocr"] += 1
                counts = Counter(
                    line.strip()
                    for line in text.splitlines()
                    if len(line.strip()) >= 12
                )
                duplicated = sum(
                    len(line) * (count - 1)
                    for line, count in counts.items()
                    if count >= 4
                )
                if (
                    len(compact) >= 40 and compact in (compact + compact)[1:-1]
                ) or duplicated > len(text) / 2:
                    issue("repeated_layer")
                    continue
                explicit = re.search(r"(?im)^\s*(?:Anchor|锚点)\s*[:：]\s*(.+)$", text)
                quiz = questions(text, rules, bank)
                if quiz:
                    text = "\n".join(f"{q[0]}\n{q[1]}" for q in quiz)
                anchor = (
                    explicit[1][:240]
                    if explicit
                    else anchor_for(text, template, title, cfg)
                )
                pid = db.execute(
                    "insert into pages(course,file_id,filename,num,title,body,ocr,anchor) values (?,?,?,?,?,?,?,?)",
                    (course, fid, name, num, title, text, ocr, anchor),
                ).lastrowid
                db.execute(
                    "insert into idx(rowid,title,anchor,body) values (?,?,?,?)",
                    (pid, title, anchor, text),
                )
                db.executemany(
                    "insert into questions(course,page_id,stem,options,answer,analysis) values (?,?,?,?,?,?)",
                    [(course, pid, *q) for q in quiz],
                )
                stats["pages"] += 1
                stats["questions"] += len(quiz)
    if stats["questions"]:
        db.execute(
            """
            WITH counts AS MATERIALIZED (
                SELECT id, count(*) OVER (PARTITION BY stem,options) AS appearances
                FROM questions WHERE course=? AND parent IS NULL AND label=''
            )
            UPDATE questions SET frequency=appearances
            FROM counts WHERE questions.id=counts.id
        """,
            (course,),
        )
    return stats
