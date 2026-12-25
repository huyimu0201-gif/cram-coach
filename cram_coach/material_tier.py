"""Local, metadata-first classification with optional index-role review."""

from pathlib import PurePosixPath
import re


FINAL = re.compile(
    r"期末|必会|必考|必背|划重点|画重点|老师重点|重点提纲|复习重点|真题|原题|历年卷|"
    r"(?<![a-z])(?:finals?|past[ _-]*papers?|must[ _-]*know)(?![a-z])",
    re.I,
)
PRACTICE = re.compile(
    r"作业|实验|实训|练习|习题|平时|测验|随堂|小测|期中|"
    r"(?<![a-z])(?:labs?|assignments?|homework|hw|quiz(?:zes)?|exercises?|midterms?|practice)(?![a-z])",
    re.I,
)
TIERS = ("T0", "T1", "T2")
INSTRUCTION = """仅复核资料分级，不作答。T0 期末原题、真题、老师划重点或必会提纲；
T1 作业、实验、平时测验；T2 教材、讲义、参考。根据 path、summary 和每页题数
question_density 判断，普通文件名也可能是期末资料。只返回 JSON：
{"files":[{"file_id":1,"tier":"T0","confidence":0.95,"reason":"期末必会提纲"}]}。
按输入 file_id 逐项输出，理由简短且不得引用题目、答案或路径。"""


def predict(path, paper_role=None):
    from . import papers

    if FINAL.search(path) or paper_role == "paper":
        decision = ("T0", 0.97, "期末重点或原题")
    elif PRACTICE.search(path):
        decision = ("T1", 0.92, "平时练习或测验")
    elif (
        paper_role == "candidate"
        or papers.detect(PurePosixPath(path).name, []) == "candidate"
    ):
        decision = ("T0", 0.82, "疑似试卷")
    elif re.search(r"题库|questions?|bank", path, re.I):
        decision = ("T1", 0.72, "普通题库")
    else:
        decision = ("T2", 0.65, "常规资料")
    tier, confidence, reason = decision
    return dict(
        path=path, tier=tier, confidence=confidence, reason=reason, source="rule"
    )


def backfill(db):
    for fid, course, path, role in db.execute("""
        SELECT f.id,f.course,f.path,s.role FROM files f
        LEFT JOIN paper_sources s ON s.file_id=f.id
        WHERE NOT EXISTS (SELECT 1 FROM file_tiers t WHERE t.file_id=f.id)"""):
        record(db, course, fid, path or "", role)


def record(db, course, fid, path, role, previous=None, batch=None):
    if previous and previous != fid:
        db.execute(
            """INSERT INTO file_tiers
            SELECT ?,course,tier,source,confidence,reason,1 FROM file_tiers
            WHERE file_id=? AND course=? AND manual_override=1
            ON CONFLICT(file_id) DO UPDATE SET tier=excluded.tier,source=excluded.source,
            confidence=excluded.confidence,reason=excluded.reason,manual_override=1
            WHERE file_tiers.manual_override=0 OR EXISTS (
                SELECT 1 FROM retired_files WHERE id=excluded.file_id)""",
            (fid, previous, course),
        )
    row = predict(path, role)
    added = db.execute(
        """INSERT OR IGNORE INTO file_tiers
        (file_id,course,tier,source,confidence,reason)
        VALUES(:id,:course,:tier,:source,:confidence,:reason)""",
        dict(row, id=fid, course=course),
    ).rowcount
    if role == "paper" and not added:
        db.execute(
            """UPDATE file_tiers SET tier='T0',source='rule',
            confidence=0.97,reason='指定试卷' WHERE file_id=? AND manual_override=0""",
            (fid,),
        )
    if batch is not None and added:
        batch.append((fid, path))


def review(db, data, course, batch, cancel=None):
    """Send one batch after ingest commits; never send sealed pages or answers."""
    from . import cards, providers

    if not batch or (cancel and cancel.is_set()):
        return
    files = []
    for fid, path in batch:
        # Public page bodies already have answer keys removed by the parser.
        pages = db.execute(
            """SELECT substr(body,1,300) FROM active_pages
            WHERE file_id=? AND course=? ORDER BY num""",
            (fid, course),
        )
        summary = ""
        for (part,) in pages:
            summary = (summary + (part or "") + "\n")[:300]
            if len(summary) == 300:
                break
        count, questions = db.execute(
            """SELECT count(DISTINCT p.id),count(q.id)
            FROM active_pages p LEFT JOIN questions q ON p.id=q.page_id
            WHERE p.file_id=? AND p.course=?""",
            (fid, course),
        ).fetchone()
        files.append(
            dict(
                file_id=fid,
                path=path,
                summary=summary.strip(),
                question_density=round(questions / max(1, count), 3),
            )
        )
    allowed = {fid for fid, _ in batch}
    updates = []
    try:
        result = providers.run(
            data,
            "index",
            dict(stage="material_tier", files=files),
            cancel,
            instruction=INSTRUCTION,
        )
        if result["provider"] == "offline":
            return
        for item in cards.parse_json(result["text"])["files"]:
            fid, tier, score, reason = (
                item[k] for k in ("file_id", "tier", "confidence", "reason")
            )
            if (
                type(fid) is not int
                or fid not in allowed
                or tier not in TIERS
                or type(score) not in (float, int)
                or not 0 <= score <= 1
                or not isinstance(reason, str)
                or not reason.strip()
                or not reason.isprintable()
            ):
                return
            allowed.remove(fid)
            updates.append((tier, score, reason.strip()[:120], fid, course))
    except Exception:
        # A failed or malformed review leaves the committed local result intact.
        return
    if cancel and cancel.is_set():
        return
    with db:
        db.executemany(
            """UPDATE file_tiers SET tier=?,confidence=?,reason=?,source='ai'
            WHERE file_id=? AND course=? AND manual_override=0
            AND NOT EXISTS (SELECT 1 FROM paper_sources s WHERE s.file_id=file_tiers.file_id
                            AND s.role='paper')""",
            updates,
        )


def list_tiers(db, course):
    return dict(
        files=[
            dict(r)
            for r in db.execute(
                """SELECT t.*,f.path FROM file_tiers t
        JOIN files f ON t.file_id=f.id AND t.course=f.course WHERE t.course=?
        AND NOT EXISTS (SELECT 1 FROM retired_files r WHERE r.id=f.id)
        ORDER BY t.file_id""",
                (course,),
            )
        ]
    )


def set_tier(db, course, args):
    from . import srs

    fid, tier = args.get("file_id"), args.get("tier")
    if type(fid) is not int or not 0 < fid < 2**63 or tier not in TIERS:
        raise ValueError("Expected file_id and tier T0/T1/T2")
    row = db.execute(
        """INSERT INTO file_tiers
        SELECT id,course,?,'manual',1,'手动指定',1 FROM files
        WHERE id=? AND course=? AND NOT EXISTS (SELECT 1 FROM retired_files WHERE id=?)
        ON CONFLICT(file_id) DO UPDATE SET tier=excluded.tier,source='manual',
        confidence=1,reason=excluded.reason,manual_override=1 RETURNING *""",
        (tier, fid, course, fid),
    ).fetchone()
    if not row:
        raise LookupError("Unknown active file")
    srs.reschedule(db, course)
    return dict(row)
