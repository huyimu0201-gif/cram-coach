# v1.0 local verification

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