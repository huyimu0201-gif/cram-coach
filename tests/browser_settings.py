"""Browser checks for the settings and materials drawers, using disposable data only.

After a web build run "python tests/browser_settings.py". Use --python for the
backend interpreter when Playwright lives in a different environment. --static
accepts an alternate Vite output directory. The local server creates synthetic
PNG/PDF files and replaces model calls and provider detection with test doubles.
"""

import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import bench_v5


# Run fixtures in the backend interpreter, which already has Pillow installed.
# demo_server strips inherited provider settings and disables embeddings.
FIXTURE = r"""
from pathlib import Path
import json
import sys

from PIL import Image
from cram_coach import providers


def model(path, task, material, cancel=None, **opts):
    if task != "page_recognize":
        return {"provider": "offline"}
    assert opts["image"]
    text = "1. [5 points] Find the distance?\nAnswer: SEALEDKEY\nExplanation: PRIVATE"
    return {"provider": "local", "text": json.dumps({"text": text})}


def doctor(*args, **opts):
    assert opts["scope"] == "all" and opts["api_key"] == ""
    return {"ollama": {"available": True, "models": ["fixture-vision"]}}


providers.run = model
providers.doctor = doctor
root = Path(sys.argv[1]).parent
for name in ["notes", "papers", "later", "term/Mechanics", "term/Optics"]:
    folder = root / name
    folder.mkdir(parents=True)
    if name == "notes":
        Image.new("RGB", (120, 160), "blue").save(folder / "question.png")
        (folder / "forces.md").write_text("# Kinematics\nQ: Define acceleration?", "utf8")
    elif name == "papers":
        Image.new("RGB", (90, 130), "green").save(folder / "exam.pdf")
        Image.new("RGB", (140, 145), "red").save(folder / "answers.pdf")
    elif name == "later":
        Image.new("RGB", (170, 110), "gold").save(folder / "second.png")
        Image.new("RGB", (200, 170), "gray").save(folder / "third.png")
    else:
        (folder / "lecture.md").write_text("# Motion\nQ: Define motion?", "utf8")
"""


class Drawers:
    def __init__(self, page, url, root):
        self.page, self.url, self.root = page, url, root
        self.requests, self.errors, self.restores = [], [], []
        page.on("request", self.observe)
        page.on("pageerror", lambda exc: self.errors.append(str(exc)))
        page.on(
            "console",
            lambda m: self.errors.append(m.text) if m.type == "error" else None,
        )
        page.add_init_script("""
            localStorage.cc_lang = "zh";
            localStorage.cc_theme = "alabaster";
            localStorage.cc_course = "Orbit";
            const raf = window.requestAnimationFrame;
            window.frameRequests = 0;
            window.requestAnimationFrame = function (...args) {
                window.frameRequests++;
                return raf.apply(window, args);
            };
        """)
        page.goto(url + "/?no_onboarding=1", wait_until="networkidle")

    def observe(self, request):
        if request.url.startswith(
            ("https://", "http://")
        ) and not request.url.startswith(self.url + "/"):
            self.errors.append("external request")
        if request.method == "POST" and request.url == self.url + "/api":
            self.requests.append(request.post_data_json)
        if request.url.startswith(self.url + "/restore/"):
            self.restores.append(request.url[len(self.url) :])

    def tid(self, name):
        return self.page.get_by_test_id(name)

    def click(self, name):
        self.tid(name).click()

    def calls(self, action):
        return [request for request in self.requests if request.get("action") == action]

    def preferences(self):
        tid = self.tid
        self.click("util-settings")
        tid("settings-tab-privacy").press("ArrowRight")
        expect(tid("settings-tab-roles")).to_be_focused()
        tid("settings-tab-roles").press("Home")
        route = tid("settings-embedding-provider")
        route.select_option("")
        expect(tid("settings-embedding-disclosure")).to_contain_text("回环")
        route.select_option("openai")
        expect(tid("settings-embedding-disclosure")).to_contain_text("https://")
        self.click("settings-save-btn")
        expect(tid("settings-drawer").get_by_role("alert")).to_contain_text("嵌入模型")
        tid("settings-embedding-model").fill("sample-embedding")
        route.select_option("local")
        expect(tid("settings-embedding-model")).to_have_value("")
        route.select_option("offline")
        self.click("settings-tab-connections")
        key, api = tid("settings-api-key"), tid("settings-base-url")
        endpoint = api.input_value()
        key.fill("temporary-fixture")
        tid("settings-include-api").check()
        api.fill("https://example.org/v1")
        expect(key).to_have_value("")
        expect(tid("settings-probe-api")).to_be_disabled()
        api.fill(endpoint)
        local = tid("settings-local-url")
        initial = local.input_value()
        local.fill("https://example.org")
        self.click("settings-save-btn")
        expect(tid("settings-drawer").get_by_role("alert")).to_contain_text("回环")
        assert not self.calls("save") and not self.calls("doctor")
        local.fill(initial)
        self.click("settings-doctor")
        expect(tid("settings-probe-result")).to_contain_text("Ollama")
        assert self.calls("doctor")[-1]["api_key"] == ""
        self.click("settings-tab-privacy")
        self.click("settings-vision-toggle")
        self.click("settings-cache-toggle")
        self.click("settings-tab-roles")
        vision = tid("settings-vision_provider")
        vision.locator("xpath=ancestor::details").locator("summary").click()
        vision.select_option("local")
        self.click("settings-save-btn")
        self.click("settings-tab-privacy")
        expect(tid("settings-cache-toggle")).to_be_enabled()
        expect(tid("settings-cache-toggle")).to_have_attribute("aria-checked", "false")
        saved = self.calls("save")[-1]
        assert saved["values"]["cache_enabled"] is False
        assert saved["values"]["vision_provider"] == "local"
        assert saved["values"]["vision"] is True
        assert "api_key" not in saved
        # Sample only a static interval after the finite drawer transition.
        self.page.wait_for_timeout(850)
        self.page.evaluate("window.frameRequests = 0")
        self.page.wait_for_timeout(1000)
        assert self.page.evaluate("window.frameRequests") == 0
        self.page.keyboard.press("Escape")
        print("Endpoint binding, disclosure, local-only probes, save, idle rAF OK")

    def job(self, button, task, *, recognize=False, count=1):
        with self.page.expect_request(
            lambda r: r.url == self.url + "/api"
            and r.method == "POST"
            and r.post_data_json.get("task") == task
        ) as pending:
            self.click(button)
        expect(self.tid("material-result")).to_have_count(count)
        expect(self.tid("import-tab-import")).to_be_enabled()
        request = pending.value.post_data_json
        assert request["recognize_scans"] is recognize
        assert request["offline"] is not recognize
        return request

    def materials(self):
        tid = self.tid
        self.click("util-import")
        tid("import-name").fill("Nova")
        tid("import-folder-0").fill(str(self.root / "notes"))
        tid("ingest-recognize-scans").check()
        tid("import-paper-source").check()
        expect(tid("ingest-recognize-scans")).to_have_count(0)
        tid("import-paper-source").uncheck()
        expect(tid("ingest-recognize-scans")).not_to_be_checked()
        assert self.job("import-submit-btn", "ingest")["new_only"]
        expect(tid("import-append")).to_contain_text("Nova")
        self.click("import-tab-folders")
        tid("file-tiers-panel").locator(
            'button[data-testid$="-T0"][aria-pressed="false"]'
        ).first.click()
        expect(tid("file-tiers-panel")).to_contain_text("手动锁定")
        assert self.calls("file_tier")[-1]["tier"] == "T0"
        tid("sync-recognize-scans").check()
        self.click("source-reindex")
        expect(tid("index-recognize-scans")).not_to_be_checked()
        tid("index-recognize-scans").check()
        self.job("reindex-start-btn", "index", recognize=True)
        expect(tid("scan-recognition")).to_contain_text("已识别 1 页")
        (self.root / "later/third.png").rename(self.root / "notes/third.png")
        self.click("source-sync")
        tid("sync-recognize-scans").check()
        self.job("sync-start-btn", "sync", recognize=True)
        expect(tid("scan-recognition")).to_contain_text("已识别 1 页")
        self.click("import-tab-import")
        self.click("import-append")
        tid("import-folder-0").fill(str(self.root / "later"))
        tid("ingest-recognize-scans").check()
        request = self.job("import-submit-btn", "ingest", recognize=True)
        assert "template" not in request and "new_only" not in request
        expect(tid("scan-recognition")).to_contain_text("已识别 1 页")
        print(
            "Offline import, priority edit, opt-in scan results for index/sync/append OK"
        )

    def papers(self):
        tid = self.tid
        self.click("import-append")
        tid("import-folder-0").fill(str(self.root / "papers"))
        tid("import-paper-source").check()
        assert self.job("import-submit-btn", "ingest")["paper_source"]
        expect(tid("paper-recognition")).to_contain_text("未读取 2 页")
        self.click("import-tab-papers")
        self.click("paper-split-all")
        tid("paper_split-recognize-scans").check()
        self.click("paper-split-all")
        self.page.locator('[data-testid^="paper-select-"]').first.click()
        expect(tid("paper_split-recognize-scans")).not_to_be_checked()
        key = tid("paper-answer-file")
        key.select_option("")
        tid("paper_split-recognize-scans").check()
        key.select_option(index=1)
        expect(tid("paper_split-recognize-scans")).not_to_be_checked()
        tid("paper_split-recognize-scans").check()
        request = self.job("paper-split-confirm", "paper_split", recognize=True)
        assert request["file_id"] != request["answer_file_id"]
        expect(tid("paper-recognition")).to_contain_text("已识别 2 页")
        tid("paper-detail").locator("summary").click()
        expect(tid("paper-detail")).not_to_contain_text("SEALEDKEY")
        print("Sealed PDF and answer key require separate consent, split report OK")

    def export(self, path):
        response = self.page.request.get(self.url + "/export/" + path)
        assert response.ok
        return response.body()

    def transfer(self, scope, data):
        self.click("snapshot-scope-" + scope)
        name = "demo.cram.zip" if scope == "package" else "demo.zip"
        self.tid("snapshot-dropzone").locator("input").set_input_files(
            {"name": name, "mimeType": "application/zip", "buffer": data}
        )
        expect(self.tid("snapshot-restore")).to_be_disabled()
        self.tid("snapshot-replace").check()
        expect(self.tid("snapshot-restore")).to_be_enabled()

    def api(self, action, **args):
        response = self.page.request.post(
            self.url + "/api", data={"action": action, **args}
        )
        assert response.ok
        return response.json()

    def course_names(self):
        return {c["name"] for c in self.api("courses")["courses"]}

    def snapshots(self):
        library = self.export("snapshot")
        self.click("import-tab-snapshot")
        self.transfer("all", library)
        self.click("snapshot-scope-course")
        expect(self.tid("snapshot-replace")).not_to_be_checked()
        for scope, path in [("course", "snapshot/Nova"), ("package", "course/Nova")]:
            self.click("snapshot-scope-" + scope)
            self.tid("snapshot-course-name").fill("Nova")
            self.transfer(scope, self.export(path))
            self.click("snapshot-restore")
            expect(self.tid("import-drawer")).to_have_count(0)
            assert self.restores[-1] == f"/restore/{path}?replace=1"
            assert not self.calls("snapshot_create")
            self.click("util-import")
            self.click("import-tab-snapshot")
        assert self.api("setup", course="AddedAfterExport")["ok"]
        self.transfer("all", library)
        expect(self.tid("snapshot-replace-scope")).to_contain_text("草稿")
        self.click("snapshot-restore")
        expect(self.tid("snapshot-undo")).to_be_visible()
        assert self.restores[-1] == "/restore/snapshot?replace=1"
        assert not self.calls("snapshot_create")
        undo_id = self.tid("restore-undo").locator("code").inner_text()
        assert "-undo-" in undo_id
        assert "AddedAfterExport" not in self.course_names()
        with self.page.expect_response(
            lambda r: r.url == self.url + "/api"
            and r.request.method == "POST"
            and r.request.post_data_json.get("action") == "snapshot_restore"
        ) as undo:
            self.click("snapshot-undo")
        assert undo.value.request.post_data_json["snapshot_id"] == undo_id
        assert undo.value.ok and "AddedAfterExport" in self.course_names()
        print(
            "Course ZIP and bundle restore, one undo snapshot before library ZIP, rollback OK"
        )

    def semester(self):
        self.click("util-import")
        self.tid("import-folder-0").fill(str(self.root / "term"))
        self.click("semester-preview")
        expect(self.tid("semester-courses")).to_contain_text("Mechanics")
        expect(self.tid("semester-courses")).to_contain_text("Optics")
        self.job("import-submit-btn", "ingest", count=2)
        assert {"Mechanics", "Optics"} <= self.course_names()
        print("Semester preview and two-course import OK")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--static", type=Path)
    opts = parser.parse_args()
    static = str(opts.static.resolve()) if opts.static else ""
    with (
        TemporaryDirectory() as tmp,
        patch.object(bench_v5, "SERVE", FIXTURE + bench_v5.SERVE),
        bench_v5.demo_server(opts.python, Path(tmp) / "library", static) as url,
        sync_playwright() as pw,
    ):
        browser = pw.chromium.launch()
        try:
            page = browser.new_page(viewport={"width": 1340, "height": 900})
            page.set_default_timeout(10000)
            expect.set_options(timeout=10000)
            drawer = Drawers(page, url, Path(tmp))
            drawer.preferences()
            drawer.materials()
            drawer.papers()
            drawer.snapshots()
            drawer.semester()
            assert not drawer.errors, drawer.errors
            print("No page errors, console errors, or external browser requests")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
