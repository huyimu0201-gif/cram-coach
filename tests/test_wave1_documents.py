"""Synthetic Office, image and PDF documents. Never contact a real model."""

from contextlib import closing
from io import BytesIO
import json
import os
from threading import Event
from zipfile import ZipFile

from PIL import Image, PngImagePlugin
import pytest

from cram_coach import db, documents, material_tier, media, providers, search, service


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    for key in os.environ.copy():
        if key.startswith(("CRAM_COACH_", "NAIWA_COACH_")):
            monkeypatch.delenv(key)
    monkeypatch.setenv("CRAM_COACH_EMBEDDING_PROVIDER", "offline")
    monkeypatch.setenv("CRAM_COACH_VISION", "true")
    monkeypatch.setenv("CRAM_COACH_VISION_PROVIDER", "local")
    monkeypatch.setattr(providers, "run", lambda *a, **kw: pytest.fail("model call"))


def package(**files):
    buffer = BytesIO()
    with ZipFile(buffer, "w") as z:
        for path, body in files.items():
            z.writestr(path, body)
    return buffer.getvalue()


def run(text):
    return f"<m:r><m:t>{text}</m:t></m:r>"


def test_omml_nested_structures_in_docx_and_pptx(tmp_path):
    inline = f"<m:oMath>{run('F=ma')}</m:oMath>"
    sub = f"""<m:sSubSup><m:e>{run("x")}</m:e>
        <m:sub>{run("i")}</m:sub><m:sup>{run("2")}</m:sup></m:sSubSup>"""
    frac = f"""<m:oMathPara><m:oMath>
        <m:f><m:num><m:rad><m:deg>{run("3")}</m:deg><m:e>{sub}</m:e></m:rad></m:num>
        <m:den>{run("2")}</m:den></m:f>
        </m:oMath></m:oMathPara>"""
    xml = f"""<document xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <body><p><t>动力学</t>{inline}<t>公式</t></p>
        <tbl><tr><tc><p><t>结果</t></p></tc><tc><p>{frac}</p></tc></tr></tbl>
        </body></document>"""
    word = package(**{"word/document.xml": xml})
    expected = r"$$\frac{\sqrt[3]{x_{i}^{2}}}{2}$$"
    assert documents.word(word) == ["动力学$F=ma$公式\n结果 | " + expected]
    slide = f"""<sld xmlns:m="urn:math" xmlns:a14="urn:drawing">
        <sp><p><t>加速度</t><a14:m>{inline}</a14:m></p></sp>
        <AlternateContent><Choice><a14:m>{frac}</a14:m></Choice>
        <Fallback><p><t>duplicate equation</t></p></Fallback></AlternateContent></sld>"""
    powerpoint = package(
        **{"ppt/presentation.xml": "<presentation/>", "ppt/slides/slide1.xml": slide}
    )
    assert documents.slides(powerpoint) == ["加速度$F=ma$\n" + expected]
    src, data = tmp_path / "docs", tmp_path / "db"
    src.mkdir()
    (src / "lesson.docx").write_bytes(word)
    (src / "slide.pptx").write_bytes(powerpoint)
    loaded = service.handle(data, "ingest", "M", path=src)
    assert loaded["pages"] == 2
    result = service.handle(data, "search", "M", query="sqrt")
    assert len(result["results"]) == 2
    assert all(expected in hit["excerpt"] for hit in result["results"])


def test_omml_operators_matrix_delimiters_and_long_equation():
    matrix = "".join(
        "<m:mr>" + "".join(f"<m:e>{run(n)}</m:e>" for n in row) + "</m:mr>"
        for row in ("12", "34")
    )
    source = f"""<document xmlns:m="urn:math"><body>
        <m:oMathPara><m:oMath><m:nary>
        <m:naryPr><m:chr m:val="∑"/></m:naryPr>
        <m:sub>{run("i=1")}</m:sub><m:sup>{run("n")}</m:sup>
        <m:e><m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>
        <m:e><m:m>{matrix}</m:m></m:e></m:d></m:e>
        </m:nary></m:oMath></m:oMathPara></body></document>"""
    (page,) = documents.word(package(**{"word/document.xml": source}))
    assert (
        page
        == r"$$\sum_{i=1}^{n} \left[\begin{matrix}1 & 2 \\ 3 & 4\end{matrix}\right]$$"
    )
    long = "$$" + "x+" * 1100 + "y$$"
    parts = list(documents._segments("preface " + long + " end"))
    assert long in parts and "".join(parts) == "preface " + long + " end"


def test_pdf_asymmetric_columns_table_and_spanning_bands():
    boxes = [
        (20, 780, 610, 790, "Header"),
        (225, 750, 610, 760, "R1"),
        (20, 750, 190, 760, "L1"),
        (225, 730, 610, 740, "R2"),
        (20, 730, 198, 740, "L2"),
        (20, 690, 610, 700, "Section"),
        (20, 670, 66, 680, "Name"),
        (210, 670, 250, 680, "Unit"),
        (400, 670, 448, 680, "Value"),
        (20, 650, 60, 660, "Mass"),
        (210, 650, 240, 660, "kg"),
        (400, 650, 414, 660, "3"),
    ]
    bounds = []
    text = documents._read_columns(boxes, 640, bounds)
    assert text.splitlines() == [
        "Header",
        "L1",
        "L2",
        "R1",
        "R2",
        "Section",
        "Name | Unit | Value",
        "Mass | kg | 3",
    ]
    assert len(bounds) == 8 and bounds[-1] == (20, 650, 414, 660)
    triples = [
        (x, y, x + 124, y + 10, f"{label}{i}")
        for i, y in enumerate((770, 730, 690))
        for x, label in ((40, "L"), (212, "M"), (448, "R"))
    ]
    assert documents._read_columns(triples, 640).splitlines() == [
        f"{label}{i}" for label in "LMR" for i in range(3)
    ]


def test_pdf_native_two_cell_question_table_keeps_answers_private(tmp_path):
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    folder, data = tmp_path / "pdf", tmp_path / "data"
    folder.mkdir()
    writer = PdfWriter()
    page = writer.add_blank_page(612, 792)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F"): font})}
    )
    stream = DecodedStreamObject()
    stream.set_data(
        b"BT /F 12 Tf 30 700 Td (Question) Tj ET\nBT /F 12 Tf 300 700 Td (Answer) Tj ET\n"
        b"BT /F 12 Tf 30 680 Td (Calculate area) Tj ET\nBT /F 12 Tf 300 680 Td (HIDDEN) Tj ET"
    )
    page[NameObject("/Contents")] = writer._add_object(stream)
    with (folder / "workbook.pdf").open("wb") as f:
        writer.write(f)
    result = service.handle(data, "ingest", "A", path=folder)
    assert result["questions"] == 1
    with closing(db.connect(data)) as conn:
        assert tuple(conn.execute("SELECT stem,answer FROM questions").fetchone()) == (
            "Calculate area",
            "HIDDEN",
        )
        assert search.search(conn, "A", "area")
        assert not search.search(conn, "A", "HIDDEN")
    # Reclassifying it as a sealed paper must not attach a picture of the
    # adjacent answer cell, nor move that cell into the public stem text.
    result = service.handle(data, "paper_split", "A", file_id=1)
    assert result["questions"] == 1
    with closing(db.connect(data)) as conn:
        assert tuple(
            conn.execute("SELECT stem,answer FROM active_questions").fetchone()
        ) == ("Calculate area", "HIDDEN")
        assert search.search(conn, "A", "area")
        assert not search.search(conn, "A", "HIDDEN")
        assert not conn.execute("SELECT 1 FROM question_images").fetchone()


def test_structured_tier_samples_include_late_signals_and_hide_keys(
    tmp_path, monkeypatch
):
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES('A')")
        conn.execute("INSERT INTO files(id,course,path) VALUES(1,'A','overview.pdf')")
        conn.executemany(
            """INSERT INTO pages(course,file_id,num,body) VALUES('A',1,?,?)""",
            [
                (1, "综合课程封面" * 90),
                (2, "目 录 第一章 第二章"),
                (4, "教材正文" * 400 + "期末复习重点：动量守恒\n答案：HIDDEN"),
                (5, "封存试题 PRIVATEKEY"),
                (6, "附录"),
            ],
        )
        conn.execute("INSERT INTO paper_sealed VALUES(4,1)")
        material_tier.record(conn, "A", 1, "overview.pdf", None)
        conn.commit()
        assert conn.execute("SELECT tier FROM file_tiers").fetchone()[0] == "T0"
        sent = []

        def fake(data, task, payload, *args, **options):
            sent.extend(payload["files"])
            return {"provider": "offline"}

        monkeypatch.setattr(providers, "run", fake)
        material_tier.review(conn, tmp_path, "A", [(1, "overview.pdf")])
        samples = sent[0]["samples"]
        assert {s["section"] for s in samples} == {"cover", "contents", "key", "end"}
        assert "动量守恒" in sent[0]["summary"]
        assert "PRIVATEKEY" not in str(sent) and "HIDDEN" not in str(sent)
        assert all(len(s["text"]) <= 180 for s in samples)


def test_neutral_book_samples_middle_and_excludes_inline_keys(tmp_path):
    with closing(db.connect(tmp_path)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES('A')")
        conn.executemany(
            """INSERT INTO pages(course,file_id,num,body) VALUES('A',1,?,?)""",
            enumerate(
                ("封面", "引言", "傅里叶级数 参考答案：PRIVATE", "代数", "索引"), 1
            ),
        )
        sample = material_tier.sample(conn, "A", 1)
        assert [entry["page"] for entry in sample["samples"]] == [1, 3, 5]
        assert "PRIVATE" not in str(sample) and "傅里叶级数" in sample["summary"]
        assert len(sample["summary"]) <= 300


def test_scan_hash_cache_consent_and_public_question_text(tmp_path, monkeypatch):
    folder, data = tmp_path / "slides", tmp_path / "library"
    folder.mkdir()
    for i in range(2):
        metadata = PngImagePlugin.PngInfo()
        metadata.add_text("Note", f"private note {i}")
        Image.new("RGB", (96, 120), "navy").save(folder / f"{i}.png", pnginfo=metadata)
    first = service.handle(
        data, "ingest", "A", path=folder, recognize_scans=True, offline=True
    )
    assert first["pages"] == first["ocr"] == 2
    assert "scan_recognition" not in first
    calls = []

    def fake(path, task, material, cancel, *, image, **opts):
        with closing(db.connect(data)) as writer:
            writer.execute("BEGIN IMMEDIATE")
        assert task == "page_recognize" and b"private note" not in image[1]
        calls.append(task)
        text = "Q: Calculate angular momentum\nA. Red\nB. Blue\nAnswer: SEALEDKEY"
        return dict(provider="local", text=json.dumps(dict(text=text)))

    monkeypatch.setattr(providers, "run", fake)
    indexed = service.handle(data, "index", "A", recognize_scans=True)
    assert indexed["scan_recognition"] == dict(
        pending=0, recognized=2, cached=1, failed=0, questions=2
    )
    assert len(service.handle(data, "search", "A", query="momentum")["results"]) == 2
    with pytest.raises(LookupError):
        service.handle(data, "search", "A", query="SEALEDKEY")
    assert "SEALEDKEY" not in service.model(data, "page_recognize", "A", id=1)["text"]
    with closing(db.connect(data)) as conn:
        assert search.page(conn, "A", 1)["media"] == []
        with pytest.raises(LookupError):
            media.read(conn, "A", 1)
    assert "scan_recognition" not in service.handle(
        data, "index", "A", recognize_scans=True
    )
    assert calls == ["page_recognize"]


def test_ai_index_recognizes_an_image_question_in_one_request(tmp_path, monkeypatch):
    folder, data = tmp_path / "images", tmp_path / "library"
    folder.mkdir()
    files = {
        "ppt/presentation.xml": "<presentation/>",
        "ppt/slides/slide1.xml": """<sld><sp><p><t>第 1 题</t></p></sp>
            <pic><blip embed="a"/></pic><pic><blip embed="b"/></pic></sld>""",
        "ppt/slides/_rels/slide1.xml.rels": """<Relationships>
            <Relationship Id="a" Type="image" Target="../media/a.png"/>
            <Relationship Id="b" Type="image" Target="../media/b.png"/>
            </Relationships>""",
    }
    for name, color in [("a", "blue"), ("b", "red")]:
        raw = BytesIO()
        Image.new("RGB", (100, 100), color).save(raw, format="PNG")
        files[f"ppt/media/{name}.png"] = raw.getvalue()
    (folder / "quiz.pptx").write_bytes(package(**files))
    monkeypatch.setenv("CRAM_COACH_VISION", "false")
    off = service.handle(data, "ingest", "A", path=folder, recognize_scans=True)
    assert off["scan_recognition"]["code"] == "vision_unavailable"
    seen = []

    def model(data, task, material, event, **options):
        if task == "index":
            return {"provider": "offline"}
        seen.append(task)
        with Image.open(BytesIO(options["image"][1])) as image:
            assert image.getpixel((20, 20))[:3] == (0, 0, 255)
            assert image.getpixel((120, 20))[:3] == (255, 0, 0)
        return dict(
            provider="local", text='{"text":"Q: Find the angular acceleration."}'
        )

    monkeypatch.setenv("CRAM_COACH_VISION", "true")
    monkeypatch.setattr(providers, "run", model)
    result = service.handle(data, "index", "A", index_mode="ai")
    assert result["scan_recognition"]["recognized"] == 1
    assert seen == ["page_recognize"]
    assert service.handle(data, "search", "A", query="acceleration")["results"]


def test_unnumbered_image_with_inline_answer_hides_the_original(tmp_path, monkeypatch):
    folder, data = tmp_path / "images", tmp_path / "library"
    folder.mkdir()
    Image.new("RGB", (120, 90), "red").save(folder / "example.png")

    def model(*args, **options):
        text = "求角速度？【参考答案】SECRET 解析：PRIVATE"
        return dict(provider="local", text=json.dumps({"text": text}))

    monkeypatch.setattr(providers, "run", model)
    result = service.handle(data, "ingest", "A", path=folder, recognize_scans=True)
    assert result["scan_recognition"]["questions"] == 1
    with closing(db.connect(data)) as conn:
        q = conn.execute("SELECT stem,answer,analysis FROM active_questions").fetchone()
        assert tuple(q) == ("求角速度？", "SECRET", "PRIVATE")
        assert not search.search(conn, "A", "SECRET")
        assert not search.search(conn, "A", "PRIVATE")
        assert not search.page(conn, "A", 1)["media"]
        with pytest.raises(LookupError):
            media.read(conn, "A", 1)


def test_scanned_paper_retry_never_publishes_answer_or_raw_image(tmp_path, monkeypatch):
    folder, data = tmp_path / "papers", tmp_path / "library"
    folder.mkdir()
    Image.new("RGB", (100, 120), "green").save(folder / "exam.pdf")
    Image.new("RGB", (140, 120), "white").save(folder / "notes.png")
    imported = service.handle(data, "ingest", "A", path=folder, paper_source=True)
    assert imported["paper_split"]["unreadable_pages"] == 1
    assert not imported["paper_split"]["questions"]
    calls = []

    def read(path, task, material, cancel, **options):
        with closing(db.connect(data)) as writer:
            writer.execute("BEGIN IMMEDIATE")
        calls.append(task)
        text = "1. [5 points] Find the distance?\nAnswer: HIDDEN\nExplanation: PRIVATE"
        return dict(provider="local", text=json.dumps({"text": text}))

    monkeypatch.setattr(providers, "run", read)
    result = service.handle(data, "paper_split", "A", recognize_scans=True)
    assert result["recognized_pages"] == result["questions"] == 1
    assert result["unreadable_pages"] == 0 and "HIDDEN" not in str(result)
    assert result["items"][0]["points"] == 5
    assert (
        service.handle(data, "paper_split", "A", recognize_scans=True)["new_questions"]
        == 0
    )
    assert calls == ["page_recognize"]
    with closing(db.connect(data)) as conn:
        q = conn.execute("SELECT stem,answer,analysis FROM questions").fetchone()
        assert tuple(q) == ("Find the distance?", "HIDDEN", "PRIVATE")
        assert not search.search(conn, "A", "PRIVATE")
        assert not search.search(conn, "A", "HIDDEN")
        assert search.search(conn, "A", "distance")
        assert search.preview(conn, data, "A", 1) is None
        assert not conn.execute("SELECT * FROM page_media WHERE page_id=1").fetchone()
        assert (
            search.page(conn, "A", 2)["ocr"] and not search.page(conn, "A", 2)["body"]
        )
        assert all(
            "HIDDEN" not in state
            for (state,) in conn.execute("SELECT state FROM paper_batches")
        )
    with pytest.raises(LookupError):
        service.model(data, "page_recognize", "A", id=1)


def test_cancelled_vision_page_does_not_overwrite_scan(tmp_path, monkeypatch):
    folder, data = tmp_path / "images", tmp_path / "library"
    folder.mkdir()
    Image.new("RGB", (64, 64), "blue").save(folder / "p.jpg")
    service.handle(data, "ingest", "A", path=folder)
    event = Event()

    def cancel(data, task, material, token, **options):
        token.set()
        return dict(provider="local", text='{"text":"stale"}')

    monkeypatch.setattr(providers, "run", cancel)
    with pytest.raises(InterruptedError):
        service.run_index(data, "A", "index", recognize_scans=True, cancel=event)
    page = service.handle(data, "page", "A", id=1)
    assert page["ocr"] and not page["body"]
