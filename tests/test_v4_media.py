"""Offline fixtures only. Check actual file formats and the full media round trip."""

import base64
from contextlib import closing
from io import BytesIO
import json
import os
from pathlib import Path
import sqlite3
import sys
import threading
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from zipfile import ZipFile
import zlib

from PIL import Image
import pytest

from cram_coach import documents, media, providers, service
from cram_coach.db import connect
from cram_coach.ingest import ingest
from cram_coach.web import server


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    for key in os.environ.copy():
        if key.startswith("CRAM_COACH_"):
            monkeypatch.delenv(key)


def picture(color="red", fmt="PNG", size=(48, 64)):
    buf = BytesIO()
    im = Image.new("RGB", size, color)
    exif = Image.Exif()
    exif[270] = "private caption"
    im.save(buf, format=fmt, exif=exif)
    return buf.getvalue()


def package(parts):
    output = BytesIO()
    with ZipFile(output, "w") as z:
        for filename, content in parts.items():
            z.writestr(filename, content)
    return output.getvalue()


def test_docx_order_headings_and_breaks():
    blob = package(
        {
            "word/styles.xml": '<styles><style styleId="custom"><name val="标题 2"/></style></styles>',
            "word/document.xml": """<w:document xmlns:w="urn:word"><w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章</w:t></w:r></w:p>
          <w:p><w:r><w:t>表前正文</w:t></w:r></w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>质量</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>速度</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
          <w:p><w:r><w:t>表后正文</w:t></w:r></w:p>
          <w:p><w:pPr><w:pStyle w:val="custom"/></w:pPr><w:r><w:t>动量</w:t></w:r></w:p>
          <w:p><w:r><w:t>第一段</w:t><w:br w:type="page"/><w:t>第二段</w:t></w:r></w:p>
          <w:p><w:r><w:t>"""
            + ("进行推导。" * 800)
            + """</w:t></w:r></w:p>
        </w:body></w:document>""",
        }
    )
    pages = documents.word(blob)
    assert pages[0] == "第一章\n表前正文\n质量 | 速度\n表后正文"
    assert pages[1] == "动量\n第一段" and pages[2] == "第二段"
    assert pages[-1].heading == "第一章 / 动量"
    assert len(pages) >= 5 and sum(p.count("进行推导。") for p in pages) == 800


def test_docx_unstyled_section_and_embedded_picture():
    blob = package(
        {
            "word/document.xml": """<document><body>
          <p><t>第一章 力学</t></p><p><t>章节概述</t></p>
          <p><t>1.1 牛顿定律</t></p><p><t>图示</t><blip embed="e"/></p>
          <p><t>第二章 热学</t></p><p><t>引言</t></p>
        </body></document>""",
            "word/_rels/document.xml.rels": """<Relationships>
          <Relationship Id="e" Type="image" Target="media/picture.png"/>
          </Relationships>""",
            "word/media/picture.png": picture(),
        }
    )
    one, two, three = documents.word(blob)
    assert not one.images and two.images == [picture()]
    assert (
        two.heading == "第一章 力学 / 1.1 牛顿定律" and three.heading == "第二章 热学"
    )


def test_slides_notes_nested_groups_tables_and_images(tmp_path):
    blob = package(
        {
            "ppt/presentation.xml": '<presentation><sldIdLst><sldId id="r2"/><sldId id="r1"/></sldIdLst></presentation>',
            "ppt/_rels/presentation.xml.rels": """<Relationships>
          <Relationship Id="r1" Type="slide" Target="slides/slide1.xml"/>
          <Relationship Id="r2" Type="slide" Target="slides/slide2.xml"/>
          </Relationships>""",
            "ppt/slides/slide1.xml": "<sld><p><t>最后一页</t></p></sld>",
            "ppt/slides/slide2.xml": """<sld><spTree>
          <sp><ph type="title"/><p><t>动量</t></p></sp>
          <grpSp><grpSp><sp><p><t>嵌套形状</t></p></sp><pic><blip embed="r3"/></pic></grpSp></grpSp>
          <graphicFrame><tbl><tr><tc><p><t>质量</t></p></tc><tc><p><t>速度</t></p></tc></tr></tbl></graphicFrame>
          </spTree></sld>""",
            "ppt/slides/_rels/slide2.xml.rels": """<Relationships>
          <Relationship Id="r3" Type="image" Target="../media/figure.png"/>
          <Relationship Id="r4" Type="notesSlide" Target="../notesSlides/notesSlide2.xml"/>
          </Relationships>""",
            "ppt/media/figure.png": picture(),
            "ppt/notesSlides/notesSlide2.xml": """<notes><cSld><spTree>
          <sp><ph type="body"/><p><t>本题必考，注意方向。</t></p></sp>
          <sp><ph type="sldNum"/><p><t>页脚</t></p></sp>
          </spTree></cSld></notes>""",
        }
    )
    root = tmp_path / "docs"
    root.mkdir()
    (root / "momentum.pptx").write_bytes(blob)
    data = tmp_path / "state"
    with closing(connect(data)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES('A')")
        assert ingest(db, root, "A")["pages"] == 2
    page = service.handle(data, "page", "A", id=1)
    assert page["title"] == "动量"
    assert all(
        k in page["body"]
        for k in ("速度", "质量", "嵌套形状", "演讲者备注", "本题必考")
    )
    assert "页脚" not in page["body"]
    assert service.handle(data, "page", "A", id=2)["body"] == "最后一页"
    assert len(page["media"]) == 1
    cards = service.handle(data, "flashcards", "A")["cards"]
    assert any(card["media"] == page["media"] for card in cards)


def pdf_document():
    def stream(data, attrs=b""):
        return (
            b"<<"
            + attrs
            + b" /Length %d >>\nstream\n" % len(data)
            + data
            + b"\nendstream"
        )

    page = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 5 0 R >> /XObject << /Img 6 0 R >> >> /Contents %d 0 R >>"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
        page % 7,
        page % 8,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        stream(
            zlib.compress(b"\xf0\x30\x10" * 64 * 64),
            b" /Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode ",
        ),
        stream(b"""BT /F 10 Tf 332 620 Td (Third passage) Tj ET
            BT /F 10 Tf 30 620 Td (First passage) Tj ET
            BT /F 10 Tf 332 580 Td (Fourth passage) Tj ET
            BT /F 10 Tf 30 580 Td (Second passage) Tj ET
            q 90 0 0 90 20 130 cm /Img Do Q"""),
        stream(b"q 400 0 0 400 40 120 cm /Img Do Q"),
    ]
    buf = BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = []
    for i, item in enumerate(objects, 1):
        offsets.append(buf.tell())
        buf.write(b"%d 0 obj\n" % i + item + b"\nendobj\n")
    start = buf.tell()
    buf.write(b"xref\n0 9\n0000000000 65535 f \n")
    for pos in offsets:
        buf.write(b"%010d 00000 n \n" % pos)
    buf.write(
        b"trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n%d\n%%" % start + b"%EOF\n"
    )
    return buf.getvalue()


def test_pdf_reading_order_ocr_cache_and_search(tmp_path, monkeypatch):
    root = tmp_path / "pdf"
    root.mkdir()
    (root / "pages.pdf").write_bytes(pdf_document())
    data = tmp_path / "state"
    with closing(connect(data)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES('A')")
        stats = ingest(db, root, "A")
        assert stats["pages"] == 2 and stats["ocr"] == 1
    first, scan = [service.handle(data, "page", "A", id=i) for i in (1, 2)]
    assert first["body"].splitlines() == [
        f"{n} passage" for n in ("First", "Second", "Third", "Fourth")
    ]
    assert first["media"] == scan["media"] and scan["media"]
    assert not first["ocr"] and scan["ocr"] and scan["body"] == ""
    assert (
        service.handle(data, "page_recognize", "A", id=2)["code"]
        == "vision_unavailable"
    )
    calls = []

    def read(data, task, material, cancel, **kw):
        calls.append(task)
        assert kw["image"][0] == "image/png"
        return dict(
            provider="local", text=json.dumps({"text": "Angular momentum L = Iω"})
        )

    monkeypatch.setenv("CRAM_COACH_CORE", "local")
    monkeypatch.setenv("CRAM_COACH_VISION", "true")
    monkeypatch.setattr(providers, "run", read)
    result = service.model(data, "page_recognize", "A", id=2)
    assert not result["ocr"] and result["text"].startswith("Angular")
    assert result == service.model(data, "page_recognize", "A", id=2)
    assert calls == ["page_recognize"]
    assert service.handle(data, "search", "A", query="Angular")["results"][0]["id"] == 2
    assert not service.handle(data, "page", "A", id=2)["ocr"]


def test_media_validation_and_course_scope(tmp_path):
    service.handle(tmp_path, "demo")
    with closing(connect(tmp_path)) as db, db:
        for mime, raw in [
            ("image/svg+xml", b"<svg/>"),
            ("image/png", picture(fmt="JPEG")),
            ("image/jpeg", b"\xff\xd8\xff"),
            ("image/png", b"\x89PNG\r\n\x1a\n"),
            ("image/png", picture()[:-1]),
            ("image/jpeg", picture(fmt="JPEG") + b"opaque payload"),
            ("image/png", picture(size=(8200, 1))),
            ("image/png", b"0" * (media.MAX_BYTES + 1)),
        ]:
            with pytest.raises(ValueError):
                media.upload(db, "Orbit", mime, raw)
        for mime, fmt in [("image/png", "PNG"), ("image/jpeg", "JPEG")]:
            raw = picture(fmt=fmt)
            image = media.upload(db, "Orbit", mime, raw)
            assert media.upload(db, "Orbit", mime, raw) == image
            stored_mime, content = media.read(db, "Orbit", image["id"])
            assert stored_mime == mime and b"private caption" not in content
            with Image.open(BytesIO(content)) as im:
                assert im.size == (48, 64)
            with pytest.raises(LookupError):
                media.read(db, "Harbor", image["id"])
        for bad in ("../notes.md", True, -1):
            with pytest.raises(ValueError):
                media.read(db, "Orbit", bad)


def test_http_image_routes(tmp_path, monkeypatch):
    course = "图像 + A"
    service.handle(tmp_path, "setup", course)
    service.handle(tmp_path, "setup", "Other")
    with server(tmp_path, 0) as srv:
        worker = threading.Thread(target=srv.serve_forever, daemon=True)
        worker.start()
        base = f"http://127.0.0.1:{srv.server_port}"
        post_url = base + "/upload/" + quote(course)
        get_url = base + "/media/" + quote(course)

        def upload(raw, mime="image/png", origin=base):
            return Request(post_url, raw, {"Content-Type": mime, "Origin": origin})

        try:
            with urlopen(upload(picture()), timeout=5) as response:
                image = json.load(response)
            with urlopen(get_url + "/" + str(image["id"]), timeout=5) as response:
                assert response.headers.get_content_type() == "image/png"
                assert response.headers["X-Content-Type-Options"] == "nosniff"
                with Image.open(BytesIO(response.read())) as decoded:
                    assert decoded.size == (48, 64)
            for request, status in (
                (upload(picture(), origin="http://example.invalid"), 403),
                (upload(b"<svg/>", "image/svg+xml"), 403),
                (upload(b"<svg/>"), 400),
                (upload(picture(), "image/jpeg"), 400),
                (base + "/media/Other/" + str(image["id"]), 404),
                (get_url + "/%2e%2e%2fprivate", 404),
                (get_url + "/../1", 404),
            ):
                with pytest.raises(HTTPError) as exc:
                    urlopen(request, timeout=5)
                assert exc.value.code == status
            raw = picture()
            with monkeypatch.context() as patch:
                patch.setitem(sys.modules, "PIL", None)
                with pytest.raises(HTTPError) as exc:
                    urlopen(upload(raw), timeout=5)
                assert exc.value.code == 500
                assert "Pillow (PIL)" in json.load(exc.value)["error"]
        finally:
            srv.shutdown()
            worker.join()


def test_page_recognize_does_not_overwrite_newer_text(
    tmp_path, screenshot, monkeypatch
):
    with pytest.raises(LookupError):
        service.model(tmp_path, "page_recognize", "Orbit", id=1, media_id=screenshot)
    assert (
        service.model(tmp_path, "page_recognize", "Orbit", id=2)["code"]
        == "image_unavailable"
    )

    def model(*args, **kwargs):
        with closing(connect(tmp_path)) as db, db:
            db.execute("UPDATE pages SET body='new source' WHERE id=1")
        return dict(provider="local", text='{"text":"obsolete result"}')

    monkeypatch.setattr(providers, "run", model)
    with pytest.raises(ValueError, match="Page changed"):
        service.model(tmp_path, "page_recognize", "Orbit", id=1)
    assert service.handle(tmp_path, "page", "Orbit", id=1)["body"] == "new source"


@pytest.fixture
def screenshot(tmp_path, monkeypatch):
    service.handle(tmp_path, "demo")
    with closing(connect(tmp_path)) as db, db:
        media.attach(db, "Orbit", 1, picture(color="green"))
        mid = media.upload(db, "Orbit", "image/png", picture())["id"]
    monkeypatch.setenv("CRAM_COACH_CORE", "local")
    monkeypatch.setenv("CRAM_COACH_VISION", "true")
    return mid


def test_vision_solve_save_and_anki(tmp_path, screenshot, monkeypatch):
    calls = []

    def answer(data, task, material, cancel, **kw):
        calls.append(task)
        assert kw["image"][1].startswith(b"\x89PNG")
        if task == "vision_transcribe":
            return dict(provider="local", text='{"text":"3 × 4 = ?"}')
        assert material["question"] == "3 × 4 = ?"
        assert "S = a × b" in [r["anchor"] for r in material["formulas"]]
        assert 1 in [p["id"] for p in material["pages"]]
        assert "memory" in material
        return dict(
            provider="local",
            text=json.dumps(
                dict(
                    intuition="逐排计数",
                    formula="S = a × b",
                    steps=["代入长与宽", "得到 12"],
                    pitfalls=["单位要平方"],
                    page_ids=[1],
                )
            ),
        )

    monkeypatch.setattr(providers, "run", answer)
    params = dict(media_id=screenshot, concept_id=1, question="如何求面积")
    assert (
        service.handle(tmp_path, "vision_solve", "Orbit", **params)["code"]
        == "vision_unavailable"
    )
    assert (
        service.model(tmp_path, "vision_solve", "Orbit", offline=True, **params)["code"]
        == "vision_unavailable"
    )
    assert calls == []
    result = service.model(tmp_path, "vision_solve", "Orbit", **params)
    assert calls == ["vision_transcribe", "vision_solve"]
    assert result["sources"] == [dict(page_id=1, cite="(questions.md p.3)")]
    sid = result["solution_id"]
    assert (
        result["card_id"] is None
        and service.handle(tmp_path, "vision_get", "Orbit", solution_id=sid) == result
    )
    with pytest.raises(LookupError):
        service.handle(tmp_path, "vision_save", "Harbor", solution_id=sid)
    with pytest.raises(ValueError):
        service.handle(
            tmp_path, "vision_save", "Orbit", solution_id=sid, mistake_tag="other"
        )
    saved = service.handle(tmp_path, "vision_save", "Orbit", solution_id=sid)
    assert saved == service.handle(tmp_path, "vision_save", "Orbit", solution_id=sid)
    cards = service.handle(tmp_path, "review_queue", "Orbit")["cards"]
    assert len(cards) == 1 and saved["card_id"] == cards[0]["id"]
    assert len(cards[0]["media"]) == 2
    assert service.handle(tmp_path, "mistake_radar", "Orbit")["by_tag"] == {
        "no_idea": 1
    }
    with (
        ZipFile(BytesIO(service.anki_package(tmp_path, "Orbit"))) as archive,
        closing(sqlite3.connect(":memory:")) as db,
    ):
        files = json.loads(archive.read("media"))
        assert len(files) == 2
        db.deserialize(archive.read("collection.anki2"))
        note = db.execute("SELECT flds FROM notes").fetchone()[0]
        for index, name in files.items():
            assert archive.read(index).startswith(b"\x89PNG")
            assert f'<img src="{name}">' in note
    again = service.model(tmp_path, "vision_solve", "Orbit", **params)
    marked = service.handle(
        tmp_path,
        "vision_save",
        "Orbit",
        solution_id=again["solution_id"],
        mistake_tag="misread",
    )
    assert marked["mistake_tag"] == "misread" and marked["card_id"] != saved["card_id"]
    assert service.handle(tmp_path, "mistake_radar", "Orbit")["by_tag"] == {
        "no_idea": 1,
        "misread": 1,
    }


def test_vision_disabled_invalid_sources_and_cancellation(
    tmp_path, screenshot, monkeypatch
):
    values = iter(
        [
            '{"text":"3 × 4 = ?"}',
            '{"intuition":"count","formula":"S=ab","steps":["multiply"],"pitfalls":["units"],"page_ids":[999]}',
        ]
    )
    monkeypatch.setattr(
        providers, "run", lambda *a, **kw: dict(provider="local", text=next(values))
    )
    args = dict(media_id=screenshot)
    monkeypatch.setenv("CRAM_COACH_VISION", "0")
    assert (
        service.model(tmp_path, "vision_solve", "Orbit", **args)["code"]
        == "vision_unavailable"
    )
    monkeypatch.setenv("CRAM_COACH_VISION", "1")
    assert (
        service.model(tmp_path, "vision_solve", "Orbit", **args)["code"]
        == "invalid_vision_result"
    )
    stop = threading.Event()
    stop.set()
    assert service.model(
        tmp_path, "vision_solve", "Orbit", cancel=stop, **args
    ) == dict(error="Cancelled")
    with closing(connect(tmp_path)) as db:
        assert not db.execute("SELECT * FROM vision_solutions").fetchone()


def test_vision_transport_and_opt_in(tmp_path, monkeypatch):
    raw = picture()
    args = dict(image=("image/png", raw))
    seen = []

    def complete(self, content, cancel, callback):
        seen.append(content)
        return "OK"

    monkeypatch.setattr(providers.LocalProvider, "complete", complete)
    providers.save(tmp_path, {"core": "local"})
    assert providers.run(tmp_path, "vision_solve", {}, **args)["provider"] == "offline"
    assert not seen
    providers.save(tmp_path, {"vision": True})
    reply = providers.run(tmp_path, "vision_solve", {}, **args)
    encoded = base64.b64encode(raw).decode()
    assert seen[0][1]["image_url"]["url"] == "data:image/png;base64," + encoded
    assert encoded not in repr(reply)
    with pytest.raises(ValueError):
        providers.save(tmp_path, {"vision": "yes"})
    providers.save(tmp_path, {"core": "codex"})
    files = []

    def invoke(command, stdin, *a, **kw):
        name = Path(command[command.index("--image") + 1])
        files.append(name)
        assert command[-1] == "-" and name.read_bytes() == raw
        assert b"MATERIAL" in stdin and encoded not in repr(command)
        return "OK"

    monkeypatch.setattr(providers.cli, "executable", lambda name: [name])
    monkeypatch.setattr(providers.cli, "invoke", invoke)
    assert providers.run(tmp_path, "vision_solve", {}, **args)["provider"] == "codex"
    assert files and not files[0].exists()
    providers.save(tmp_path, {"core": "agy"})
    assert providers.run(tmp_path, "vision_solve", {}, **args)["provider"] == "offline"


def test_custom_cli_sends_temporary_image_and_cleans_up(tmp_path):
    program = tmp_path / "read-image.py"
    program.write_text(
        """import json,sys
from pathlib import Path
image = Path(sys.argv[2])
assert sys.argv[1] == '--picture' and image.is_file()
assert 'MATERIAL' in sys.stdin.read()
print(json.dumps(dict(name=str(image),size=len(image.read_bytes()))))
""",
        encoding="utf8",
    )
    (tmp_path / "config.toml").write_text(
        f"""[providers]
core = "cli"
vision = true
[cli]
command = {json.dumps(sys.executable)}
args = [{json.dumps(str(program))}]
image_args = ["--picture","{{image}}"]
""",
        encoding="utf8",
    )
    raw = picture()
    result = providers.run(tmp_path, "vision_solve", {}, image=("image/png", raw))
    assert result["provider"] == "cli", result.get("warning")
    response = json.loads(result["text"].removeprefix("⚠️ "))
    assert response["size"] == len(raw)
    assert not Path(response["name"]).exists()
