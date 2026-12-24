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


def graph(db, course):
    outline.index(db, course)
    rows = db.execute(
        """SELECT id,chapter,title,stars,mastery,mastery_level,prereqs
        FROM concepts WHERE course=? AND active ORDER BY id""",
        (course,),
    ).fetchall()
    deps = {}
    for row in rows:
        parents = json.loads(row["prereqs"])
        if not isinstance(parents, list) or any(type(p) is not int for p in parents):
            raise ValueError("Invalid prerequisites")
        deps[row["id"]] = sorted(set(parents))
    if any(p not in deps for parents in deps.values() for p in parents):
        raise ValueError("Missing prerequisite")
    TopologicalSorter(deps).prepare()
    sessions = {
        cid: (step, bool(completed))
        for cid, step, completed in db.execute(
            """SELECT concept_id,current_step,max(status='completed') OVER (PARTITION BY concept_id) FROM tutor_sessions
               WHERE course=? AND mode='interactive' ORDER BY id""",
            (course,),
        )
    }
    due = dict(
        db.execute(
            """SELECT concept_id,count(*) FROM available_cards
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
        nodes=nodes, edges=edges, mermaid="\n".join(lines), markmap_md="\n".join(mind)
    )
