import json
import subprocess
import sys
from cram_coach import service


def test_stdio_all_tools(tmp_path):
    service.handle(tmp_path, "demo", "Atlas")
    card = service.handle(tmp_path, "flashcards", "Atlas")["cards"][0]
    calls = {
        "list_courses": {},
        "get_t0_mastery": {},
        "get_weak_chain": {},
        "search_evidence": {"query": card["front"].splitlines()[0]},
        "run_lens": {"lens_id": "premortem"},
        "generate_drill": {},
        "log_mistake_or_srs": {
            "card_id": card["id"],
            "mastery_level": 1,
            "mistake_tag": "misread",
        },
        "get_exam_plan": {},
        "export_exam_kit": {},
    }

    def frame(method, **params):
        return dict(jsonrpc="2.0", method=method, params=params)

    frames = [frame("initialize", protocolVersion="2025-06-18"), frame("tools/list")]
    for name, args in calls.items():
        if name != "list_courses":
            args["course"] = "Atlas"
        frames.append(frame("tools/call", name=name, arguments=args))
    frames.extend(
        [
            frame("tools/call", name="list_courses", arguments={"_pool": "bad"}),
            frame("unavailable"),
        ]
    )
    lines = [json.dumps(dict(f, id=i)) for i, f in enumerate(frames)]
    lines.insert(1, json.dumps(frame("notifications/initialized")))
    lines.insert(2, "{")
    result = subprocess.run(
        [sys.executable, "-m", "cram_coach", "mcp", "--data-dir", str(tmp_path)],
        input="\n".join(lines) + "\n",
        capture_output=True,
        encoding="utf8",
        timeout=25,
        check=True,
    )
    replies = [json.loads(line) for line in result.stdout.splitlines()]
    assert replies.pop(1)["error"]["code"] == -32700
    assert [r["id"] for r in replies] == list(range(len(frames)))
    assert replies[0]["result"]["protocolVersion"] == "2025-06-18"
    assert {item["name"] for item in replies[1]["result"]["tools"]} == calls.keys()
    for name, reply in zip(calls, replies[2:-2], strict=True):
        assert not reply["result"]["isError"], (name, reply)
        assert reply["result"]["structuredContent"] == json.loads(
            reply["result"]["content"][0]["text"]
        )
    assert "html" in replies[-3]["result"]["structuredContent"]
    assert replies[-2]["error"]["code"] == -32602
    assert replies[-1]["error"]["code"] == -32601
    assert service.handle(tmp_path, "mistake_radar", "Atlas")["by_tag"]["misread"] == 1
