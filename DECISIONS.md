# Architecture
Python 3.11+, offline standard library, SQLite WAL per-request connections. FTS5 trigram is required. Pages carry provenance and questions link to pages. Per-course current step and attempts persist across clients. Import and search live separately from teaching, providers, HTTP and static UI. Only explicit user actions may send a task to a configured model. Raw local paths and study data stay outside version control.
Flat YAML scalars cover the sampled format. Configurable regexes and mappings are trusted local configuration. Source collections are separate from the writable data directory. No built-in OCR, embeddings, cloud sync or frontend build.
## v1.0 choices

- Persist the current step in the course row. SQLite serializes lesson writes. Unlocking a lesson is independent of access to source notes and printable sheets. These are self-study controls, not proctoring.
- Keep Web model replies advisory. Only an explicit learner action records a grade or changes a step. Route simple diagnosis and rubric suggestions separately from core requests. CLI defaults use stdin. Argument mode is opt-in for compatibility.
- Static assets are original. The command dialog, quiet toast, number easing, activity indicator, code blocks and two-panel layout use native elements and CSS. Respect reduced motion.
- Snapshot imports keep the original citation and page. Restricted imports also disable binary previews. The optional PDF renderer and office adapters are separate from the zero-dependency path.
- Verification uses synthetic fixture assertions, local browser navigation, a disposable external corpus database, and a tracked-file privacy scan. Never include a corpus, original task brief, database or credentials in published artifacts.
