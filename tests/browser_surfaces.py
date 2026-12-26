"""Audit the same desktop, tablet, drawer and phone surfaces in all reading themes."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from bench_v5 import demo_server
from browser_wave2 import CONTRAST, Workspace
from playwright.sync_api import expect, sync_playwright

THEMES = ("alabaster", "obsidian", "crystal", "warm")
GEOMETRY = """
() => {
    const shown = e => e.checkVisibility({checkVisibilityCSS:true, checkOpacity:true})
        && e.getBoundingClientRect().width > 1 && e.getBoundingClientRect().height > 1;
    const drawer = [...document.querySelectorAll('[role=dialog]')].filter(shown).at(-1);
    const root = drawer || document.body;
    const controls = [...root.querySelectorAll('button, a[href], textarea, input, select, summary')].filter(shown);
    const issues = [];
    for(const e of controls) {
        const r=e.getBoundingClientRect();
        const css = getComputedStyle(e);
        if (e.closest('[aria-hidden=true], [inert], .sr-only, [data-sonner-toaster], .react-flow') ||
           css.clipPath !== 'none' || css.clip !== 'auto') continue;
        const name = e.getAttribute('aria-label') || e.textContent.trim() || e.title || e.dataset.testid;
        if (e.matches('button') && !name && !e.getAttribute('aria-labelledby') && !e.querySelector('img[alt]'))
            issues.push(['unnamed', e.className.slice(0,65)]);
        if (r.left < -2 || r.right > innerWidth + 2) {
            let s=e.parentElement;
            while(s && getComputedStyle(s).overflowX !== 'auto' && getComputedStyle(s).overflowX !== 'scroll')
              s=s.parentElement;
            if (!s) issues.push(['outside', String(name).slice(0,28), Math.round(r.left), Math.round(r.right)]);
        }
    }
    if(document.documentElement.scrollWidth > innerWidth) issues.push(['overflow', innerWidth,document.documentElement.scrollWidth]);
    return {issues,controls:controls.length};
}
"""


def audit(browser, url, shots):
    problems = []
    rows = []
    for index, theme in enumerate(THEMES):
        audit_theme(browser, url, shots, index, theme, problems, rows)

    print(
        len(rows),
        "surfaces,",
        sum(r[1] for r in rows),
        "text samples,",
        sum(r[3] for r in rows),
        "controls",
    )
    assert not problems, len(problems)


def audit_theme(browser, url, shots, index, theme, problems, rows):
    width = (1440, 1180, 1024, 900)[index]
    ctx = browser.new_context(
        viewport=dict(width=width, height=840), reduced_motion="reduce"
    )
    p = ctx.new_page()
    w = Workspace(p, url, None)
    p.add_init_script(f"localStorage.cc_theme = '{theme}'")
    t = p.get_by_test_id
    p.goto(url + "/?no_onboarding=1", wait_until="networkidle")
    expect(p.locator("html")).to_have_attribute("data-theme", theme)

    def sample(name, marker):
        t(marker).first.wait_for()
        p.evaluate("document.fonts.ready")
        p.wait_for_timeout(370)
        contrast = p.evaluate(CONTRAST)
        layout = p.evaluate(GEOMETRY)
        key = theme + "/" + name
        assert contrast["checked"] > 0 and layout["controls"] > 0, key
        rows.append((key, contrast["checked"], contrast["min"], layout["controls"]))
        errors = contrast["failures"] + layout["issues"]
        if errors:
            problems.append((key, errors))
            print("Check", key, errors[:4], flush=True)
        if shots and (errors or name in {"pocket", "tutor", "today", "mock"}):
            p.screenshot(path=shots / f"{theme}-{name}.png")
        assert not w.errors, w.errors

    sample("today", "priority-queue")
    for control, panel in (
        ("cheatsheet", "cheatsheet-drawer"),
        ("memory", "memory-drawer"),
        ("lenses", "lens-studio-drawer"),
        ("lanPairing", "lan-pairing-drawer"),
        ("import", "import-drawer"),
        ("settings", "settings-drawer"),
        ("capture", "quick-capture"),
        ("search", "search-modal"),
    ):
        t("util-" + control).click()
        sample(control, panel)
        if control == "settings":
            for tab in ("roles", "connections", "general"):
                t("settings-tab-" + tab).click()
                sample("settings-" + tab, panel)
        p.keyboard.press("Tab")
        p.keyboard.press("Shift+Tab")
        assert t(panel).evaluate("el=>el.contains(document.activeElement)"), control
        p.keyboard.press("Escape")
        t(panel).wait_for(state="hidden")
    t("util-theme").click()
    sample("appearance", "theme-popover")
    t("density-compact").click()
    p.keyboard.press("Escape")
    sample("compact", "priority-queue")
    for view, marker in (
        ("tutor", "tutor-reply-input"),
        ("practice", "practice-tab-drill"),
        ("vision", "vision-provider"),
        ("graph", "graph-view"),
        ("mock", "mock-create-btn"),
        ("library", "library-courses"),
    ):
        t("nav-" + view).click()
        sample(view, marker)
    t("util-home").click()
    sample("welcome", "welcome-import-btn")
    t("welcome-continue").click()
    t("priority-queue").wait_for()
    p.set_viewport_size(dict(width=768, height=1024))
    sample("tablet", "priority-queue")
    p.set_viewport_size(
        dict(width=(390, 375, 430, 320)[index], height=(844, 812, 932, 568)[index])
    )
    sample("pocket", "pocket-card")
    t("pocket-device").click()
    sample("device", "pocket-desktop")
    t("pocket-desktop").click()
    sample("small-desk", "priority-queue")
    t("util-theme").click()
    sample("small-appearance", "theme-popover")
    p.keyboard.press("Escape")
    ctx.close()
    current = [r for r in rows if r[0].startswith(theme + "/")]
    print(
        theme,
        len(current),
        "states,",
        sum(r[1] for r in current),
        "text samples,",
        min(r[2] for r in current),
        "minimum,",
        sum(r[3] for r in current),
        "controls",
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--shots", type=Path)
    args = parser.parse_args()
    if args.shots:
        args.shots.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory() as folder,
        demo_server(args.python, folder) as url,
        sync_playwright() as pw,
    ):
        browser = pw.chromium.launch(args=["--renderer-process-limit=2"])
        try:
            audit(browser, url, args.shots)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
