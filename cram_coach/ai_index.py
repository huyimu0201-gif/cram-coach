"""Resumable semantic indexing, with no model calls outside explicit AI mode."""

from hashlib import sha256
import json
from threading import Event

from . import cards, indexing, outline, providers

V5_SCHEMA = """
CREATE TABLE ai_batches(
    course TEXT NOT NULL, stage TEXT NOT NULL, digest TEXT NOT NULL,
    nodes TEXT NOT NULL, PRIMARY KEY(course,stage,digest));
"""

MAP = (
    cards.INSTRUCTIONS["merge"]
    + """
这是分章的 Map 阶段。逐页核对 summary 和 terms 中的依据，提取主题。
覆盖本批 pages 全部 id，不得使用其他 id。"""
)
REDUCE = (
    cards.INSTRUCTIONS["merge"]
    + """
这是分章的 Reduce 阶段。综合多个 Map 结果和前批已有目录 catalog。
消除同义概念，统一章节、小节和先修顺序，优先复用已有目录中的准确名称。
pages 标明本批每页的主题。全部 id 必须覆盖，禁止增添其他 id。"""
)


class Unavailable(Exception):
    """A model call or its validated result was unavailable."""


def _batch(db, data, course, stage, pages, catalog, cancel, counts):
    payload = dict(stage=stage, pages=pages)
    if stage == "reduce":
        payload["catalog"] = catalog
    instruction = MAP if stage == "map" else REDUCE
    # A single-course snapshot restored beside another library may translate
    # every page id. Cache by ordered content and translate cited ids on reuse.
    fingerprint = dict(payload, pages=[dict(p, id=i) for i, p in enumerate(pages)])
    try:
        fingerprint["model_profile"] = providers.generation_profile(data, "index")
    except (ValueError, TypeError, OSError) as exc:
        raise Unavailable("索引模型配置不可用") from exc
    digest = sha256(
        (
            instruction + json.dumps(fingerprint, sort_keys=True, ensure_ascii=False)
        ).encode()
    ).hexdigest()
    key = course, stage, digest
    saved = db.execute(
        "SELECT nodes FROM ai_batches WHERE course=? AND stage=? AND digest=?", key
    ).fetchone()
    if saved:
        nodes = json.loads(saved[0])
        prior = sorted({pid for n in nodes for pid in n["pages"]})
        aliases = dict(zip(prior, (p["id"] for p in pages), strict=True))
        for n in nodes:
            n["pages"] = [aliases[pid] for pid in n["pages"]]
        counts["reused_batches"] += 1
        return nodes
    error = "索引模型调用失败"
    try:
        response = providers.run(
            data, "index", payload, cancel, instruction=instruction
        )
        if response["provider"] == "offline":
            if not response.get("warning"):
                error = "索引模型处于 offline 模式"
            raise Unavailable
        error = "索引模型返回的章节或页码无效"
        nodes = validate_batch(
            cards.parse_json(response["text"]).get("concepts"), pages
        )
        encoded = json.dumps(nodes, ensure_ascii=False)
        encoded.encode()
    except Exception as exc:
        raise Unavailable(error) from exc
    db.execute("INSERT OR IGNORE INTO ai_batches VALUES(?,?,?,?)", (*key, encoded))
    db.commit()
    counts["new_batches"] += 1
    return nodes


def validate_batch(nodes, pages):
    """Apply the same citation and graph checks to transient and durable cache entries."""
    allowed = {p["id"] for p in pages}
    indexing._combine({}, nodes, allowed)
    if len(nodes) > len(pages) * 8 or any(
        len(n["prereqs"]) > 64 or len(n["pages"]) > len(pages) for n in nodes
    ):
        raise ValueError("Excessive graph")
    if {p for n in nodes for p in n["pages"]} != allowed:
        raise ValueError("Incomplete page coverage")
    names = {n["title"] for n in nodes}
    if any(set(n["prereqs"]) - names for n in nodes):
        raise ValueError("Unknown prerequisite")
    outline.schedule(
        [
            dict(
                id=n["title"],
                stars=n["stars"],
                mastery=0,
                assessment=0,
                prereqs=n["prereqs"],
            )
            for n in nodes
        ],
        False,
    )
    fields = ("title", "chapter", "section", "stars", "pages", "prereqs")
    return [{k: n[k] for k in fields if k in n} for n in nodes]


def _summaries(db, course):
    return [
        json.loads(row["summary"]) if row["summary"] else indexing.map_page(row)
        for row in indexing._rows(db, course)
    ]


def build(db, data, course, args, progress=None, cancel=None):
    """Commit each validated model batch, then atomically publish the final graph."""
    progress = progress or (lambda *a: None)
    cancel = cancel or Event()
    counts = dict(new_batches=0, reused_batches=0)
    pages = _summaries(db, course)
    total = len(pages)
    trace = [dict(kind="page", page_id=p["id"], num=p["num"]) for p in pages[:8]] or [
        dict(kind="local")
    ]

    def check(stage, current, size):
        progress(stage, current, size, "")
        if cancel.is_set():
            raise ValueError("Cancelled")

    def fallback(warning):
        if cancel.is_set():
            raise ValueError("Cancelled")
        result = indexing.build(db, course, "auto", progress)
        return dict(result, requested_mode="ai", warning=warning, trace=trace, **counts)

    if args.get("offline"):
        return fallback("offline 模式未调用索引模型，已回退到本地自动分章。")
    if not total:
        return fallback("无可分章页面，已回退到本地自动分章。")
    try:
        # Map in small batches. The reducer consumes adjacent batches together,
        # passing a compact canonical topic vocabulary across reduction windows.
        summaries = []
        check("map", 0, total)
        for i in range(0, total, indexing.BATCH):
            batch = pages[i : i + indexing.BATCH]
            nodes = _batch(db, data, course, "map", batch, [], cancel, counts)
            for p in batch:
                topics = [
                    {k: v for k, v in n.items() if k != "pages"}
                    for n in nodes
                    if p["id"] in n["pages"]
                ]
                summaries.append(dict(id=p["id"], topics=topics))
            check("map", len(summaries), total)
        merged = {}
        check("reduce", 0, total)
        size = indexing.BATCH * 2
        for i in range(0, total, size):
            batch = summaries[i : i + size]
            catalog = [
                dict(chapter=n["chapter"], title=n["title"])
                for n in list(merged.values())[-32:]
            ]
            nodes = _batch(db, data, course, "reduce", batch, catalog, cancel, counts)
            indexing._combine(merged, nodes, {p["id"] for p in batch})
            check("reduce", i + len(batch), total)
    except Unavailable as exc:
        return fallback(
            f"{exc}，已回退到本地自动分章。"
            "已保存成功批次，恢复后再次选择 AI 分章即可继续。"
        )

    check("publish", 0, 1)
    db.execute("BEGIN IMMEDIATE")
    try:
        if _summaries(db, course) != pages:
            raise ValueError("Sources changed while indexing")
        result = outline.replace(
            db, course, list(merged.values()), {p["id"] for p in pages}
        )
        if cancel.is_set():
            raise ValueError("Cancelled")
        db.commit()
    except ValueError:
        db.rollback()
        return fallback("资料已变化或分章先修关系冲突，已回退到本地自动分章。")
    check("publish", 1, 1)
    return dict(
        mode="ai",
        pages=total,
        concepts=len(result["concepts"]),
        batches=sum(counts.values()),
        trace=trace,
        warning="",
        **counts,
    )
