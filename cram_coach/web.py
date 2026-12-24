import json
import secrets
import re
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote
from threading import Thread, Event, Condition
from dataclasses import dataclass, field
from .db import connect
from .search import preview
from .service import anki_package, handle, model

STATIC = Path(__file__).with_name("static")
TYPES = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".webp": "image/webp",
}


@dataclass
class Job:
    stop: Event = field(default_factory=Event)
    chunks: list = field(default_factory=list)
    result: dict | None = None

    def state(self):
        if self.stop.is_set():
            return dict(state="cancelled")
        return dict(
            state="done" if self.result is not None else "running", result=self.result
        )


class Jobs:
    def __init__(self, data):
        self.data = data
        self.table = {}
        self.lock = Condition()

    def start(self, params):
        key = secrets.token_hex(16)
        job = Job()
        with self.lock:
            if len(self.table) >= 64:
                stale = next(
                    (k for k, v in self.table.items() if v.result is not None), None
                )
                if stale is None:
                    raise ValueError("Busy")
                del self.table[stale]
            self.table[key] = job

        def publish(chunk):
            with self.lock:
                if not job.stop.is_set():
                    job.chunks.append(chunk)
                    self.lock.notify_all()

        def work():
            try:
                result = model(self.data, cancel=job.stop, on_delta=publish, **params)
            except Exception:
                result = {"error": "Task unavailable. Check study step or provider."}
            with self.lock:
                job.result = result
                self.lock.notify_all()

        Thread(target=work, daemon=True).start()
        return dict(job=key)

    def poll(self, key, cancel):
        with self.lock:
            job = self.table[key]
            if cancel and job.result is None:
                job.stop.set()
                self.lock.notify_all()
            return job.state()

    def events(self, job):
        pos = 0
        while True:
            with self.lock:
                self.lock.wait_for(
                    lambda: len(job.chunks) > pos
                    or job.result is not None
                    or job.stop.is_set(),
                    10,
                )
                chunks = job.chunks[pos:]
                pos += len(chunks)
                state = job.state()
            if chunks and state["state"] != "cancelled":
                yield dict(delta="".join(chunks))
            if state["state"] != "running":
                yield state
                return
            if not chunks:
                yield state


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
        if mime == "application/octet-stream":
            self.send_header(
                "Content-Disposition", 'attachment; filename="cram-coach.apkg"'
            )
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        )
        try:
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            # Reloading or switching views can abandon an in-flight preview.
            # The peer is gone, so a second response cannot be delivered.
            self.close_connection = True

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
        if path.startswith("/export/anki/"):
            try:
                course = unquote(path.removeprefix("/export/anki/"), errors="strict")
                package = anki_package(self.server.jobs.data, course)
            except LookupError:
                return self.send(dict(error="No cards"), 404)
            except ValueError:
                return self.send(dict(error="Invalid course"), 400)
            except Exception:
                return self.send(dict(error="Operation failed"), 500)
            return self.send(package, mime="application/octet-stream")
        if path.startswith("/events/"):
            jobs = self.server.jobs
            with jobs.lock:
                job = jobs.table.get(path[8:])
            if not job:
                return self.send({}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Connection", "close")
            self.end_headers()
            try:
                for item in jobs.events(job):
                    self.wfile.write(
                        (
                            "data: " + json.dumps(item, ensure_ascii=False) + "\n\n"
                        ).encode()
                    )
                    self.wfile.flush()
            except (ConnectionError, TimeoutError):
                job.stop.set()
            return
        name = "index.html" if path == "/" else path[1:]
        if not re.fullmatch(
            r"[\w-]+\.(?:js|html|css|svg)|assets/(?!.*\.\.)[\w.-]+\.(?:js|css|webp|svg|woff2)|vendor/katex/(?:katex\.min\.(?:css|js)|fonts/[\w-]+\.woff2)",
            name,
            re.ASCII,
        ):
            return self.send({}, 404)
        f = STATIC / name
        if not f.is_file() or f.is_symlink() or f.resolve() != STATIC.resolve() / name:
            return self.send({}, 404)
        charset = "" if f.suffix in (".woff2", ".webp") else "; charset=utf-8"
        self.send(f.read_bytes(), mime=TYPES[f.suffix] + charset)

    def do_POST(self):
        if (
            not self.allowed()
            or self.headers.get_content_type() != "application/json"
            or self.path != "/api"
        ):
            return self.send({}, 403)
        try:
            n = int(self.headers.get("Content-Length", 0))
            if not 0 < n <= 1000000:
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
        except ConnectionError:
            self.close_connection = True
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
