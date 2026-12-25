"""Course-scoped evidence and weaknesses, explicit global preferences and edit history."""

SCHEMA = """
CREATE TABLE memories(
    id INTEGER PRIMARY KEY, course TEXT, layer TEXT NOT NULL, kind TEXT NOT NULL,
    concept_id INTEGER, text TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1,
    mastered INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
    source_id INTEGER, mistake TEXT, edited INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK((layer='L3' AND course IS NULL AND concept_id IS NULL AND kind IN ('style','analogy'))
       OR (layer IN ('L1','L2') AND course IS NOT NULL)));
CREATE UNIQUE INDEX memory_reviews ON memories(source_id)
  WHERE layer='L1' AND kind='review';
CREATE UNIQUE INDEX memory_weaknesses ON memories(course,ifnull(concept_id,0),kind)
  WHERE layer='L2' AND kind!='manual';
CREATE INDEX memory_scope ON memories(course,layer,id);
CREATE INDEX memory_causes ON memories(course,concept_id,mistake,id) WHERE layer='L1';
CREATE TABLE memory_history AS SELECT * FROM memories WHERE 0;
CREATE UNIQUE INDEX memory_revisions ON memory_history(id,revision);
"""

ACTIONS = {
    "memory_list",
    "memory_get",
    "memory_save",
    "memory_master",
    "memory_history",
}

ADVICE = {
    "no_idea": "先圈出已知量和目标，写出连接两者的第一条依据。",
    "forgot_formula": "遮住原式，写出公式、变量含义和适用条件，再回看出处。",
    "wrong_method": "列出所用方法的前提，逐项检查题干是否满足。",
    "calc_error": "重新计算并检查单位。",
    "misread": "重读限定词，标出范围、单位与例外条件。",
    "too_slow": "先列最短解题步骤，再限时独立做一遍。",
    "guessed": "遮住选项，用一句话说明依据，再排除一个干扰项。",
    "feynman_miss": "补齐原理、前提和推理链后重新复述。",
}

_REVIEW = """
    SELECT s.course,s.concept_id,l.id AS source_id,l.mistake_tag AS mistake,
           datetime(l.review_time_ms / 1000, 'unixepoch') AS created_at,
           '复习卡 ' || s.id || ' · 掌握度 ' || l.mastery_level ||
           coalesce(' · ' || l.mistake_tag,'') ||
           coalesce(' · 作答 ' || a.response,'') ||
           CASE WHEN l.note!='' THEN ' · 备注 ' || l.note ELSE '' END AS text
      FROM review_logs l JOIN srs_cards s ON s.id=l.card_id
      LEFT JOIN attempts a ON a.id=l.attempt_id AND a.course=s.course
"""


def migrate(db):
    db.execute("""CREATE TRIGGER memory_audit BEFORE UPDATE ON memories
        BEGIN INSERT INTO memory_history SELECT * FROM memories WHERE id=old.id; END""")
    # Only a review log has a known timestamp. Legacy unlinked attempts retain
    # their record IDs, without reconstructing any fictitious FSRS ratings.
    db.execute("""INSERT INTO memories(course,layer,kind,concept_id,text,source_id,mistake)
        SELECT a.course,'L1','attempt',coalesce(q.concept_id,(
          SELECT min(c.id) FROM concepts c JOIN concept_pages m ON m.concept_id=c.id
          WHERE c.course=a.course AND c.active AND m.page_id=q.page_id HAVING count(*)=1)),
          '作答 ' || coalesce(a.response,'') || ' · 分数 ' || coalesce(a.score,'—'), a.id,
          CASE WHEN a.score<100 THEN CASE a.mistake_tag
               WHEN 'calculation' THEN 'calc_error' WHEN 'omission' THEN 'misread'
               ELSE 'wrong_method' END WHEN a.uncertain THEN 'guessed' END
        FROM attempts a LEFT JOIN questions q ON q.id=a.qid AND q.course=a.course
        WHERE a.course IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM review_logs l WHERE l.attempt_id=a.id) ORDER BY a.id""")
    db.execute(f"""INSERT INTO memories(course,layer,kind,concept_id,text,source_id,
                                         mistake,created_at,updated_at)
        SELECT course,'L1','review',concept_id,text,source_id,mistake,created_at,created_at
          FROM ({_REVIEW}) ORDER BY source_id""")
    for course, cid, tag in db.execute("""SELECT DISTINCT course,concept_id,mistake
            FROM memories WHERE layer='L1' AND mistake IS NOT NULL""").fetchall():
        _aggregate(db, course, cid, tag)


def _aggregate(db, course, cid, tag):
    """Rebuild only the changed cause. A rating correction can remove a cause."""
    n, source = db.execute(
        """SELECT count(*),max(id) FROM memories WHERE layer='L1' AND course=?
           AND concept_id IS ? AND mistake=?""",
        (course, cid, tag),
    ).fetchone()
    if not n:
        db.execute(
            """UPDATE memories SET count=0,mastered=1,source_id=NULL,
          revision=revision+1,updated_at=CURRENT_TIMESTAMP
          WHERE layer='L2' AND course=? AND concept_id IS ? AND kind=?""",
            (course, cid, tag),
        )
        return
    tip = ADVICE.get(tag, "对照依据，定位第一次偏离正确解法的步骤。")
    if tag == "feynman_miss":
        tip += (
            " "
            + db.execute(
                "SELECT substr(text,1,240) FROM memories WHERE course=? AND id=?",
                (course, source),
            ).fetchone()[0]
        )
    db.execute(
        """INSERT INTO memories(course,layer,kind,concept_id,text,count,source_id)
      VALUES(?,'L2',?,?,?,?,?)
      ON CONFLICT DO UPDATE SET
          mastered=CASE WHEN excluded.count>memories.count THEN 0 ELSE mastered END,
          count=excluded.count, source_id=excluded.source_id,
          text=CASE WHEN edited THEN memories.text ELSE excluded.text END,
          revision=revision+1, updated_at=CURRENT_TIMESTAMP
      WHERE memories.count!=excluded.count OR memories.source_id IS NOT excluded.source_id""",
        (course, tag, cid, tip, n, source),
    )


def review(db, course, log_id):
    """Idempotent projection of the authoritative review, including tag edits."""
    log = db.execute(
        _REVIEW + " WHERE s.course=? AND l.id=?", (course, log_id)
    ).fetchone()
    if not log:
        raise LookupError("Unknown review")
    last = db.execute(
        """SELECT concept_id,mistake FROM memories
        WHERE course=? AND layer='L1' AND kind='review' AND source_id=?""",
        (course, log_id),
    ).fetchone()
    cid, tag = log["concept_id"], log["mistake"]
    db.execute(
        """INSERT INTO memories(course,layer,kind,concept_id,text,source_id,mistake)
        VALUES(?,'L1','review',?,?,?,?)
        ON CONFLICT DO UPDATE SET concept_id=excluded.concept_id,mistake=excluded.mistake,
          text=CASE WHEN edited THEN memories.text ELSE excluded.text END,
          revision=revision+1,updated_at=CURRENT_TIMESTAMP
        WHERE memories.course=excluded.course AND (
           memories.concept_id IS NOT excluded.concept_id OR memories.mistake IS NOT excluded.mistake
           OR (NOT edited AND memories.text!=excluded.text))""",
        (course, cid, log["text"], log_id, tag),
    )
    if last and tuple(last) != (cid, tag) and last["mistake"]:
        _aggregate(db, course, last["concept_id"], last["mistake"])
    if tag:
        _aggregate(db, course, cid, tag)


def _concept(db, course, cid):
    if (
        cid is not None
        and not db.execute(
            "SELECT 1 FROM concepts WHERE course=? AND id=? AND active",
            (course, _id(cid)),
        ).fetchone()
    ):
        raise LookupError("Unknown concept")


def trace(db, course, kind, text, concept_id=None):
    _concept(db, course, concept_id)
    mistake = kind if kind == "feynman_miss" else None
    mid = db.execute(
        """INSERT INTO memories(course,layer,kind,concept_id,text,mistake)
        VALUES(?,'L1',?,?,?,?)""",
        (course, kind, concept_id, text, mistake),
    ).lastrowid
    if mistake:
        _aggregate(db, course, concept_id, mistake)
    return mid


def context(db, course):
    """Bound prompt growth and keep raw conversations and review notes private."""
    recent = db.execute(
        """SELECT id,kind,concept_id,mistake,created_at,
           CASE WHEN kind='manual' OR edited THEN substr(text,1,240) END AS summary
        FROM memories m
        WHERE course=? AND layer='L1' AND NOT mastered
          AND NOT EXISTS(SELECT 1 FROM memories w WHERE w.layer='L2' AND w.mastered
            AND w.course=m.course AND w.concept_id IS m.concept_id AND w.kind=m.mistake)
        ORDER BY id DESC LIMIT 5""",
        (course,),
    )
    weak = db.execute(
        """SELECT m.id,m.kind,m.concept_id,c.title,substr(m.text,1,240) text,m.count
        FROM memories m LEFT JOIN concepts c ON c.course=m.course AND c.id=m.concept_id
        WHERE m.course=? AND m.layer='L2' AND m.count>0 AND NOT m.mastered
        ORDER BY m.count DESC,m.id DESC LIMIT 8""",
        (course,),
    )
    prefs = db.execute("""SELECT kind,substr(text,1,240) text FROM memories
        WHERE course IS NULL AND layer='L3' AND NOT mastered ORDER BY id DESC LIMIT 6""")
    return {
        "recent": list(map(dict, recent)),
        "weaknesses": list(map(dict, weak)),
        "preferences": list(map(dict, prefs)),
    }


def _public(row):
    item = dict(row)
    item.pop("edited")
    item.pop("mistake")
    item["mastered"] = bool(item["mastered"])
    return item


def _id(value, max_value=2**63 - 1):
    if type(value) is not int or not 1 <= value <= max_value:
        raise ValueError("Invalid integer")
    return value


def _get(db, course, mid):
    row = db.execute(
        """SELECT * FROM memories WHERE id=? AND
        (course=? OR (layer='L3' AND course IS NULL))""",
        (_id(mid), course),
    ).fetchone()
    if not row:
        raise LookupError("Unknown memory")
    return _public(row)


def _bool(value):
    if type(value) is not bool:
        raise ValueError("Expected boolean")
    return value


def _list(db, course, args, history=False):
    limit = _id(args.get("limit", 50), 200)
    cursor = "revision" if history else "id"
    key = f"before_{cursor}"
    if history:
        current = _get(db, course, args["id"])
        src = "(SELECT * FROM memories UNION ALL SELECT * FROM memory_history)"
        clause, params = "id=? AND course IS ?", [current["id"], current["course"]]
    else:
        src = "memories"
        clause, params = "(course=? OR (layer='L3' AND course IS NULL))", [course]
        if "layer" in args:
            clause += " AND layer=?"
            params.append(args["layer"])
        if "mastered" in args:
            clause += " AND mastered=?"
            params.append(_bool(args["mastered"]))
        if "concept_id" in args:
            clause += " AND concept_id=?"
            params.append(_id(args["concept_id"]))
        if "kind" in args:
            if not isinstance(args["kind"], str) or not 1 <= len(args["kind"]) <= 64:
                raise ValueError("Invalid kind")
            clause += " AND kind=?"
            params.append(args["kind"])
    if key in args:
        clause += f" AND {cursor}<?"
        params.append(_id(args[key]))
    rows = db.execute(
        f"SELECT * FROM {src} WHERE {clause} ORDER BY {cursor} DESC LIMIT ?",
        (*params, limit + 1),
    ).fetchall()
    return {
        "items": list(map(_public, rows[:limit])),
        "next_" + key: rows[limit - 1][cursor] if len(rows) > limit else None,
    }


def dispatch(db, course, action, args):
    if "layer" in args and args["layer"] not in ("L1", "L2", "L3"):
        raise ValueError("Unknown layer")
    if action == "memory_list":
        return _list(db, course, args)
    if action == "memory_history":
        return _list(db, course, args, True)
    if action == "memory_get":
        return _get(db, course, args["id"])
    if action == "memory_save":
        text = args["text"]
        if (
            not isinstance(text, str)
            or not text.strip()
            or len(text) > 2000
            or "\0" in text
        ):
            raise ValueError("Invalid memory")
        text = text.strip()
        if "id" not in args:
            layer, cid = args["layer"], args.get("concept_id")
            shared = layer == "L3"
            kind = args.get("kind", "manual")
            if shared:
                if kind not in ("style", "analogy") or cid is not None:
                    raise ValueError("Only explicit preferences are shared")
            elif kind != "manual":
                raise ValueError("Manual entries only")
            _concept(db, course, cid)
            mid = db.execute(
                """INSERT INTO memories(course,layer,kind,concept_id,text)
                VALUES(?,?,?,?,?)""",
                (None if shared else course, layer, kind, cid, text),
            ).lastrowid
            return _get(db, course, mid)
        change, value = "text=?,edited=1", text
    elif action == "memory_master":
        change, value = "mastered=?", _bool(args.get("mastered", True))
    else:
        raise ValueError("Unknown memory action")
    row = _get(db, course, args["id"])
    if any(k in args for k in ("layer", "kind", "concept_id")):
        raise ValueError("Cannot change memory scope")
    if "revision" in args and _id(args["revision"]) != row["revision"]:
        raise ValueError("Stale memory")
    db.execute(
        f"""UPDATE memories SET {change},revision=revision+1,
               updated_at=CURRENT_TIMESTAMP WHERE id=? AND course IS ?""",
        (value, row["id"], row["course"]),
    )
    return _get(db, course, row["id"])
