"""Local, bounded indexing and shared validation for opt-in semantic indexing."""

from collections import Counter, defaultdict
from contextlib import closing
import json
from pathlib import Path, PurePosixPath
import re
import unicodedata

from . import cards, learn, outline, providers
from .db import connect

BATCH = 16
SIGNAL = re.compile(
    r"考点|重点|必考|定理|公式|定义|条件|注意|结论|推导|theorem|definition|exam|[=⇒→]",
    re.I,
)
DEPENDENCY = re.compile(
    r"(?:先修|前置(?:知识)?|prerequisites?)\s*[:：]\s*([^\n。；;]+)", re.I
)
HEADING = re.compile(r"^(?:#{1,6}\s+|第.{1,8}[章节]\s*)(.+)", re.M)
KEY = re.compile(
    r"^(?:考点|重点|核心概念|定义|定理|Key point|Definition)\s*[:：]\s*(.+)",
    re.M | re.I,
)


def _key(title):
    # Retain operators and numbers. In particular a+b and a*b are different topics.
    value = unicodedata.normalize("NFKC", title).translate(
        str.maketrans("×·÷−", "**/-")
    )
    value = re.sub(r"^(?:第.{1,6}[章节]|[\d.]+[、. ]+)\s*", "", value)
    return re.sub(r"[\s#：:。]+", "", value if "=" in value else value.casefold())


def _terms(line):
    for word in re.findall(r"[a-zA-Z]{3,}|[\u3400-\u9fff]{2,}", line):
        if word.isascii():
            yield word.lower()
        else:
            for i in range(len(word) - 1):
                yield word[i : i + 2]


def _evidence(body):
    """Rank passages throughout the page and retain a cue from the closing section."""
    import heapq

    top = []
    last = ""
    for i, match in enumerate(re.finditer(r"[^。！？\n；;]{1,160}", body)):
        text = match[0].strip()
        if not text:
            continue
        last = text
        score = (
            4 * len(SIGNAL.findall(text))
            + 2 * bool(HEADING.match(text))
            + min(len(text), 80) / 80
        )
        if len(top) < 4:
            heapq.heappush(top, (score, -i, text))
        else:
            heapq.heappushpop(top, (score, -i, text))
    return list(dict.fromkeys([v[2] for v in sorted(top, reverse=True)[:3]] + [last]))


def map_page(row, directory=False):
    path = PurePosixPath(row["path"] or row["filename"])
    folder = Path(row["root"] or "").name
    title = row["title"] or path.stem
    body = "" if directory else row["body"] or ""
    labels = title.split(" / ")
    headings = [m[1].strip() for m in HEADING.finditer(body)][:3]
    chapter = (
        path.parts[0]
        if len(path.parts) > 1
        else ((folder or path.stem) if directory else labels[0])
    )
    section = path.parts[-2] if len(path.parts) > 2 else path.stem
    if not directory:
        if len(labels) > 1:
            chapter, section = labels[0], labels[-1]
        elif headings:
            section = headings[0]
        elif title != chapter:
            section = title
    explicit = row["anchor"] if row["anchor"] != title else ""
    marked = KEY.search(body)
    excerpts = _evidence(body) if body else []
    topic = (
        explicit
        or (marked[1] if marked else "")
        or (headings[-1] if headings else labels[-1])
    )
    # A page with no title or anchor can still contain one distinctive equation.
    if not explicit and not marked and not headings and title == path.stem and excerpts:
        if SIGNAL.search(excerpts[0]):
            topic = excerpts[0]
    prereqs = [
        x.strip() for m in DEPENDENCY.finditer(body) for x in re.split("[,、，]", m[1])
    ][:8]
    terms = [t for t, _ in Counter(_terms(" ".join(excerpts))).most_common(12)]
    return dict(
        id=row["id"],
        filename=row["filename"],
        num=row["num"],
        chapter=chapter[:240],
        section=section[:240],
        title=topic.strip()[:180] or title[:180],
        prereqs=prereqs,
        stars=3
        if row["quiz"] or re.search("重点|必考|考点", body)
        else 2
        if SIGNAL.search(body)
        else 1,
        terms=terms,
        named=bool(explicit or marked or headings or len(labels) > 1),
        summary=excerpts,
    )


def _rows(db, course, *, pending=False, directory=False):
    body = "''" if directory else "p.body"
    condition = ""
    if pending:
        if directory:
            condition = """AND NOT EXISTS(SELECT 1 FROM concept_pages m JOIN concepts c
                ON c.id=m.concept_id WHERE c.active AND m.page_id=p.id)"""
        else:
            condition = "AND coalesce(x.applied,0)=0"
    return db.execute(
        f"""SELECT p.id,p.num,p.title,p.filename,p.anchor,{body} AS body,f.path,f.root,
        EXISTS(SELECT 1 FROM questions q WHERE q.page_id=p.id AND q.label='') quiz,x.summary
        FROM active_pages p LEFT JOIN files f ON f.id=p.file_id
        LEFT JOIN page_maps x ON x.page_id=p.id WHERE p.course=? {condition} ORDER BY p.id""",
        (course,),
    )


def _groups(db, course, items, progress):
    """Match exact anchors, then compare distinctive n-grams via an inverted index."""
    features = {}
    index = defaultdict(set)
    result = []

    def remember(key, vector):
        features[key] = vector
        for word in vector:
            index[word].add(key)

    # Reuse compact signatures of earlier imports without reading old bodies.
    if items:
        for title, terms in db.execute(
            """SELECT c.title,json_extract(x.summary,'$.terms')
            FROM concepts c JOIN concept_pages cp ON cp.concept_id=c.id
            JOIN page_maps x ON x.page_id=cp.page_id JOIN active_pages p ON p.id=cp.page_id
            WHERE c.course=? AND c.active AND NOT c.locked AND c.origin='auto'
              AND x.applied AND NOT json_extract(x.summary,'$.named') GROUP BY c.id""",
            (course,),
        ):
            remember(_key(title), set(json.loads(terms)))
    for i, item in enumerate(items):
        if i % BATCH == 0:
            progress("reduce", i, len(items), item["filename"])
        key = _key(item["title"])
        vector = set(item["terms"])
        common = Counter(k for t in vector if len(index[t]) <= 48 for k in index[t])
        # Different formulas must never merge solely on accompanying prose.
        if (
            not item["named"]
            and key not in features
            and len(vector) >= 5
            and "=" not in key
        ):
            for other, n in common.most_common(5):
                if "=" not in other and n / len(vector | features[other]) >= 0.8:
                    key = other
                    break
        if not item["named"] and key not in features:
            remember(key, vector)
        result.append((key, item))
    return result


def _publish(db, course, groups, directory):
    db.execute("BEGIN IMMEDIATE")
    existing = {}
    names = {}
    for r in db.execute(
        "SELECT * FROM concepts WHERE course=? AND active ORDER BY id", (course,)
    ):
        k = _key(r["title"])
        names[k] = r["id"]
        if r["origin"] == "auto" and not r["locked"]:
            existing[k] = r["id"]
        if directory and r["origin"] == "directory" and not r["locked"]:
            existing[(r["chapter"], r["section"], k)] = r["id"]
    new = {}
    for key, p in groups:
        pid = p["id"]
        if not db.execute(
            "SELECT 1 FROM active_pages WHERE course=? AND id=?", (course, pid)
        ).fetchone():
            continue
        if not directory:
            db.execute("UPDATE page_maps SET applied=1 WHERE page_id=?", (pid,))
        links = db.execute(
            """SELECT c.id,c.origin,c.locked FROM concept_pages m JOIN concepts c
                            ON c.id=m.concept_id WHERE c.active AND c.course=? AND m.page_id=?""",
            (course, pid),
        ).fetchall()
        if links:
            # A client may already have opened the fallback outline during indexing.
            for cid, origin, locked in links:
                if not locked and origin in ("directory", "source") and not directory:
                    db.execute(
                        """UPDATE concepts SET chapter=?,section=?,title=?,origin='auto'
                               WHERE id=?""",
                        (p["chapter"], p["section"], p["title"], cid),
                    )
                    existing.setdefault(key, cid)
                    names[key] = cid
                    new[cid] = p
            continue
        group = (p["chapter"], p["section"], key) if directory else key
        if group not in existing:
            cid = db.execute(
                """INSERT INTO concepts(course,chapter,section,title,stars,origin)
                VALUES(?,?,?,?,?,?)""",
                (
                    course,
                    p["chapter"],
                    p["section"],
                    p["title"],
                    p["stars"],
                    "directory" if directory else "auto",
                ),
            ).lastrowid
            existing[group] = cid
            names[key] = cid
            new[cid] = p
        else:
            cid = existing[group]
            db.execute(
                "UPDATE concepts SET stars=max(stars,?,2) WHERE id=? AND NOT locked",
                (p["stars"], cid),
            )
        db.execute("INSERT OR IGNORE INTO concept_pages VALUES(?,?,?)", (cid, pid, pid))
    for cid, p in new.items():
        parents = []
        for word in p["prereqs"]:
            parent = names.get(_key(word))
            if not parent or parent == cid or parent in parents:
                continue
            # Skip cycles introduced by conflicting handout annotations.
            if not db.execute(
                """WITH RECURSIVE deps(id) AS (SELECT ? UNION
                 SELECT j.value FROM deps d JOIN concepts c ON c.id=d.id,json_each(c.prereqs) j)
                 SELECT 1 FROM deps WHERE id=?""",
                (parent, cid),
            ).fetchone():
                parents.append(parent)
        db.execute(
            "UPDATE concepts SET prereqs=? WHERE id=?", (json.dumps(parents), cid)
        )
    # Retire empty, untouched auto-generated topics. A student's edits and
    # learning history outlive the source file, as do prerequisites in use.
    if groups:
        db.execute(
            """UPDATE concepts AS c SET active=0
          WHERE c.course=? AND c.active AND NOT c.locked AND NOT c.evergreen
          AND c.origin IN ('auto','directory','source') AND c.assessment=0
          AND c.mastery=0 AND c.mastery_level IS NULL
          AND NOT EXISTS (SELECT 1 FROM concept_pages cp JOIN active_pages p ON p.id=cp.page_id
                          WHERE cp.concept_id=c.id)
          AND NOT EXISTS (SELECT 1 FROM concept_notes n WHERE n.concept_id=c.id)
          AND NOT EXISTS (SELECT 1 FROM concept_messages m WHERE m.concept_id=c.id)
          AND NOT EXISTS (SELECT 1 FROM srs_cards s WHERE s.course=c.course AND s.concept_id=c.id)
          AND NOT EXISTS (SELECT 1 FROM tutor_sessions t WHERE t.course=c.course AND t.concept_id=c.id)
          AND NOT EXISTS (SELECT 1 FROM courses h WHERE h.name=c.course AND h.practice_concept=c.id)
          AND c.id NOT IN (SELECT j.value FROM concepts d,json_each(d.prereqs) j
                           WHERE d.active AND d.course=?)""",
            (course, course),
        )
    if (
        new
        and not db.execute(
            "SELECT 1 FROM concepts WHERE course=? AND active AND stars=3", (course,)
        ).fetchone()
    ):
        db.execute(
            "UPDATE concepts SET stars=3 WHERE id=?",
            (max(new, key=lambda c: new[c]["stars"]),),
        )
    total = db.execute(
        "SELECT count(*) FROM concepts WHERE course=? AND active", (course,)
    ).fetchone()[0]
    db.commit()
    return total


def build(db, course, mode="auto", progress=None):
    if mode not in ("directory", "auto"):
        raise ValueError("Unknown indexing mode")
    progress = progress or (lambda *a: None)
    directory = mode == "directory"
    progress("map", 0, 0, "")
    # Only page ids and compact map output survive the batch boundary.
    rows = _rows(db, course, pending=True, directory=directory)
    items = []
    batches = 0
    total = db.execute(
        """SELECT count(*) FROM active_pages p LEFT JOIN page_maps x ON x.page_id=p.id
                        WHERE p.course=? AND coalesce(x.applied,0)=0""",
        (course,),
    ).fetchone()[0]
    while batch := rows.fetchmany(BATCH):
        batches += 1
        for row in batch:
            progress("map", len(items), total, row["filename"])
            item = (
                json.loads(row["summary"])
                if row["summary"] and not directory
                else map_page(row, directory)
            )
            items.append(item)
    if not directory:
        for start in range(0, len(items), BATCH):
            batch = items[start : start + BATCH]
            progress("map", len(items), total, batch[-1]["filename"])
            db.executemany(
                "INSERT OR IGNORE INTO page_maps(page_id,summary) VALUES(?,?)",
                [(p["id"], json.dumps(p, ensure_ascii=False)) for p in batch],
            )
            db.commit()
    groups = (
        [(_key(p["title"]), p) for p in items]
        if directory
        else _groups(db, course, items, progress)
    )
    progress("reduce", len(items), len(items), "")
    progress("publish", 0, 1, "")
    n = _publish(db, course, groups, directory)
    progress("publish", 1, 1, "")
    return dict(
        mode=mode,
        pages=len(items),
        batches=batches,
        concepts=n,
        trace=[dict(kind="page", page_id=p["id"], num=p["num"]) for p in items[:8]]
        or [dict(kind="local")],
    )


def tree(db, course):
    chapters = {}
    mapped = defaultdict(list)
    for cid, pid in db.execute(
        """SELECT m.concept_id,m.page_id FROM concept_pages m
            JOIN active_pages p ON p.id=m.page_id WHERE p.course=? ORDER BY m.position,m.page_id""",
        (course,),
    ):
        mapped[cid].append(pid)
    for node in outline.overview(db, course)["concepts"]:
        sections = chapters.setdefault(node["chapter"], {})
        concepts = sections.setdefault(node["section"] or node["chapter"], [])
        concepts.append(
            {k: node[k] for k in ("id", "title", "stars", "prereqs")}
            | dict(pages=mapped[node["id"]])
        )
    return dict(
        chapters=[
            dict(title=c, sections=[dict(title=s, concepts=q) for s, q in rows.items()])
            for c, rows in chapters.items()
        ]
    )


def edit(db, course, args):
    cid = args["id"]
    if type(cid) is not int:
        raise ValueError("Integer id required")
    learn.topic(db, course, cid)
    changes = {}
    for k in ("chapter", "section", "title", "stars", "prereqs"):
        if k not in args:
            continue
        v = args[k]
        if k == "prereqs":
            if not isinstance(v, list) or any(type(x) is not int for x in v):
                raise ValueError("Expected prerequisite ids")
            for x in v:
                learn.topic(db, course, x)
            v = json.dumps(list(dict.fromkeys(v)))
        elif k == "stars":
            if type(v) is not int or v not in (1, 2, 3):
                raise ValueError("Invalid stars")
        elif not isinstance(v, str) or not 0 < len(v.strip()) <= 240:
            raise ValueError("Invalid label")
        changes[k] = v
    if not changes:
        raise ValueError("No changes")
    db.execute(
        "UPDATE concepts SET locked=1,"
        + ",".join(k + "=?" for k in changes)
        + " WHERE id=?",
        (*changes.values(), cid),
    )
    outline.overview(db, course)
    return learn.topic(db, course, cid)


def _combine(mapped, nodes, allowed):
    if not isinstance(nodes, list) or not nodes:
        raise ValueError("Expected concepts")
    seen = set()
    for node in nodes:
        if not isinstance(node, dict) or not all(
            isinstance(node.get(k), str) and 0 < len(node[k].strip()) <= 240
            for k in ("title", "chapter")
        ):
            raise ValueError("Invalid labels")
        name = node["title"]
        section = node.get("section", node["chapter"])
        if (
            name in seen
            or not isinstance(section, str)
            or not 0 < len(section.strip()) <= 240
            or type(node.get("stars")) is not int
            or not 1 <= node["stars"] <= 3
            or not isinstance(node.get("pages"), list)
            or not node["pages"]
            or any(type(p) is not int or p not in allowed for p in node["pages"])
            or not isinstance(node.get("prereqs"), list)
            or any(not isinstance(x, str) for x in node["prereqs"])
        ):
            raise ValueError("Invalid concept")
        seen.add(name)
        if name not in mapped:
            mapped[name] = node
        else:
            old = mapped[name]
            old["pages"].extend(node["pages"])
            old["stars"] = max(old["stars"], node["stars"])
            old["prereqs"] = list(dict.fromkeys(old["prereqs"] + node["prereqs"]))


def merge(data, course, cancel, args):
    """v3 opt-in model action. Validate every batch before one graph transaction."""
    result = {}
    try:
        mapped = {}
        ids = set()
        with closing(connect(data)) as db:
            rows = _rows(db, course)
            while batch := rows.fetchmany(BATCH):
                pages = [
                    json.loads(r["summary"]) if r["summary"] else map_page(r)
                    for r in batch
                ]
                result = providers.run(
                    data,
                    "merge",
                    dict(pages=pages),
                    cancel,
                    instruction=cards.INSTRUCTIONS["merge"],
                    offline=bool(args.get("offline")),
                )
                if result["provider"] == "offline" or cancel.is_set():
                    return result
                allowed = {p["id"] for p in pages}
                _combine(
                    mapped, cards.parse_json(result["text"]).get("concepts"), allowed
                )
                ids.update(allowed)
        if not ids:
            raise LookupError("Empty course")
        with closing(connect(data)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            current = {
                r[0]
                for r in db.execute(
                    "SELECT id FROM active_pages WHERE course=?", (course,)
                )
            }
            if ids != current:
                raise ValueError("Course changed during merge")
            if cancel.is_set():
                return dict(error="Cancelled")
            result["data"] = outline.replace(db, course, list(mapped.values()), ids)
            if cancel.is_set():
                db.rollback()
                return dict(error="Cancelled")
    except (ValueError, TypeError, KeyError, AttributeError):
        result["error"] = "章节结构无效、引用不匹配或资料已变化，原目录已保留。"
    return result
