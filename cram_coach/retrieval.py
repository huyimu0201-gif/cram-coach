"""Rank active, course-local evidence. FTS queries contain quoted data only."""

import re
import sqlite3
import time
from collections import defaultdict


# Equivalent terms are grouped so repeating a synonym cannot inflate recall.
# All input (including command examples) is treated as literal text.
_ALIASES = (
    ("http", "hypertext transfer protocol", "超文本传输协议"),
    ("dns", "domain name system", "域名系统", "域名解析"),
    ("tcp", "transmission control protocol", "传输控制协议"),
    ("udp", "user datagram protocol", "用户数据报协议"),
    ("ip", "internet protocol", "网际协议"),
    ("tls", "transport layer security", "传输层安全"),
    ("cpu", "central processing unit", "中央处理器"),
    ("ram", "random access memory", "随机存取存储器"),
    ("os", "operating system", "操作系统"),
    ("dbms", "database management system", "数据库管理系统"),
    ("sql", "structured query language", "结构化查询语言"),
    ("acl", "access control list", "访问控制列表"),
    ("rbac", "role-based access control", "基于角色的访问控制"),
    ("coc", "chain of custody", "保管链", "证据流转"),
    ("git status", "工作区状态"),
    ("git log", "提交历史"),
    ("grep", "文本匹配"),
    ("tail", "日志末尾"),
    ("pwd", "当前工作目录"),
)
_ALIAS_PATTERNS = {
    group: re.compile(
        "|".join(
            r"(?<![a-z0-9_])" + re.escape(term) + r"(?![a-z0-9_])"
            if term.isascii()
            else re.escape(term)
            for term in group
        )
    )
    for group in _ALIASES
}
_COMMANDS_AND_ACRONYMS = {group[0] for group in _ALIASES}


def _groups(query):
    text = " ".join(query.casefold().split())[:500]
    units = re.findall(r"--?[a-z][\w-]*|[a-z][a-z0-9_+.-]*|[\u3400-\u9fff]+", text)
    groups = {}
    for synonyms, pattern in _ALIAS_PATTERNS.items():
        if pattern.search(text):
            groups[synonyms[0]] = synonyms
    for unit in units:
        if len(unit) < 2 or any(unit in group for group in groups.values()):
            continue
        groups[unit] = (unit,)
    return list(groups.values())[:16]


def _cooccurrence(db, course, groups, lexical):
    """Rank distinct term families, heading hits and nearby command arguments."""
    if not groups:
        return {}
    expanded = [word for group in groups if len(group) > 1 for word in group]
    candidates = set(lexical)
    if expanded:
        candidates.update(_matches(db, course, expanded))
    scores = {}
    ids = sorted(candidates)
    for offset in range(0, len(ids), 400):
        batch = ids[offset : offset + 400]
        placeholders = ",".join("?" for _ in batch)
        rows = db.execute(
            f"""SELECT id,title,anchor,body FROM active_pages
            WHERE course=? AND id IN ({placeholders})""",
            (course, *batch),
        )
        for pid, title, anchor, body in rows:
            header = f"{title or ''} {anchor or ''}".casefold()
            text = header + "\n" + (body or "").casefold()
            positions = []
            headings = 0
            for group in groups:
                if pattern := _ALIAS_PATTERNS.get(group):
                    match = pattern.search(text)
                    pos = match.start() if match else -1
                else:
                    pos = text.find(group[0])
                if pos >= 0:
                    positions.append(pos)
                    headings += pos < len(header)
            if positions:
                nearby = len(positions) > 1 and max(positions) - min(positions) <= 160
                scores[pid] = 4 * len(positions) + headings + 2 * nearby
    return scores


def _rrf(*rankings, k=60):
    """Reciprocal rank fusion with tied ranks and deterministic page order."""
    scores = defaultdict(float)
    for ranking in rankings:
        previous = None
        for i, pid in enumerate(sorted(ranking, key=lambda p: (-ranking[p], p)), 1):
            value = ranking[pid]
            if value != previous:
                rank = i
                previous = value
            scores[pid] += 1 / (k + rank)
    return scores


def _terms(query):
    text = " ".join(query.split())[:500]
    words = re.findall(r"[a-zA-Z0-9_]+|[\u3400-\u9fff]+", text)
    terms = [text, *words]
    for word in words:
        if "\u3400" <= word[0] <= "\u9fff" and len(word) > 3:
            terms.extend(word[i : i + 3] for i in range(len(word) - 2))
    return list(dict.fromkeys(t for t in terms if t))[:40]


def _matches(db, course, terms):
    """Keep FTS's numeric BM25 signal. Trigram can't index short Chinese terms."""
    phrases = ['"' + t.replace('"', '""') + '"' for t in terms if len(t) >= 3]
    hits = {}
    if phrases:
        for pid, rank in db.execute(
            """SELECT p.id, bm25(idx,5,4,1) FROM idx JOIN active_pages p ON p.id=idx.rowid
            WHERE idx MATCH ? AND p.course=? ORDER BY 2, p.id""",
            (" OR ".join(phrases), course),
        ):
            hits[pid] = -rank
    short = [t for t in terms if len(t) == 2 or (len(t) == 1 and len(terms) == 1)]
    if not hits:
        # Compound Chinese questions may have only one two-character match.
        short.extend(
            t[:2] for t in terms if len(t) > 2 and "\u3400" <= t[0] <= "\u9fff"
        )
    if short:
        short = list(dict.fromkeys(short))[:12]
        expr = " OR ".join(
            "instr(lower(coalesce(title,'')||' '||coalesce(anchor,'')||' '||body),lower(?))"
            for _ in short
        )
        for (pid,) in db.execute(
            f"SELECT id FROM active_pages WHERE course=? AND ({expr})", (course, *short)
        ):
            hits.setdefault(pid, 0.0)
    best = max(hits.values(), default=0) or 1
    return {k: 1.0 + 2 * v / best for k, v in hits.items()}


def _misses(db, course):
    """Count unlogged legacy failures once. Include errors on sibling questions."""
    return dict(
        db.execute(
            """WITH errors AS (
          SELECT c.concept_id cid, q.page_id pid FROM review_logs l
          JOIN srs_cards c ON c.id=l.card_id
          LEFT JOIN questions q ON q.id=c.question_id AND q.course=c.course
          WHERE c.course=? AND (l.mastery_level<=2 OR l.mistake_tag IS NOT NULL)
          UNION ALL
          SELECT q.concept_id, q.page_id FROM attempts a
          JOIN questions q ON q.id=a.qid AND q.course=a.course
          WHERE a.course=? AND (a.score<100 OR a.uncertain)
          AND NOT EXISTS(SELECT 1 FROM review_logs WHERE attempt_id=a.id)
        ), weights AS (
          SELECT pid, 2 AS w FROM errors WHERE pid IS NOT NULL
          UNION ALL SELECT cp.page_id,1 FROM errors e
          JOIN concept_pages cp ON cp.concept_id=e.cid
        ) SELECT pid,min(4,sum(w)) FROM weights GROUP BY pid""",
            (course, course),
        )
    )


def window(text, terms, budget):
    """Center the excerpt on the most specific matching phrase, even near EOF."""
    if len(text) <= budget:
        return text
    lower = text.lower()
    start = 0
    for term in sorted(terms, key=len, reverse=True):
        pos = lower.find(term.lower())
        if pos >= 0:
            start = min(
                len(text) - budget, max(0, pos - max(0, budget - len(term)) // 3)
            )
            break
    return text[start : start + budget]


def tier_metadata(tier):
    metadata = dict(tier=tier or "T2")
    if tier == "T0":
        metadata["authority"] = "T0_final_review"
    return metadata


def question_context(db, course, qid, budget):
    """Recover a practice question's prerequisite without forwarding its answer page."""
    from . import engine, providers

    row = db.execute(
        """SELECT p.id,t.tier,c.id cid FROM active_questions q
           JOIN active_pages p ON p.id=q.page_id AND p.course=q.course
           LEFT JOIN file_tiers t ON t.file_id=p.file_id AND t.course=p.course
           LEFT JOIN concept_pages m ON m.page_id=p.id
           LEFT JOIN concepts c ON c.id=m.concept_id AND c.course=q.course AND c.active
           WHERE q.id=? AND q.course=?
           ORDER BY (q.concept_id=c.id) DESC,c.stars DESC,c.id LIMIT 1""",
        (qid, course),
    ).fetchone()
    if not row:
        return {}
    refs = _dictionary(db, course, row["cid"], row, budget // 3)
    hops = [
        dict(
            hop=1,
            page_id=row["id"],
            concept_id=row["cid"],
            **tier_metadata(row["tier"]),
        )
    ]
    sources = []
    for p in refs:
        meta = dict(hop=2, page_id=p["id"], concept_id=p["concept_id"], tier=p["tier"])
        hops.append(meta)
        sources.append(dict(meta, cite=engine.citation(p), quote=p["body"]))
    providers.status("evidence", evidence_hops=hops)
    return dict(evidence_hops=hops, sources=sources)


def _dictionary(db, course, cid, primary, budget):
    """One indexed traversal of the direct edges used by graph._dependencies."""
    if not cid or budget < 32:
        return []
    deadline = time.monotonic() + 0.020
    db.set_progress_handler(lambda: time.monotonic() >= deadline, 500)
    try:
        rows = db.execute(
            """SELECT p.id,p.filename,p.num,p.title,p.anchor,substr(p.body,1,384) body,
            parent.id concept_id,coalesce(t.tier,'T2') tier
            FROM concepts c JOIN json_each(c.prereqs) edge
            JOIN concepts parent ON parent.id=edge.value AND parent.course=c.course AND parent.active
            JOIN concept_pages m ON m.concept_id=parent.id
            JOIN active_pages p ON p.id=m.page_id AND p.course=c.course
            LEFT JOIN file_tiers t ON t.file_id=p.file_id AND t.course=p.course
            WHERE c.id=? AND c.course=? AND c.active AND p.id!=? AND parent.id!=c.id
              AND (c.stars=3 OR ? OR coalesce(parent.mastery_level,parent.mastery,0)<3)
              AND coalesce(t.tier,'T2') IN ('T1','T2')
              AND length(trim(substr(p.body,1,384)))>0
              AND NOT EXISTS(SELECT 1 FROM paper_sealed WHERE page_id=p.id AND hidden)
              AND NOT EXISTS(SELECT 1 FROM questions WHERE page_id=p.id AND label=''
                AND (answer!='' OR analysis!=''))
            ORDER BY coalesce(parent.mastery_level,parent.mastery,0),
                     coalesce(t.tier,'T2'),m.position,p.id LIMIT 8""",
            (cid, course, primary["id"], primary["tier"] == "T0"),
        ).fetchall()
    except sqlite3.OperationalError as exc:
        if getattr(exc, "sqlite_errorcode", None) != sqlite3.SQLITE_INTERRUPT:
            raise
        return []
    finally:
        db.set_progress_handler(None, 0)
    result = []
    for row in rows:
        if time.monotonic() >= deadline or len(result) == 2 or budget < 32:
            break
        if any(
            row["id"] == p["id"] or row["concept_id"] == p["concept_id"] for p in result
        ):
            continue
        # 384 UTF-8 bytes per excerpt is a conservative token ceiling.
        quote = row["body"][:budget].encode()[:384].decode("utf-8", "ignore")
        result.append(dict(row, body=quote, partial=True, hop=2))
        budget -= len(quote)
    return result


def recall(
    db,
    course,
    query,
    *,
    cid=None,
    selected=None,
    budget=6000,
    linked_only=False,
    hops=None,
):
    if selected is None:
        selected = []
    if not isinstance(selected, list) or any(type(i) is not int for i in selected):
        raise ValueError("Expected page ids")
    if (
        not isinstance(query, str)
        or "\x00" in query
        or type(budget) is not int
        or budget <= 0
        or (cid is not None and (type(cid) is not int or not 0 < cid < 2**63))
        or (linked_only and cid is None)
    ):
        raise ValueError("Invalid retrieval parameters")
    terms = _terms(query)
    lexical = _matches(db, course, terms)
    groups = _groups(query)
    related = _cooccurrence(db, course, groups, lexical)
    # Trigram and two-character substring matches are candidates only. An
    # isolated technical query must match a term, not OS in Host or IP in script.
    if query.strip().casefold() in _COMMANDS_AND_ACRONYMS:
        lexical = {pid: score for pid, score in lexical.items() if pid in related}
    fused = _rrf(lexical, related)
    terms.extend(word for group in groups for word in group if word not in terms)
    errors = _misses(db, course)
    chapter = None
    if cid is not None:
        row = db.execute(
            "SELECT chapter FROM concepts WHERE course=? AND active AND id=?",
            (course, cid),
        ).fetchone()
        if not row:
            raise LookupError("Unknown concept")
        chapter = row[0]
    requested = dict.fromkeys(selected)
    order = {pid: i for i, pid in enumerate(requested)}
    candidates = []
    tiers = {}
    for pid, linked, same, position, tier in db.execute(
        """SELECT p.id, max(c.id IS ? AND c.id IS NOT NULL), max(c.chapter=?),
          min(CASE WHEN c.id=? THEN m.position END), t.tier
          FROM active_pages p LEFT JOIN concept_pages m ON m.page_id=p.id
          LEFT JOIN file_tiers t ON t.file_id=p.file_id AND t.course=p.course
          LEFT JOIN concepts c ON c.id=m.concept_id AND c.course=p.course AND c.active
          WHERE p.course=? GROUP BY p.id""",
        (cid, chapter, cid, course),
    ):
        if pid in order and (cid is None or linked):
            requested.pop(pid)
        if linked_only and not linked:
            continue
        if (
            not linked
            and pid not in fused
            and pid not in order
            and (terms or cid is not None)
        ):
            continue
        score = 1.25 * bool(same) + 90 * fused.get(pid, 0) + 0.65 * errors.get(pid, 0)
        tiers[pid] = tier
        if tier == "T0":
            score += 4 + 90 * fused.get(pid, 0)
        candidates.append(
            (order.get(pid, len(order)), not linked, -score, position or 0, pid)
        )
    if requested:
        raise ValueError("Unrelated page")
    pages = []
    truncated = False
    included = set()
    for *_, pid in sorted(candidates):
        if pid in included:
            continue
        if budget <= 0:
            truncated = True
            break
        row = db.execute(
            """SELECT id,filename,num,title,anchor,body FROM active_pages WHERE course=? AND id=?""",
            (course, pid),
        ).fetchone()
        if not row or not (row["body"] or "").strip():
            continue
        refs = []
        if hops is not None and not pages:
            refs = _dictionary(
                db, course, cid, dict(id=pid, tier=tiers[pid]), budget // 3
            )
            budget -= sum(len(p["body"]) for p in refs)
            included.update(p["id"] for p in refs)
            hops.append(
                dict(hop=1, page_id=pid, concept_id=cid, **tier_metadata(tiers[pid]))
            )
            hops.extend(
                dict(hop=2, page_id=p["id"], concept_id=p["concept_id"], tier=p["tier"])
                for p in refs
            )
            from .providers import status

            status("evidence", evidence_hops=hops)
        body = window(row["body"], terms, min(6000, budget))
        partial = len(body) != len(row["body"])
        pages.append(dict(row, body=body, partial=partial, **tier_metadata(tiers[pid])))
        pages.extend(refs)
        budget -= len(body)
        truncated |= partial or bool(refs)
    return pages, truncated
