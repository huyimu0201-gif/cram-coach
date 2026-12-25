"""Local print data and a self-contained, course-scoped Obsidian vault."""

from collections import defaultdict
from contextlib import closing
from io import BytesIO
import json
import re
from zipfile import ZipFile, ZIP_DEFLATED

from . import media, memory, outline, papers, sprint
from .db import connect
from .engine import citation

_FORMULA = re.compile(r"[=≈≠≤≥∑∫]|公式|定理|\\(?:frac|sum|int)\b")
_SYMBOL = re.compile(r"[a-zA-Z]+|[\u3400-\u9fff]{2,5}")


def _refs(db, course, page_id, qid=None):
    if qid is not None:
        images = papers.question_media(db, course, qid, reveal=True)
        if images or papers.sealed(db, page_id):
            return images
    return media.for_page(db, course, page_id)


def _mistakes(db, course):
    """One entry per recurring mistake. Also include mock and photograph reviews."""
    result = []
    for r in db.execute(
        """
        SELECT q.id question_id,q.page_id,q.stem,p.filename,p.num,
          coalesce(nullif(q.analysis,''),q.answer,'') correction,
          coalesce(nullif(a.mistake_tag,''),'guessed') tag,count(*) frequency,
          max(a.id) attempt_id
        FROM attempts a JOIN questions q ON q.id=a.qid AND q.course=a.course
        JOIN pages p ON p.id=q.page_id AND p.course=q.course
        WHERE a.course=? AND (a.uncertain OR a.score<100)
        GROUP BY q.id,tag ORDER BY frequency DESC,q.id""",
        (course,),
    ):
        pictures = _refs(db, course, r["page_id"], r["question_id"])
        for row in db.execute(
            """SELECT DISTINCT m.id,m.mime,m.width,m.height
            FROM practice_details d JOIN media m ON m.id=d.media_id
            JOIN attempts a ON a.id=d.attempt_id WHERE m.course=? AND a.qid=?
              AND (a.score<100 OR a.uncertain)""",
            (course, r["question_id"]),
        ):
            if papers.can_read(db, course, row["id"]):
                pictures.append(dict(row))
        result.append(dict(r, cite=citation(r), media=pictures))
    for r in db.execute(
        """
        SELECT s.id card_id,s.front stem,s.question_id,s.source_ref cite,s.back correction,
            coalesce(l.mistake_tag,'flagged') tag,count(*) frequency
        FROM available_cards s JOIN review_logs l ON l.card_id=s.id
        WHERE s.course=? AND l.attempt_id IS NULL AND (l.mistake_tag IS NOT NULL OR l.flagged)
        GROUP BY s.id,tag""",
        (course,),
    ):
        images = media.for_card(db, course, r["card_id"])
        result.append(dict(r, media=images))
    for item in result:
        key = {
            "calculation": "calc_error",
            "omission": "misread",
            "uncertain": "guessed",
        }.get(item["tag"], item["tag"])
        item["tip"] = memory.ADVICE.get(key, "圈出错因对应的条件，再对照原题核验。")
    return sorted(result, key=lambda x: -x["frequency"])


def print_sheet(db, course, *, reindex=True):
    if reindex:
        outline.index(db, course)
    topics, formulas, seen = {}, [], set()
    for row in db.execute(
        """
        SELECT p.id page_id,p.filename,p.num,p.anchor,p.body,c.id concept_id,c.chapter,c.title
        FROM concepts c JOIN concept_pages cp ON cp.concept_id=c.id
        JOIN active_pages p ON p.id=cp.page_id AND p.course=c.course
        WHERE c.course=? AND c.active ORDER BY c.stars DESC,c.id,cp.position""",
        (course,),
    ):
        cid, pid = row["concept_id"], row["page_id"]
        base = dict(
            concept_id=cid,
            chapter=row["chapter"],
            title=row["title"],
            page_id=pid,
            cite=citation(row),
            anchor=row["anchor"],
            media=media.for_page(db, course, pid),
        )
        topics.setdefault(cid, base)
        if papers.sealed(db, pid):
            continue
        for line in [row["anchor"] or "", *(row["body"] or "").splitlines()]:
            text = re.sub(r"^(?:Anchor|公式)\s*[:：]\s*", "", line.strip(), flags=re.I)
            if (
                not 2 <= len(text) <= 240
                or not _FORMULA.search(text)
                or re.search(r"\?|？|参考答案|解析|^(?:Q|Answer|Analysis):", text, re.I)
                or (cid, text) in seen
            ):
                continue
            seen.add((cid, text))
            formulas.append(dict(base, formula=text))
    # Prefer pairs sharing notation, backed by different chapters. Bound the
    # candidate pool so the work stays linear for very large courses.
    matrix, by_token, chapters = [], defaultdict(list), {}
    for item in topics.values():
        terms = set(_SYMBOL.findall((item["anchor"] or "") + " " + item["title"]))
        matches = {}
        for term in sorted(terms):
            for other in by_token[term]:
                if item["chapter"] != other["chapter"]:
                    matches[other["concept_id"]] = matches.get(
                        other["concept_id"], []
                    ) + [term]
            if len(by_token[term]) < 8:
                by_token[term].append(item)
        previous = next(
            (x for name, x in chapters.items() if name != item["chapter"]), None
        )
        chapters.setdefault(item["chapter"], item)
        if matches:
            previous = topics[max(matches, key=lambda k: len(matches[k]))]
        if previous and previous["anchor"] != item["anchor"]:
            matrix.append(
                dict(
                    left=previous,
                    right=item,
                    shared=matches.get(previous["concept_id"], []),
                )
            )
        if len(matrix) >= 24:
            break
    return dict(
        print_layout=dict(paper="A4", columns=3, margin_mm=8),
        formulas=formulas,
        confusion_matrix=matrix,
        pitfalls=_mistakes(db, course)[:50],
    )


def _slug(text):
    return re.sub(r"[^\w .-]+", "-", text).strip(" .-")[:72] or "Note"


def _frontmatter(course, title, tags):
    data = {"course": course, "title": title, "tags": tags}
    return (
        "---\n"
        + "".join(
            f"{key}: {json.dumps(value, ensure_ascii=False)}\n"
            for key, value in data.items()
        )
        + "---\n\n"
    )


def obsidian(data, course):
    output = BytesIO()
    with closing(connect(data)) as db, ZipFile(output, "w", ZIP_DEFLATED) as archive:
        db.execute("BEGIN")
        sprint.guard(db, course, "export", {})
        if not db.execute("SELECT 1 FROM courses WHERE name=?", (course,)).fetchone():
            raise LookupError("Unknown course")
        outline.index(db, course)
        assets = {}

        def pictures(items):
            links = []
            for image in items:
                mid = image["id"]
                if mid not in assets:
                    mime, content = media.read(db, course, mid)
                    name = f"assets/{mid}." + ("png" if mime == "image/png" else "jpg")
                    archive.writestr(name, content)
                    assets[mid] = name
                links.append("![[" + assets[mid] + "]]")
            return "\n".join(dict.fromkeys(links))

        nodes = db.execute(
            """SELECT c.*,n.note,n.card FROM concepts c
            LEFT JOIN concept_notes n ON n.concept_id=c.id
            WHERE c.course=? AND c.active ORDER BY chapter,c.id""",
            (course,),
        ).fetchall()
        names = {c["id"]: f"{c['id']} {_slug(c['title'])}" for c in nodes}
        index = [
            _frontmatter(course, course, ["course"]),
            "# " + course,
            "[[Mistakes]]",
        ]
        chapter = None
        for node in nodes:
            cid = node["id"]
            if chapter != node["chapter"]:
                chapter = node["chapter"]
                index.append("## " + chapter)
            index.append("[[" + names[cid] + "]]")
            lines = [
                _frontmatter(course, node["title"], ["chapter"]),
                "# " + node["title"],
                node["chapter"],
            ]
            prereqs = [
                f"[[{names[p]}]]" for p in json.loads(node["prereqs"]) if p in names
            ]
            if prereqs:
                lines += ["## 先修", " · ".join(prereqs)]
            if node["note"]:
                lines += ["## 笔记", node["note"]]
            if node["card"]:
                card = json.loads(node["card"])
                for key in (
                    "intuition",
                    "definition",
                    "reasoning",
                    "example",
                    "mistakes",
                ):
                    if card.get(key):
                        lines.append(card[key])
            for p in db.execute(
                """SELECT p.* FROM concept_pages m JOIN active_pages p ON p.id=m.page_id
                WHERE m.concept_id=? AND p.course=? ORDER BY m.position""",
                (cid, course),
            ):
                lines += [
                    "## " + citation(p),
                    p["body"] or "",
                    pictures(media.for_page(db, course, p["id"])),
                ]
                for q in db.execute(
                    "SELECT id FROM active_questions WHERE course=? AND page_id=?",
                    (course, p["id"]),
                ):
                    lines.append(pictures(papers.question_media(db, course, q["id"])))
            archive.writestr(
                "Chapters/" + names[cid] + ".md", "\n\n".join(filter(None, lines))
            )
        mistakes = [_frontmatter(course, "错题", ["mistakes"]), "# 错题"]
        for item in _mistakes(db, course):
            mistakes += [
                "## " + item["stem"],
                f"#错题/{_slug(item['tag'])} × {item['frequency']}",
                item["tip"],
                item["correction"],
                item["cite"],
                pictures(item["media"]),
            ]
        archive.writestr("Mistakes.md", "\n\n".join(filter(None, mistakes)))
        archive.writestr("Index.md", "\n\n".join(index))
    return output.getvalue()
