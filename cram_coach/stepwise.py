"""Local, resumable gates for a worked problem.

A gate is a request to attempt one step, not a new mastery event. Only the
first attempt on the original and the separate transfer task are graded.
"""

from collections import Counter
import re

from . import engine, mastery, rubric


FORMULA = "先写这道题的起始公式，或说明判断要用的原理。暂时不要给出结果。"
SETUP = "只列出关键设定。把题中已知量对应到公式，或指出支持判断的具体条件。"
SOLVE = "现在用你的设定求解。写下结论，需要时逐行写出中间步骤。"
PROMPTS = {"intuition": FORMULA, "setup": SETUP, "solve": SOLVE}
_OPS = {
    "*": r"乘|积|按排|分组|multiply|multiplication|product|times",
    "/": r"除|商|平分|divide|division|quotient",
    "+": r"加|总和|合计|求和|add|sum",
    "-": r"减|相差|差值|subtract|difference",
}
_STUCK = re.compile(
    r"不会|不懂|不知道|没思路|无思路|想不出|卡住|求提示|揭晓|跳过|直接给|"
    r"no idea|don't know|not sure|\b(?:help|skip|stuck)\b",
    re.I,
)
_BINARY_RULE = re.compile(r"[^=]+=[a-zA-Z一-鿿]+([*/+-])[a-zA-Z一-鿿]+")


def _numbers(text):
    return re.findall(r"\d+(?:\.\d+)?", text)


def _anchors(lesson):
    q = lesson["question"]
    values = [lesson["rule"], q["stem"], q["options"]]
    if ops := lesson.get("ops"):
        values.extend(ops["chain"])
    return " ".join(values)


def _formula(lesson, answer):
    """Accept a symbolic formula or a matching verbal operation, not a final number."""
    rule = rubric._clean(lesson["rule"])
    text = rubric._clean(answer)
    key = rubric.math_key(lesson["rule"])
    if (rule and text == rule) or (key is not None and key == rubric.math_key(answer)):
        return True
    q = lesson["question"]
    calc = engine.arithmetic(q["stem"])
    if calc:
        operator = rubric._clean(calc[0][2])
    elif m := _BINARY_RULE.fullmatch(rule):
        operator = m[1]
    else:
        operator = None
    if "=" in rule and "=" in text:
        return False  # An explicit but different equation is not a verbal paraphrase.
    if operator:
        if rubric._NEGATE.search(answer) or any(
            mark in text for mark in _OPS if mark != operator
        ):
            return False
        if operator in text and all(part.strip() for part in text.split(operator)):
            return True
        if "=" in rule and (
            text == rule.split("=", 1)[1]
            or (key and "=" in key and key.split("=", 1)[1] == rubric.math_key(answer))
        ):
            return True
        return bool(re.search(_OPS[operator], answer, re.I))
    # For open-response subjects we check relevance, not semantic correctness.
    # The actual answer is still graded against its source at the final gate.
    return bool(rubric._terms(_anchors(lesson)) & rubric._terms(answer))


def _setup(lesson, answer):
    q = lesson["question"]
    text = rubric._clean(answer)
    if any(text == rubric._clean(prior) for prior in lesson.get("initial_steps", [])):
        return False
    values = Counter(_numbers(rubric._math_text(answer)))
    calc = engine.arithmetic(q["stem"])
    givens = _numbers(q["stem"])
    binary = _BINARY_RULE.fullmatch(rubric._clean(lesson["rule"]))
    if calc:
        m = calc[0]
        left, op, right = m[1], rubric._clean(m[2]), m[3]
    elif binary and len(givens) == 2 and not q["options"]:
        left, op, right = givens[0], binary[1], givens[1]
    else:
        op = None
    if op:
        if not Counter([left, right]) <= values:
            return False
        # Labels alone are useful. If a substitution is supplied, check the
        # operation too, including commutative reversals.
        expressions = re.findall(r"(\d+(?:\.\d+)?)([+*/-])(\d+(?:\.\d+)?)", text)
        if not expressions:
            return True
        valid = {(left, op, right)}
        if op in ("+", "*"):
            valid.add((right, op, left))
        return bool(valid.intersection(expressions))
    if 1 <= len(givens) <= 3 and not q["options"] and not lesson.get("ops"):
        return Counter(givens) <= values
    shared = rubric._terms(_anchors(lesson)) & rubric._terms(answer)
    return len(text) >= 2 and bool(shared)


def prompt(lesson):
    step = lesson.get("gate", "intuition")
    if lesson.get("ops"):
        if step == "intuition":
            return "先说明从哪条规则或哪一环开始核对。暂时不要给出完整结论。"
        if step == "setup":
            return "指出题目或原始片段中支持你判断的一条具体线索。"
    return PROMPTS[step]


def _hint(lesson, session, add):
    step = lesson.get("gate", "intuition")
    tier = min(session["hint_tier"] + 1, 2)
    lesson["assisted"] = True
    session["hint_tier"] = tier
    if step == "intuition":
        tip = "先圈出要判断的对象，回忆它与已知条件之间的关系。"
        rule = lesson["rule"].strip()
        # An anchor may itself be a complete key or a worked calculation.
        # Only show a purely symbolic rule, never an arbitrary source excerpt.
        reference = engine.reference(lesson["question"])[0]
        if (
            tier == 2
            and re.fullmatch(r"[A-Za-z一-鿿]+\s*=\s*[A-Za-z一-鿿 *×·/+−\-()]+", rule)
            and (
                reference
                and re.search(r"\d", reference)
                and engine.norm(reference) not in engine.norm(rule)
                and rubric.math_key(reference) != rubric.math_key(rule)
            )
        ):
            tip = f"本步可用「{rule}」{lesson['source_ref']}。先辨认每个符号的含义。"
        elif tier == 2:
            tip = "先写出判断所需的限制条件，暂时不推结论。也可以只跳过这一步。"
    elif step == "setup":
        tip = "一次写一个已知量，并标上它在关系式中的位置。文字题只列可核实的条件。"
        if tier == 2:
            q = lesson["question"]
            if calc := engine.arithmetic(q["stem"]):
                tip = f"两个已知量依次是 {calc[0][1]} 和 {calc[0][3]}。先写代入式，不必计算。"
            else:
                tip = "从题干抄出一个相关条件，说明它限制哪个量或哪项判断。"
    else:
        tip = (
            "逐项核对已知量、运算顺序和单位，再检查是否答到了题目的每个要求。"
            if tier == 1
            else "把结论带回题设核验。仍卡住时可以看解析，这次会标记为借助提示。"
        )
    add("hint", tip, phase=step, tier=tier, page_id=lesson["question_page"])


def can_reveal(session, lesson):
    return session["hint_tier"] >= 2 or (
        lesson.get("gate") == "solve" and lesson.get("attempted", False)
    )


def advance(lesson, session, action, args, add):
    """Return True only once the worked solution can be emitted."""
    step = lesson.get("gate", "intuition")
    if action == "tutor_hint":
        if mastery.flag(args, "peeked_answer"):
            if not lesson.get("source_opened"):
                lesson.update(assisted=True, source_opened=True, _peek=True)
            add("hint", "已参阅原页。本次原题仅作练习，不计独立答对。", phase=step)
            return False
        if session["hint_tier"] >= 2:
            raise ValueError("No further hints for this step")
        _hint(lesson, session, add)
        return False
    if action == "tutor_reveal":
        if not can_reveal(session, lesson):
            raise ValueError("Attempt this step or ask for a hint first")
        lesson["assisted"] = True
        if step == "solve":
            lesson["_peek"] = not lesson.get("attempted")
            return True
    elif action == "tutor_reply":
        message = engine.required(args.get("message"))
        if step == "intuition" and re.fullmatch(r"[0-9.]+", message):
            raise ValueError("Explain the initial relation before giving a result")
        add("student_reply", message, phase=step)
        if _STUCK.search(message):
            _hint(lesson, session, add)
            return False
        if step == "solve":
            marked = engine.mark_lines(lesson["question"], message)
            if not lesson.get("attempted"):
                lesson["_initial_attempt"] = (message, marked)
                lesson["attempted"] = True
            if marked["score"] is None or marked["passed"]:
                return True
            _hint(lesson, session, add)
            return False
        ok = (
            _formula(lesson, message)
            if step == "intuition"
            else _setup(lesson, message)
        )
        if not ok:
            _hint(lesson, session, add)
            return False
        lesson.setdefault("initial_steps", []).append(message[:600])
    else:
        raise ValueError("Complete the current step first")
    session["hint_tier"] = 0
    lesson["gate"] = "setup" if step == "intuition" else "solve"
    add(
        "check_prompt",
        prompt(lesson),
        phase=lesson["gate"],
        page_id=lesson["question_page"],
    )
    return False


def commit(db, session, lesson, args):
    """A retry after help cannot overwrite a miss or create another review."""
    q = lesson["question"]
    if lesson.pop("_peek", False):
        mastery.record(
            db,
            q["course"],
            q["id"],
            None,
            dict(peeked_answer=True, timezone=lesson.get("timezone")),
            kind="tutor_reveal",
        )
    if "_initial_attempt" not in lesson:
        return
    response, marked = lesson.pop("_initial_attempt")
    assisted = lesson.get("assisted", False)
    uncertain = (
        assisted
        or mastery.flag(args, "uncertain")
        or args.get("mastery_level") in (2, 3)
    )
    closed = (
        db.execute("SELECT mode FROM courses WHERE name=?", (q["course"],)).fetchone()[
            0
        ]
        == "closed"
    )
    options = dict(
        args,
        used_hint=assisted or mastery.flag(args, "used_hint"),
        uncertain=uncertain,
        closed_book=args.get("closed_book", closed),
    )
    aid = engine.save_attempt(
        db, q, response, marked, args.get("media_id"), uncertain, flags=options
    )
    mastery.record(
        db,
        q["course"],
        q["id"],
        marked["passed"] if marked["score"] is not None else None,
        options,
        kind="grade",
        source_id=aid,
    )
    owner = engine.sync_mastery(db, q, session["concept_id"], [])
    engine.record_attempt(db, q, owner, options)
