"""Offline model hints. Explicit provider metadata takes precedence per capability."""

from collections.abc import Iterable
import re
from typing import Literal, NotRequired, TypedDict


class ModelInfo(TypedDict):
    effort_models: NotRequired[dict[str, str]]
    id: str
    source: Literal["detected", "preset"]
    effort_levels: list[str]
    default_effort: str
    supports_effort: bool
    supports_vision: bool


EFFORT_LEVELS = ("", "low", "medium", "high", "xhigh", "max")
MODEL_ID_RE = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,199}")
_STANDARD = ("low", "medium", "high")
_CODEX = (*_STANDARD, "xhigh")
_CLAUDE = (*_STANDARD, "max")
_FAMILIES = (
    (re.compile(r"gpt-[56]|codex"), _CODEX),
    (re.compile(r"claude-(?:3[.-]7|[45])|sonnet|opus"), _CLAUDE),
    (
        re.compile(
            r"(?:^|[/_.:-])o[134](?!\d)|gpt-oss|gemini-(?:2[.-]5|[34])"
            r"|(?:^|[/_.:-]|deepseek)(?:r1|reasoner)(?!\d)|qwen3|qwq|grok-[34]"
        ),
        _STANDARD,
    ),
)
_VISION = re.compile(
    r"llava|(?:^|[/_.:\d-])vl(?:$|[/_.:-]|\d)|vision|moondream|minicpm-v|gemma3"
    r"|gpt-(?:4o|[56])|claude|gemini|^(?:sonnet|opus|haiku)$"
)


def normalize_effort(effort: str, supported_levels: Iterable[str]) -> str:
    """Never increase the requested effort or send an unknown wire value."""
    if not effort or effort not in EFFORT_LEVELS:
        return ""
    levels = tuple(supported_levels or ())
    for level in reversed(EFFORT_LEVELS[1 : EFFORT_LEVELS.index(effort) + 1]):
        if level in levels:
            return level
    return ""


def _levels(model, provider, entry, thinking):
    # A list of concrete levels is more precise than a feature flag. Preserve
    # an empty list, including models that only support a boolean thinking mode.
    for values in (
        thinking.get("values"),
        entry.get("supported_reasoning_efforts"),
        entry.get("supported_reasoning_levels"),
    ):
        if isinstance(values, list):
            names = [v.get("effort") if isinstance(v, dict) else v for v in values]
            return [level for level in EFFORT_LEVELS[1:] if level in names]

    if provider == "codex":
        inferred = _CODEX
    else:
        inferred = next((v for regex, v in _FAMILIES if regex.search(model)), ())
    for field in ("supported_parameters", "capabilities"):
        flags = entry.get(field)
        if isinstance(flags, list):
            if any(f in flags for f in ("reasoning", "reasoning_effort", "thinking")):
                return list(inferred or _STANDARD)
            return []
    return list(inferred)


def _vision(model, entry):
    architecture = entry.get("architecture")
    if not isinstance(architecture, dict):
        architecture = {}
    for values in (
        entry.get("capabilities"),
        entry.get("input_modalities"),
        architecture.get("input_modalities"),
    ):
        if isinstance(values, list):
            return "vision" in values or "image" in values
    modality = architecture.get("modality")
    if isinstance(modality, str) and "->" in modality:
        return "image" in modality.split("->", 1)[0].split("+")
    return bool(_VISION.search(model))


def infer_model_capabilities(model_id, *, provider="", raw_entry=None) -> ModelInfo:
    if not isinstance(model_id, str) or not MODEL_ID_RE.fullmatch(model_id):
        raise ValueError("Invalid model ID")
    entry = raw_entry if isinstance(raw_entry, dict) else {}
    thinking = entry.get("thinking")
    if not isinstance(thinking, dict):
        thinking = {}
    model = model_id.lower()
    levels = _levels(model, provider, entry, thinking)
    default = (
        thinking.get("default")
        or entry.get("default_reasoning_effort")
        or entry.get("default_effort")
    )
    return ModelInfo(
        id=model_id,
        source="detected",
        effort_levels=levels,
        default_effort=default if default in levels else "",
        supports_effort=bool(levels),
        supports_vision=_vision(model, entry),
    )


def model_summary(details: Iterable[ModelInfo], default_model="") -> dict:
    """Keep the flat list and rich results in sync, preferring observed IDs."""
    models = {}
    for info in sorted(details, key=lambda item: item["source"] == "preset"):
        models.setdefault(info["id"], info)
    if default_model not in models:
        default_model = next(iter(models), "")
    supported = {level for info in models.values() for level in info["effort_levels"]}
    levels = [level for level in EFFORT_LEVELS[1:] if level in supported]
    return dict(
        models=list(models),
        model_details=list(models.values()),
        default_model=default_model,
        effort_levels=levels,
        default_effort=models[default_model]["default_effort"] if models else "",
        supports_effort=bool(levels),
    )
