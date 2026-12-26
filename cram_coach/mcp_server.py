"""Line-delimited JSON-RPC over stdio. No HTTP listener or SDK required."""

import json
import sys
from . import __version__, service

COURSE = {"course": "string"}
MODE = {"cram_24h_mode": "boolean", "timezone": "string"}
# Service action, human description, required parameters and optional parameters.
TOOLS = {
    "list_courses": (
        "courses",
        "List courses in the selected local workspace.",
        {},
        {},
    ),
    "get_t0_mastery": (
        "t0_mastery",
        "Count final originals and recommend retests.",
        COURSE,
        MODE | {"limit": "integer"},
    ),
    "get_weak_chain": (
        "graph",
        "Find prerequisite chains behind mistakes.",
        COURSE,
        {},
    ),
    "search_evidence": (
        "search_evidence",
        "Retrieve cited course pages and prerequisite evidence. Omit course for cross-term search including archives.",
        {"query": "string"},
        COURSE | {"concept_id": "integer"},
    ),
    "run_lens": (
        "lens_run",
        "Apply a local learning lens such as premortem.",
        COURSE | {"lens_id": "string"},
        {
            "topic": "string",
            "concept_id": "integer",
            "question_id": "integer",
            "message": "string",
            "compare_target": "string",
            "probe_id": "integer",
        },
    ),
    "generate_drill": (
        "drill",
        "Start or resume practice. With concept_id start a concept drill.",
        COURSE,
        MODE
        | {"concept_id": "integer", "only_mistakes": "boolean", "min_stars": "integer"},
    ),
    "log_mistake_or_srs": (
        "review",
        "Record a review for a visible card. mastery_level is 0–5.",
        COURSE | {"card_id": "integer", "mastery_level": "integer"},
        {
            "mistake_tag": "string",
            "note": "string",
            "duration_ms": "integer",
            "timezone": "string",
            "confidence": "number",
            "recall_score": "number",
            "closed_book": "boolean",
            "peeked_answer": "boolean",
            "used_hint": "boolean",
        },
    ),
    "get_exam_plan": (
        "dashboard",
        "Read due reviews, sprint priorities and T0 recommendations.",
        COURSE,
        MODE,
    ),
    "export_exam_kit": (
        "export_exam_kit",
        "Return standalone HTML for the exam night kit.",
        COURSE,
        {},
    ),
}
TYPES = {"string": (str,), "integer": (int,), "boolean": (bool,), "number": (int, float)}
VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")


def catalog():
    for name, (_, description, required, optional) in TOOLS.items():
        yield dict(
            name=name,
            description=description,
            inputSchema=dict(
                type="object",
                required=list(required),
                additionalProperties=False,
                properties={k: dict(type=v) for k, v in (required | optional).items()},
            ),
        )


def call(data, params):
    action, _, required, optional = TOOLS[params["name"]]
    args = params.get("arguments", {})
    fields = required | optional
    if (
        not isinstance(args, dict)
        or not required.keys() <= args.keys()
        or any(
            k not in fields or type(v) not in TYPES[fields[k]] for k, v in args.items()
        )
        or ("course" in args and not args["course"].strip())
    ):
        raise ValueError("Invalid arguments")
    try:
        output = service.handle(data, action, **args)
        if action == "graph":
            output = {"weak_chains": output["weak_chains"]}
        return dict(
            content=[dict(type="text", text=json.dumps(output, ensure_ascii=False))],
            structuredContent=output,
            isError=False,
        )
    except service.sprint.ExamLocked:
        message = "exam_locked"
    except LookupError:
        message = "No matching course or material"
    except (ValueError, TypeError, OverflowError):
        message = "Check parameters and current study step"
    except Exception:
        message = "Operation unavailable"
    return dict(content=[dict(type="text", text=message)], isError=True)


def dispatch(data, req):
    rid = req.get("id") if isinstance(req, dict) else None

    def error(code, message):
        return dict(jsonrpc="2.0", id=rid, error=dict(code=code, message=message))

    if type(rid) not in (str, int, type(None)):
        rid = None
        return error(-32600, "Invalid Request")
    if (
        not isinstance(req, dict)
        or req.get("jsonrpc") != "2.0"
        or not isinstance(req.get("method"), str)
    ):
        return error(-32600, "Invalid Request")
    if "id" not in req:
        return None
    method = req["method"]
    params = req.get("params", {})
    if not isinstance(params, dict):
        return error(-32602, "Invalid params")
    if method == "initialize":
        version = params.get("protocolVersion")
        result = dict(
            protocolVersion=version if version in VERSIONS else VERSIONS[0],
            capabilities={"tools": {"listChanged": False}},
            serverInfo=dict(name="naiwa-coach", version=__version__),
        )
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = dict(tools=list(catalog()))
    elif method == "tools/call":
        try:
            result = call(data, params)
        except (KeyError, ValueError, TypeError):
            return error(-32602, "Invalid params")
    else:
        return error(-32601, "Method not found")
    return dict(jsonrpc="2.0", id=rid, result=result)


def serve(data):
    for line in sys.stdin.buffer:
        try:
            response = dispatch(data, json.loads(line.decode("utf-8")))
        except (ValueError, RecursionError):
            response = dict(
                jsonrpc="2.0", id=None, error=dict(code=-32700, message="Parse error")
            )
        if response is not None:
            print(json.dumps(response, ensure_ascii=True), flush=True)
    return 0
