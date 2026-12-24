import argparse
import json
import signal
import sys
import threading
from pathlib import Path
from .db import DEFAULT
from .learn import ACTIONS, TASKS
from .service import handle, model


class Parser(argparse.ArgumentParser):
    def error(self, message):
        if "--json" in sys.argv[1:]:
            # Do not echo user-supplied arguments into machine logs.
            raise ValueError("Invalid arguments")
        super().error(message)


def arguments():
    p = Parser(prog="cram-coach")

    def common(q):
        q.add_argument("--data-dir", type=Path, default=argparse.SUPPRESS)
        q.add_argument("--course", "-c", default=argparse.SUPPRESS)
        q.add_argument("--json", action="store_true", default=argparse.SUPPRESS)

    common(p)
    commands = p.add_subparsers(dest="action", required=True)
    base = (
        "serve demo courses setup ingest doctor settings status next submit-intuition "
        "grade confidence variant tag cheatsheet search info issues ask page"
    ).split()
    for name in base + sorted(ACTIONS | TASKS):
        q = commands.add_parser(name, aliases=["plan"] if name == "panorama" else [])
        common(q)
        if name in ("ingest", "setup"):
            q.add_argument("--template")
            q.add_argument("--exam")
            q.add_argument("--mode", choices=["open", "closed"])
            q.add_argument("--weights")
            q.add_argument("--daily-hours", type=float)
        if name == "ingest":
            q.add_argument("path")
            q.add_argument(
                "--safe",
                action="store_true",
                help="Only knowledge-base and question-bank text",
            )
        if name == "serve":
            q.add_argument("--port", type=int, default=8765)
            q.add_argument(
                "--demo",
                action="store_true",
                help="Add missing demo courses before serving",
            )
        if name == "cheatsheet":
            q.add_argument("--mode", choices=["open", "closed"])
            q.add_argument("--format", choices=["md", "html"], default="md")
        if name in {"concept", "assess", "mastery", "note", "practice", "page"} | (
            TASKS - {"merge"}
        ):
            q.add_argument(
                "id",
                type=int,
                help="Page ID" if name == "page" else "Concept ID from outline",
            )
        if name == "concept":
            q.add_argument("--archived", action="store_true")
        if name == "panorama":
            q.add_argument(
                "--offset", type=int, default=0, help="Skip this many calendar days"
            )
        if name == "assess":
            q.add_argument("assessment", type=int, choices=range(3))
        if name == "mastery":
            q.add_argument("mastery", type=int, choices=range(4))
        if name == "note":
            q.add_argument("note", nargs="?")
            q.add_argument(
                "--card",
                metavar="FILE",
                help="Read an edited JSON card from FILE or - for stdin",
            )
        if name in TASKS:
            q.add_argument(
                "--offline",
                action="store_true",
                help="Return a fenced prompt without sending it",
            )
        if name == "concept" or name in TASKS - {"merge"}:
            q.add_argument(
                "--pages",
                nargs="+",
                type=int,
                metavar="ID",
                help="Prioritize related page IDs",
            )
        if name == "grade":
            q.add_argument("--uncertain", action="store_true")
        if name == "confidence":
            group = q.add_mutually_exclusive_group(required=True)
            group.add_argument("--uncertain", action="store_true")
            group.add_argument("--certain", dest="uncertain", action="store_false")
        arg = {
            "search": "query",
            "submit-intuition": "intuition",
            "grade": "answer",
            "tag": "tag",
            "ask": "task",
            "followup": "message",
        }.get(name)
        if arg:
            q.add_argument(arg)
    return {k: v for k, v in vars(p.parse_args()).items() if v is not None}


def run_model(data, course, **args):
    # Let providers shut down their sockets and subprocesses on Ctrl+C.
    cancel = threading.Event()
    previous = signal.signal(signal.SIGINT, lambda *_: cancel.set())
    try:
        result = model(data, course=course, cancel=cancel, **args)
        if cancel.is_set():
            raise KeyboardInterrupt
        return result
    finally:
        signal.signal(signal.SIGINT, previous)


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    machine = "--json" in sys.argv[1:]
    action = None
    code = 0
    try:
        a = arguments()
        data = a.pop("data_dir", DEFAULT).expanduser().resolve()
        machine = a.pop("json", False)
        action = a.pop("action")
        course = a.pop("course", "Orbit")
        if action == "serve":
            from .web import server

            with server(data, a["port"]) as srv:
                if a["demo"]:
                    handle(data, "demo")
                url = f"http://127.0.0.1:{srv.server_port}"
                print(json.dumps({"url": url}) if machine else url, flush=True)
                try:
                    srv.serve_forever()
                except KeyboardInterrupt:
                    pass
                return 0
        if action == "plan":
            action = "panorama"
        if action == "note":
            if "card" in a:
                from .cards import parse_json

                source = a["card"]
                raw = (
                    sys.stdin.read()
                    if source == "-"
                    else Path(source).read_text("utf-8-sig")
                )
                a["card"] = parse_json(raw)
            elif "note" not in a:
                raise ValueError("Supply a note or card")
        if action in TASKS:
            a["task"] = action
            action = "ask"
        if action == "ask":
            result = run_model(data, course, **a)
            if result.get("error"):
                code = 2
        else:
            result = handle(data, action, course, **a)
    except KeyboardInterrupt:
        result, code = {"error": "Cancelled"}, 130
    except KeyError:
        result, code = {"error": "Missing required field"}, 2
    except LookupError:
        result, code = {"error": "未覆盖 / No coverage"}, 4
    except ValueError:
        code = 4 if action == "page" else 2
        result = {
            "error": "未覆盖 / No coverage"
            if code == 4
            else "Check arguments, study step and configuration"
        }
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
