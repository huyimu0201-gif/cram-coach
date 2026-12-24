# Cram Coach 2.0

## Storage and ownership

Existing data stays in place. A versioned SQLite migration adds courses.daily_hours, courses.practice_concept, courses.practice_queue (JSON), attempts.uncertain, questions.concept_id. The new tables are concepts(id, course, chapter, title, stars, prereqs JSON, assessment, mastery, active, origin), concept_pages(concept_id, page_id, position), concept_notes(concept_id, card JSON, note), concept_messages(id, concept_id, role, content). All public reads and writes check course ownership. Concepts replaced by a merge are archived, with notes and chat retained. Original pages remain immutable. Model calls run outside write transactions. Apply valid complete responses atomically and reject stale targets.

## Application contract

POST /api accepts an action and course. Keep all practice operations. Add setup(daily_hours), outline and panorama returning {concepts, days, emergency, daily_hours, plan}, with chapter, title, id, stars, mastery 0–3, assessment 0–2, prereqs (ids), core and question_count. Plan items have date, learn, reinforce and sprint in minutes. concept(id, pages?) returns {concept, pages, truncated, card, note, messages, questions}. Pages are ordered with selected page ids first. assess(id, assessment), mastery(id, mastery), note(id, note?, card?), practice(id), confidence(uncertain). practice starts a scoped batch and returns the v1 study state. Selecting a mode alone never advances practice.

Model tasks use start(task, course, id?, pages?, message?, offline?) then GET /events/<job> for JSON data events {delta} and terminal {state,result}. poll and cancel remain available. Tasks merge, teach, rethink, followup, generate use core. Diagnostic calls use test or test_light. Offline returns a fenced prompt without changing state. Settings save accepts values and a separate write-only api_key. CLI commands share service contracts.

## Presentation

The welcome page offers demo and import only. A floating course and mode bar persists through both workspaces. The learning view pairs an outline with a single reading column. Use the four palette pairs in the brief, quiet tinted surfaces, translucent overlays, semantic edge accents and reduced motion. Keep sources, settings and infrequent actions in native dialogs. Render text using DOM nodes. Load KaTeX, fonts, scripts and styles from the same origin. No frontend build or runtime network assets.
