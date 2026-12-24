# Architecture
Python 3.11+, offline standard library, SQLite WAL per-request connections. FTS5 trigram is required. Pages carry provenance and questions link to pages. Per-course current step and attempts persist across clients. Import and search live separately from teaching, providers, HTTP and static UI. Only explicit user actions may send a task to a configured model. Raw local paths and study data stay outside version control.
Flat YAML scalars cover the sampled format. Configurable regexes and mappings are trusted local configuration. Source collections are separate from the writable data directory. No built-in OCR, embeddings, cloud sync or frontend build.
## v1.0 choices

- Persist the current step in the course row. SQLite serializes lesson writes. Unlocking a lesson is independent of access to source notes and printable sheets. These are self-study controls, not proctoring.
- Keep Web model replies advisory. Only an explicit learner action records a grade or changes a step. Route simple diagnosis and rubric suggestions separately from core requests. CLI defaults use stdin. Argument mode is opt-in for compatibility.
- Static assets are original. The command dialog, quiet toast, number easing, activity indicator, code blocks and two-panel layout use native elements and CSS. Respect reduced motion.
- Snapshot imports keep the original citation and page. Restricted imports also disable binary previews. The optional PDF renderer and office adapters are separate from the zero-dependency path.
- Verification uses synthetic fixture assertions, local browser navigation, a disposable external corpus database, and a tracked-file privacy scan. Never include a corpus, original task brief, database or credentials in published artifacts.

## v2.0 / M1

- Read upstream snapshots ZhehanLiu0916 09fb97b, asukaneko c25d97f and Fy1ng 43dbd4a outside the source tree. Use independently written mechanisms only. See DESIGN.md for the contract.
- Audited both Prism descriptions and the nine requested interaction references. Use CSS layers and native controls, with no theme source or UI library bundled.
- All four commands expose noninteractive modes. Support npm JS, CJS and Claude's native executable target without a shell. Doubao has no verified tool-off switch. Report isolation separately from account availability.
- Baseline on Windows, 40 passed in 12.83s. Keep the practice state machine intact, including its original one-day sprint. Learn uses a separate three-day threshold.

## M2 and M3

- Preserve snapshots. Archive superseded topics with notes and messages, reuse a topic only when its chapter, title and source ids match. Validate the entire graph inside one transaction. Fall back to source topics for omitted pages.
- Prefer a fresh real question, then missed and least recently seen items. Store the queue in the course to resume between clients. Confidence changes review priority without reducing the recorded score.
- Use integer-minute boundaries for the 50/30/20 split. Page long calendars in groups of 366 days. Keep review days separate from exam day except for same-day study.
- Default to 180 seconds. Bind each saved API key to the configured endpoint. Redact reflected keys across stream boundaries. Keep the v1 poll route and stream from the same bounded job table. On Windows a pending HTTP read needs the underlying socket closed even if a response file still holds a reference.
- Doubao supports prompt input on stdin and requests permission. Claude's npm launcher resolves directly to a native binary. Preset badges describe CLI flags, not system-level guarantees. No paid model request was used for acceptance.

## M4 and M5

- Use the local KaTeX 0.19.1 browser distribution with WOFF2 only. Keep a strict asset allowlist and native DOM rendering. No third-party theme code is distributed. The two original SVG illustrations for the welcome view are self-hosted.
- Seed a hand-written perimeter lesson only on the first creation of Orbit. Preserve existing courses, including their notes. The recall check compares normalized wording and offers a hint for a different answer. It does not try to grade free-form meaning.
- Keep the latest 12 messages within 6,000 characters and the previous card within another 6,000 characters, separate from the configurable page-body budget. Switching the source limit refreshes the selected section. When more than one original shares a filename and page number, show a source picker.
- On an unambiguous same-page rename, carry over mastery, self-assessment, the current batch and generated questions. Archive superseded cards rather than applying them to a new title. Avoid guessing between overlapping topics. With no three-star topics, prioritize the highest available star level and its prerequisite chain.
