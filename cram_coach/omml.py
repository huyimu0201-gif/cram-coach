"""Translate Office Math structures to inert, KaTeX-compatible LaTeX."""

import re
import unicodedata


def tag(node):
    return node.tag.rsplit("}", 1)[-1]


def _value(node, default=""):
    if node is not None:
        for key, value in node.attrib.items():
            if key.rsplit("}", 1)[-1] == "val":
                return value
    return default


def _property(node, key, default=""):
    return _value(node.find(f"{{*}}{tag(node)}Pr/{{*}}{key}"), default)


def _flag(node, key):
    prop = node.find(f"{{*}}{tag(node)}Pr/{{*}}{key}")
    return prop is not None and _value(prop, "1") not in ("0", "false", "off")


_SYMBOL = {
    "∑": "sum",
    "∏": "prod",
    "∐": "coprod",
    "∫": "int",
    "∬": "iint",
    "∭": "iiint",
    "∮": "oint",
    "⋂": "bigcap",
    "⋃": "bigcup",
    "⋀": "bigwedge",
    "⋁": "bigvee",
    "⨁": "bigoplus",
    "⨂": "bigotimes",
    "∂": "partial",
    "∇": "nabla",
    "∞": "infty",
    "→": "to",
    "←": "leftarrow",
    "↔": "leftrightarrow",
    "⇒": "Rightarrow",
    "⇔": "Leftrightarrow",
    "×": "times",
    "÷": "div",
    "±": "pm",
    "∓": "mp",
    "·": "cdot",
    "⋅": "cdot",
    "∙": "cdot",
    "≠": "ne",
    "≤": "le",
    "≥": "ge",
    "≈": "approx",
    "≡": "equiv",
    "∼": "sim",
    "∝": "propto",
    "∈": "in",
    "∉": "notin",
    "∅": "emptyset",
    "∪": "cup",
    "∩": "cap",
    "∀": "forall",
    "∃": "exists",
    "⊆": "subseteq",
    "⊂": "subset",
    "⊇": "supseteq",
    "⊃": "supset",
    "⊕": "oplus",
    "⊗": "otimes",
    "∧": "wedge",
    "∨": "vee",
    "⊥": "perp",
    "∥": "parallel",
    "∠": "angle",
    "…": "ldots",
    "⋯": "cdots",
    "⋮": "vdots",
    "⋱": "ddots",
    "ϵ": "epsilon",
    "ϕ": "phi",
    "ϑ": "vartheta",
    "ς": "varsigma",
    "Γ": "Gamma",
    "Δ": "Delta",
    "Θ": "Theta",
    "Λ": "Lambda",
    "Ξ": "Xi",
    "Π": "Pi",
    "Σ": "Sigma",
    "Υ": "Upsilon",
    "Φ": "Phi",
    "Ψ": "Psi",
    "Ω": "Omega",
    **dict(
        zip(
            "αβγδεζηθικλμνξοπρστυφχψω",
            (
                "alpha beta gamma delta varepsilon zeta eta theta iota kappa lambda mu nu xi "
                "omicron pi rho sigma tau upsilon varphi chi psi omega"
            ).split(),
            strict=True,
        )
    ),
}
_ESCAPES = {
    "\\": r"\backslash{}",
    "_": r"\_",
    "^": r"\hat{}",
    "~": r"\sim{}",
    "%": r"\%",
    "$": r"\$",
    "{": r"\{",
    "}": r"\}",
    "#": r"\#",
    "&": r"\&",
    "−": "-",
    "\u2061": "",
    "\u2062": "",
    "\u200b": "",
    "°": r"^{\circ}",
    "′": "'",
    "″": "''",
    "‴": "'''",
    **{k: r"\mathbb{" + v + "}" for k, v in zip("ℂℕℙℚℝℤ", "CNPQRZ", strict=True)},
}
_FUNCTIONS = set(
    (
        "sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log lg "
        "ln exp min max lim liminf limsup det gcd arg dim ker sup inf"
    ).split()
)
_DELIMITERS = {
    "": ".",
    "{": r"\{",
    "}": r"\}",
    "⟨": r"\langle ",
    "⟩": r"\rangle ",
    "⌈": r"\lceil ",
    "⌉": r"\rceil ",
    "⌊": r"\lfloor ",
    "⌋": r"\rfloor ",
    "‖": r"\Vert ",
    "∥": r"\Vert ",
    "⟦": "[",
    "⟧": "]",
}
_ACCENTS = {
    "̂": "hat",
    "ˆ": "hat",
    "^": "hat",
    "̃": "tilde",
    "~": "tilde",
    "¯": "bar",
    "̅": "bar",
    "̄": "bar",
    "⃗": "vec",
    "→": "vec",
    "̇": "dot",
    "̈": "ddot",
    "̌": "check",
    "̆": "breve",
    "́": "acute",
    "̀": "grave",
    "⃖": "overleftarrow",
}


def _literal(value):
    parts = []
    for char in value:
        if char in _ESCAPES:
            parts.append(_ESCAPES[char])
        elif char in _SYMBOL:
            parts.append("\\" + _SYMBOL[char] + " ")
        elif 0x1D400 <= ord(char) <= 0x1D7FF:
            normalized = unicodedata.normalize("NFKC", char)
            parts.append(_literal(normalized) if normalized != char else char)
        else:
            parts.append(char)
    return "".join(parts)


def _delim(value):
    return (
        value
        if value in ("(", ")", "[", "]", "|", "/")
        else _DELIMITERS.get(value, ".")
    )


def _run(node):
    raw = "".join(c.text or "" for c in node if tag(c) == "t")
    if not raw:
        return "".join(_render(c) for c in node)
    if _flag(node, "nor"):
        return r"\text{" + "".join(_ESCAPES.get(c, c) for c in raw) + "}"
    text = _literal(raw)
    style = {
        "double-struck": "mathbb",
        "script": "mathcal",
        "fraktur": "mathfrak",
        "sans-serif": "mathsf",
        "monospace": "mathtt",
    }.get(_property(node, "scr"))
    if not style and _property(node, "sty") in ("b", "bi"):
        style = "mathbf"
    if style:
        return "\\" + style + "{" + text + "}"
    return text


def _render(node):
    if node is None:
        return ""
    kind = tag(node)
    if kind.endswith("Pr") or kind in ("ctrlPr", "argPr", "brk"):
        return ""
    if kind == "t":
        return _literal(node.text or "")
    if kind == "r":
        return _run(node)

    def part(name="e"):
        return _render(node.find("{*}" + name)).strip()

    def script(name, marker):
        value = part(name)
        return (
            marker + "{" + value + "}"
            if value and not _flag(node, name + "Hide")
            else ""
        )

    if kind == "f":
        num, den = part("num"), part("den")
        mode = _property(node, "type")
        if mode == "noBar":
            return rf"\genfrac{{}}{{}}{{0pt}}{{}}{{{num}}}{{{den}}}"
        if mode in ("lin", "skw"):
            return rf"{{{num}}}/{{{den}}}"
        return rf"\frac{{{num}}}{{{den}}}"
    if kind == "rad":
        index = "" if _flag(node, "degHide") else part("deg")
        return r"\sqrt" + (f"[{index}]" if index else "") + "{" + part() + "}"
    if kind in ("sSub", "sSup", "sSubSup", "sPre"):
        base = part()
        if len(base) > 1 and not re.fullmatch(r"\\[A-Za-z]+", base):
            base = "{" + base + "}"
        scripts = script("sub", "_") + script("sup", "^")
        return "{}" + scripts + base if kind == "sPre" else base + scripts
    if kind == "nary":
        symbol = _literal(_property(node, "chr", "∫")).rstrip()
        scripts = script("sub", "_") + script("sup", "^")
        return symbol + scripts + " " + part()
    if kind == "d":
        begin = _delim(_property(node, "begChr", "("))
        end = _delim(_property(node, "endChr", ")"))
        sep = _property(node, "sepChr", "|")
        joiner = r"\middle| " if sep == "|" else _literal(sep)
        args = joiner.join(_render(child) for child in node if tag(child) == "e")
        return rf"\left{begin}{args}\right{end}"
    if kind in ("m", "eqArr"):
        env, item = ("matrix", "mr") if kind == "m" else ("aligned", "e")
        rows = r" \\ ".join(_render(c) for c in node if tag(c) == item)
        return rf"\begin{{{env}}}{rows}\end{{{env}}}"
    if kind == "mr":
        return " & ".join(_render(c) for c in node if tag(c) == "e")
    if kind in ("func", "limLow", "limUpp"):
        name = part("fName" if kind == "func" else "e")
        if name in _FUNCTIONS:
            name = "\\" + name
        elif kind == "func" and re.fullmatch("[A-Za-z]{2,}", name):
            name = rf"\operatorname{{{name}}}"
        if kind == "func":
            return name + "{" + part() + "}"
        return name + script("lim", "_" if kind == "limLow" else "^")
    if kind in ("bar", "groupChr", "acc", "borderBox", "phant"):
        if kind == "bar":
            command = "underline" if _property(node, "pos") == "bot" else "overline"
        elif kind == "groupChr":
            command = "overbrace" if _property(node, "pos") == "top" else "underbrace"
        elif kind == "acc":
            command = _ACCENTS.get(_property(node, "chr"), "hat")
        else:
            command = "boxed" if kind == "borderBox" else "phantom"
        return "\\" + command + "{" + part() + "}"
    # Unknown containers still contribute their readable children.
    return "".join(_render(c) for c in node)


def math(node):
    """Emit exactly one marked-up span per equation, never its runs twice."""
    display = tag(node) == "oMathPara"
    equations = node.findall("{*}oMath") if display else []
    marker = "$$" if display else "$"
    return "\n".join(
        marker + tex + marker
        for eq in equations or [node]
        if (tex := _render(eq).strip())
    )
