import json
import secrets
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread, Event, Lock
from .db import connect
from .search import preview
from .service import handle, model

STATIC = Path(__file__).with_name("static")
TYPES = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".svg": "image/svg+xml",
}


class Jobs:
    def __init__(self, data):
        self.data = data
        self.table = {}
        self.lock = Lock()

    def start(self, params):
        key = secrets.token_hex(16)
        stop = Event()
        with self.lock:
            if len(self.table) >= 64:
                stale = next(
                    (k for k, v in self.table.items() if v[1] is not None), None
                )
                if stale is None:
                    raise ValueError("Busy")
                del self.table[stale]
            self.table[key] = (stop, None)

        def work():
            try:
                result = model(self.data, cancel=stop, **params)
            except Exception:
                result = {"error": "Task unavailable. Check study step or provider."}
            with self.lock:
                self.table[key] = (stop, result)

        Thread(target=work, daemon=True).start()
        return dict(job=key)

    def poll(self, key, cancel):
        with self.lock:
            stop, result = self.table[key]
            if cancel:
                stop.set()
            if stop.is_set():
                return dict(state="cancelled")
            return dict(
                state="done" if result is not None else "running", result=result
            )


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, obj, status=200, mime="application/json"):
        body = (
            obj
            if isinstance(obj, bytes)
            else json.dumps(obj, ensure_ascii=False).encode()
        )
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        )
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        host = self.headers.get("Host")
        return (
            host
            in {
                f"{name}:{self.server.server_port}"
                for name in ("127.0.0.1", "localhost")
            }
            and self.headers.get("Origin", "http://" + host) == "http://" + host
        )

    def do_GET(self):
        if not self.allowed():
            return self.send({}, 403)
        path = self.path.split("?")[0]
        name = "index.html" if path == "/" else path[1:]
        f = STATIC / name
        if (
            not STATIC.exists()
            or name not in {x.name for x in STATIC.iterdir()}
            or f.suffix not in TYPES
            or f.is_symlink()
            or f.resolve().parent != STATIC.resolve()
        ):
            return self.send({}, 404)
        self.send(f.read_bytes(), mime=TYPES[f.suffix] + "; charset=utf-8")

    def do_POST(self):
        if (
            not self.allowed()
            or self.headers.get_content_type() != "application/json"
            or self.path != "/api"
        ):
            return self.send({}, 403)
        try:
            n = int(self.headers.get("Content-Length", 0))
            if not 0 < n <= 100000:
                raise ValueError()
            p = json.loads(self.rfile.read(n))
            action = p.pop("action")
            jobs = self.server.jobs
            if action == "start":
                out = jobs.start(p)
            elif action in ("poll", "cancel"):
                out = jobs.poll(p["job"], action == "cancel")
            elif action == "preview":
                with closing(connect(jobs.data)) as db:
                    photo = preview(db, jobs.data, p["course"], int(p["id"]))
                if photo:
                    return self.send(photo[1], mime=photo[0])
                out = None
            elif action == "doctor":
                out = jobs.start(dict(task="doctor"))
            else:
                out = handle(jobs.data, action, **p)
            self.send(out)
        except KeyError:
            self.send(dict(error="Missing field"), 400)
        except LookupError:
            self.send(dict(error="未覆盖 / No coverage"), 404)
        except (ValueError, TypeError, AttributeError):
            self.send(
                dict(error="请检查输入和学习步骤 / Check input and study step"), 400
            )
        except Exception:
            self.send(dict(error="Operation failed"), 500)


def server(data, port=8765):
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    srv.jobs = Jobs(data)
    return srv
