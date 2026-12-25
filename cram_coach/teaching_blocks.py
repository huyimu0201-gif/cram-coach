"""Opt-in render data from already visible material. Never accept model markup."""

import re

from . import cards, engine, graph, learn, media, papers, rubric


_FENCE = re.compile(
    r"^`{3}([a-zA-Z0-9_+.-]{0,24})[ \t]*\r?\n(.+?)^`{3}[ \t]*\r?$", re.M | re.S
)
_FIELDS = re.compile(
    r"^[ \t#*-]*(核心流程|流程|链路|原理|特征|防护|代码|报文|日志)[ \t]*[:：][ \t]*(.+)$",
    re.M,
)
_SNIPPETS = {"http", "log", "sql", "sh", "py", "c"}


def operations(page, rule, chapter, *, stem="", analysis=""):
    """Extract a bounded, inert excerpt and comparison from one cited source."""
    text = page["body"]
    # In a mixed lecture and problem bank the importer keeps the lecture prefix
    # and all public stems. Never select a different exercise as the example.
    if stem:
        text = text.partition(stem)[0] + "\n" + stem if stem in text else stem
    cite = engine.citation(page)
    visible = dict(_FIELDS.findall(_FENCE.sub("", text)))
    fields = visible | dict(_FIELDS.findall(_FENCE.sub("", analysis)))
    flow = next((fields[k] for k in ("核心流程", "流程", "链路") if k in fields), rule)
    chain = [
        item.strip()[:180] for item in re.split(r"→|->|[;；]", flow) if item.strip()
    ][:12]
    if len(chain) < 2:
        chain = [
            "🟡 明确任务和前提",
            f"🟡 对照「{rule}」核验线索",
            "🟡 给出结论和防护依据",
        ]
    result = dict(
        page_id=page["id"],
        cite=cite,
        chapter=chapter,
        chain=chain,
        cells=[
            fields.get("原理", rule)[:300],
            fields.get("特征", "🟡 从原页标出支持判断的特征。")[:300],
            fields.get("防护", "🟡 原页未标注防护措施，请补充依据。")[:300],
        ],
    )
    language = (page["filename"] or "").rsplit(".", 1)[-1].lower()
    if block := _FENCE.search(text):
        language, code = block[1] or "text", block[2]
    elif language in _SNIPPETS:
        code = text
    else:
        language, code = next(
            (
                (lang, visible[label])
                for label, lang in (("代码", "text"), ("报文", "http"), ("日志", "log"))
                if label in visible
            ),
            ("", ""),
        )
    if code.strip():
        result["snippet"] = dict(
            language=language, text=code[:1600], page_id=page["id"], cite=cite
        )
    return result


def snippet_text(snippet):
    text = snippet["text"].removesuffix("\n")
    return f"```{snippet['language']}\n{text}\n```"


def _ops_block(session, ops, visual):
    if visual == "steps":
        return [
            dict(
                type="steps",
                cite=ops["cite"],
                steps=[dict(number=i, text=s) for i, s in enumerate(ops["chain"], 1)],
            )
        ]
    return [
        dict(
            type="matrix",
            columns=["原理", "特征", "防护"],
            rows=[
                dict(
                    concept_id=session["concept_id"],
                    chapter=ops["chapter"],
                    cells=ops["cells"],
                    page_id=ops["page_id"],
                    cite=ops["cite"],
                )
            ],
        )
    ]


def evidence(cid=None, pid=None, qid=None, formula=False, num=None):
    """Only stable IDs enter the trace. Page titles and filenames can contain paths."""
    result = []
    if cid:
        result.append(dict(kind="concept", concept_id=cid))
    if pid:
        page = dict(kind="page", page_id=pid)
        if type(num) is int:
            page["num"] = num
        result.append(page)
        if formula:
            result.append(dict(kind="formula", page_id=pid))
    if qid:
        result.append(dict(kind="question", question_id=qid))
    return result


def pictures(db, course, kind, pid, qid=None, *, after_line=0, media_id=None):
    """Bind a crop to one display line, excluding every other question's media."""
    if kind == "draft":
        images = db.execute(
            f"SELECT {media.FIELDS} FROM media m WHERE course=? AND id=?",
            (course, media_id),
        )
    elif kind in ("question", "answer"):
        images = [
            pic
            for pic in papers.question_media(db, course, qid, reveal=kind == "answer")
            if pic["kind"] == kind
        ]
    else:
        images = []
    if kind in ("lecture", "formula") or (kind == "question" and not images):
        # A page graphic is only an implicit illustration on a non-paper page.
        # Never use a full paper page as a fallback for a missing question crop.
        if not papers.sealed(db, pid):
            images = db.execute(
                f"""SELECT {media.FIELDS} FROM media m JOIN page_media p ON p.media_id=m.id
                WHERE p.page_id=? AND m.course=?
                AND NOT EXISTS(SELECT 1 FROM question_images WHERE media_id=m.id)
                ORDER BY p.rowid""",
                (pid, course),
            )
    return [
        dict(
            media_id=pic["id"],
            page_id=pid,
            kind=kind,
            after_line=after_line,
            mime=pic["mime"],
            width=pic["width"],
            height=pic["height"],
        )
        for pic in images
        if papers.can_read(db, course, pic["id"])
    ]


def practice(db, course, q, out):
    pid, qid, step = q["page_id"], q["id"], out["step"]
    out["trace"] = evidence(
        out["practice_concept"] or q["concept_id"],
        pid,
        qid,
        step >= 4 and "=" in (q["anchor"] or ""),
        q["num"],
    )
    pics = out["inline_media"]
    if not q["parent"]:
        pics.extend(pictures(db, course, "question", pid, qid))
    if step >= 4:
        used = {p["media_id"] for p in pics}
        role = "formula" if "=" in (q["anchor"] or "") else "lecture"
        pics.extend(
            p
            for p in pictures(db, course, role, pid, after_line=1)
            if p["media_id"] not in used
        )
    if step >= 5:
        pics.extend(pictures(db, course, "answer", pid, qid, after_line=1))
        if out.get("media_id"):
            pics.extend(pictures(db, course, "draft", None, media_id=out["media_id"]))


def annotate(db, course, session, lesson, turns, memory_trace):
    """Persist placement and provenance in the same transaction as the turn."""
    qid = lesson.get("question_id")
    numbers = {}
    for turn in turns:
        meta = turn["meta"]
        if turn["role"] == "user":
            if meta.get("media_id"):
                meta["_media"] = pictures(
                    db, course, "draft", None, media_id=meta["media_id"]
                )
            continue
        kind, step = turn["kind"], turn["step"]
        placement = meta.get("illustration")
        pid = meta.get("page_id", lesson["pages"][0])
        if lesson.get("flow") != "problem_first":
            if step in (1, 3) and qid and kind == "teach" and not meta.get("detour"):
                placement, pid = "question", lesson["question_page"]
            elif step == 3 and qid and kind == "reveal":
                placement, pid = "answer", lesson["question_page"]
            elif kind == "teach":
                placement = (
                    "formula"
                    if not lesson.get("ops") and "=" in lesson["rule"]
                    else "lecture"
                )
        if placement == "answer":
            papers.reveal(db, course, qid)
        if placement:
            line = 0 if placement == "question" else len(turn["content"].splitlines())
            meta["_media"] = pictures(db, course, placement, pid, qid, after_line=line)
        if pid not in numbers:
            source = db.execute(
                "SELECT num FROM pages WHERE course=? AND id=?", (course, pid)
            ).fetchone()
            numbers[pid] = source[0] if source else None
        meta["_trace"] = (
            evidence(
                meta.get("concept_id", session["concept_id"]),
                pid,
                qid if not meta.get("detour") else None,
                placement == "formula",
                numbers[pid],
            )
            + memory_trace
        )
        if meta.get("phase") == "grading":
            meta["_trace"].append(
                dict(kind="question", question_id=lesson["grading"]["question_id"])
            )


def visible_turns(db, course, session, lesson, turns):
    for turn in turns:
        meta = turn["meta"]
        if meta.get("phase") == "grading" and "grading" in lesson:
            meta["passed"] = rubric.passed(lesson["grading"])
        turn["inline_media"] = [
            pic
            for pic in meta.pop("_media", [])
            if papers.can_read(db, course, pic["media_id"])
        ]
        if turn["role"] == "assistant":
            turn["trace"] = meta.pop("_trace", None) or evidence(
                session["concept_id"], meta.get("page_id", lesson["pages"][0])
            )


def _comparison(db, course, node, compare_id):
    if compare_id is not None:
        if type(compare_id) is not int or compare_id == node["id"]:
            raise ValueError("Select another concept")
        other = learn.topic(db, course, compare_id)
    else:
        rows = db.execute(
            """SELECT id,title,chapter,stars,
               EXISTS(SELECT 1 FROM srs_cards s JOIN review_logs l ON l.card_id=s.id
                 WHERE s.course=c.course AND s.concept_id=c.id AND l.mistake_tag IS NOT NULL) AS missed
               FROM concepts c WHERE c.active AND c.course=? AND id!=?""",
            (course, node["id"]),
        )
        row = max(
            rows,
            key=lambda r: (
                r["chapter"] != node["chapter"],
                rubric._coverage(node["title"], r["title"]),
                r["missed"],
                r["stars"],
                -r["id"],
            ),
            default=None,
        )
        if not row:
            return []
        other = learn.topic(db, course, row[0])
    rows = []
    for c in (node, other):
        p = db.execute(
            """SELECT p.id,p.anchor,p.filename,p.num,substr(p.body,1,180) AS body FROM active_pages p
               JOIN concept_pages m ON m.page_id=p.id WHERE p.course=? AND m.concept_id=?
               ORDER BY m.position LIMIT 1""",
            (course, c["id"]),
        ).fetchone()
        if not p:
            return []
        rows.append(
            dict(
                concept_id=c["id"],
                chapter=c["chapter"],
                page_id=p["id"],
                cells=[c["title"], p["anchor"] or c["title"], p["body"] or ""],
                cite=engine.citation(p),
            )
        )
    return [dict(type="matrix", columns=["考点", "关键依据", "原页语境"], rows=rows)]


def _diagram(db, course, node):
    cid = node["id"]
    related = db.execute(
        """SELECT a.id,a.title,b.id,b.title FROM concepts b JOIN json_each(b.prereqs) j
           JOIN concepts a ON a.id=j.value AND a.course=b.course
           WHERE b.course=? AND b.active AND a.active AND (b.id=? OR a.id=?)
           ORDER BY a.id,b.id LIMIT 16""",
        (course, cid, cid),
    ).fetchall()
    if not related:
        return []
    titles = {a: title for a, title, _, _ in related} | {
        b: title for _, _, b, title in related
    }
    lines = ["flowchart TD"]
    for key, title in titles.items():
        lines.append(f'  n{key}["{graph.mermaid_label(title)}"]')
    lines.extend(f"  n{a} --> n{b}" for a, _, b, _ in related)
    return [dict(type="mermaid", source="\n".join(lines))]


def blocks(db, course, session, lesson, visual, compare_id):
    if (
        lesson.get("ops")
        and session["current_step"] >= 2
        and not lesson.get("detours")
        and (visual in (None, "steps") or (visual == "matrix" and compare_id is None))
    ):
        return _ops_block(session, lesson["ops"], visual)
    if visual is None:
        return []
    if visual not in ("intuition", "steps", "matrix", "mermaid"):
        raise ValueError("Unknown visual type")
    if session["current_step"] < 2 or lesson.get("detours"):
        return []
    node = learn.topic(db, course, session["concept_id"])
    if visual == "matrix":
        return _comparison(db, course, node, compare_id)
    if visual == "mermaid":
        return _diagram(db, course, node)
    if visual == "intuition":
        card = lesson["card"]
        return [
            dict(
                type=visual,
                concept=node["title"],
                intuition=card["intuition"],
                principle=card["definition"],
                cite=lesson["source_ref"],
            )
        ]
    if session["current_step"] < 4 and not (
        lesson.get("flow") == "problem_first" and lesson.get("solution")
    ):
        return []
    parts = []
    for raw in re.split(r"\n|(?=[①②③④⑤⑥])|(?<=。)", lesson["solution"]):
        text = raw.strip()
        if not text.strip("⚠️🟡 "):
            continue
        if parts and cards._CITE.fullmatch(text):
            parts[-1] += " " + text
        else:
            parts.append(text)
    if len(parts) < 2:
        return []
    return [
        dict(
            type=visual,
            cite=lesson["source_ref"],
            steps=[dict(number=i, text=s) for i, s in enumerate(parts, 1)],
        )
    ]
