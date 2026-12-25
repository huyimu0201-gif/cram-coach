"""Real PDF fixtures with text and vector graphics. No external model or source."""

from contextlib import closing
from io import BytesIO
import json

from PIL import Image
import pytest

from cram_coach import documents, media, papers, search, service
from cram_coach.db import connect


def pdf(*pages):
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        (
            "<< /Type /Pages /Count %d /Kids [%s] >>"
            % (len(pages), " ".join(f"{4 + 2 * i} 0 R" for i in range(len(pages))))
        ).encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for rows in pages:
        stream = []
        for i, line in enumerate(rows):
            if line == "red":
                stream.append(f"1 0 0 rg 32 {680 - 52 * i} 30 20 re f 0 0 0 rg")
            else:
                stream.append(f"BT /F 12 Tf 30 {680 - 52 * i} Td ({line}) Tj ET")
        content = "\n".join(stream).encode()
        objs.extend(
            [
                b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >> >> /Contents %d 0 R >>"
                % (len(objs) + 2),
                b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream",
            ]
        )
    buf = BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objs, 1):
        offsets.append(buf.tell())
        buf.write(b"%d 0 obj\n" % i + obj + b"\nendobj\n")
    start = buf.tell()
    buf.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for n in offsets:
        buf.write(b"%010d 00000 n \n" % n)
    buf.write(
        b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n" % (len(objs) + 1, start)
        + b"%%EOF\n"
    )
    return buf.getvalue()


def test_paper_hint_confirm_pair_crops_and_private_media(tmp_path):
    src = tmp_path / "exams"
    src.mkdir()
    data = tmp_path / "study"
    (src / "2024 exam.pdf").write_bytes(
        pdf(
            [
                "1. [5 points] Which color?",
                "red",
                "A. Red",
                "B. Green",
                "Question 2: [10 marks] Compute speed.",
            ]
        )
    )
    (src / "2024 exam_answers.pdf").write_bytes(
        pdf(["Answers", "1. A", "Explanation: secretgrading", "2. privatevalue"])
    )
    ingested = service.handle(data, "ingest", "C", path=src)
    roles = {p["role"]: p["file_id"] for p in ingested["paper_candidates"]}
    assert set(roles) == {"candidate", "answer"}
    for term in ("secretgrading", "privatevalue"):
        with pytest.raises(LookupError):
            service.handle(data, "search", "C", query=term)
    report = service.run_index(data, "C", "paper_split", file_id=roles["candidate"])
    assert report["questions"] == 2 and not report["warning"]
    assert [p["points"] for p in report["items"]] == [5, 10]
    assert "secretgrading" not in str(report)
    assert str(tmp_path) not in str(report)
    with closing(connect(data)) as db, db:
        rows = db.execute(
            "SELECT id,stem,options,answer,analysis FROM active_questions ORDER BY id"
        ).fetchall()
        assert tuple(rows[0])[1:] == (
            "Which color?",
            "A. Red\nB. Green",
            "A",
            "secretgrading",
        )
        assert tuple(rows[1])[1:] == ("Compute speed.", "", "privatevalue", "")
        assert not search.search(db, "C", "secretgrading")
        assert not search.search(db, "C", "privatevalue")
        assert not db.execute(
            "SELECT 1 FROM idx WHERE body LIKE '%privatevalue%'"
        ).fetchone()
        assert search.search(db, "C", "color")
        for (pid,) in db.execute("SELECT id FROM pages"):
            assert "secretgrading" not in str(search.page(db, "C", pid))
            assert search.preview(db, data, "C", pid) is None
        qid = rows[0]["id"]
        public = papers.question_media(db, "C", qid, reveal=True)
        assert [m["kind"] for m in public] == ["question"]
        mime, raw = media.read(db, "C", public[0]["media_id"])
        with Image.open(BytesIO(raw)) as image:
            assert (255, 0, 0) in {
                color for count, color in image.convert("RGB").getcolors(100_000)
            }
        answer_id = db.execute(
            "SELECT media_id FROM question_images WHERE question_id=? AND kind='answer'",
            (qid,),
        ).fetchone()[0]
        with pytest.raises(LookupError):
            media.read(db, "C", answer_id)
        papers.reveal(db, "C", qid)
        assert [m["kind"] for m in papers.question_media(db, "C", qid, True)] == [
            "question",
            "answer",
        ]
        assert media.read(db, "C", answer_id)[0] == "image/png"
    service.handle(data, "setup", "X")
    with pytest.raises(LookupError):
        service.handle(data, "paper_split", "X", file_id=roles["candidate"])


def test_tail_key_and_resume_from_durable_batch(tmp_path, monkeypatch):
    data = tmp_path / "study"
    src = tmp_path / "exams"
    src.mkdir()
    (src / "paper.pdf").write_bytes(
        pdf(
            ["1. [2 pts] Calculate"],
            ["the total.", "2. [7 pts] Explain."],
            ["Answer key", "1. hiddenone", "2. hiddentwo", "Explanation: finalsecret"],
        )
    )
    monkeypatch.setattr(papers, "BATCH", 1)

    def stop(stage, n, total, name):
        if (stage, n) == ("split", 1):
            with closing(connect(data)) as other, other:
                other.execute("BEGIN IMMEDIATE")
                assert (
                    other.execute(
                        "SELECT max(last_page) FROM paper_batches"
                    ).fetchone()[0]
                    == 1
                )
            raise InterruptedError

    with pytest.raises(InterruptedError):
        service.run_index(
            data, "C", "ingest", path=src, paper_source=True, progress=stop
        )
    seen = []
    extract = documents._pdf_text

    def record(*a, **kw):
        text = extract(*a, **kw)
        seen.append(text)
        return text

    monkeypatch.setattr(documents, "_pdf_text", record)
    result = service.handle(data, "paper_split", "C")
    assert result["reused_pages"] == 1 and result["new_batches"] == 2
    assert len(seen) == 2 and "Calculate" not in "".join(seen)
    assert not result["warning"]
    assert service.handle(data, "paper_split", "C")["new_batches"] == 0
    assert len(seen) == 2
    with closing(connect(data)) as db:
        assert [
            tuple(r)
            for r in db.execute(
                "SELECT stem,answer,analysis FROM questions ORDER BY id"
            )
        ] == [
            ("Calculate\nthe total.", "hiddenone", ""),
            ("Explain.", "hiddentwo", "finalsecret"),
        ]
        for value in ("hiddenone", "hiddentwo", "finalsecret"):
            assert not search.search(db, "C", value)
            assert value not in json.dumps(
                [tuple(r) for r in db.execute("SELECT * FROM paper_batches")]
            )


def test_chinese_numbering_score_and_inline_key(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute("INSERT INTO courses(name) VALUES('C')")
        lines = [
            "第1题（4分）求面积",
            "【答案】12 【解析】长宽相乘",
            "2、[6分] 求速度 答案：3 解析：代入",
        ]
        state = dict(tail=False, field="stem", qid=None)
        papers._parse(db, "C", 1, 1, lines, state)
        rows = db.execute(
            "SELECT i.number,i.points,q.stem,q.answer,q.analysis FROM questions q JOIN paper_items i ON i.question_id=q.id ORDER BY q.id"
        )
        assert [tuple(r) for r in rows] == [
            ("1", 4, "求面积", "12", "长宽相乘"),
            ("2", 6, "求速度", "3", "代入"),
        ]


def test_manual_mark_document_and_reject_mismatched_answer_file(tmp_path):
    src = tmp_path / "work"
    src.mkdir()
    other = src / "other"
    other.mkdir()
    data = tmp_path / "study"
    (src / "handout.pdf").write_bytes(pdf(["1. How many?"]))
    (other / "answers.pdf").write_bytes(pdf(["1. SECRET"]))
    service.handle(data, "ingest", "C", path=src)
    files = {
        r["role"]: r["file_id"]
        for r in service.handle(data, "paper_sources", "C")["sources"]
    }
    with pytest.raises(ValueError):
        service.handle(
            data,
            "paper_split",
            "C",
            file_id=files["document"],
            answer_file_id=files["answer"],
        )
    result = service.handle(data, "paper_split", "C", file_id=files["document"])
    assert result["warning"] and result["questions"] == 1
    assert result["items"][0]["has_answer"] == 0


def test_compact_answer_key_and_no_sibling_preview(tmp_path):
    data = tmp_path / "study"
    src = tmp_path / "source"
    src.mkdir()
    (src / "2019 真题.pdf").write_bytes(
        pdf(["1. Pick one?", "2. Pick two?", "Answers: 1.A 2.B"])
    )
    (src / "2019 真题.txt").write_text("Local transcript", "utf8")
    result = service.handle(data, "ingest", "C", path=src, paper_source=True)
    assert result["questions"] == 2 and result["paper_split"]["new_questions"] == 2
    with closing(connect(data)) as db:
        assert [
            tuple(r)
            for r in db.execute("SELECT stem,answer FROM active_questions ORDER BY id")
        ] == [("Pick one?", "A"), ("Pick two?", "B")]
        assert not search.search(db, "C", "1.A")
        assert not db.execute(
            "SELECT * FROM question_images WHERE kind='answer'"
        ).fetchone()
        pid = search.search(db, "C", "transcript")[0]["id"]
        assert search.preview(db, data, "C", pid) is None


def test_answer_revision_and_scanned_folio_do_not_expose_raw_page(tmp_path):
    data = tmp_path / "study"
    src = tmp_path / "source"
    src.mkdir()
    (src / "2023 exam.pdf").write_bytes(pdf(["1. Choose?"], ["red"]))
    key = src / "2023 answers.pdf"
    key.write_bytes(pdf(["1. FIRSTKEY"]))
    result = service.handle(data, "ingest", "C", path=src, paper_source=True)
    assert result["paper_split"]["unreadable_pages"] == 1 and result["warning"]
    with closing(connect(data)) as db:
        assert (
            db.execute("SELECT answer FROM active_questions").fetchone()[0]
            == "FIRSTKEY"
        )
        original = db.execute(
            "SELECT media_id FROM question_images WHERE kind='answer'"
        ).fetchone()[0]
        assert not search.search(db, "C", "FIRSTKEY")
    key.write_bytes(pdf(["1. UPDATEDKEY"]))
    synced = service.handle(data, "sync", "C", verify_hash=True)
    assert synced["paper_split"]["reused_pages"] == 2
    assert synced["paper_split"]["new_batches"] == 1
    with closing(connect(data)) as db:
        assert (
            db.execute("SELECT answer FROM active_questions").fetchone()[0]
            == "UPDATEDKEY"
        )
        assert not search.search(db, "C", "UPDATEDKEY")
        with pytest.raises(LookupError):
            media.read(db, "C", original)


def test_v4_legacy_answer_sheet_preserved_but_sealed(tmp_path):
    import sqlite3
    from cram_coach import db as storage

    with closing(sqlite3.connect(tmp_path / "study.sqlite")) as old, old:
        old.row_factory = sqlite3.Row
        storage.migrate_v2(old)
        storage.migrate_v3(old)
        storage.migrate_v4(old)
        old.executescript("""
        INSERT INTO courses(name) VALUES('C');
        INSERT INTO files VALUES(1,'C','bound','2019 参考答案.pdf','untouched');
        INSERT INTO pages VALUES(1,'C',1,'2019 参考答案.pdf',1,'Legacy secret','secret legacy explanation',0,'secret formula');
        INSERT INTO idx(rowid,title,anchor,body) VALUES(1,'Legacy secret','secret formula','secret legacy explanation');
        INSERT INTO questions(course,page_id,stem) VALUES('C',1,'secret grading key');
        INSERT INTO concepts(course,title,chapter,active,stars) VALUES('C','Old','Archive',0,2);
        INSERT INTO concept_pages VALUES(1,1,1);
        PRAGMA user_version=4;
        """)
        raster = BytesIO()
        Image.new("RGB", (12, 12), "blue").save(raster, "PNG")
        image = media.attach(old, "C", 1, raster.getvalue())
    with closing(connect(tmp_path)) as db:
        assert (
            db.execute("SELECT body FROM pages").fetchone()[0]
            == "secret legacy explanation"
        )
        assert (
            db.execute("SELECT body FROM idx").fetchone()[0]
            == "secret legacy explanation"
        )
        assert (
            db.execute("SELECT stem FROM questions").fetchone()[0]
            == "secret grading key"
        )
        assert db.execute("SELECT content FROM media").fetchone()[0]
        assert not db.execute("SELECT 1 FROM active_questions").fetchone()
        assert not search.search(db, "C", "secret")
        assert "secret" not in str(search.page(db, "C", 1))
        assert search.preview(db, tmp_path, "C", 1) is None
        with pytest.raises(LookupError):
            media.read(db, "C", image["id"])
    assert not service.handle(tmp_path, "concept", "C", id=1, archived=True)["pages"]


def test_individual_answer_headers_and_decimals(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        lines = [
            "1. Which answer is correct?",
            "A. 2.5",
            "B. 3",
            "【答案】",
            "A",
            "【解析】",
            "结果大于零",
            "2. 求解：x+1=3.5",
            "Answer: 2.5",
        ]
        state = dict(qid=None, tail=False, field="stem")
        papers._parse(db, "C", 1, 1, lines, state)
        assert [
            tuple(r)
            for r in db.execute(
                "SELECT stem,answer,analysis FROM questions ORDER BY id"
            )
        ] == [
            ("Which answer is correct?", "A", "结果大于零"),
            ("求解:x+1=3.5", "2.5", ""),
        ]
