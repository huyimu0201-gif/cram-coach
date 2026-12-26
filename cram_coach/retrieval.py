"""Rank active, course-local evidence. FTS queries contain quoted data only."""

from collections import defaultdict
import json
import re

from . import embeddings, lexical


def _terms(query):
    """Plain terms for excerpt selection in lessons and local follow-ups."""
    words, pairs = lexical.terms(query)
    return words + pairs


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


def rank(db, course, query, *, passages=None):
    """Fuse independent model and FTS5 rankings without exposing raw vector scores."""
    lexical_hits, terms = lexical.matches(db, course, query)
    # Numbers, option keys, code identifiers and formulas are literal lookups.
    # A nearby embedding must not turn a wrong value into a search hit.
    literal = re.fullmatch(
        r"[\W\d_]+|[A-Z0-9]{2,}|\s*\d+[.)、]\s*[A-H]\s*", query
    ) or re.search(r"[a-z][A-Z]|[_=]", query)
    semantic = (
        embeddings.rank(db, course, query, passages=passages)
        if terms and not literal
        else {}
    )
    # A moderate similarity is useful to rerank lexical matches, but is weak
    # evidence for adding a page with no matching terms at all.
    vector_hits = {
        pid: score
        for pid, score in semantic.items()
        if pid in lexical_hits or score >= 0.74
    }
    fused = _rrf(lexical_hits, vector_hits)
    # Reward an exact match even when a model prefers a topical neighbour.
    for pid, weight in lexical_hits.items():
        if weight >= lexical.EXACT_WEIGHT:
            fused[pid] += 0.02
    return fused, terms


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


def window(text, terms, budget, *, offset=0):
    """Center the excerpt on the most specific matching phrase, even near EOF."""
    if len(text) <= budget:
        return text
    lower = text.lower()
    start = min(len(text) - budget, max(0, offset))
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


def _dictionary(db, course, cid, primary, budget, terms=()):
    """Stream one visible passage per prerequisite, within the caller's budget."""
    if not cid or budget < 32:
        return []
    rows = db.execute(
        """SELECT p.id,p.filename,p.num,p.title,p.anchor,p.body,
        parent.id concept_id,parent.title term,coalesce(t.tier,'T2') tier
        FROM concepts c CROSS JOIN json_each(c.prereqs) edge
        CROSS JOIN concepts parent ON parent.id=edge.value AND parent.course=c.course AND parent.active
        CROSS JOIN concept_pages m ON m.concept_id=parent.id
        CROSS JOIN active_pages p ON p.id=m.page_id AND p.course=c.course
        LEFT JOIN file_tiers t ON t.file_id=p.file_id AND t.course=p.course
        WHERE c.id=? AND c.course=? AND c.active AND p.id!=? AND parent.id!=c.id
          AND (c.stars=3 OR ? OR coalesce(parent.mastery_level,parent.mastery,0)<3)
          AND coalesce(t.tier,'T2') IN ('T1','T2') AND length(trim(p.body))>0
          AND NOT EXISTS(SELECT 1 FROM questions WHERE page_id=p.id AND label=''
            AND (answer!='' OR analysis!=''))
        ORDER BY coalesce(parent.mastery_level,parent.mastery,0),
                 coalesce(t.tier,'T2'),m.position,p.id""",
        (cid, course, primary["id"], primary["tier"] == "T0"),
    )
    picks = []
    for row in rows:
        if any(
            row["id"] == p["id"] or row["concept_id"] == p["concept_id"] for p in picks
        ):
            continue
        picks.append(dict(row))
        if len(picks) == 2:
            break
    result = []
    for i, row in enumerate(picks):
        targets = [*terms, row.pop("term")]
        share = budget // (len(picks) - i)
        quote = window(row["body"], targets, share)
        partial = len(quote) < len(row["body"])
        result.append(dict(row, body=quote, partial=partial, hop=2))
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
    if requested:
        valid = db.execute(
            """SELECT count(*) FROM json_each(?) j CROSS JOIN active_pages p ON p.id=j.value
            WHERE p.course=? AND (? IS NULL OR EXISTS(
                SELECT 1 FROM concept_pages cp WHERE cp.page_id=p.id AND cp.concept_id=?))""",
            (json.dumps(list(requested)), course, cid, cid),
        ).fetchone()[0]
        if valid != len(requested):
            raise ValueError("Unrelated page")
    order = {pid: i for i, pid in enumerate(requested)}
    passages = {}
    fused, terms = rank(db, course, query, passages=passages)
    if not fused and not requested and terms and cid is None:
        return [], False
    errors = _misses(db, course)
    candidates = []
    tiers = {}
    scope = ""
    params = (cid, chapter, cid)
    if terms or cid is not None:
        # Resolve a small set of FTS hits, selected and concept-linked pages.
        # A rare term should not have to walk the entire course.
        scope = """(
            SELECT value AS id FROM json_each(?)
            UNION SELECT page_id FROM concept_pages WHERE concept_id=?
        ) ids CROSS JOIN"""
        params += (json.dumps(list(fused.keys() | requested.keys())), cid)
    target = "ON p.id=ids.id" if scope else ""
    for pid, linked, same, position, tier in db.execute(
        f"""SELECT p.id, max(c.id IS ? AND c.id IS NOT NULL), max(c.chapter=?),
          min(CASE WHEN c.id=? THEN m.position END), t.tier
          FROM {scope} active_pages p {target} LEFT JOIN concept_pages m ON m.page_id=p.id
          LEFT JOIN file_tiers t ON t.file_id=p.file_id AND t.course=p.course
          LEFT JOIN concepts c ON c.id=m.concept_id AND c.course=p.course AND c.active
          WHERE p.course=? GROUP BY p.id""",
        (*params, course),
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
                db, course, cid, dict(id=pid, tier=tiers[pid]), budget // 3, terms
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
        body = window(
            row["body"], terms, min(6000, budget), offset=passages.get(pid, 0)
        )
        partial = len(body) != len(row["body"])
        pages.append(dict(row, body=body, partial=partial, **tier_metadata(tiers[pid])))
        pages.extend(refs)
        budget -= len(body)
        truncated |= partial or any(ref["partial"] for ref in refs)
    return pages, truncated
