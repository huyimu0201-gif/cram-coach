"""Check the student's own evidence against the lesson, then score on the server."""

from collections import Counter
from decimal import Decimal
import re
import unicodedata

WEIGHTS = {"claim": 3, "reasoning": 3, "boundary": 2, "transfer": 2}
INSTRUCTION = """按 criteria 中的每个 id 核验复述，不可遗漏或合并。
逐项给出学生本次原话中的连续证据，不能拿参考答案或课堂话术冒充学生证据。
检验命题中的运算、因果方向、前提和例外，复述原句不能代替论证。指出具体误解或需要补充的依据。
只输出 JSON {"rubric":[{"id":"claim1","status":"met","evidence":"学生原话","feedback":"核验意见"}]}。
status 限 met, missing, contradicted。缺失时 evidence 为空字符串，其余情况必须给出原话。禁止自行给总分。"""

_CONDITION = re.compile(
    r"(?:(?:前提|适用条件|条件)[：: ]*|只有|仅当|当|若|假设|除非|\b(?:if|given|when|unless)\b)([^，。；,;\n]{2,90})",
    re.I,
)
_EQUATION = re.compile(r"([A-Za-z]\w{0,12})=([A-Za-z0-9+*/^()._-]+)", re.ASCII)
_RELATION = re.compile(r"([A-Za-z]\w{0,10})(>=|<=|!=|>|<)(-?[\w.]+)", re.ASCII)
_SAMPLE = re.compile(
    r"举例|比如|例如|举个例子|假设|\b(?:example|suppose|e\.g\.)\b", re.I
)
_CAUSE = re.compile(
    r"因为|由于|根据|所以|导致|故|由此|因此|从而|可得|可以推出|意味着|再|→|\b(?:because|therefore|thus|since|hence)\b",
    re.I,
)
_NEGATE = re.compile(
    r"并非|不|无需|没有|禁止|\b(?:no|not|never)\b",
    re.I,
)

_POINT_WEIGHT = re.compile(
    r"[（(\[【]\s*((?:0|[1-9]\d{0,3})(?:\.\d{1,2})?)\s*(?:分|pts?|points?)\s*[）)\]】]\s*$",
    re.I,
)
_DENIAL = re.compile(
    r"(?:并非|不|未|无需|无须|禁止|没有|不得|否认|\b(?:no|not|never)\b)"
    r"(?:再|用|应|该|可|能|必|要|先|去|进行|已|需|允许|须|是|\s)*$",
    re.I,
)
_SUPERSCRIPT = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁻", "0123456789-")
_SUBSCRIPT = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")
_MATH_CHARS = re.compile(r"^[A-Za-zΑ-ω0-9.+*/^_()=<>!-]+$")
_CJK_GAP = re.compile(
    r"(?<=[\u3400-\u9fff\u3040-\u30ff])\s+|\s+(?=[\u3400-\u9fff\u3040-\u30ff])"
)
_MATH_PREFIX = re.compile(
    r"^(?:答(?:案)?|结果|公式|因此|所以|可得|answer|formula)(?:为|是)?\s*[:：]?\s*",
    re.I,
)


def _math_text(text):
    """Normalize printed notation without evaluating or case-folding symbols."""
    text = re.sub(r"[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+", lambda m: "^" + m[0].translate(_SUPERSCRIPT), text)
    text = re.sub(r"[₀₁₂₃₄₅₆₇₈₉]+", lambda m: "_" + m[0].translate(_SUBSCRIPT), text)
    text = unicodedata.normalize("NFKC", text).translate(
        str.maketrans("×·⋅÷−", "***/-")
    )
    text = re.sub(r"\\(?:left|right|[,;!]|[()[\]])", "", text)
    text = text.replace(r"\times", "*").replace(r"\cdot", "*")
    text = text.replace("≤", "<=").replace("≥", ">=").replace("≠", "!=")
    text = re.sub(r"([_^])\{([A-Za-z]|\d+)\}", r"\1\2", text)
    return re.sub(r"\\[dt]?frac\{([A-Za-z]|\d+)\}\{([A-Za-z]|\d+)\}", r"\1/\2", text)


def math_key(text):
    """Conservative visual equivalence, shared with the cloze grader."""
    text = _math_text(text).strip().strip("$").strip()
    if re.search(r"\d\s+\d", text):
        return None
    text = re.sub(r"\s+", "", text)
    if not _MATH_CHARS.fullmatch(text):
        return None
    # Do not erase products between numerals (2*3 != 23), division,
    # signs, powers, or the distinction between identifiers and exponents.
    return re.sub(r"(?<=[A-Za-zΑ-ω0-9)])\*(?=[A-Za-zΑ-ω(])", "", text)


def _formula_support(reference, clauses):
    key = math_key(reference)
    if key is None:
        return None
    expression = _math_text(reference).replace(" ", "").strip("$")
    # Plain paths and identifiers still use the text/boundary matcher below.
    if not re.search(r"[=^<>]", expression) and not re.match(
        r"^[A-Za-zΑ-ω0-9]{1,3}[+*/-][A-Za-zΑ-ω0-9(]", expression
    ):
        if re.fullmatch("[a-z]{2,3}", key):
            for _, original in clauses:
                if "*" in _math_text(original) and math_key(original) == key:
                    return True, original[:500]
        return None
    found = ""
    for _, original in clauses:
        text = _MATH_PREFIX.sub("", original.strip(" .。!！"))
        if math_key(text) == key:
            found = original[:500]
        elif _NEGATE.search(text) and math_key(_NEGATE.sub("", text)) == key:
            return False, original[:500]
    return bool(found), found


def exam_points(items):
    """Only the reference key can assign weights. No annotation means one unit."""
    plan = []
    for number, item in enumerate(items, 1):
        label = _POINT_WEIGHT.search(item)
        weight = float(label[1]) if label else 0
        ref = item[: label.start()].strip() if weight else item
        plan.append(
            dict(
                number=number,
                reference=ref or item,
                weight=(int(weight) if weight.is_integer() else weight)
                if weight and ref
                else 1,
            )
        )
    return plan


def annotated(plan, items):
    return any(point["reference"] != part for point, part in zip(plan, items))


def passed(grade):
    """Older v5 sessions have only a score. Never trust a stale flag alone."""
    return grade.get("score") == 100 and grade.get("passed", True) is True


def allocate(rows, total):
    """Apportion exact integer hundredths, breaking remainder ties by key order."""
    if not rows:
        raise ValueError("Missing rubric")
    weights = [round(100 * r.get("weight", 1)) for r in rows]
    scale = sum(weights)
    shares = [divmod(total * 100 * weight, scale) for weight in weights]
    units = [v for v, _ in shares]
    order = sorted(range(len(rows)), key=lambda i: -shares[i][1])
    for i in order[: total * 100 - sum(units)]:
        units[i] += 1
    # Where precision permits, a positive weight must carry at least one cent.
    if len(rows) <= total * 100 and 0 in units:
        donors = iter(sorted(range(len(rows)), key=lambda i: -units[i]))
        donor = next(donors)
        for i, amount in enumerate(units):
            if amount == 0:
                while units[donor] <= 1:
                    donor = next(donors)
                units[donor] -= 1
                units[i] = 1
    earned = 0
    for row, cents in zip(rows, units):
        row["mark"] = "✓" if row["hit"] else "✗"
        row["points"] = cents / 100
        row["earned_points"] = cents / 100 if row["hit"] else 0
        if row["hit"]:
            earned += cents
    return earned


def _support(reference, clauses):
    """A token inside another identifier or a negated duty is not evidence."""
    match = _formula_support(reference, clauses)
    if match is not None:
        return match
    key = (
        _CJK_GAP.sub("", unicodedata.normalize("NFKC", reference))
        .strip(" .。!！")
        .strip()
    )
    if not key:
        return False, ""
    boundary = r"[a-zA-Z0-9_./-]"
    pattern = r"\s+".join(re.escape(word) for word in key.split())
    if re.match(boundary, key):
        pattern = f"(?<!{boundary})" + pattern
    if re.match(boundary, key[-1]):
        pattern += f"(?!{boundary})"
    match = re.compile(pattern, 0 if key.startswith("/") else re.I)
    found = ""
    for text, original in clauses:
        text = _CJK_GAP.sub("", text)
        for span in match.finditer(text):
            start = max(0, span.start() - 40)
            excerpt = original[start : start + 500]
            if _DENIAL.search(text[: span.start()]):
                return False, excerpt
            if not found:
                found = excerpt
    return bool(found), found


def checkpoints(items, response, cite, en=False):
    """Grade a case or essay against the key, independent of answer line order."""
    plan = exam_points(items)
    weighted = annotated(plan, items)
    clauses = [
        (unicodedata.normalize("NFKC", s).strip(" .。!！"), s.strip())
        for s in re.split(r"[，,；;。\n]", response)
        if s.strip()
    ]
    for row in plan:
        ref = row["reference"]
        if re.search(r"[，,]", ref):
            # A single element can itself contain a comma.
            hit, evidence = _support(
                ref, [(unicodedata.normalize("NFKC", response), response)]
            )
        else:
            hit, evidence = _support(ref, clauses)
        correction = "" if hit else "Use " if en else "修正为 "
        mark = "✓" if hit else "✗"
        weight = ""
        if weighted:
            weight = (" · weight " if en else " · 权重 ") + str(row["weight"])
        row.update(
            hit=hit,
            evidence=evidence,
            feedback=f"{mark} {correction}{ref}{weight} {cite}",
        )
    cents = allocate(plan, 100)
    passed = cents == 10000 and all(row["hit"] for row in plan)
    # A tiny unmet requirement must not round a partial score up to mastery.
    if passed:
        score = 100
    elif weighted:
        score = min(99.99, cents / 100)
    else:
        score = min(99, round(cents / 100))
    return dict(score=score, passed=passed, rubric=plan)


def _clean(text):
    return re.sub(r"[\s$]", "", _math_text(text))


def _terms(text):
    words = re.findall(r"[a-z]+|[0-9]+|[\u3400-\u9fff]+", text.lower())
    return {
        token
        for word in words
        for token in (
            [word]
            if len(word) <= 2 or word.isascii()
            else [word[i : i + 2] for i in range(len(word) - 1)]
        )
    }


def _coverage(reference, response):
    keys = _terms(reference)
    return len(keys & _terms(response)) / max(1, len(keys))


def criteria(lesson):
    """Derive a small inspectable rubric from the actual rule and source conditions."""
    rule, source = lesson["rule"], lesson.get("excerpt", "")
    facts = list(
        dict.fromkeys(p.strip() for p in re.split(r"→|[；;。\n]", rule) if p.strip())
    )[:6] or [rule]
    conditions = [m[0].strip() for m in _CONDITION.finditer(source + "\n" + rule)]
    for relation in _RELATION.finditer(_clean(rule + "\n" + source)):
        if not any(relation[0] in _clean(c) for c in conditions):
            conditions.append(relation[0])
    conditions = list(dict.fromkeys(conditions))[:3]
    plan = {
        "claim": facts,
        "reasoning": [lesson["card"]["reasoning"][:240]],
        "boundary": conditions or ["说明适用对象、已知量与必要前提"],
        "transfer": ["用一个新例子检验条件和结论"],
    }
    return [
        dict(id=dim + str(i), dimension=dim, reference=ref)
        for dim in plan
        for i, ref in enumerate(plan[dim], 1)
    ]


def _claim(ref, clauses):
    """Reject changes to a formula, polarity, or comparator even with high word overlap."""
    rule = _clean(ref)
    if not rule:
        return "missing", "", "原页缺少可核验的命题，请补充定义或公式"
    equation = _EQUATION.search(rule)
    candidate = max(clauses, key=lambda s: _coverage(ref, s))
    for s in clauses:
        if rule in _clean(s):
            candidate = s
            break
    if equation:
        lhs, rhs = equation.groups()
        valid = {rhs}
        pair = re.fullmatch(r"([a-zA-Z]+)([+*])([a-zA-Z]+)", rhs)
        if pair:
            valid.add(pair[3] + pair[2] + pair[1])
        valid_keys = {math_key(r) for r in valid} - {None}
        matched = False
        for s in clauses:
            for left, right in _EQUATION.findall(_clean(s)):
                if left == lhs:
                    if math_key(right) not in valid_keys or _NEGATE.search(s):
                        return (
                            "contradicted",
                            s,
                            "运算符或变量关系有误，回看「" + ref + "」",
                        )
                    candidate = s
                    matched = True
        if not matched:
            return "missing", "", "补上等式「" + ref + "」并说明各量"
    elif rule not in _clean(candidate) and _coverage(ref, candidate) < 0.65:
        return "missing", "", "漏掉命题「" + ref + "」"
    if bool(_NEGATE.search(ref)) != bool(_NEGATE.search(candidate)) and (
        rule not in _clean(candidate)
        or _NEGATE.search(_clean(candidate).split(rule)[0])
    ):
        return "contradicted", candidate, "重新检查肯定与否定的方向「" + ref + "」"
    return "met", candidate, "命题与原页一致"


def _check(dim, ref, clauses, lesson):
    rule = lesson["rule"]
    if dim == "claim":
        return _claim(ref, clauses)
    if dim == "boundary":
        limit = _RELATION.search(_clean(ref))
        if limit:
            for clause in clauses:
                for left, op, right in _RELATION.findall(_clean(clause)):
                    if left == limit[1]:
                        if (op, right) != limit.groups()[1:]:
                            return (
                                "contradicted",
                                clause,
                                "核对临界值和等号「" + ref + "」",
                            )
                        return "met", clause, "适用范围正确"
            return "missing", "", "给出限制「" + ref + "」"
        if ref != "说明适用对象、已知量与必要前提":
            status, excerpt, _ = _claim(ref, clauses)
            return (
                status,
                excerpt,
                ("说明适用条件" if status == "met" else "核对适用条件「" + ref + "」"),
            )
        for s in clauses:
            # Require subject matter in the clause, not the connective alone.
            if (
                (_CONDITION.search(s) or re.search(r"设|已知|适用|前提|保持|不变", s))
                and (
                    _coverage(rule, s) > 0.15
                    or len(_terms(s) & _terms(lesson.get("excerpt", ""))) >= 2
                )
                and len(_clean(s)) >= 4
                and "=" not in s
            ):
                return "met", s, "给出了适用情境"
        return "missing", "", "补充「" + rule[:70] + "」需要哪些条件或已知量"
    if dim == "reasoning":
        product = re.search(r"=[a-zA-Z]\*[a-zA-Z]", _clean(rule))
        vocabulary = _terms(ref + " " + lesson.get("excerpt", "") + " " + rule)
        for i, s in enumerate(clauses):
            if product and re.search(
                r"每[排行列组份个].{0,15}(?:不同|不相同|不等|不一致|不一样)", s
            ):
                return (
                    "contradicted",
                    s,
                    "若每组数量不同，须逐组求和或先求平均数，不能把一组数量直接乘以组数",
                )
            if not (
                _CAUSE.search(s)
                or (
                    i + 1 < len(clauses)
                    and re.match(r"所以|故|因此|从而|可得|则", clauses[i + 1])
                )
            ):
                continue
            reason = _CAUSE.sub("", s)
            if (
                len(_clean(reason)) < 4
                or _clean(reason) == _clean(rule)
                or _CONDITION.match(reason)
            ):
                continue
            if product and re.search(
                "每[排行列组份个]|等量|累加|重复相加|倍数|分组", reason
            ):
                return "met", s, "给出了乘法背后的分组依据"
            if len(_terms(reason) & vocabulary) >= 2 and not _EQUATION.search(
                _clean(reason)
            ):
                return "met", s, "给出了推理依据"
        return (
            "missing",
            "",
            "缺少推导依据。联系「" + ref.strip("⚠️ ")[:85] + "」说明这一步为何成立",
        )
    # Check a worked numeric example, without evaluating executable text.
    for s in clauses:
        for a, op, b, c in re.findall(
            r"(?<![\w.])(\d{1,9})([+*/-])(\d{1,9})=(-?\d{1,18})(?![\d.])",
            _clean(s),
            re.ASCII,
        ):
            x, y, z = Decimal(a), Decimal(b), Decimal(c)
            if not {
                "+": x + y == z,
                "-": x - y == z,
                "*": x * y == z,
                "/": bool(y) and x == y * z,
            }[op]:
                return "contradicted", s, f"例子验算不成立，请复核 {a}{op}{b}={c}"
    for i, s in enumerate(clauses):
        if _SAMPLE.search(s):
            sample = "，".join(clauses[i : i + 2])
            if len(_clean(_SAMPLE.sub("", sample))) >= 4 and (
                len(re.findall(r"\d+|[一二三四五六七八九十百]+", sample)) >= 2
                or _coverage(rule, sample) >= 0.3
                or len(_terms(sample) & _terms(lesson.get("excerpt", ""))) >= 2
            ):
                return "met", s, "给出了具体应用"
    return "missing", "", "举一个具体例子并检验结论"


def _score(rows):
    sizes = Counter(row["dimension"] for row in rows)
    earned = 0
    gaps = []
    for r in rows:
        if r["status"] == "met":
            earned += WEIGHTS[r["dimension"]] / sizes[r["dimension"]]
        else:
            gaps.append(r["feedback"])
    score = max(1, round(earned))
    if any(
        r["status"] == "contradicted"
        or (r["dimension"] != "transfer" and r["status"] != "met")
        for r in rows
    ):
        score = min(score, 7)
    reteach = ""
    if score < 8:
        target = next(r for r in rows if r["status"] != "met")
        cue = {
            "claim": "先写出这条关系，再逐项说明符号或关键词的作用",
            "reasoning": "先找出推导中真正用到的条件，再说明去掉它时哪一步不成立",
            "boundary": "比较恰好满足条件和刚好不满足条件的两种情况",
            "transfer": "用简单数据重做一遍，核对代入和结论",
        }[target["dimension"]]
        reteach = f"{cue}。对照「{target['reference'][:56]}」。"
    return dict(
        score=score,
        passed=score >= 8,
        gaps=gaps,
        reteach=reteach[:100],
        rubric=rows,
    )


def local(lesson, message):
    clauses = [
        s.strip() for s in re.split(r"[，,；;。！？→\n]", message) if s.strip()
    ] or [message]
    rows = []
    for check in criteria(lesson):
        status, evidence, tip = _check(
            check["dimension"], check["reference"], clauses, lesson
        )
        rows.append(check | dict(status=status, evidence=evidence[:500], feedback=tip))
    seq = [r for r in rows if r["dimension"] == "claim" and r["status"] == "met"]
    if "→" in lesson["rule"] and any(
        message.find(a["evidence"]) > message.find(b["evidence"])
        for a, b in zip(seq, seq[1:])
    ):
        seq[0].update(
            status="contradicted", feedback="推导方向颠倒，请按原页的箭头顺序重述。"
        )
    return _score(rows)


def verify(lesson, message, result):
    """Use model feedback only when each decision cites real student evidence."""
    expected = local(lesson, message)["rubric"]
    rows = result.get("rubric")
    if (
        not isinstance(rows, list)
        or len(rows) != len(expected)
        or any(not isinstance(r, dict) for r in rows)
    ):
        raise ValueError("Incomplete rubric")
    for item, row in zip(expected, rows):
        status, evidence, feedback = (
            row.get(k) for k in ("status", "evidence", "feedback")
        )
        if (
            row.get("id") != item["id"]
            or status not in ("met", "missing", "contradicted")
            or not isinstance(evidence, str)
            or len(evidence) > 500
            or evidence not in message
            or (status != "missing" and not evidence.strip())
            or (status == "missing" and evidence)
            or not isinstance(feedback, str)
            or not feedback.strip()
            or len(feedback) > 500
        ):
            raise ValueError("Unverified evidence")
        if item["status"] != "contradicted":
            item.update(status=status, evidence=evidence, feedback=feedback)
    return _score(expected)
