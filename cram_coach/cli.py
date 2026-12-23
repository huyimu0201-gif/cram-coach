import argparse
import json
import sys
from pathlib import Path
from .db import DEFAULT
from .service import handle, model


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(prog="cram-coach")

    def common(q):
        q.add_argument("--data-dir", type=Path, default=argparse.SUPPRESS)
        q.add_argument("--course", "-c", default=argparse.SUPPRESS)
        q.add_argument("--json", action="store_true", default=argparse.SUPPRESS)

    common(p)
    commands = p.add_subparsers(dest="action", required=True)
    for name in "serve demo courses setup ingest doctor status next submit-intuition grade variant tag cheatsheet search info issues ask".split():
        q = commands.add_parser(name)
        common(q)
        if name in ("ingest", "setup"):
            q.add_argument("--template")
            q.add_argument("--exam")
            q.add_argument("--mode", choices=["open", "closed"])
            q.add_argument("--weights")
        if name == "ingest":
            q.add_argument("path")
            q.add_argument(
                "--safe",
                action="store_true",
                help="Only knowledge-base and question-bank text",
            )
        if name == "serve":
            q.add_argument("--port", type=int, default=8765)
        if name == "cheatsheet":
            q.add_argument("--mode", choices=["open", "closed"])
            q.add_argument("--format", choices=["md", "html"], default="md")
        arg = {
            "search": "query",
            "submit-intuition": "intuition",
            "grade": "answer",
            "tag": "tag",
            "ask": "task",
        }.get(name)
        if arg:
            q.add_argument(arg)
    a = {k: v for k, v in vars(p.parse_args()).items() if v is not None}
    data = a.pop("data_dir", DEFAULT).expanduser().resolve()
    machine = a.pop("json", False)
    action = a.pop("action")
    course = a.pop("course", "Orbit")
    code = 0
    try:
        if action == "serve":
            from .web import server

            with server(data, a["port"]) as srv:
                print(f"http://127.0.0.1:{srv.server_port}", flush=True)
                try:
                    srv.serve_forever()
                except KeyboardInterrupt:
                    pass
                return 0
        if action == "ask":
            result = model(data, course=course, **a)
        else:
            result = handle(data, action, course, **a)
    except LookupError:
        result, code = {"error": "未覆盖 / No coverage"}, 4
    except Exception:
        result, code = {"error": "Check input, step, data folder and configuration"}, 2
    if machine:
        print(json.dumps(result, ensure_ascii=False))
    elif "content" in result:
        print(result["content"])
    else:
        status = result.pop("status", None)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        if status:
            print(status)
    return code


if __name__ == "__main__":
    sys.exit(main())
