# NaiWa Coach

[简体中文](README_CN.md) · [使用手册](使用手册.md) · [Agent guide](AGENT_GUIDE.md) · [GitHub](https://github.com/huyimu0201-gif/NaiWa-coach) · [MIT](LICENSE)

**Open your notes, see what to practice next, and check every answer against its source.** NaiWa Coach is a local-first study workspace for exam preparation. It turns your own lecture files and past papers into a daily queue, step-by-step lessons, timed exams and spaced reviews. The core study loop runs on your computer without an account or an API key.

![NaiWa Coach in Alabaster with the 15-minute set, timed reviews and an exam forecast](docs/assets/shot-today-en.webp)

## Try it with a demo

Use Python 3.11 or later in a virtual environment. The package includes the built web app and PDF, DOCX and PPTX support. Installing from GitHub also requires Git.

```sh
python -m pip install "git+https://github.com/huyimu0201-gif/NaiWa-coach.git"
naiwa-coach serve --demo
```

The server opens [the local workspace](http://127.0.0.1:8765). `--demo` adds missing sample courses and preserves existing names. Choose **Orbit**, select **15 min minimum**, then start the first question. To keep the demo separate, append `--data-dir ./demo-library` to the command and use the same flag each time. Keep library directories outside any source or import folder.

- For a normal session use `naiwa-coach serve`. Use `--port 0` to pick a free port or `--no-open` to skip opening a browser.
- From a checkout, install with `python -m pip install .`. Upgrade a Git installation with `python -m pip install --upgrade "git+https://github.com/huyimu0201-gif/NaiWa-coach.git"` after saving a separate copy of the library.
- **`naiwa-coach` is the primary command.** `cram-coach` remains a compatible alias. Both use `cram_coach.cli:main`. Reinstall the package to refresh the launchers. The module entry point remains `python -m cram_coach`.

## A study session

| What you need | Where to start |
| --- | --- |
| Three minutes before class | **Today → 3 min rescue** selects work that fits. A one-step task asks only for the opening move. Expand the deferred list to see what needs more time or a longer interval. |
| A plan for the week | Set an exam date and daily hours. Inspect the calendar and the course breakdown. Priority reflects source importance, frequency, points, recurrence and forgetting risk. Moving an item in the current set keeps related tasks together. |
| Help without the answer | **Tutor** asks for intuition, setup and a solution in sequence. Request a hint for the current step, then test transfer with a variant. Speedrun is available on the local exam day and the day before. |
| Honest feedback | **Practice** records your prediction before grading. Check your answer beside the reference, open the cited page and label the mistake. A guess, an open book or an early reveal counts against independent recall. |
| A realistic rehearsal | **Mock exam** can lock access to study aids during a closed paper. Resume autosaved answers after a refresh, flag items and reopen the graded report. The default submission grades text locally. Photo transcription and model assistance are separate choices. |
| A prerequisite you keep missing | **Knowledge graph** connects weak topics, red cards and FSRS lapses. Follow a path back to the original page. Use the study sheet for a printable index or a targeted review. |

![Obsidian theme showing a three-minute queue and reasons for postponement](docs/assets/shot-obsidian.webp)

**Read the forecast with its coverage.** Current and projected retention cover reviewed cards. The exam forecast assumes no more reviews before the exam. Readiness also includes unseen cards in its denominator. An unavailable estimate is shown as a dash. A positive calibration gap means confidence ran higher than observed accuracy. Local FSRS fitting uses eligible reviews from this course and applies changes only after both training and held-out performance improve.

**Clear a T0 red card** by answering the original question correctly twice in succession, closed-book and without help, with at least four elapsed hours before the retest. Sprint mode preserves the interval. A shuffled choice still maps to its original answer key.

| Guided reasoning in Parchment | Answer comparison in Crystal |
| --- | --- |
| [![Current prompt and a hint from Tutor](docs/assets/shot-tutor.webp)](docs/assets/shot-tutor.webp) | [![A perimeter question with the submitted answer and source key](docs/assets/shot-practice.webp)](docs/assets/shot-practice.webp) |

## Bring in your material

Preview a directory with **Import**, review skipped files, then select the course and source tiers. Use T0 for past papers and required content, T1 for lecture notes and T2 for further reading. A question paper and a separate answer document can be split together. Scanned papers require an explicit recognition choice.

```sh
naiwa-coach ingest_preview ./notes
naiwa-coach ingest ./notes -c Workshop --template stem_formula --mode closed
naiwa-coach issues -c Workshop
naiwa-coach sync -c Workshop
naiwa-coach search "area" -c Workshop
naiwa-coach priority_queue -c Workshop --energy minimum --json
naiwa-coach cheatsheet -c Workshop --mode open --format html > study-sheet.html
```

Use `domain_anchor` for rules and procedures. Import several directories in one call with `ingest lectures exercises -c Workshop`. Sync preserves prior references and deduplicates identical content within the course. `--verify-hash` checks file contents again. By default the importer skips files over 50 MiB and short logs below 300 characters. Review encrypted, damaged, sparse or duplicate files in the import log. Only point it at folders you are authorized to process.

Markdown, TXT, CSV and JSON are read as text. The [Orbit example](cram_coach/demo/Orbit/questions.md) shows page anchors, questions and answers. To make a small source file, save this as `notes.md`.

```md
## Page 8
Anchor: Area = length × width
Q: 3 × 4 = ?
Answer: 12
Analysis: Count three rows of four.
```

Keep originals for page verification. A matching image such as `notes.p8.png` beside the Markdown can supply the page view. A saved question is searchable by its prompt. **Ctrl+V** outside an editor opens a preview for pasted text or a PNG/JPEG. Add a reference answer to create a self-test. Saving a clip uses the local index. Image interpretation is a separate action.

## Pocket practice

<table>
<tr>
<td width="28%"><img src="docs/assets/shot-pocket.webp" width="260" alt="Offline question with an answer waiting to sync"></td>
<td width="28%"><img src="docs/assets/shot-pocket-review.webp" width="260" alt="Revealed answer and thumb-accessible rating controls"></td>
<td valign="top">

1. On trusted Wi-Fi, run `naiwa-coach serve --lan` and open **Pair a phone** on the desktop. Use the displayed address and six-digit PIN.
2. On the phone, choose a course and wait until the day's pack is saved. Write or select an answer, reveal the reference, then tap a rating or swipe left for a miss and right for a pass. Undo is available while the event is still local and unsent.
3. Return to the same server and open Pocket. Verify the pending count clears. Interrupted uploads can be retried by event ID. Unmatched events stay separate for inspection.

</td>
</tr>
</table>

**For a cold start without a network**, use `naiwa-coach serve --lan --cert chain.pem --key key.pem` with a certificate trusted by the phone that matches the address. Keep the scheme, host, port and browser profile stable. Load the app online first and check offline readiness. Plain HTTP on a LAN can keep an already open page working through a dropout. It cannot provide a reliable offline relaunch. Plain HTTP traffic is unencrypted. Use a trusted network and TLS for real study material.

The phone stores the pack and pending progress in IndexedDB. Sync sends the result, confidence, elapsed time and identifiers. Typed answers stay on the phone. Avoid clearing site data, switching browser profiles or restoring the library before syncing. A replacement library can invalidate the old queue. Export any isolated pending records from Pocket before clearing them.

## Data and models

- **Library.** New profiles use `~/.naiwa-coach`. When there is no new `study.sqlite`, an existing `~/.cram-coach` library is used in place. If both exist the new library wins. Use `--data-dir` to select another. SQLite, cached pages, exports, browser data and `config.toml` are private and unencrypted.
- **Recovery.** In **Library**, rename or archive a course, undo a deletion for seven days, or inspect backup health. Time Machine retains today and the preceding six local calendar days. A full restore replaces **all courses**, clears stale browser drafts and returns an undo checkpoint. Verify recovery before resuming work. Keep a separate off-device backup. A same-disk snapshot cannot cover disk loss.
- **Portability.** Export a course bundle, an Anki deck, an Obsidian vault or the full library. Review the scope before importing. Keep model settings, keys and caches outside shared bundles. For a full ZIP replacement sync all phones first.
- **Scoring limits.** Text matching can miss paraphrases, negation and partly correct explanations. Verify subjective grades on the cited page. Generated explanations and variants require review. A recall estimate describes the model’s expectation and cannot predict an exam score.

### Pick a connection

Start with local rules. Review **Settings → Connections** and the task routes before enabling any service. The desktop server listens on loopback by default. Keep it for a single trusted user and avoid exposing it through public proxies.

| Route | What can leave the computer |
| --- | --- |
| Full-text search, local grading, local FSRS fitting | These paths require no external model. |
| Local Ollama | Auto-discovery checks the configured loopback service for installed models. It does not download a model. |
| OpenAI-compatible API | Explicitly configure a compatible endpoint, model ID and, if required, a key bound to that endpoint. Enabled tasks can send prompts, excerpts, answers or selected images. Check overrides for each role. |
| CLI | A local executable can forward prompts to its signed-in service. Choose a trusted executable and review its account and permissions. |
| External embeddings | Configure this independently of chat. In the command palette, consent is scoped to the query, course selection and endpoint. External indexing can include course passages. Choose full-text only to disable embeddings. |

Use `naiwa-coach doctor` to inspect available commands. A connection test can contact its provider. For disconnected use, disable external routes, select local full-text retrieval and keep scan recognition off. Model output and embedding caches can contain sensitive derivatives. Protect the whole profile. New `NAIWA_COACH_*` environment variables take precedence over corresponding `CRAM_COACH_*` values.

## Keyboard and appearance

Use **Ctrl+K** for cross-course search and commands, `> ` for commands alone, **Alt+1–6** for workspaces, **Esc** to close the current layer and **Ctrl+Enter** to submit supported editors. In practice, **Space** advances the current step or flips a card. Use **0–5** after reveal to rate. Choose Alabaster, Obsidian, Crystal or Parchment, comfortable or compact density, sound and motion in Appearance.

## MCP and development

Use `naiwa-coach mcp` as the local stdio server. The [agent guide](AGENT_GUIDE.md) covers planning, gates and side effects. The [companion skill](skills/cram-coach/SKILL.md) retains its existing directory.

```json
{"mcpServers":{"naiwa-coach":{"command":"naiwa-coach","args":["mcp"]}}}
```

From a checkout with Python and Bun, install development dependencies, rebuild the packaged web assets and verify the release.

```sh
python -m pip install -e ".[dev]"
cd web
bun install --frozen-lockfile
bun test
bun run build
cd ..
ruff check .
python -m pytest -q
python tests/audit_release.py
```

For browser checks, use a Python environment with Playwright and Chromium. Pass `--python` to select the server interpreter when needed. Run `python tests/browser_wave2.py` and `python tests/browser_pocket.py`. Regenerate these screenshots with `python tests/capture_readme.py --output ./gallery` in a separate output folder. They use the bundled demo, a temporary library and 2× browser rendering. See the [Wave 1 contracts](docs/WAVE1_HANDOFF.md) and [Wave 2 handoff](docs/WAVE2_HANDOFF.md).

## Credits

[Obsidian Prism](https://github.com/RMvdesi/obsidian-prism), [Codex Prism](https://github.com/XiGuaOhh/codex-prism) and [Transitions.dev](https://transitions.dev/) informed earlier palettes and motion. All workspace styles were implemented independently.

[ZhehanLiu0916](https://github.com/ZhehanLiu0916/final-exam-review-skill) informed self-ratings, six-part teaching, quick checks and time planning. [asukaneko](https://github.com/asukaneko/university-final-review-skill) (MIT) inspired subject-specific explanations, priority estimates and recall. [Fy1ng](https://github.com/Fy1ng/FinalExam-Reviewer-SKILL) informed dependency ordering, completeness checks and confidence states at a conceptual level only. No code, prompts or templates from these repositories were copied. [KaTeX](https://katex.org/) 0.19.1 (MIT) is bundled with its [license](cram_coach/static/vendor/katex/LICENSE).

[ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill) (MIT) inspired the six stages, provenance, material fences and progress line. [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor) (Apache-2.0) informed guided study and provider settings.

Design references over the life of this project include emilkowalski/skills, dip/cmdk, emilkowalski/sonner, barvian/number-flow, Jakubantalik/thinking-orbs, ibelick/prompt-kit and assistant-ui/assistant-ui (MIT), vercel/streamdown (Apache-2.0), siteboon/claudecodeui and midday-ai/midday (AGPL-3.0). See [NOTICE](NOTICE) for attribution. Original code and illustration under [MIT](LICENSE).
