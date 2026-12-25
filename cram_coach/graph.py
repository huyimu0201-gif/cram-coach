"""Read the active prerequisite graph and render it without interpreting labels."""

from collections import defaultdict
from datetime import datetime, timezone
from graphlib import TopologicalSorter
import json
import re
import string

from . import outline


def markdown(text):
    return re.sub(
        "[" + re.escape(string.punctuation) + "]", r"\\\g<0>", " ".join(text.split())
    )


def mermaid_label(text):
    # Mermaid uses #quot; and #NN; inside quoted labels.
    return "".join(
        "#quot;" if c == '"' else f"#{ord(c)};" if c in "#&<>\\|[]{}%`" else c
        for c in " ".join(text.split())
    )


def _rows(db, course):
    return db.execute(
        """SELECT id,chapter,title,stars,mastery,mastery_level,prereqs,evergreen
        FROM concepts WHERE course=? AND active ORDER BY id""",
        (course,),
    ).fetchall()


def _dependencies(rows):
    deps = {}
    for row in rows:
        parents = json.loads(row["prereqs"])
        if not isinstance(parents, list) or any(type(p) is not int for p in parents):
            raise ValueError("Invalid prerequisites")
        deps[row["id"]] = sorted(set(parents))
    if any(p not in deps for parents in deps.values() for p in parents):
        raise ValueError("Missing prerequisite")
    return deps, tuple(TopologicalSorter(deps).static_order())


def weak_chains(db, course, rows=None, topology=None):
    """Project unresolved L2 items onto the active DAG, crossing healthy gaps.

    Keep one longest witness per root and target. A diamond must not multiply
    missed points. Unknown mastery is not evidence of a weak prerequisite.
    """
    counts = dict(
        db.execute(
            """SELECT concept_id,sum(count) FROM memories
        WHERE course=? AND layer='L2' AND mastered=0 AND count>0
          AND concept_id IS NOT NULL GROUP BY concept_id""",
            (course,),
        )
    )
    if not counts:
        return []
    if rows is None:
        rows = _rows(db, course)
    nodes = {r["id"]: r for r in rows}
    deps, order = topology or _dependencies(rows)
    origins = {}
    groups = {}
    for cid in order:
        row = nodes[cid]
        options = origins[cid] = {}
        for parent in deps[cid]:
            for root, (distance, _) in origins[parent].items():
                if root not in options or distance + 1 > options[root][0]:
                    options[root] = (distance + 1, parent)
        level = row["mastery_level"]
        low = level <= 2 if level is not None else row["mastery"] == 1
        if not options and (cid in counts or low):
            options[cid] = (0, None)
        if cid not in counts:
            continue
        for root, (distance, _) in options.items():
            info = groups.setdefault(
                root,
                dict(
                    concept_id=root,
                    title=nodes[root]["title"],
                    chapter=nodes[root]["chapter"],
                    count=0,
                    affected=0,
                    depth=-1,
                    end=cid,
                ),
            )
            info["count"] += counts[cid]
            info["affected"] += 1
            if info["depth"] < distance:
                info.update(depth=distance, end=cid)
    ranked = sorted(
        groups.values(),
        key=lambda w: (-w["affected"], -w["count"], -w["depth"], w["concept_id"]),
    )
    for info in ranked:
        path = []
        current = info.pop("end")
        while current is not None:
            path.append(current)
            current = origins[current][info["concept_id"]][1]
        info["path"] = path[::-1]
        info["titles"] = [nodes[i]["title"] for i in info["path"]]
    return ranked


def graph(db, course):
    if db.execute(
        "SELECT 1 FROM courses WHERE name=? AND status='active'", (course,)
    ).fetchone():
        outline.index(db, course)
    rows = _rows(db, course)
    topology = _dependencies(rows)
    deps, _ = topology
    sessions = {
        cid: (step, bool(completed))
        for cid, step, completed in db.execute(
            """SELECT concept_id,current_step,max(
                   status='completed' AND (
                       json_extract(lesson_json,'$.flow') IS NOT 'problem_first'
                       OR json_extract(lesson_json,'$.grading.score') IS 100
                   )
               ) OVER (PARTITION BY concept_id) FROM tutor_sessions
               WHERE course=? AND mode='interactive' ORDER BY id""",
            (course,),
        )
    }
    due = dict(
        db.execute(
            """SELECT concept_id,count(*) FROM scheduled_cards
           WHERE course=? AND due_at<=? GROUP BY concept_id""",
            (course, datetime.now(timezone.utc).isoformat()),
        )
    )
    nodes, edges = [], []
    chapters = defaultdict(list)
    lines = ["flowchart TD"]
    for row in rows:
        cid = row["id"]
        step, completed = sessions.get(cid, (0, False))
        level = row["mastery_level"]
        if level is None:
            level = (0, 1, 3, 4)[row["mastery"]]
        status = "learning"
        if level >= 4 and (completed or not step):
            status = "mastered"
        elif level <= 2:
            if row["mastery_level"] is not None or level:
                status = "weak"
            elif not step:
                status = "unstarted"
        nodes.append(
            dict(
                id=cid,
                chapter=row["chapter"],
                title=row["title"],
                stars=row["stars"],
                evergreen=bool(row["evergreen"]),
                mastery_level=level,
                tutor_step=step,
                tutor_completed=completed,
                fsrs_due_count=due.get(cid, 0),
                status=status,
            )
        )
        edges.extend(dict(source=p, target=cid) for p in deps[cid])
        lines.append(f'  n{cid}["{mermaid_label(row["title"])}"]')
        chapters[row["chapter"]].append(row["title"])
    lines.extend(f"  n{e['source']} --> n{e['target']}" for e in edges)
    mind = ["# " + markdown(course)]
    for chapter, titles in chapters.items():
        mind.append("## " + markdown(chapter))
        mind.extend("### " + markdown(t) for t in titles)
    return dict(
        nodes=nodes,
        edges=edges,
        mermaid="\n".join(lines),
        markmap_md="\n".join(mind),
        weak_chains=weak_chains(db, course, rows, topology),
    )
