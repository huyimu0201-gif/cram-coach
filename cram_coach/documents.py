"""Read static Office documents, literal text snippets and PDF pages."""

from contextlib import closing
from functools import lru_cache
from io import BytesIO
import os
from pathlib import Path
import posixpath
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory, TemporaryFile
from threading import RLock
from urllib.parse import unquote
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from .media import MAX_PIXELS

# PDFium requires serialization, including concurrent preview and ingest calls.
PDF_LOCK = RLock()


class Page(str):
    """Keep the v3 text adapter interface and carry metadata alongside each folio."""

    def __new__(cls, body, images=(), heading="", ocr=False):
        value = super().__new__(cls, body)
        value.images = list(dict.fromkeys(images))
        value.heading = heading
        value.ocr = ocr
        return value


def legacy_office(blob, ext, source):
    """Read only the text stream with an installed, non-interactive extractor.

    Never launch an Office application, shell or file association. Only a copy
    with a fixed name is visible in the converter's working directory.
    """
    tool, options = {
        ".doc": ("antiword", ["-m", "UTF-8.txt", "-w", "0"]),
        ".ppt": ("catppt", ["-d", "utf-8"]),
    }[ext]
    executable = shutil.which(tool)
    if not executable or not Path(executable).is_absolute():
        raise ImportError(tool)
    program = Path(executable).resolve()
    if (
        (os.name == "nt" and program.suffix.lower() != ".exe")
        or program.parent == Path.cwd().resolve()
        or (source is not None and program.is_relative_to(source))
    ):
        raise ImportError(tool)
    with TemporaryDirectory() as work, TemporaryFile() as output:
        name = "source" + ext
        (Path(work) / name).write_bytes(blob)
        subprocess.run(
            [str(program), *options, name],
            cwd=work,
            shell=False,
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            stdout=output,
            check=True,
            timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        output.seek(0)
        limit = 16 * 1024**2
        raw = output.read(limit + 1)
        if len(raw) > limit or b"\0" in raw:
            raise ValueError("Invalid converted document")
    text = raw.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    return [
        Page(part)
        for page in text.split("\f")
        for part in _segments(page)
        if part.strip()
    ]


def snippets(text):
    """Preserve source lines and indentation. Do not interpret markup or run code."""
    pages = []
    start = 0
    while start < len(text):
        end = start + 6000
        if end < len(text):
            end = text.rfind("\n", start, end) + 1 or end
        part = text[start:end]
        if part.strip():
            pages.append(Page(part))
        start = end
    return pages


def _xml(package, path):
    raw = package.read(path)
    if b"<!DOCTYPE" in raw.replace(b"\0", b""):
        raise ValueError("Unsupported XML document type")
    return ET.fromstring(raw)


def _tag(node):
    return node.tag.rsplit("}", 1)[-1]


def _attr(node, key, default=""):
    if node is not None:
        for k, value in node.attrib.items():
            if k.rsplit("}", 1)[-1] == key:
                return value
    return default


def _relations(package, path):
    """Resolve references strictly inside this archive, never follow URLs or links."""
    folder, filename = posixpath.split(path)
    source = posixpath.join(folder, "_rels", filename + ".rels")
    if source not in package.NameToInfo:
        return {}
    rels = {}
    for rel in _xml(package, source):
        if rel.get("TargetMode", "Internal") != "Internal":
            continue
        target = unquote(rel.get("Target", ""))
        name = posixpath.normpath(posixpath.join(folder, target)).lstrip("/")
        if not name.startswith("../") and name in package.NameToInfo:
            rels[rel.get("Id")] = (rel.get("Type", "").rsplit("/", 1)[-1], name)
    return rels


def _pictures(node, rels, read):
    for shape in node.iter():
        if _tag(shape) not in ("blip", "imagedata"):
            continue
        key = _attr(shape, "embed") or _attr(shape, "id")
        kind, name = rels.get(key, ("", ""))
        if kind == "image":
            yield read(name)


def _paragraph(node):
    fields = []
    for item in node.iter():
        tag = _tag(item)
        if tag == "t":
            fields.append(item.text or "")
        elif tag == "tab":
            fields.append("\t")
        elif tag == "br":
            fields.append("\f" if _attr(item, "type") == "page" else "\n")
    return "".join(fields).strip(" \r\n\t")


def _lines(node):
    """Descend groups and graphic frames, keeping each table row on one line."""
    tag = _tag(node)
    if tag == "p":
        text = _paragraph(node)
        if text:
            yield text
    elif tag == "tr":
        cells = [" ".join(_lines(cell)) for cell in node if _tag(cell) == "tc"]
        if any(cells):
            yield " | ".join(cells)
    else:
        for child in node:
            yield from _lines(child)


def _styles(package):
    styles = {}
    if "word/styles.xml" in package.NameToInfo:
        for style in _xml(package, "word/styles.xml").findall("{*}style"):
            key = _attr(style, "styleId")
            number = _attr(style.find("{*}pPr/{*}outlineLvl"), "val")
            name = _attr(style.find("{*}name"), "val")
            if re.fullmatch("[0-8]", number):
                styles[key] = int(number) + 1
            elif match := re.fullmatch(r"(?:heading|标题)\s*([1-9])", name, re.I):
                styles[key] = int(match[1])
    return styles


def _segments(text, limit=1800):
    """Break oversized paragraphs on a sentence boundary where possible."""
    start = 0
    while len(text) - start > limit:
        split = (
            max(
                text.rfind(c, start + limit // 2, start + limit)
                for c in "。！？；.!?\n"
            )
            + 1
        )
        end = split or start + limit
        yield text[start:end]
        start = end
    if start < len(text):
        yield text[start:]


def _heading_level(node, styles):
    style = _attr(node.find("{*}pPr/{*}pStyle"), "val")
    outline = _attr(node.find("{*}pPr/{*}outlineLvl"), "val")
    if re.fullmatch("[0-8]", outline):
        return int(outline) + 1
    if style in styles:
        return styles[style]
    if match := re.fullmatch(r"(?:heading|标题)\s*([1-9])", style, re.I):
        return int(match[1])
    if _tag(node) != "p":
        return None
    # Course packs converted from a PDF often have no heading styles.
    line = _paragraph(node)
    if len(line) <= 90 and not re.search(r"[。！？!?；;]", line):
        if match := re.match(
            r"^第\s*[0-9零〇一二三四五六七八九十百千两]+\s*([篇章节])", line
        ):
            return {"篇": 0, "章": 1, "节": 2}[match[1]]
        if re.match(r"^chapter\s+\d+\b", line, re.I):
            return 1
        if match := re.match(r"^(\d+(?:\.\d+){1,5})\s+\S", line):
            return match[1].count(".") + 1
    return None


def word(blob):
    pages, lines, images = [], [], []
    headings = {}
    length = 0

    def flush():
        nonlocal length
        if lines or images:
            pages.append(
                Page(
                    "\n".join(lines),
                    images,
                    " / ".join(headings.values()),
                    bool(images) and not lines,
                )
            )
            lines.clear()
            images.clear()
            length = 0

    with ZipFile(BytesIO(blob)) as package:
        path = "word/document.xml"
        styles = _styles(package)
        rels = _relations(package, path)
        read = lru_cache(maxsize=None)(package.read)
        for node in _xml(package, path).find("{*}body"):
            level = _heading_level(node, styles)
            if node.find("{*}pPr/{*}pageBreakBefore") is not None:
                flush()
            for line in _lines(node):
                if level is not None and line.strip():
                    flush()
                    headings = {k: v for k, v in headings.items() if k < level}
                    headings[level] = line.strip()[:200]
                for i, part in enumerate(line.split("\f")):
                    if i:
                        flush()
                    for segment in _segments(part):
                        if length + len(segment) > 1800:
                            flush()
                        lines.append(segment)
                        length += len(segment) + 1
            images.extend(_pictures(node, rels, read))
    flush()
    return pages


def _slide_order(package):
    path = "ppt/presentation.xml"
    rels = _relations(package, path)
    order = []
    for slide in _xml(package, path).findall("{*}sldIdLst/{*}sldId"):
        for key in slide.attrib.values():
            kind, name = rels.get(key, ("", ""))
            if kind == "slide":
                order.append(name)
                break
    return order or sorted(
        (p for p in package.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", p)),
        key=lambda p: int(re.search(r"\d+", p)[0]),
    )


def slides(blob):
    pages = []
    with ZipFile(BytesIO(blob)) as package:
        read = lru_cache(maxsize=None)(package.read)
        for path in _slide_order(package):
            tree = _xml(package, path)
            rels = _relations(package, path)
            lines = list(_lines(tree))
            pictures = list(_pictures(tree, rels, read))
            heading = ""
            for shape in tree.findall(".//{*}sp"):
                if _attr(shape.find(".//{*}ph"), "type") in ("title", "ctrTitle"):
                    heading = " ".join(_lines(shape))[:200]
                    break
            for kind, name in rels.values():
                if kind != "notesSlide":
                    continue
                notes = _xml(package, name)
                text = []
                for shape in notes.findall(".//{*}spTree/*"):
                    if _attr(shape.find(".//{*}ph"), "type") not in (
                        "sldImg",
                        "sldNum",
                        "dt",
                        "ftr",
                        "hdr",
                    ):
                        text.extend(_lines(shape))
                if text:
                    lines.extend(["【演讲者备注】", *text])
                pictures.extend(_pictures(notes, _relations(package, name), read))
            pages.append(
                Page("\n".join(lines), pictures, heading, not lines and bool(pictures))
            )
    return pages


def _read_columns(boxes, width, layout=None):
    """Top-down bands, then left column before right when there is a gutter."""
    rows = []
    for x, b, r, t, text in sorted(boxes, key=lambda v: (-v[3], v[0])):
        if not rows or abs(t - rows[-1][0][3]) > max(2, (t - b) * 0.45):
            rows.append([])
        rows[-1].append((x, b, r, t, text))

    def render(row):
        result = ""
        end = None
        for x, b, r, t, text in sorted(row):
            if end is not None and x - end > max(1, (t - b) * 0.18):
                result += " "
            result += text
            end = r
        if layout is not None:
            layout.append(
                (
                    min(item[0] for item in row),
                    min(item[1] for item in row),
                    max(item[2] for item in row),
                    max(item[3] for item in row),
                )
            )
        return result.strip()

    left, right, result = [], [], []
    center = width / 2
    for row in [*rows, []]:
        a = [item for item in row if item[2] < center - width * 0.01]
        b = [item for item in row if item[0] > center + width * 0.01]
        if row and len(a) + len(b) == len(row):
            if a:
                left.append(a)
            if b:
                right.append(b)
            continue
        # Avoid interpreting single split lines (e.g. a formula) as columns.
        if min(len(left), len(right)) < 2:
            result.extend(
                render(items) for items in sorted(left + right, key=lambda v: -v[0][3])
            )
        else:
            result.extend(render(items) for items in left + right)
        left.clear()
        right.clear()
        if row:
            result.append(render(row))
    return "\n".join(result)


def _pdf_text(page, pdfium, layout=None):
    with closing(page.get_textpage()) as text:
        plain = text.get_text_bounded().replace("\r\n", "\n").strip()
        if not plain or page.get_rotation():
            return plain
        try:
            boxes = []
            for obj in page.get_objects(
                filter=[pdfium.raw.FPDF_PAGEOBJ_TEXT], textpage=text
            ):
                # Nested forms have a separate coordinate system. Preserve the
                # engine's reading order in that case or if it has richer text.
                if obj.level:
                    return plain
                value = obj.extract()
                if value.strip():
                    boxes.append((*obj.get_bounds(), value))
            bounds = [] if layout is not None else None
            ordered = _read_columns(boxes, page.get_width(), bounds)
            if len("".join(ordered.split())) >= len("".join(plain.split())):
                if bounds is not None and len(ordered.splitlines()) == len(bounds):
                    layout.extend(bounds)
                return ordered
        except (AttributeError, TypeError, ValueError, pdfium.PdfiumError):
            pass
        return plain


def pdf(blob, *, probe=False):
    import pypdfium2 as pdfium

    pages = []
    remaining = 128 * 1024**2
    with PDF_LOCK, pdfium.PdfDocument(blob) as doc:
        if probe and len(doc):
            with closing(doc[0]) as first:
                return [_pdf_text(first, pdfium)] + [""] * (len(doc) - 1)
        for n in range(len(doc)):
            with closing(doc[n]) as page:
                text = _pdf_text(page, pdfium)
                pictures = []
                has_image = False
                for obj in page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE]):
                    has_image = True
                    try:
                        w, h = obj.get_px_size()
                        if max(w, h) > 8192 or w * h > MAX_PIXELS or remaining <= 0:
                            continue
                        out = BytesIO()
                        bitmap = obj.get_bitmap()
                        try:
                            bitmap.to_pil().save(out, format="PNG")
                        finally:
                            del bitmap
                        if out.tell() <= remaining:
                            pictures.append(out.getvalue())
                            remaining -= out.tell()
                    except (ValueError, OSError, pdfium.PdfiumError):
                        continue
                count = sum(c.isalnum() for c in text)
                ocr = (
                    not count
                    or (has_image and count < 40)
                    or text.count("\ufffd") > count / 4
                )
                pages.append(Page(text, pictures, ocr=ocr))
    return pages
