"""Small allow-listed provenance records, independent of model-generated text."""

import re


def trace(material, task=""):
    if not isinstance(material, dict):
        return []
    events = []

    def add(kind, **info):
        event = {"kind": kind, **info}
        if len(events) < 24 and event not in events:
            events.append(event)

    def ref(kind, value):
        if type(value) is int and value > 0:
            add(kind, **{kind + "_id": value})

    for kind in ("concept", "question", "media", "page"):
        ref(kind, material.get(kind + "_id"))
    if type(material.get("page_id")) is int and re.search(
        r"[=≈∑]|公式|定理|\\frac", str(material.get("anchor", ""))
    ):
        add("formula", page_id=material["page_id"])
    for key in ("sources", "pages", "formulas"):
        rows = material.get(key)
        if not isinstance(rows, list):
            continue
        for row in rows[:10]:
            if not isinstance(row, dict):
                continue
            pid = row.get("page_id", row.get("id"))
            if type(pid) is not int or pid <= 0:
                continue
            info = {"page_id": pid}
            if type(row.get("num")) is int:
                info["num"] = row["num"]
            ref("concept", row.get("concept_id"))
            add("page", **info)
            if key == "formulas" or re.search(
                r"[=≈∑]|公式|定理|\\frac", str(row.get("anchor", ""))
            ):
                add("formula", page_id=pid)
    memory = material.get("memory")
    if isinstance(memory, dict):
        for key, layer in (
            ("weaknesses", "L2"),
            ("recent", "L1"),
            ("preferences", "L3"),
        ):
            rows = memory.get(key)
            if isinstance(rows, list) and rows:
                ids = [
                    r["id"]
                    for r in rows
                    if isinstance(r, dict) and type(r.get("id")) is int
                ]
                add("memory", layer=layer, count=len(rows), ids=ids[:8])
    if not events and task:
        add("local" if task in ("little_ask", "bridge") else "task")
    return events
