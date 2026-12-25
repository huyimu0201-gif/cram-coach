from datetime import date, timedelta
from io import BytesIO
from functools import lru_cache
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from .ingest import ingest
from . import media, outline, srs
from .cards import validate_card


def example_lesson(db):
    """A hand-written lesson for the second Orbit topic, even without a model."""
    outline.index(db, "Orbit")
    page = db.execute("""SELECT p.*,m.concept_id FROM pages p JOIN concept_pages m ON m.page_id=p.id
        WHERE p.course='Orbit' AND p.num=5""").fetchone()
    if not page:
        return
    cite = f"({page['filename']} p.{page['num']})"
    card = validate_card(
        dict(
            intuition="🟡 想象你用一根线给照片镶边。线只沿着四条边走，照片中间有多大不影响用线的方法。",
            definition="矩形光帆的周长 $P=2(a+b)$，其中 $a$ 和 $b$ 是相邻两边的长度。"
            + cite,
            reasoning="🟡 从一个角出发，依次走过长、宽、长、宽。矩形的对边等长，所以两组长与宽可以合并。\n$$a+b+a+b=2(a+b)$$",
            example="看到“沿边缝一圈”，先确定要量的是长度。"
            + cite
            + "\n\n🟡 如果长 5 米、宽 3 米，半圈是 8 米，一圈就是 16 米。用四条边相加可以核对。",
            mistakes="🟡 ❌ 看到长和宽就相乘，得到的是面积。\n✓ 先看要求的是边线还是覆盖面。缝边用米，铺满用平方米。",
            checks=[
                dict(
                    question="🟡 长增加 1 米，宽不变，缎带要多准备几米？",
                    hint="🟡 想想哪两条边一起变长了。",
                    answer="🟡 多 2 米。两条长边各增加 1 米。",
                )
            ],
        ),
        [page],
    )
    db.execute(
        "INSERT INTO concept_notes(concept_id,card) VALUES(?,?)",
        (page["concept_id"], json.dumps(card, ensure_ascii=False)),
    )


@lru_cache(maxsize=8)
def diagram(kind, columns=4, rows=3):
    """Render the measurements from the problem, with a separate solution layer."""
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", (720, 418), "#f3f8fa")
    draw = ImageDraw.Draw(image)
    ink, blue = "#163044", "#047b82"
    try:
        title = ImageFont.load_default(size=29)
        label = ImageFont.load_default(size=23)
    except TypeError:  # Pillow 10.0
        title = label = ImageFont.load_default()
    draw.text((36, 25), "01   /   SOLAR SAIL", fill=ink, font=label)
    draw.text((685, 25), "GEOMETRY", fill=blue, font=label, anchor="ra")
    left, top, unit = 180, 114, 78
    right, bottom = left + columns * unit, top + rows * unit
    draw.rectangle((left, top, right, bottom), fill="#b6dfe3", outline=ink, width=3)
    if kind != "question":
        for y in range(rows):
            for x in range(columns):
                a, b = left + x * unit, top + y * unit
                draw.rectangle(
                    (a, b, a + unit, b + unit),
                    fill=("#c2e5e6", "#88c8ce", "#56abb4")[y % 3],
                    outline=ink,
                    width=2,
                )
                if kind == "answer":
                    draw.text(
                        (a + unit // 2, b + unit // 2),
                        str(1 + x + y * columns),
                        fill=ink,
                        font=label,
                        anchor="mm",
                    )
    draw.text(
        ((left + right) // 2, top - 26), str(columns), font=title, fill=ink, anchor="mm"
    )
    draw.text(
        (left - 34, (top + bottom) // 2), str(rows), font=title, fill=ink, anchor="mm"
    )
    value = {"answer": str(columns * rows), "question": "?", "formula": "a x b"}[kind]
    draw.text((360, 382), "S = " + value, font=title, fill=blue, anchor="mm")
    output = BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def _illustrate(db, course, columns):
    qid, pid = db.execute(
        "SELECT id,page_id FROM questions WHERE course=? ORDER BY id LIMIT 1", (course,)
    ).fetchone()
    for kind in ("question", "answer"):
        pic = media._store(db, course, diagram(kind, columns))
        db.execute("INSERT INTO question_images VALUES(?,?,?)", (qid, pic["id"], kind))
    target = db.execute(
        "SELECT max(id) FROM pages WHERE course=?", (course,)
    ).fetchone()[0]
    media.attach(db, course, target, diagram("formula", columns))
    if course == "Atlas":
        outline.index(db, course)
        cid = db.execute(
            "SELECT concept_id FROM concept_pages WHERE page_id=?", (pid,)
        ).fetchone()[0]
        db.execute(
            """INSERT INTO attempts(course,qid,response,score,mistake_tag,feedback)
            VALUES(?,?,'8',0,'wrong_method','["✗ 求面积要数单位格。"]')""",
            (course, qid),
        )
        srs._ensure(
            db,
            course,
            cid,
            qid,
            "question",
            "3 × 5 = ?",
            "示例错题 · 误把两边相加。3 排，每排 5 个单位格，共 15 格。",
            "(sail.md p.1)",
        )
        return dict(concept_id=cid, page_id=pid, question_id=qid)


def _sentinel(db):
    """Connect the three synthetic evidence exercises in reading order."""
    outline.index(db, "Sentinel")
    items = db.execute(
        """SELECT cp.concept_id, p.id AS page_id, q.id AS question_id
           FROM active_pages p JOIN concept_pages cp ON cp.page_id=p.id
           JOIN active_questions q ON q.page_id=p.id
           WHERE p.course='Sentinel' ORDER BY p.num"""
    ).fetchall()
    if len(items) != 3:
        raise ValueError("Incomplete Sentinel workbook")
    for previous, current in zip(items, items[1:]):
        db.execute(
            "UPDATE concepts SET prereqs=? WHERE id=?",
            (json.dumps([previous["concept_id"]]), current["concept_id"]),
        )
    return dict(items[0])


def clear_demo(db, course):
    from .snapshots import clear_scope

    if (
        not course
        or not db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_demos'"
        ).fetchone()
        or not db.execute(
            "SELECT 1 FROM local_demos WHERE course=?", (course,)
        ).fetchone()
    ):
        raise ValueError("Not a local demo")
    clear_scope(db, course)
    return dict(ok=True, course=course)


def demo(db, course=""):
    if course not in ("", "Atlas", "Sentinel"):
        raise ValueError("Unknown demo")
    # Local provenance never travels with snapshots. Restoring a course or
    # binding another source folder permanently revokes demo deletion.
    db.execute("CREATE TABLE IF NOT EXISTS local_demos(course TEXT PRIMARY KEY)")
    db.execute("""CREATE TRIGGER IF NOT EXISTS forget_demo AFTER DELETE ON courses
        BEGIN DELETE FROM local_demos WHERE course=OLD.name; END""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS protect_import AFTER INSERT ON source_roots
        BEGIN DELETE FROM local_demos WHERE course=NEW.course; END""")
    base = Path(__file__).parent / "demo"
    result = {}
    courses = [
        ("Orbit", "stem_formula", 7),
        ("Harbor", "domain_anchor", 1),
        ("Atlas", "stem_formula", 3),
    ]
    if course == "Sentinel":
        courses = [("Sentinel", "cybersec_ops", 5)]
    for name, template, days in courses:
        if course and name != course:
            continue
        added = db.execute(
            "INSERT OR IGNORE INTO courses(name,template,exam,mode,weights) VALUES (?,?,?,?,?)",
            (
                name,
                template,
                (date.today() + timedelta(days=days)).isoformat(),
                "closed" if days > 1 else "open",
                "70%",
            ),
        ).rowcount
        if not added:
            result[name] = {"existing": True}
            continue
        result[name] = ingest(db, base / name, name)
    if "Orbit" in result and not result["Orbit"].get("existing"):
        example_lesson(db)
        _illustrate(db, "Orbit", 4)
        with TemporaryDirectory() as folder:
            temp = Path(folder)
            (temp / "copy.md").write_bytes(
                (base / "Orbit" / "questions.md").read_bytes()
            )
            (temp / "tiny.log").write_text("short", encoding="utf8")
            (temp / "locked.pdf").write_bytes(b"%PDF-1.7 /Encrypt")
            (temp / "broken.pdf").write_bytes(b"%PDF-1.7")
            (temp / "skip.iso").touch()
            with (temp / "large.dat").open("wb") as f:
                f.truncate(51 * 1024**2)
            result["ledger"] = ingest(db, temp, "Orbit")
    if "Atlas" in result and not result["Atlas"].get("existing"):
        result["Atlas"]["sample"] = _illustrate(db, "Atlas", 5)
    if "Sentinel" in result and not result["Sentinel"].get("existing"):
        result["Sentinel"]["sample"] = _sentinel(db)
    for name, _, _ in courses:
        if name in result and not result[name].get("existing"):
            db.execute("INSERT INTO local_demos VALUES(?)", (name,))
    return result
