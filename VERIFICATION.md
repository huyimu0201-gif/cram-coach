# Cram Coach 2.0 verification

Windows, Python 3.12.3, pytest 9.2.0 and Ruff 0.12.0. All checks used synthetic materials and disposable data directories. No real course was sent to a model. The earlier v1 results below are historical.

## Final run

| Check | Passed | Failed | Time |
| --- | ---: | ---: | ---: |
| Full pytest suite, fresh editable install | 86 | 0 | 31.93 s |
| Unmodified v1 tests repeated separately, already counted above | 40 | 0 | 14.04 s |
| Playwright scenarios in Chromium 156.0.8078.4 | 3 | 0 | 41.69 s |

The full suite had no skips. All 46 additions passed. Ruff check and format check passed on 34 Python files. Git diff whitespace checks passed. The browser total measures the three processes from launch to exit, including startup and teardown.

1. `python tests/browser_v2.py` passed 14 checkpoints in 20.40 s inside the script, 21.75 s including process startup. Verified two-entry welcome, four themes, offline lesson and citation, clipboard prompt, provider instructions and mocked diagnostic, write-only key, changed source budget, page priority, real HTTP SSE with a synthetic responder, focus retention, six sections, inline and display KaTeX, Markdown, hint before reveal, cancellation, offline fallback, multi-turn history and drafts, manual editing, notes, uncertainty feedback, source remapping, timeline, review, emergency mode, generated exercises and same-name page selection. Checked widths 320, 390, 768, 1024 and 1360 px. No observed document overflow, browser console errors, CSP violations or external asset requests.
2. `python tests/browser_smoke.py --demo --shot` passed in 12.01 s. Inspected screenshots of welcome, learning, mobile practice and the model drawer.
3. `python tests/browser_smoke.py` passed in 7.92 s using a fresh imported course. Both smoke runs covered keyboard search, the six practice stages, language switching, focus, offline bridge, sheet and long questions.

## Installation and package

Created a new virtual environment outside the repository and ran `python -m pip install -e ".[dev]"`. Built with `python -m pip wheel . --no-deps`. A separate target install of `cram_coach-2.0.0-py3-none-any.whl` ran outside the checkout with site packages disabled and only the installed files on the additional import path. Orbit and Harbor both loaded. All 42 requests for the root page and public static files returned HTTP 200, including the KaTeX script, stylesheet and 20 WOFF2 fonts. The wheel includes the application license, NOTICE and KaTeX license. The vendor archive integrity and browser script digest were checked against npm metadata and [KaTeX browser distribution](https://katex.org/docs/browser.html).

## Provider checks

The installed `cram-coach doctor --json` returned the following results from the local executables. Badges describe requested CLI restrictions. They cannot guarantee system-wide confinement.

| CLI | Available | Badge | Evidence |
| --- | --- | --- | --- |
| doubao | yes | 仅目录隔离 | `-p`, `--permission-mode`, `auth status --verify` returned verified |
| claude | yes | 只读沙箱 | print, restricted, empty tools, strict MCP config, no slash commands, plan, no session persistence |
| codex | yes | 只读沙箱 | exec, read-only sandbox, ephemeral, skip Git check, ignore user config, no subagents |
| agy | yes | 只读沙箱 | sandbox, plan, disabled slash commands, no server, print |

Only Doubao sign-in was verified. Other sign-ins, live model generation, billing and external endpoint availability were not tested. Web diagnostic rendering used a mock report. Provider tests covered local HTTP and OpenAI-compatible streams, CLI fixtures, Windows npm shims, timeouts and cancellation.

## Regression and privacy checks

- Verified a v1-schema migration, cyclic-graph rollback, learning budgets, bounded card and conversation excerpts, same-page rename during practice and ambiguous split handling. A guessed correct answer keeps its score but stays in review. A course without three-star nodes uses its highest available star level.
- Fixed cancellation of blocked Windows response reads and a redundant error response after a client disconnect. Checked that a stream can be cancelled before completion. Tests exercise shell-free argument lists, command shim containment, static path restrictions, source scoping, escaped text, strict CSP, KaTeX trust disabled, redacted errors, API key masking, endpoint binding and key clearing.
- Staged-file and prior-history pattern checks found no private paths, account names, email addresses or matching credential and long-identifier patterns. A broad drive-path expression initially matched a JavaScript regular expression in KaTeX. Manual inspection confirmed it was a URL protocol pattern. No user database, configuration, original task brief, nested repository or upstream study template was staged. Only the selected KaTeX distribution is vendored. Pattern checks cannot establish the absence of all sensitive information.
- Microchecks compare normalized wording and offer hints for self-review. Citation validation confirms the supplied source identity. It cannot certify factual entailment or model accuracy.

---

## v1.0 local verification

Windows, Python 3.12.3, pytest 9.2.0. Editable install in a newly created virtual environment. The full offline suite collected 40 tests, passed 40, skipped 0 and failed 0 in 16.35 seconds. Ruff passed. An independent wheel install loaded both demo courses. The loopback server returned HTTP 200. Chromium 156 completed the demo flow including prediction, bridge, feedback, sheet preview, settings and language switching.

| Gate | Evidence |
| --- | --- |
| 1 | test_ingest, test_gateway, test_index and test_demo cover mapped pages, tables, signature dispatch, byte limits, blocked extensions, duplicates, density, encryption and damage. |
| 2 | test_search, test_index and test_acceptance cover mixed scripts, short queries, ranking, scoped reads, image preference, restricted preview and text fallback. |
| 3 | test_engine and test_demo exercise both templates, recall generation, inferred points, date and mode. |
| 4 | test_engine and test_http verify intuition locking, citations, feedback and CLI exit 4. test_providers checks randomized fences and warnings. |
| 5 | test_engine exercises verified variants, rubric grading, tags, sprint priority, sheets and persisted progress. |
| 6 | test_providers checks four routes, private settings, CLI arguments, working directory permissions and environment filtering. test_http shares one database across clients. |
| 7 | test_http and test_providers check asynchronous cancellation, serial execution, ANSI removal, forced timeout and bridge fallback. |

The doctor detected codex exec with --sandbox, --ephemeral and --skip-git-repo-check. It detected agy with --sandbox, --mode, --disable-slash-commands and --print. Live model accounts were not exercised. Binary parser routing used synthetic inputs and mocks. No claim of universal document fidelity or process-wide OS confinement.

## External compatibility check

A disposable external database processed one preprocessed collection and two course trees in text-only mode. Initial pass after mixed-bank fixes: 1,596 files imported, 18,242 pages, 16,649 numbered above page 1, 2,467 question records, 30 oversize exclusions, 44,774 other blocked entries, 2,989 sparse pages. No natural byte duplicates. An additional import of the last course recognized all three duplicates. A three-character Chinese query returned 20 results in 9.646 ms on a warm index. Counts measure parser output, not manually checked accuracy. The database was removed. No source examples or identifiers are included.

## Acceptance findings

- Fixed table parsing that lost following labeled questions. Normalize annotated choice keys while retaining explanations.
- Added a negative-phrase check for rubric matching and reduced repeated explanations. Text matching remains approximate.
- Included the selected folder name when classifying English question banks. Persisted restricted mode so previews stay text-only.
- Defensive checks cover path containment and link refusal, escaped output, origin checks, study transitions, redacted failures, restricted process working directories and prompt fences. No offensive testing or independent penetration-test certification.
- git grep found zero matches for the configured private path, identity, email, long identifier and key patterns across staged files and prior commits. A pattern scan cannot prove absence of all private content. Only synthetic examples are versioned.
