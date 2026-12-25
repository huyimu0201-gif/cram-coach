"""A prerequisite is a suspended question, never an independent main-session grade."""

import re

from . import engine, learn, retrieval, rubric


_GAP = re.compile(
    r"不(会|懂|明白|理解|记得|清楚|知道|熟悉)|没(学|懂|理解|搞懂)|忘(了|记)|卡在|怎么(算|用|推)|"
    r"什么(意思|是)|是什么|先修|前置|基础没|不会做|confused|forgot|don't (know|understand)|what is",
    re.I,
)


def _frame(db, course, node):
    p = db.execute(
        """SELECT p.id,p.filename,p.num,p.anchor,p.title,p.body FROM active_pages p
        JOIN concept_pages m ON p.id=m.page_id WHERE m.concept_id=? AND p.course=?
        AND length(trim(p.body))>0 ORDER BY m.position,p.id LIMIT 1""",
        (node["id"], course),
    ).fetchone()
    if not p:
        return None
    title = node["title"]
    quote = retrieval.window(p["body"], retrieval._terms(title), 240).strip()
    rule = p["anchor"] if p["anchor"] and p["anchor"] != p["title"] else ""
    fact = next(
        (
            s.strip()
            for s in re.split(r"[。\n]", quote)
            if s.strip()
            and not s.startswith(("#", "Anchor:", "锚点：", "先修", "前置"))
        ),
        quote,
    )
    if not rule or (rule == title and not re.search(r"[=；→;]", rule)):
        rule = fact[:120]
    equation = re.fullmatch(r"\s*([^=]{1,25})=\s*([^=?？]{1,80})", rule)
    chain = re.split(r"[→；;]", rule)
    if equation:
        target, answer = (s.strip() for s in equation.groups())
        question = f"把 {target} 写成其他量的表达式。只填等式右侧。"
        guide = f"先辨认目标量 {target}，再把右侧每个量和题设条件配对，核对运算顺序。"
        if pair := re.fullmatch(
            r"([A-Za-z]+)([+*/-])([A-Za-z]+)", rubric._clean(answer)
        ):
            a, op, b = pair.groups()
            delta = {
                "+": "增加 1",
                "-": "增加 1",
                "*": f"增加 {b}",
                "/": f"增加 1/{b}（要求 {b} 非零）",
            }[op]
            guide = f"固定 {b}，让 {a} 增加 1，则 {target} 的变化量等于新旧右侧相减的结果，即{delta}。"
        elif factor := re.fullmatch(
            r"(\d+)\*?\(([A-Za-z]+)\+([A-Za-z]+)\)", rubric._clean(answer)
        ):
            guide = f"括号内先把 {factor[2]} 和 {factor[3]} 相加，再把这组和取 {factor[1]} 次。漏掉括号会使第二项少乘一个系数。"
    elif len(chain) > 1 and chain[1].strip():
        answer = chain[1].strip()
        question = f"「{chain[0]}」之后紧接哪一步？按原文填空。"
        guide = "把前一步的结果当作下一步的输入，核对中间有没有遗漏条件。"
    else:
        # A short cloze stays checkable when there is no model to judge a paraphrase.
        phrase = fact[:90].rstrip("。！？!?，,;；. ")
        answer = re.split(r"[，,：: ]", phrase)[-1][-10:]
        if not answer:
            return None
        question = f"补全这一句「{phrase[: -len(answer)]}____」。只填原文缺少的部分。"
        guide = f"先看「{title}」约束的对象，再把原句中的条件或结论带回原题。"
    return dict(
        concept_id=node["id"],
        title=title,
        page_id=p["id"],
        cite=engine.citation(p),
        quote=quote,
        question=question,
        answer=answer,
        guide=guide,
        rule=rule,
    )


def visible(lesson):
    return [
        {
            k: frame[k]
            for k in ("concept_id", "title", "page_id", "cite", "quote", "question")
        }
        for frame in lesson.get("detours", [])
    ]


def _choose(db, course, session, lesson, message, requested, repeated):
    stack = lesson.setdefault("detours", [])
    owner = stack[-1]["concept_id"] if stack else session["concept_id"]
    node = learn.topic(db, course, owner)
    forbidden = {session["concept_id"], *(s["concept_id"] for s in stack)}
    if requested is not None and (
        type(requested) is not int
        or requested not in node["prereqs"]
        or requested in forbidden
        or len(stack) >= 8
    ):
        raise ValueError("Invalid prerequisite")
    if len(stack) >= 8:
        return None
    missing = _GAP.search(message)
    candidates = []
    prereqs = list(node["prereqs"])
    if missing and not prereqs and requested is None:
        # With no graph edges, require an exact concept name from this course.
        prereqs = [
            r[0]
            for r in db.execute(
                """SELECT id FROM concepts WHERE course=? AND active AND id!=?
            AND length(trim(title))>=2 AND instr(lower(?),lower(title))
            ORDER BY length(title) DESC LIMIT 8""",
                (course, owner, message),
            )
        ]
    for cid in dict.fromkeys(prereqs):
        if cid in forbidden or (requested is not None and requested != cid):
            continue
        parent = learn.topic(db, course, cid)
        name = parent["title"]
        mentions = engine.norm(name) in engine.norm(message)
        if requested is None:
            if not (
                missing
                or repeated
                or (mentions or "=" in name)
                and rubric._claim(name, [message])[0] == "contradicted"
            ):
                continue
            if cid in lesson.get("repaired", []) and not (missing and mentions):
                continue
        level = parent["mastery_level"]
        candidates.append(
            (
                mentions,
                rubric._coverage(name, message),
                -(level if level is not None else parent["mastery"]),
                -cid,
                parent,
            )
        )
    for *_, parent in sorted(candidates, reverse=True):
        frame = _frame(db, course, parent)
        if frame:
            return frame
    if requested is not None:
        raise LookupError("No prerequisite evidence")
    return None


def intercept(db, course, session, lesson, previous, action, args, add, repeated):
    stack = lesson.setdefault("detours", [])
    requested = args.get("prerequisite_id")
    if requested is not None and (
        action != "tutor_reply" or session["current_step"] not in (2, 3, 5)
    ):
        raise ValueError("Cannot select a prerequisite here")
    if action in ("tutor_reply", "tutor_followup") and session["current_step"] in (
        2,
        3,
        5,
    ):
        message = engine.required(args.get("message"))
        frame = _choose(
            db, course, session, lesson, message, requested, repeated and not stack
        )
        if frame:
            stack.append(frame)
            add("student_reply", message, detour="push", concept_id=frame["concept_id"])
            add(
                "teach",
                f"先补「{frame['title']}」\n原文「{frame['quote']}」{frame['cite']}\n"
                f"关键依据：{frame['rule']}\n{frame['guide']}",
                detour="push",
                page_id=frame["page_id"],
            )
            add("check_prompt", frame["question"], detour="push")
            return True
    if not stack:
        return False
    top = stack[-1]
    if action == "tutor_followup":
        add(
            "student_reply",
            engine.required(args.get("message")),
            followup=True,
            detour="hint",
        )
        add("followup", top["guide"] + "\n" + top["question"], detour="hint")
        return True
    if action not in ("tutor_hint", "tutor_reply"):
        raise ValueError("Finish the prerequisite first")
    if action == "tutor_reply":
        response = rubric._clean(message).strip("。.")
        ok = response in {
            rubric._clean(t).strip("。.")
            for t in (top["answer"], top["rule"])
            if t.strip("。. ")
        }
        add(
            "student_reply",
            message,
            detour="pop" if ok else "hint",
            concept_id=top["concept_id"],
        )
        if ok:
            stack.pop()
            lesson.setdefault("repaired", []).append(top["concept_id"])
            prompt = (
                stack[-1]["question"]
                if stack
                else next(
                    t["content"]
                    for t in reversed(previous)
                    if t["kind"] == "check_prompt" and "detour" not in t["meta"]
                )
            )
            if not stack and session["current_step"] == 3:
                prompt = lesson["problem"] + "\n" + prompt
            add("check_prompt", "先修已核对，回到刚才的问题。\n" + prompt, detour="pop")
            return True
    add("hint", top["guide"] + "\n" + top["question"], detour="hint")
    return True
