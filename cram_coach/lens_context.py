"""Build bounded, course-local lens inputs without exposing unreleased answer keys."""

import re
import time
from collections import Counter

from . import engine, memory, problem_first, retrieval, rubric, srs
from .lens_catalog import DAILY_TASKS

WINDOW = 7 * 86400
_PATH = re.compile(
    r"(?:file:/+|[a-zA-Z]:[\\/]|\\\\|(?<![A-Za-z0-9./])/(?:[\w.-]+/)+)[^\s，。；、？！）】」]*"
)


def clean(text):
    return _PATH.sub("〔路径已隐藏〕", text)


def clean_values(value):
    if isinstance(value, str):
        return clean(value)
    if isinstance(value, list):
        return [clean_values(v) for v in value]
    if isinstance(value, dict):
        return {k: clean_values(v) for k, v in value.items()}
    return value


def positive(value):
    if type(value) is not int or not 0 < value < 2**63:
        raise ValueError("Invalid id")
    return value


def _nodes(db, course, weak, context):
    weights = Counter({w["concept_id"]: w["count"] for w in weak})
    active = Counter()
    for w in context["weaknesses"]:
        active[w["concept_id"]] += w["count"]
    nodes = {}
    for row in db.execute(
        """SELECT c.id,c.course,c.title,c.chapter,c.stars,c.mastery_level,c.mastery
        FROM concepts c WHERE c.course=? AND c.active AND EXISTS (
        SELECT 1 FROM concept_pages m JOIN active_pages p ON p.id=m.page_id
        WHERE m.concept_id=c.id AND p.course=c.course AND length(trim(p.body))>0)""",
        (course,),
    ):
        level = row["mastery_level"]
        if level is None:
            level = (0, 1, 3, 4)[row["mastery"]]
        cid = row["id"]
        nodes[cid] = dict(row, level=level, weight=max(active[cid], weights[cid]))
    return nodes


def _priority(n):
    return (-n["weight"], n["level"] >= 4, abs(n["level"] - 2), -n["stars"], n["id"])


def _daily(db, course, candidates, topic):
    seen = dict(
        db.execute(
            "SELECT topic,seen_at FROM lens_topics WHERE course=? AND seen_at>=?",
            (course, time.time() - WINDOW),
        )
    )
    # Try other concepts first, then different tasks on the same concept.
    oldest = None
    for angle in DAILY_TASKS:
        for node in candidates:
            name = clean(f"{topic or node['title']} · {angle}")
            if name not in seen:
                return node, name, None
            if oldest is None or seen[name] < oldest[2]:
                oldest = node, name, seen[name]
    return oldest


def _other(nodes, node, target, cross):
    choices = [n for n in nodes.values() if n != node]
    if target:
        # Do not attach the evidence for a different target to a free-form comparison.
        choices = [n for n in choices if engine.norm(target) in engine.norm(n["title"])]
    return max(
        choices,
        key=lambda n: (
            cross and n["chapter"] != node["chapter"],
            rubric._coverage(target or node["title"], n["title"]),
            n["weight"],
            n["stars"],
            -n["id"],
        ),
        default=None,
    )


def _question(db, course, qid):
    row = db.execute(
        """SELECT q.id,q.concept_id,q.stem,q.options,q.page_id,q.answer,q.analysis,
        EXISTS(SELECT 1 FROM paper_reveals r WHERE r.question_id=q.id)
        OR EXISTS(SELECT 1 FROM attempts a WHERE a.qid=q.id AND a.course=q.course)
        OR EXISTS(SELECT 1 FROM mock_items i JOIN mock_exams e ON i.exam_id=e.id
            WHERE e.course=q.course AND i.question_id=q.id AND e.status='submitted') AS released
        FROM active_questions q WHERE q.course=? AND q.id=?""",
        (course, qid),
    ).fetchone()
    if not row:
        raise LookupError("Unknown question")
    return row


def _source(p, cid, quote):
    return dict(
        page_id=p["id"],
        concept_id=p.get("concept_id", cid),
        cite=engine.citation(p),
        num=p["num"],
        quote=quote,
        **retrieval.tier_metadata(p.get("tier")),
    )


def _page_node(db, pid, nodes, cid):
    linked = [
        r[0]
        for r in db.execute(
            "SELECT concept_id FROM concept_pages WHERE page_id=? ORDER BY position,concept_id",
            (pid,),
        )
        if r[0] in nodes
    ]
    if cid is not None and cid not in linked:
        raise ValueError("Unrelated concept")
    if not linked:
        raise LookupError("No linked source")
    return cid or linked[0]


def _focus(db, course, nodes, cid, pid, question, topic, selection, daily):
    if cid is not None and cid not in nodes:
        raise LookupError("Unknown concept or no coverage")
    if question:
        owner = question["concept_id"]
        if owner and owner in nodes:
            if cid and cid != owner:
                raise ValueError("Unrelated question")
            cid = owner
    if pid:
        cid = _page_node(db, pid, nodes, cid)
    if not cid and (topic or selection):
        query = topic or selection[:500]
        match = next(
            (
                n
                for n in nodes.values()
                if engine.norm(n["title"]) == engine.norm(query)
            ),
            None,
        )
        if match:
            cid = match["id"]
        else:
            pages, _ = retrieval.recall(db, course, query, budget=600)
            if not pages:
                raise LookupError("No coverage")
            pid = pages[0]["id"]
            cid = _page_node(db, pid, nodes, None)
    candidates = [nodes[cid]] if cid else sorted(nodes.values(), key=_priority)
    if not candidates:
        raise LookupError("No coverage")
    if daily:
        node, topic, seen = _daily(db, course, candidates, topic)
    else:
        node, seen = candidates[0], None
    return node, pid, topic or node["title"], seen


def _errors(db, course, cid, qid):
    """Retrieve failure signals, never raw responses, review notes or answer keys."""
    return [
        dict(r)
        for r in db.execute(
            """WITH failures AS (
            SELECT a.qid,coalesce(nullif(a.mistake_tag,''),'guessed') tag
            FROM attempts a WHERE a.course=? AND (a.score<100 OR a.uncertain)
            AND NOT EXISTS(SELECT 1 FROM review_logs WHERE attempt_id=a.id)
            UNION ALL
            SELECT s.question_id,coalesce(l.mistake_tag,'flagged')
            FROM review_logs l JOIN srs_cards s ON s.id=l.card_id
            WHERE s.course=? AND (l.mistake_tag IS NOT NULL OR l.flagged OR l.mastery_level<=2)
        )
        SELECT q.id question_id, substr(q.stem,1,240) stem,f.tag,count(*) frequency
        FROM failures f JOIN active_questions q ON q.id=f.qid
        JOIN concept_pages m ON m.page_id=q.page_id
        WHERE q.course=? AND m.concept_id=? AND (q.concept_id IS NULL OR q.concept_id=?)
        GROUP BY q.id,f.tag ORDER BY (q.id IS ?) DESC,frequency DESC,q.id LIMIT 4""",
            (course, course, course, cid, cid, qid),
        )
    ]


def build(
    db,
    course,
    args,
    budget,
    *,
    pid=None,
    selection="",
    visible=None,
    history=(),
    turn=1,
):
    lens_id = args["lens_id"]
    cid = positive(args["concept_id"]) if "concept_id" in args else None
    qid = positive(args["question_id"]) if "question_id" in args else None
    question = _question(db, course, qid) if qid else None
    if question:
        pid = question["page_id"]
    context = memory.context(db, course)
    if lens_id == "borrow_solutions":
        context["preferences"] = list(
            map(
                dict,
                db.execute(
                    """SELECT kind,substr(text,1,240) text FROM memories WHERE course IS NULL
            AND layer='L3' AND NOT mastered ORDER BY (kind='analogy') DESC,id DESC LIMIT 6"""
                ),
            )
        )
    weak = srs._radar(db, course)["weak_points"]
    nodes = _nodes(db, course, weak, context)
    topic = args.get("topic", "")
    if visible is not None and cid in nodes and nodes[cid]["title"] not in visible:
        topic = (selection or (question["stem"] if question else "") or "当前问题")[
            :180
        ]
    node, pid, topic, seen = _focus(
        db,
        course,
        nodes,
        cid,
        pid,
        question,
        topic,
        selection,
        lens_id == "zpd_daily",
    )
    cid = node["id"]
    message = args.get("message", "")
    target = args.get("compare_target", "")
    stem = (
        "\n".join(filter(None, (question["stem"], question["options"])))
        if question
        else ""
    )
    reference = ""
    hidden = []
    if question:
        if question["released"] and visible is None and lens_id != "socratic_probe":
            reference = "\n".join(
                filter(None, (question["analysis"], question["answer"]))
            )[:1500]
        else:
            hidden += [question["answer"], question["analysis"]]
    query = " ".join([selection[:200], stem[:120], topic[:120], message[:160]]).strip()
    compare = lens_id == "steelman_compare"
    cross = lens_id == "zpd_daily"
    other = _other(nodes, node, target, cross) if compare or cross else None
    other_pages = []
    if other and budget >= 2:
        other_pages, _ = retrieval.recall(
            db,
            course,
            target or other["title"],
            cid=other["id"],
            budget=min(600, budget // 2),
            linked_only=True,
        )
    if other_pages:
        budget -= len(other_pages[0]["body"])
    hops = []
    pages, _ = retrieval.recall(
        db,
        course,
        query,
        cid=cid,
        selected=[pid] if pid else [],
        budget=budget,
        linked_only=True,
        hops=hops if visible is None else None,
    )
    if not pages:
        raise LookupError("No coverage")
    primary = pages[0]
    formulas = []
    if visible is not None:
        # In a staged lesson only previously displayed evidence may be used.
        quote = visible[:budget]
        # A teacher's explanation is context, never a verbatim page quotation.
        passage = "\n".join(
            line.strip()
            for line in primary["body"].splitlines()
            if line.strip() and line.strip() in quote
        )
        sources = [_source(primary, cid, passage)]
        formula = ""
        if visible and primary["anchor"] and primary["anchor"] in visible:
            formula = primary["anchor"]
            formulas.append(dict(sources[0], formula=formula))
    else:
        sources = [_source(p, cid, p["body"].strip()) for p in pages[:4]]
        quote = sources[0]["quote"]
        rule, src = problem_first._initial_rule(
            db, node, dict(primary, stem=stem, page_id=primary["id"]), pages[:4]
        )
        formula = rule if re.search(r"[=＝≈∑≤≥→∫]|公式|定理|\\frac", rule) else ""
        if formula:
            ref = _source(src, cid, formula)
            formulas.append(dict(ref, formula=formula))
            if all(p["page_id"] != src["id"] for p in sources):
                sources.append(ref)
    compare_quote = related = ""
    if other_pages:
        related = other["title"]
        p = other_pages[0]
        compare_quote = p["body"].strip()
        sources.append(_source(p, other["id"], compare_quote))
        if compare:
            target = target or related
    mistakes = _errors(db, course, cid, qid)
    if visible is not None:
        for error in mistakes:
            error.pop("stem")
        for item in [*weak, *context["weaknesses"]]:
            if item.get("title") and item["title"] not in visible:
                item.pop("title")
    material = dict(
        lens_id=lens_id,
        topic=topic,
        concept_id=cid,
        question_id=qid,
        message=message,
        selection=selection,
        stem=stem[:3000],
        reference=reference,
        sources=sources,
        evidence_hops=hops,
        quote=quote[:500],
        formula=formula,
        formulas=formulas,
        compare_target=target,
        compare_quote=compare_quote,
        related=related,
        mastery_level=node["level"],
        weak_points=weak[:5],
        mistakes=mistakes,
        memory=context,
        history=[
            dict(role=t["role"], content=t["content"][:600]) for t in history[-10:]
        ],
        round=turn,
        staged=visible is not None,
    )
    return clean_values(material), seen, hidden
