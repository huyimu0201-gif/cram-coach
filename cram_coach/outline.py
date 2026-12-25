"""Course-local concept graph, offline indexing and time allocation."""

import heapq
import json
from collections import defaultdict
from datetime import date, timedelta


def index(db, course):
    """Index only unassigned pages, including additions after a model merge."""
    missing = db.execute(
        """
        SELECT p.id, f.path, p.filename, p.title, p.anchor,
        (SELECT count(*) FROM questions q WHERE q.page_id=p.id AND q.label='') n
        FROM active_pages p LEFT JOIN files f ON f.id=p.file_id
        WHERE p.course=? AND NOT EXISTS (
          SELECT 1 FROM concept_pages m JOIN concepts c ON c.id=m.concept_id
          WHERE m.page_id=p.id AND c.active=1)
        ORDER BY p.id""",
        (course,),
    ).fetchall()
    if not missing:
        return
    groups = {
        (r["chapter"], r["title"]): r["id"]
        for r in db.execute(
            "SELECT * FROM concepts WHERE course=? AND active=1 AND origin='source' AND NOT locked",
            (course,),
        )
    }
    for page in missing:
        key = (
            page["path"] or page["filename"],
            page["anchor"] or page["title"] or page["filename"],
        )
        if key not in groups:
            groups[key] = db.execute(
                "INSERT INTO concepts(course,chapter,title,stars) VALUES(?,?,?,1)",
                (course, *key),
            ).lastrowid
        cid = groups[key]
        db.execute(
            "INSERT INTO concept_pages VALUES(?,?,?)", (cid, page["id"], page["id"])
        )
        if page["n"]:
            db.execute("UPDATE concepts SET stars=3 WHERE id=?", (cid,))
    if not db.execute(
        "SELECT 1 FROM concepts WHERE course=? AND active AND stars=3", (course,)
    ).fetchone():
        db.execute(
            "UPDATE concepts SET stars=3 WHERE id=(SELECT min(id) FROM concepts WHERE course=? AND active AND NOT locked)",
            (course,),
        )


def schedule(nodes, emergency):
    by_id = {n["id"]: n for n in nodes}
    highest = max((n["stars"] for n in nodes), default=3)
    pending = [n["id"] for n in nodes if n["stars"] == highest]
    core = set()
    while pending:
        key = pending.pop()
        if key not in core:
            core.add(key)
            pending.extend(by_id[key]["prereqs"])
    children, degree, ready = defaultdict(list), {}, []

    def push(n):
        weakness = (3 - n["mastery"]) * 2 + (2 - n["assessment"])
        heapq.heappush(
            ready, (emergency and not n["core"], -(n["stars"] * 3 + weakness), n["id"])
        )

    for n in nodes:
        n["core"] = n["id"] in core
        degree[n["id"]] = len(n["prereqs"])
        for p in n["prereqs"]:
            children[p].append(n["id"])
        if not n["prereqs"]:
            push(n)
    ordered = []
    while ready:
        key = heapq.heappop(ready)[-1]
        ordered.append(by_id[key])
        for child in children[key]:
            degree[child] -= 1
            if not degree[child]:
                push(by_id[child])
    if len(ordered) != len(nodes):
        raise ValueError("Circular prerequisites")
    return ordered


def timeline(days, hours, offset=0):
    if days is None or days < 0:
        return []
    minutes = max(1, round(hours * 60))
    count = max(1, days)
    total = count * minutes
    cuts = (0, round(total * 0.5), round(total * 0.8), total)
    plan = []
    if type(offset) is not int or offset < 0:
        raise ValueError("Invalid offset")
    for i in range(offset, min(count, offset + 366)):
        portions = [
            max(0, min(b, minutes * (i + 1)) - max(a, minutes * i))
            for a, b in zip(cuts, cuts[1:])
        ]
        plan.append(
            dict(
                date=(date.today() + timedelta(days=i)).isoformat(),
                **dict(zip(("learn", "reinforce", "sprint"), portions)),
            )
        )
    return plan


def overview(db, course, plan=False, offset=0):
    settings = db.execute(
        "SELECT exam,daily_hours FROM courses WHERE name=?", (course,)
    ).fetchone()
    days = (
        (date.fromisoformat(settings["exam"]) - date.today()).days
        if settings["exam"]
        else None
    )
    emergency = days is not None and 0 <= days <= 3
    rows = db.execute(
        """
        SELECT c.*,count(q.id) question_count,EXISTS(
          SELECT 1 FROM concept_notes WHERE concept_id=c.id AND card IS NOT NULL) has_card FROM concepts c
        JOIN concept_pages m ON m.concept_id=c.id
        LEFT JOIN active_questions q ON q.page_id=m.page_id AND q.course=c.course AND q.parent IS NULL
          AND (q.concept_id IS NULL OR q.concept_id=c.id)
        WHERE c.course=? AND c.active GROUP BY c.id""",
        (course,),
    )
    nodes = [{**r, "prereqs": json.loads(r["prereqs"])} for r in rows]
    hours = settings["daily_hours"]
    return dict(
        concepts=schedule(nodes, emergency),
        daily_hours=hours,
        days=days,
        emergency=emergency,
        plan=timeline(days, hours, offset) if plan else [],
        plan_more=bool(plan and days and days > offset + 366),
    )


def _sources(db, course):
    pages = defaultdict(set)
    for cid, pid in db.execute(
        """SELECT c.id,m.page_id FROM concepts c JOIN concept_pages m ON m.concept_id=c.id
        WHERE c.course=? AND c.active""",
        (course,),
    ):
        pages[cid].add(pid)
    return {cid: frozenset(ids) for cid, ids in pages.items()}


def _relink(db, course, previous):
    """Carry progress across renames only when the entire page set matches uniquely."""
    current = _sources(db, course)
    before, after, by_page = defaultdict(list), defaultdict(list), defaultdict(list)
    for cid, pages in previous.items():
        before[pages].append(cid)
    for cid, pages in current.items():
        after[pages].append(cid)
        for pid in pages:
            by_page[pid].append(cid)
    renamed = {}
    for pages, old in before.items():
        new = after.get(pages, [])
        if len(old) == len(new) == 1 and old != new:
            renamed[old[0]] = new[0]
    db.executemany(
        """UPDATE concepts SET (assessment, mastery, mastery_level) =
        (SELECT assessment, mastery, mastery_level FROM concepts WHERE id=?) WHERE id=?""",
        renamed.items(),
    )
    for table in ("srs_cards", "tutor_sessions"):
        db.executemany(
            f"UPDATE {table} SET concept_id=? WHERE course=? AND concept_id=?",
            [(new, course, old) for old, new in renamed.items()],
        )
    # Keep the exact question order and step even after a split. In that case
    # each item is attributed independently, only if its page identifies a topic.
    batch = db.execute(
        "SELECT practice_concept FROM courses WHERE name=?", (course,)
    ).fetchone()[0]
    if batch is not None and batch not in current:
        db.execute(
            "UPDATE courses SET practice_concept=? WHERE name=?",
            (renamed.get(batch), course),
        )
    changed = []
    for qid, pid, owner in db.execute(
        "SELECT id,page_id,concept_id FROM questions WHERE course=? AND concept_id IS NOT NULL",
        (course,),
    ):
        if owner in current:
            continue
        dest = renamed.get(owner)
        if dest is None and len(by_page[pid]) == 1:
            dest = by_page[pid][0]
        if dest is not None:
            changed.append((dest, qid))
    db.executemany("UPDATE questions SET concept_id=? WHERE id=?", changed)


def replace(db, course, nodes, allowed):
    if (
        not isinstance(nodes, list)
        or not nodes
        or not all(isinstance(n, dict) for n in nodes)
    ):
        raise ValueError("Expected concepts")
    names = set()
    for n in nodes:
        if not all(
            isinstance(n.get(k), str) and 0 < len(n[k].strip()) <= 240
            for k in ("chapter", "title")
        ):
            raise ValueError("Expected chapter and title")
        pages = n.get("pages")
        if (
            n["title"] in names
            or type(n.get("stars")) is not int
            or not 1 <= n["stars"] <= 3
            or not isinstance(pages, list)
            or not pages
            or any(type(p) is not int or p not in allowed for p in pages)
            or not isinstance(n.get("prereqs"), list)
        ):
            raise ValueError("Invalid topic or page")
        names.add(n["title"])
    previous = _sources(db, course)
    old = {}
    deps_by_id = {}
    for r in db.execute("SELECT * FROM concepts WHERE course=? AND active", (course,)):
        old[(r["chapter"], r["title"])] = r["id"]
        deps_by_id[r["id"]] = json.loads(r["prereqs"])
    protected = {
        r[0]
        for r in db.execute(
            "SELECT id FROM concepts WHERE course=? AND active AND locked", (course,)
        )
    }
    # The complete dependency chain of a hand-edited topic must stay usable.
    pending = list(protected)
    while pending:
        for parent in deps_by_id[pending.pop()]:
            if parent not in protected:
                protected.add(parent)
                pending.append(parent)
    reserved = {pid for cid in protected for pid in previous.get(cid, ())}
    db.executemany(
        "UPDATE concepts SET active=0 WHERE id=?",
        [(cid,) for cid in deps_by_id.keys() - protected],
    )
    ids = {}
    for n in nodes:
        if reserved:
            n["pages"] = [p for p in n["pages"] if p not in reserved]
            if not n["pages"]:
                continue
        key = n["chapter"], n["title"]
        cid = old.get(key)
        # Never silently move a saved card to different source material.
        if previous.get(cid) != set(n["pages"]):
            cid = None
        if cid is None:
            cid = db.execute(
                "INSERT INTO concepts(course,chapter,title,stars,origin,section) VALUES(?,?,?,?,'model',?)",
                (course, *key, n["stars"], n.get("section", n["chapter"])),
            ).lastrowid
        else:
            db.execute(
                "UPDATE concepts SET active=1,stars=?,origin='model',section=? WHERE id=?",
                (n["stars"], n.get("section", n["chapter"]), cid),
            )
            db.execute("DELETE FROM concept_pages WHERE concept_id=?", (cid,))
        ids[n["title"]] = cid
        db.executemany(
            "INSERT INTO concept_pages VALUES(?,?,?)",
            ((cid, p, i) for i, p in enumerate(dict.fromkeys(n["pages"]))),
        )
    for n in nodes:
        if n["title"] not in ids:
            continue
        if any(not isinstance(k, str) or k not in names for k in n["prereqs"]):
            raise ValueError("Missing prerequisite")
        deps = list(dict.fromkeys(ids[k] for k in n["prereqs"] if k in ids))
        db.execute(
            "UPDATE concepts SET prereqs=? WHERE id=?",
            (json.dumps(deps), ids[n["title"]]),
        )
    index(db, course)
    _relink(db, course, previous)
    return overview(db, course)
