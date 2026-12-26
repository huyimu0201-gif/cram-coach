"""Shared application boundary. Each command owns a transaction."""

from pathlib import Path
from datetime import date
import threading
from contextlib import closing
from . import __version__
from .db import connect, config
from .embeddings import retrieval_policy
from .ingest import empty_stats, ingest, roots, source_dir
from .search import page, search
from . import indexing, learn, little, memory, mock_exam, outline, srs, tutor, vision
from .graph import graph
from . import ai_index, course_lifecycle, evidence, lenses, papers, sprint, time_machine


class DraftError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.payload = dict(
            error=code, code=code, message=message, keep_draft=True, trace=[]
        )


def setup(db, course, args):
    if "exam_date" in args:
        args["exam"] = args["exam_date"]
    course_lifecycle.validate_name(course)
    db.execute("INSERT OR IGNORE INTO courses(name) VALUES (?)", (course,))
    for key in (
        "template",
        "exam",
        "mode",
        "weights",
        "daily_hours",
        "coach_mode",
        "term",
    ):
        if key not in args:
            continue
        value = args[key]
        if key == "term" and (
            not isinstance(value, str) or len(value) > 80 or not value.isprintable()
        ):
            raise ValueError("Invalid term")
        if key == "daily_hours" and (
            type(value) not in (int, float) or not 0 < value <= 24
        ):
            raise ValueError("Invalid study hours")
        if key == "template" and value not in (
            "stem_formula",
            "domain_anchor",
            "cybersec_ops",
        ):
            raise ValueError("Unknown template")
        if key == "mode" and value not in ("open", "closed"):
            raise ValueError("Invalid exam mode")
        if key == "coach_mode" and value not in ("strict", "free"):
            raise ValueError("Invalid coach mode")
        if key == "exam" and value:
            date.fromisoformat(value)
        db.execute(f"UPDATE courses SET {key}=? WHERE name=?", (value, course))
    if "exam" in args:
        srs.reschedule(db, course)


def anki_package(data, course):
    with closing(connect(data)) as db:
        db.execute("BEGIN")
        sprint.guard(db, course, "export", {})
        return srs.export_anki(db, course)


def check_course(db, course):
    if not db.execute("SELECT 1 FROM courses WHERE name=?", (course,)).fetchone():
        raise LookupError("Unknown course")


def _catalog(db, course, action, args):
    """Serve an indexed library under a read snapshot, even during a review."""

    def active():
        sprint.guard(db, course, action, args)
        row = db.execute(
            "SELECT status FROM courses WHERE name=?", (course,)
        ).fetchone()
        if not row:
            raise LookupError("Unknown course")
        return row["status"] == "active"

    db.execute("BEGIN")
    if active() and outline.unassigned(db, course):
        # Never upgrade a stale read snapshot. Recheck both permissions and
        # pending work under the writer lock in case another tab got there first.
        db.rollback()
        db.execute("BEGIN IMMEDIATE")
        if active():
            outline.index(db, course)
    if action == "tree":
        return indexing.tree(db, course)
    if action == "graph":
        return graph(db, course)
    return outline.overview(
        db, course, action == "panorama", args.get("offset", 0), args=args
    )


def _doctor_options(params):
    return {
        k: params[k]
        for k in ("scope", "base_url", "api_key", "cli_paths")
        if k in params
    }


@retrieval_policy
def handle(data, action, course="", *, _pool=None, **args):
    from . import providers

    if action == "export_exam_kit":
        from . import exam_kit

        if not course:
            raise ValueError("Missing course")
        return dict(
            filename="exam-kit.html", html=exam_kit.render(data, course).decode("utf-8")
        )
    if action == "check_update":
        from .updates import check_update

        return check_update()
    if action == "settings":
        return providers.settings(data) | {"current_version": __version__}
    if action == "save":
        saved = providers.save(
            data,
            args["values"],
            api_key=args.get("api_key"),
            api_key_url=args.get("api_key_url"),
        )
        return saved | {"current_version": __version__}
    if action == "doctor":
        return providers.doctor(data=data, **_doctor_options(args))
    if action == "ingest_preview":
        from .ingest import ingest_preview

        return ingest_preview(data, args["path"], args.get("safe", False), config(data))
    with _pool.lease() if _pool is not None else closing(connect(data)) as db, db:
        if action in time_machine.ACTIONS:
            return time_machine.dispatch(db, data, action, args)
        if action in course_lifecycle.ACTIONS:
            return course_lifecycle.dispatch(db, data, action, course, args)
        if action in lenses.MANAGEMENT:
            return lenses.manage(db, action, args)
        if action == "lens_run" and not course:
            raise ValueError("Missing course")
        if action == "home_summary":
            db.execute("BEGIN")
            summary = sprint.overview(db, args)
            summary["due_count"] = sum(row["due_count"] for row in summary["courses"])
            summary["doctor"] = dict(
                checked=False, available=[], offline_available=True
            )
            return summary
        if action == "overview":
            db.execute("BEGIN")
            return sprint.overview(db, args)
        if action in ("exam_lock", "dashboard"):
            db.execute("BEGIN")
            check_course(db, course)
            if action == "dashboard":
                return sprint.dashboard(
                    db,
                    course,
                    args.get("cram_24h_mode", False),
                    timezone=args.get("timezone"),
                )
            lock = mock_exam.closed_lock(db, course)
            return dict(locked=bool(lock), exam=lock)
        if action in ("tree", "graph", "outline", "panorama"):
            return _catalog(db, course, action, args)
        if course:
            sprint.guard(db, course, action, args)
        if action in ("grade", "tutor_reply") and args.get("media_id") is not None:
            raise DraftError(
                "handwriting_requires_job",
                f"手写图片需要异步识别，请使用 start（task={action}）。也可移除图片后提交文字。",
            )
        if action == "courses":
            demos = set()
            if db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_demos'"
            ).fetchone():
                demos = {r[0] for r in db.execute("SELECT course FROM local_demos")}
            return dict(
                courses=[
                    dict(r, is_demo=r["name"] in demos)
                    for r in db.execute(
                        "SELECT name,mode,exam,template,weights,daily_hours,coach_mode,status,term FROM courses ORDER BY name"
                    )
                ]
            )
        if action in ("demo", "demo_clear"):
            from .demo_data import clear_demo, demo

            db.execute("BEGIN IMMEDIATE")
            if action == "demo_clear":
                sprint.guard(db, course, action, args)
                return clear_demo(db, course)
            return demo(db, course)
        if action == "setup":
            db.execute("BEGIN IMMEDIATE")
            setup(db, course, args)
            return dict(ok=True)
        if action in INDEX_TASKS:
            return import_course(db, data, course, action, args)
        if action in ("search", "search_evidence") and not course:
            query = args["query"]
            if (
                not isinstance(query, str)
                or not query.strip()
                or len(query) > 500
                or "concept_id" in args
            ):
                raise ValueError("Expected global query without concept_id")
            db.execute("BEGIN")
            rows = []
            for name, status, term in db.execute(
                "SELECT name,status,term FROM courses ORDER BY name"
            ):
                if not mock_exam.closed_lock(db, name):
                    rows.extend(
                        dict(row, course=name, status=status, term=term)
                        for row in search(db, name, query, limit=101 - len(rows))
                    )
                if len(rows) > 100:
                    break
            return dict(results=rows[:100], truncated=len(rows) > 100, evidence_hops=[])
        if action == "search":
            db.execute("BEGIN")
            sprint.guard(db, course, action, args)
            rows = search(db, course, args["query"])
            if not rows:
                raise LookupError("未覆盖 / No coverage")
            return dict(results=rows)
        if action == "page":
            return page(db, course, int(args["id"]))
        if action == "info":
            anchors = [
                dict(r)
                for r in db.execute(
                    "SELECT min(id) id,anchor,filename,num FROM active_pages WHERE course=? AND anchor!='' GROUP BY anchor ORDER BY id LIMIT 200",
                    (course,),
                )
            ]
            issues = dict(
                db.execute(
                    "SELECT reason,count(*) FROM issues WHERE course=? GROUP BY reason",
                    (course,),
                )
            )
            return dict(anchors=anchors, issues=issues)
        if action == "issues":
            return dict(
                issues=[
                    dict(r)
                    for r in db.execute(
                        "SELECT path,reason FROM issues WHERE course=?", (course,)
                    )
                ]
            )
        from .engine import study

        check_course(db, course)
        if action == "quick_capture":
            from .capture import save_capture

            db.execute("BEGIN IMMEDIATE")
            sprint.guard(db, course, action, args)
            check_course(db, course)
            return save_capture(db, course, args)
        if action in ("course_status", "evergreen"):
            db.execute("BEGIN IMMEDIATE")
            sprint.guard(db, course, action, args)
            if action == "evergreen":
                return srs.set_evergreen(db, course, args)
            status = args.get("status")
            if status not in ("active", "archived"):
                raise ValueError("Invalid course status")
            if "term" in args:
                setup(db, course, {"term": args["term"]})
            row = db.execute(
                "UPDATE courses SET status=? WHERE name=? RETURNING name AS course,status,term",
                (status, course),
            ).fetchone()
            return dict(row, ok=True)
        if action in ("file_tier", "file_tiers"):
            from . import material_tier

            if action == "file_tiers":
                return material_tier.list_tiers(db, course)
            db.execute("BEGIN IMMEDIATE")
            sprint.guard(db, course, action, args)
            return material_tier.set_tier(db, course, args)
        if action in ("t0_mastery", "t0_attempt"):
            from . import mastery

            db.execute("BEGIN IMMEDIATE" if action == "t0_attempt" else "BEGIN")
            sprint.guard(db, course, action, args)
            if action == "t0_attempt":
                return mastery.submit(db, course, args)
            return mastery.progress(
                db,
                course,
                args.get("cram_24h_mode", False),
                args.get("limit", 10),
                timezone=args.get("timezone"),
            )
        if action == "search_evidence":
            from . import retrieval

            query = args["query"]
            if not isinstance(query, str) or not query.strip() or len(query) > 500:
                raise ValueError("Invalid query")
            db.execute("BEGIN")
            sprint.guard(db, course, action, args)
            hops = []
            pages, truncated = retrieval.recall(
                db, course, query, cid=args.get("concept_id"), budget=3000, hops=hops
            )
            return dict(results=pages, truncated=truncated, evidence_hops=hops)
        if action == "lens_run":
            return lenses.run(db, data, course, args, standalone=True)
        if action == "paper_sources":
            return papers.sources(db, course)
        if action in little.ACTIONS | vision.ACTIONS:
            module = little if action in little.ACTIONS else vision
            return module.dispatch(db, data, course, action, args)
        if action == "folders":
            return dict(
                folders=[
                    dict(
                        id=r["id"],
                        name=Path(r["root"]).name,
                        safe=bool(r["safe"]),
                        files=r["files"],
                    )
                    for r in roots(db, course)
                ]
            )
        if action in tutor.ACTIONS:
            return tutor.dispatch(db, data, course, action, args)
        if action in mock_exam.ACTIONS:
            return mock_exam.dispatch(db, course, action, args)
        if action == "srs_optimize":
            return srs.dispatch(db, course, action, args)
        if action == "status":
            db.execute("BEGIN")
            sprint.guard(db, course, action, args)
            return study(db, course, action, **args)
        if action in (
            "review_queue",
            "mistake_radar",
            "exam_readiness",
            "priority_queue",
        ):
            db.execute("BEGIN")
            sprint.guard(db, course, action, args)
            if action == "priority_queue":
                return learn.dispatch(db, data, course, action, args)
            return srs.dispatch(db, course, action, args)
        db.execute("BEGIN IMMEDIATE")
        # The course can be archived or locked between the preflight and this write.
        sprint.guard(db, course, action, args)
        if action == "drill":
            if args.get("concept_id") is not None:
                return learn.dispatch(
                    db, data, course, "practice", dict(args, id=args["concept_id"])
                )
            if "question_id" in args:
                return study(db, course, "drill", **args)
            current = study(db, course, "status", **args)
            if current["step"] in (0, 6):
                return study(db, course, "next", **args)
            return current
        if action in memory.ACTIONS:
            return memory.dispatch(db, course, action, args)
        if action == "coach_mode":
            if "coach_mode" in args:
                setup(db, course, {"coach_mode": args["coach_mode"]})
            return dict(
                db.execute(
                    "SELECT coach_mode FROM courses WHERE name=?", (course,)
                ).fetchone()
            )
        if action == "concept_edit":
            return indexing.edit(db, course, args)
        if action in srs.ACTIONS:
            return srs.dispatch(db, course, action, args)
        if action in learn.ACTIONS:
            return learn.dispatch(db, data, course, action, args)
        result = study(db, course, action, **args)
        if action == "cheatsheet":
            from .exports import print_sheet

            result.update(print_sheet(db, course))
        return result


@retrieval_policy
def model(data, task, course="", cancel=None, on_delta=None, **kwargs):
    event = cancel or threading.Event()
    if course:
        with closing(connect(data)) as db:
            sprint.guard(db, course, task, kwargs)
    mid = kwargs.get("media_id")
    if task in ("grade", "tutor_reply") and mid is not None:
        from .engine import study

        if kwargs.get("offline"):
            return DraftError(
                "vision_unavailable",
                "离线模式无法识别手写图片，请启用视觉模型或移除图片后提交文字。",
            ).payload
        with closing(connect(data)) as db, db:
            if task == "grade":
                before = db.execute(
                    "SELECT current,step FROM courses WHERE name=?", (course,)
                ).fetchone()
                if not before or before["step"] != 4:
                    raise ValueError("Submit intuition first")
            try:
                transcript = vision.handwriting(db, data, course, mid, event)
            except LookupError:
                return DraftError(
                    "image_unavailable", "找不到本课程的手写图片，请重新上传。"
                ).payload
            except ValueError:
                if event.is_set():
                    return dict(error="Cancelled", keep_draft=True)
                return DraftError(
                    "vision_unavailable",
                    "无法识别手写图片，请检查视觉模型设置和图片清晰度，或移除图片后提交文字。",
                ).payload
            if event.is_set():
                return dict(error="Cancelled")
            field = "answer" if task == "grade" else "message"
            kwargs[field] = (transcript + "\n" + kwargs.get(field, "")).strip()
            if task == "grade":
                db.execute("BEGIN IMMEDIATE")
                sprint.guard(db, course, task, kwargs)
                if (
                    before
                    != db.execute(
                        "SELECT current,step FROM courses WHERE name=?", (course,)
                    ).fetchone()
                ):
                    raise ValueError("Question changed")
                result = study(db, course, task, **kwargs)
            else:
                result = _model(data, task, course, event, on_delta, **kwargs)
            if not result.get("error"):
                result["transcript"] = transcript
                result.setdefault("trace", []).append(
                    dict(kind="handwriting", media_id=mid)
                )
            return result
    result = _model(data, task, course, event, on_delta, **kwargs)
    if not result.get("error") and task != "doctor":
        result.setdefault("trace", evidence.trace(result, task))
        if result.get("provider") not in (None, "offline"):
            result.pop("prompt", None)
    return result


def _model(data, task, course, event, on_delta, **kwargs):
    from . import providers

    if task in ("lens_run", "little_ask", "vision_solve", "page_recognize"):
        with closing(connect(data)) as db, db:
            check_course(db, course)
            if task == "lens_run":
                result = lenses.run(
                    db,
                    data,
                    course,
                    kwargs,
                    standalone=True,
                    cancel=event,
                    local_only=False,
                )
            else:
                module = little if task in little.ACTIONS else vision
                result = module.dispatch(
                    db, data, course, task, kwargs, cancel=event, local_only=False
                )
            if event.is_set():
                db.rollback()
                return dict(error="Cancelled")
            if result.get("lens_id") or (task == "little_ask" and result.get("turns")):
                db.commit()
                if on_delta:
                    on_delta(
                        result["content"]
                        if task == "lens_run"
                        else result["turns"][-1]["answer"]
                    )
            return result
    if task in tutor.ACTIONS:
        return tutor.request(data, course, task, event, on_delta=on_delta, **kwargs)
    if task in {"mock_create", "mock_submit"}:

        def ask(name, material, instruction):
            result = providers.run(data, name, material, event, instruction=instruction)
            if event.is_set():
                raise ValueError("Cancelled")
            if result["provider"] != "offline":
                return result["text"]

        with closing(connect(data)) as db, db:
            check_course(db, course)
            result = mock_exam.dispatch(
                db,
                course,
                task,
                kwargs,
                None if kwargs.get("offline") else ask,
                context_limit=providers.settings(data)["context_limit"],
                recognize=None
                if kwargs.get("offline")
                else lambda mid: vision.handwriting(db, data, course, mid, event),
            )
            if event.is_set():
                db.rollback()
                return dict(error="Cancelled")
            return result
    if task in learn.TASKS:
        return learn.request(data, course, task, event, on_delta=on_delta, **kwargs)
    if task == "doctor":
        return providers.doctor(cancel=event, data=data, **_doctor_options(kwargs))
    if task in ("test", "test_light"):
        material = {}
    else:
        if task not in ("bridge", "explain", "grade", "variant", "rubric", "diagnose"):
            raise ValueError("Invalid task")
        state = handle(
            data,
            "status",
            course,
            lang=kwargs.get("lang"),
            timezone=kwargs.get("timezone"),
        )
        if state["step"] < 4:
            raise ValueError("Submit intuition first")
        material = {
            k: state.get(k)
            for k in (
                "stem",
                "options",
                "label",
                "cite",
                "page_id",
                "intuition",
                "derivation",
                "anchor",
                "answer",
                "feedback",
                "status",
            )
        }
        with closing(connect(data)) as db:
            if state["step"] == 4:
                previous_attempt = db.execute(
                    "SELECT max(id) FROM attempts WHERE course=? AND qid=?",
                    (course, state["id"]),
                ).fetchone()[0]
            material.update(
                question_id=state["id"],
                concept_id=state.get("practice_concept"),
            )
            if state["step"] >= 5:
                material["memory"] = memory.context(db, course)
            if task == "explain" and state["step"] >= 5:
                from . import retrieval

                material.update(
                    retrieval.question_context(
                        db,
                        course,
                        state["id"],
                        providers.settings(data)["context_limit"],
                    )
                )
        if task in ("grade", "rubric", "variant") and state["step"] < 5:
            raise ValueError("Grade first")
        if state["step"] >= 5:
            with closing(connect(data)) as db:
                row = db.execute(
                    "SELECT response FROM attempts WHERE qid=? ORDER BY id DESC LIMIT 1",
                    (state["id"],),
                ).fetchone()
                if row:
                    material["response"] = row[0]
    # Do not put a hidden solution in prompt exports, evidence, or a streamed
    # model completion. A step-four learner only receives a bounded local cue.
    if task in ("explain", "diagnose") and state["step"] == 4:
        from . import mastery

        cue = "\n".join(state["derivation"])
        if task == "diagnose":
            cue = (
                "What is known, and which relation connects it to the target?"
                if kwargs.get("lang") == "en"
                else "已知量和目标量分别是什么？先写出连接它们的一条关系。"
            )
        if event.is_set():
            return dict(error="Cancelled")
        with closing(connect(data)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            sprint.guard(db, course, task, kwargs)
            mastery.used_hint(db, course, state["id"], previous_attempt)
        if on_delta:
            on_delta(cue)
        return dict(
            text=cue, provider="offline", warning="", sources=[], evidence_hops=[]
        )
    result = providers.run(
        data,
        task,
        material,
        event,
        on_delta=on_delta,
        offline=bool(kwargs.get("offline")),
    )
    if task == "explain":
        result["evidence_hops"] = material.get("evidence_hops", [])
        result["sources"] = material.get("sources", [])
    if task == "explain" and result.get("provider") == "offline" and not event.is_set():
        # Never copy the bridge prompt into the stream.
        text = "\n".join(
            str(material[k])
            for k in ("anchor", "derivation", "feedback", "cite")
            if material.get(k)
        )
        for source in result["sources"]:
            text += f"\n前置原理：{source['quote']} {source['cite']}"
        if text:
            result["text"] = text
            if on_delta:
                on_delta(text)
    if (
        task in ("bridge", "explain", "diagnose")
        and state["step"] == 4
        and result.get("text")
        and not result.get("error")
        and not event.is_set()
    ):
        from . import mastery

        with closing(connect(data)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            sprint.guard(db, course, "explain", kwargs)
            mastery.used_hint(db, course, state["id"], previous_attempt)
    return result


INDEX_TASKS = {"ingest", "sync", "index", "paper_split"}


@retrieval_policy
def import_course(
    db, data, course, action, args, *, progress=None, background=None, cancel=None
):
    sprint.guard(db, course, action, args)
    if action not in INDEX_TASKS:
        raise ValueError("Unknown task")
    mode = args.get("index_mode", "auto")
    if mode not in ("auto", "directory", "ai"):
        raise ValueError("Invalid index mode")
    if (
        args.get("recognize_scans") is not None
        and type(args["recognize_scans"]) is not bool
    ):
        raise ValueError("Expected boolean recognize_scans")
    totals = {} if action in ("index", "paper_split") else empty_stats()
    if action == "ingest":
        if ("paths" in args) == ("path" in args):
            raise ValueError("Choose one or more folders")
        paths = args.get("paths", [args.get("path")])
        if (
            not isinstance(paths, list)
            or not paths
            or not all(isinstance(p, (str, Path)) and str(p).strip() for p in paths)
        ):
            raise ValueError("Invalid folders")
        folders = [source_dir(db, p) for p in paths]
        db.execute("BEGIN IMMEDIATE")
        if type(args.get("new_only", False)) is not bool:
            raise ValueError("Expected boolean new_only")
        if (
            args.get("new_only")
            and db.execute("SELECT 1 FROM courses WHERE name=?", (course,)).fetchone()
        ):
            raise ValueError("Course already exists")
        setup(db, course, args)
    else:
        check_course(db, course)
    if action == "sync":
        available = {r["id"]: r["root"] for r in roots(db, course)}
        chosen = args.get("folder_ids", list(available))
        if (
            not isinstance(chosen, list)
            or not chosen
            or any(type(i) is not int or i not in available for i in chosen)
        ):
            raise ValueError("Choose bound folders")
        folders = [available[i] for i in chosen]
    tier_batch = args.pop("_tier_batch", [])
    if action in ("ingest", "sync"):
        for root in dict.fromkeys(folders):
            if action == "sync" and not Path(root).is_dir():
                totals["missing_folders"] = totals.get("missing_folders", 0) + 1
                continue
            result = ingest(
                db,
                root,
                course,
                config(data),
                safe=args.get("safe") if action == "ingest" else None,
                verify_hash=action == "sync" or args.get("verify_hash", False),
                progress=progress,
                tier_batch=tier_batch,
                paper_source=args.get("paper_source", False),
            )
            for k, v in result.items():
                totals[k] = totals.get(k, 0) + v
        db.commit()
        totals["paper_candidates"] = papers.sources(db, course)["paper_candidates"]
    if action == "sync":
        totals["new_t0_detected"] = _new_t0(db, course, tier_batch)
    split = (
        action == "paper_split"
        or args.get("paper_source")
        or (
            action == "sync"
            and any(r["role"] == "paper" for r in totals["paper_candidates"])
        )
    )
    if background and (mode != "directory" or split or args.get("recognize_scans")):
        return totals | background(
            dict(
                task="paper_split" if split else "index",
                course=course,
                index_mode=mode,
                recognize_scans=args.get("recognize_scans"),
                offline=bool(args.get("offline")),
                **(
                    {"_scan_import": True}
                    if split and action in ("ingest", "sync")
                    else {}
                ),
                **({"_tier_batch": tier_batch} if mode == "ai" and tier_batch else {}),
            )
        )
    # A paper-only request must never send unrelated course images to a model.
    # Only the continuation of an import can also cover public material here.
    scans = None
    if action != "paper_split" or args.get("_scan_import"):
        scans = vision.recognize_pending(db, data, course, args, progress, cancel)
    if scans:
        totals["scan_recognition"] = scans
        if "questions" in totals:
            totals["questions"] += scans["questions"]
    if mode == "ai" and not args.get("offline") and tier_batch:
        from . import material_tier

        material_tier.review(db, data, course, tier_batch, cancel)
        totals["new_t0_detected"] = _new_t0(db, course, tier_batch)
    if split:
        report = papers.split(db, course, args, progress, data=data, cancel=cancel)
        if action == "paper_split":
            totals.update(report)
        else:
            totals["paper_split"] = report
            totals["questions"] += report.get("new_questions", 0)
            totals["warning"] = report.get("warning", "")
            totals["trace"] = report.get("trace", [])
        totals["paper_candidates"] = papers.sources(db, course)["paper_candidates"]
    if mode == "ai":
        index = ai_index.build(db, data, course, args, progress, cancel)
    else:
        index = indexing.build(db, course, mode, progress)
    return dict(
        totals,
        index=index,
        warning=" ".join(filter(None, [totals.get("warning"), index.get("warning")])),
        trace=totals.get("trace", []) + index.get("trace", []),
    )


def _new_t0(db, course, batch):
    fresh = {fid for fid, _ in batch}
    return bool(fresh) and any(
        fid in fresh
        for (fid,) in db.execute(
            "SELECT file_id FROM file_tiers WHERE course=? AND tier='T0'", (course,)
        )
    )


def run_index(
    data, course, task, *, progress=None, background=None, cancel=None, **kwargs
):
    with closing(connect(data)) as db, db:
        return import_course(
            db,
            data,
            course,
            task,
            kwargs,
            progress=progress,
            background=background,
            cancel=cancel,
        )
