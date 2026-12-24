from datetime import date, timedelta
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from .ingest import ingest
from . import outline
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


def demo(db):
    base = Path(__file__).parent / "demo"
    result = {}
    for name, template, days in [
        ("Orbit", "stem_formula", 7),
        ("Harbor", "domain_anchor", 1),
    ]:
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
    if not result["Orbit"].get("existing"):
        example_lesson(db)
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
    return result
