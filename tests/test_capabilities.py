import pytest

from cram_coach.providers.capabilities import (
    infer_model_capabilities,
    model_summary,
    normalize_effort,
)


@pytest.mark.parametrize(
    "model",
    [
        "openai/o1-mini",
        "o3",
        "o4-mini",
        "gpt-5.2",
        "gpt-6",
        "codex",
        "claude-3-7-sonnet",
        "claude-4",
        "claude-5",
        "sonnet",
        "opus",
        "gemini-2.5-pro",
        "gemini-3",
        "gemini-4",
        "deepseek-r1:8b",
        "deepseek-reasoner",
        "Qwen/Qwen3-32B",
        "qwq",
        "grok-3",
        "grok-4",
        "gpt-oss:20b",
    ],
)
def test_reasoning_families(model):
    info = infer_model_capabilities(model)
    assert info["supports_effort"] and "high" in info["effort_levels"]


@pytest.mark.parametrize(
    "model",
    [
        "llava",
        "Qwen2.5-VL",
        "vision",
        "MiniCPM-V",
        "gemma3:4b",
        "gpt-4o-mini",
        "gpt-5",
        "gpt-6",
        "claude",
        "gemini",
    ],
)
def test_vision_families(model):
    assert infer_model_capabilities(model)["supports_vision"]


def test_provider_metadata_overrides_hints_and_drops_untrusted_fields():
    entry = {
        "architecture": {"input_modalities": ["text"]},
        "supported_parameters": ["temperature"],
    }
    info = infer_model_capabilities("gpt-5", raw_entry=entry)
    assert not info["supports_vision"] and not info["supports_effort"]
    entry = {
        "architecture": {"modality": "text+image->text"},
        "supported_parameters": ["reasoning"],
        "private": "never echoed",
    }
    info = infer_model_capabilities("custom", raw_entry=entry)
    assert info["supports_vision"] and info["supports_effort"]
    assert "private" not in info
    entry["supported_reasoning_efforts"] = ["high", "low", "low", {}, "unknown"]
    assert infer_model_capabilities("custom", raw_entry=entry)["effort_levels"] == [
        "low",
        "high",
    ]


def test_native_metadata_and_summary():
    detected = infer_model_capabilities(
        "custom",
        raw_entry={
            "thinking": {"values": ["medium", "high"], "default": "high"},
            "capabilities": ["vision", "thinking"],
        },
    )
    assert detected["supports_vision"]
    codex = infer_model_capabilities(
        "codex",
        provider="codex",
        raw_entry={"supported_reasoning_levels": [{"effort": "low"}]},
    )
    assert codex["effort_levels"] == ["low"]
    preset = infer_model_capabilities("custom") | {"source": "preset"}
    report = model_summary([preset, codex, detected], "custom")
    assert report["models"] == ["codex", "custom"]
    assert report["model_details"] == [codex, detected]
    assert report["default_effort"] == "high"
    assert report["effort_levels"] == ["low", "medium", "high"]
    assert model_summary([])["default_model"] == ""


def test_unknown_and_boolean_thinking():
    unknown = infer_model_capabilities("custom")
    assert not unknown["supports_vision"] and not unknown["supports_effort"]
    info = infer_model_capabilities(
        "qwen3", raw_entry={"thinking": {"values": [True, False], "default": True}}
    )
    assert not info["supports_effort"] and info["default_effort"] == ""


@pytest.mark.parametrize("invalid", ["", "--flag", "a b", "a\n", "a" * 201])
def test_unsafe_id_rejected(invalid):
    with pytest.raises(ValueError):
        infer_model_capabilities(invalid)


def test_effort_only_downgrades():
    levels = ["low", "medium", "high", "max"]
    assert normalize_effort("max", levels) == "max"
    assert normalize_effort("xhigh", levels) == "high"
    assert normalize_effort("low", ["high"]) == ""
    assert normalize_effort("high", []) == ""
    assert normalize_effort("", levels) == ""
    assert normalize_effort("--invalid", levels) == ""
