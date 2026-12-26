import { afterEach, expect, it } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { studyApi } from '../api';
import { buildDeck, displayedResponse, rememberResponse, singleChoices, swipeRating } from '../../components/PocketCards';
import { pocketEvidence } from '../recallAnswer';
import {
  appendEvent, clearOfflineLibrary, flushOutbox, heldEvents, listOfflineCourses, pendingEvents,
  pocketCourses, pocketQueueInfo, pullSnapshot, readPocketProgress, readSnapshot, recordPocketRating, removeOfflineCourse,
  renameOfflineCourse, savePocketDraft, saveSnapshot, storageStatus, undoPocketRating,
} from '../offlinePwa';
import { createStudyStore } from '../workspaceStore';

const original = globalThis.fetch;
const originalDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
afterEach(() => {
  globalThis.fetch = original;
  if (originalDB) Object.defineProperty(globalThis, 'indexedDB', originalDB);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
});

// Bun has no IndexedDB. Model the request/commit boundary used by the adapter.
function memoryDB() {
  const tables = { snapshots: new Map(), outbox: new Map(), progress: new Map(), meta: new Map() };
  function read(value) {
    const request = { result: structuredClone(value), onsuccess: () => {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  }
  let sequence = 0;
  const db = {
    close() {},
    transaction() {
      const next = structuredClone(tables);
      const tx = {
        objectStore(name: keyof typeof next) {
          const rows = next[name];
          return {
            put: (row, key) => rows.set(key ?? row.sequence ?? row.course, structuredClone(row)),
            add: row => rows.set(++sequence, { ...structuredClone(row), sequence }),
            get: key => read(rows.get(key)),
            delete: key => rows.delete(key),
            clear: () => rows.clear(),
            index: field => ({ get: key => read(Array.from(rows.values()).find(row => row[field] === key)) }),
            getAll: (_, limit) => read(Array.from(rows.values()).slice(0, limit)),
            getAllKeys: () => read(Array.from(rows.keys())),
          };
        },
        oncomplete: () => {},
        onabort: () => {},
        abort() { clearTimeout(timer); tx.onabort(); },
      };
      const timer = setTimeout(() => { Object.assign(tables, next); tx.oncomplete(); }, 0);
      return tx;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true, value: { open() {
      const request = { result: db, onsuccess: () => {} };
      queueMicrotask(() => request.onsuccess());
      return request;
    } },
  });
}

it('warns on iOS browser storage including iPad desktop mode', () => {
  const ipad = { platform: 'MacIntel', maxTouchPoints: 5 } as Navigator;
  expect(storageStatus(ipad, false).sevenDayRisk).toBe(true);
  expect(storageStatus(ipad, true).sevenDayRisk).toBe(false);
  expect(storageStatus({ userAgent: 'Android' } as Navigator, false).sevenDayRisk).toBe(false);
});

it('keeps the shell offline with no second stale copy of private data in the worker', async () => {
  const origin = 'https://localhost';
  const listeners = new Map();
  const cache = new Map();
  const key = request => typeof request === 'string' ? request : request.url;
  let status = 200;
  let reads = 0;
  const worker = await Bun.file(new URL('../../../public/sw.js', import.meta.url)).text();
  runInNewContext(worker, {
    URL, Response,
    self: { location: { origin }, addEventListener: (name, cb) => listeners.set(name, cb) },
    caches: { open: async () => ({
      put: async (request, response) => cache.set(key(request), response),
      match: async request => cache.get(key(request))?.clone(),
      delete: async request => cache.delete(key(request)),
    }) },
    fetch: async () => {
      reads++;
      if (!status) throw new TypeError('offline');
      return Response.json({ course: 'Atlas' }, { status });
    },
  });
  const dispatch = (path, method = 'GET') => {
    let result;
    listeners.get('fetch')({ request: new Request(origin + path, { method }), respondWith: p => { result = p; } });
    return result;
  };
  expect(dispatch('/api/lan/info')).toBeUndefined();
  expect(dispatch('/api/mobile/sync-events', 'POST')).toBeUndefined();
  await dispatch('/');
  await dispatch('/');
  expect(reads).toBe(1);
  const path = '/api/mobile/snapshot/Atlas';
  expect((await dispatch('/api/mobile/courses')).status).toBe(200);
  status = 403;
  expect((await dispatch('/api/mobile/courses')).status).toBe(403);
  expect(dispatch(path)).toBeUndefined();
  expect(dispatch(path + '?timezone=UTC')).toBeUndefined();
  expect(dispatch('/media/Atlas/1')).toBeUndefined();
  expect(dispatch('/assets/unknown.html')).toBeUndefined();
  status = 0;
  const offline = await dispatch('/api/mobile/courses');
  expect(offline.status).toBe(204);
  expect(offline.headers.get('X-NaiWa-Offline')).toBe('1');
  expect([...cache.keys()]).toEqual(['/']);
  expect((await dispatch('/index.html?pocket=1')).ok).toBe(true);
  expect(dispatch(path)).toBeUndefined();
  expect(reads).toBe(4);
});

it('falls back only on network failure and removes locked snapshots', async () => {
  memoryDB();
  globalThis.fetch = async url => {
    expect(url).toBe('/api/mobile/snapshot/Atlas');
    return Response.json({ course: 'Atlas', generated_at: '2026-12-26T09:00:00Z', nodes: [] });
  };
  const snapshot = await pullSnapshot('Atlas');
  expect(await listOfflineCourses()).toEqual(['Atlas']);
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  expect(await pullSnapshot('Atlas')).toEqual(snapshot);
  globalThis.fetch = async () => Response.json({ error: 'exam_locked' }, { status: 423 });
  await expect(pullSnapshot('Atlas')).rejects.toThrow('exam_locked');
  expect(await readSnapshot('Atlas')).toBeUndefined();
});

it('retries the original event IDs in order, pruning only explicit acknowledgements', async () => {
  memoryDB();
  const a = await appendEvent({ kind: 'review', course: 'Atlas', scope_id: scopeA, card_id: 7, mastery_level: 3 });
  const b = await appendEvent({ kind: 't0_attempt', course: 'Sentinel', scope_id: scopeB, qid: 2, correct: false });
  expect(a.event_id).not.toBe(b.event_id);
  expect(Date.parse(a.occurred_at!)).toBeFinite();
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  await expect(flushOutbox()).rejects.toThrow('offline');
  expect(await pendingEvents()).toEqual([a, b]);
  globalThis.fetch = async (url, init) => {
    expect(url).toBe('/api/mobile/sync-events');
    expect(JSON.parse(init.body)).toEqual({ events: [a, b] });
    return Response.json({ accepted: [], duplicates: [a.event_id] });
  };
  await flushOutbox();
  expect(await pendingEvents()).toEqual([b]);
  globalThis.fetch = async () => Response.json({ accepted: [b.event_id], duplicates: [] });
  await flushOutbox();
  expect(await pendingEvents()).toEqual([]);
});

const date = '2026-12-26';
const course = 'Orbit';
const key = 'q:1';
const snapshot = {
  course, generated_at: date + 'T08:00:00Z', nodes: [{ course, title: 'Note' }],
  daily: { date, items: [], timezone: 'UTC', postponed_count: 0 },
};
const draft = {
  response: 'private attempt', confidence: 0.75,
  evidence: { occurred_at: date + 'T08:00:01Z', timezone: 'UTC', duration_ms: 900, peeked: false, score: 1 },
};
const rating = {
  kind: 'daily_review' as const, qid: 1, course, mastery_level: 4 as const,
  occurred_at: draft.evidence.occurred_at, confidence: 0.75, duration_ms: 900, recall_score: 1,
};

it('commits rating and progress together, then restores only locked evidence on undo', async () => {
  memoryDB();
  await saveSnapshot({ ...snapshot, scope_id: scopeA });
  await savePocketDraft(course, date, key, draft, scopeA);
  const first = await recordPocketRating(postA, key, date);
  expect((await readPocketProgress(course, date)).completed[key]).toBe(first.event_id);
  await expect(recordPocketRating(postA, key, date)).rejects.toThrow('Answer changed');
  expect((await pocketQueueInfo(course, date)).undo).toEqual({ id: first.event_id, key });
  expect(await undoPocketRating(first.event_id)).toBe(true);
  expect(await undoPocketRating(first.event_id)).toBe(false);
  expect((await readPocketProgress(course, date)).drafts[key]).toEqual(draft);
  await expect(savePocketDraft(course, date, key, draft, scopeA)).rejects.toThrow('locked');
  const second = await recordPocketRating(postA, key, date);
  expect(first.event_id).not.toBe(second.event_id);
  let calls = 0;
  globalThis.fetch = async (_, init) => {
    calls++;
    const body = JSON.parse(init.body);
    expect(body).toEqual({ events: [second] });
    expect(init.body).not.toContain('private attempt');
    expect(await undoPocketRating(second.event_id)).toBe(false);
    return Response.json({ accepted: [second.event_id], duplicates: [] });
  };
  await flushOutbox({ automatic: true });
  expect(calls).toBe(0);
  await flushOutbox();
  expect(calls).toBe(1);
  expect((await readPocketProgress(course, date)).completed[key]).toBe(second.event_id);
  expect((await pocketQueueInfo(course, date)).undo).toBeNull();
});

it('moves exact name, nested digest, drafts and pending scores, then quarantines on library restore', async () => {
  memoryDB();
  await saveSnapshot(snapshot);
  await saveSnapshot({ ...snapshot, course: 'Orbit_2' });
  await savePocketDraft(course, date, key, draft);
  const event = await recordPocketRating(rating, key, date);
  await savePocketDraft(course, date, 'q:2', { response: 'other', confidence: null });
  const next = '矩形 01';
  await renameOfflineCourse(course, next);
  expect(await readSnapshot(course)).toBeUndefined();
  expect((await readSnapshot(next)).nodes[0].course).toBe(next);
  expect((await readPocketProgress(next, date)).drafts['q:2'].response).toBe('other');
  expect(await pendingEvents()).toEqual([{ ...event, course: next }]);
  await removeOfflineCourse('Orbit_2');
  expect(await listOfflineCourses()).toEqual([next]);
  await clearOfflineLibrary();
  expect(await listOfflineCourses()).toEqual([]);
  expect(await pendingEvents()).toEqual([]);
  expect(await heldEvents()).toEqual([{ ...event, course: next }]);
  expect((await readPocketProgress(next, date)).drafts).toEqual({});
  expect(await undoPocketRating(event.event_id)).toBe(false);
  globalThis.fetch = async () => { throw new Error('A held event must never be sent'); };
  expect(await flushOutbox()).toEqual({ accepted: [], duplicates: [] });
});

it('rejects a network snapshot started before a restore, even with the same course name', async () => {
  memoryDB();
  globalThis.fetch = async () => {
    await clearOfflineLibrary();
    return Response.json(snapshot);
  };
  await expect(pullSnapshot(course)).rejects.toThrow('Library changed');
  expect(await listOfflineCourses()).toEqual([]);
});

it('saves an immediate miss atomically and never gives an undo a fresh answer', async () => {
  memoryDB();
  await saveSnapshot(snapshot);
  const peeked = {
    response: '', confidence: null,
    evidence: { ...draft.evidence, score: 0, peeked: true },
  };
  const miss = { ...rating, mastery_level: 1, peeked_answer: true, recall_score: 0 };
  const event = await recordPocketRating(miss, key, date, peeked);
  expect(await pendingEvents()).toEqual([event]);
  expect(await undoPocketRating(event.event_id)).toBe(true);
  expect((await readPocketProgress(course, date)).drafts[key]).toEqual(peeked);
  await expect(savePocketDraft(course, date, key, draft)).rejects.toThrow('locked');
});

it('reconciles a remote rename, rejects stale scope writes and isolates replaced scores', async () => {
  memoryDB();
  const scope_id = 'a'.repeat(32);
  await saveSnapshot({ ...snapshot, scope_id });
  await savePocketDraft(course, date, key, draft, scope_id);
  const event = await recordPocketRating({ ...rating, scope_id }, key, date);
  await savePocketDraft(course, date, 'q:2', { response: 'draft', confidence: null }, scope_id);
  const next = 'New name';
  globalThis.fetch = async () => Response.json({ courses: [{ name: next, locked: false, scope_id }] });
  expect((await pocketCourses())[0].previousName).toBe(course);
  expect(await listOfflineCourses()).toEqual([next]);
  expect((await readPocketProgress(next, date)).drafts['q:2'].response).toBe('draft');
  expect(await pendingEvents()).toEqual([{ ...event, course: next }]);
  await expect(savePocketDraft(next, date, key, draft, 'b'.repeat(32))).rejects.toThrow('pack changed');
  await removeOfflineCourse('');
  expect(await listOfflineCourses()).toEqual([next]);
  globalThis.fetch = async () => Response.json({ courses: [{ name: next, locked: false, scope_id: 'b'.repeat(32) }] });
  await pocketCourses();
  expect(await listOfflineCourses()).toEqual([]);
  expect(await pendingEvents()).toEqual([]);
  expect(await heldEvents()).toEqual([{ ...event, course: next }]);
});

it('retries an unconfirmed sent event byte for byte after renaming', async () => {
  memoryDB();
  const event = await appendEvent({ ...rating, scope_id: 'a'.repeat(32) });
  globalThis.fetch = async () => { throw new TypeError('lost response'); };
  await expect(flushOutbox()).rejects.toThrow('lost response');
  await renameOfflineCourse(course, 'New name');
  globalThis.fetch = async (_, init) => {
    expect(JSON.parse(init.body)).toEqual({ events: [event] });
    return Response.json({ accepted: [], duplicates: [event.event_id] });
  };
  await flushOutbox({ courses: new Set(['New name']) });
  expect(await pendingEvents()).toEqual([]);
});

const scopeA = 'a'.repeat(32);
const scopeB = 'b'.repeat(32);
const scopedA = { name: course, locked: false, scope_id: scopeA };
const scopedB = { name: 'Atlas', locked: false, scope_id: scopeB };
const postA = { ...rating, scope_id: scopeA };
const postB = { ...rating, course: 'Atlas', scope_id: scopeB };
const rollback = (status: number) => Response.json({
  error: status === 404 ? '未覆盖 / No coverage' : '请检查输入和学习步骤 / Check input and study step',
}, { status });

it('bisects definite rollbacks in order, isolating only invalid ratings without sending drafts', async () => {
  memoryDB();
  const stale = await appendEvent({
    course, kind: 't0_attempt', scope_id: scopeA, qid: 71, correct: false,
  });
  const valid = await appendEvent(postB);
  await saveSnapshot({ ...snapshot, scope_id: scopeA });
  await savePocketDraft(course, date, key, draft, scopeA);
  const invalid = await recordPocketRating(postA, key, date);
  const duplicate = await appendEvent({ ...postB, qid: 9 });
  const attempts: string[][] = [];
  globalThis.fetch = async (url, init) => {
    expect(url).toBe('/api/mobile/sync-events');
    expect(init.body).not.toContain('private attempt');
    const ids = JSON.parse(init.body).events.map(event => event.event_id);
    if (ids.length) attempts.push(ids);
    if (ids.includes(stale.event_id)) return rollback(404);
    if (ids.includes(invalid.event_id)) return rollback(400);
    return Response.json({
      accepted: ids.filter(id => id === valid.event_id),
      duplicates: ids.filter(id => id === duplicate.event_id),
    });
  };
  expect(await flushOutbox()).toEqual({ accepted: [valid.event_id], duplicates: [duplicate.event_id] });
  expect(attempts[0]).toEqual([stale, valid, invalid, duplicate].map(event => event.event_id));
  expect(attempts.filter(ids => ids.length === 1).flat()).toEqual(attempts[0]);
  expect(await pendingEvents()).toEqual([]);
  expect(await heldEvents()).toEqual([stale, invalid]);
  expect(JSON.stringify(await heldEvents())).not.toContain('private attempt');
  globalThis.fetch = async () => Response.json({ courses: [scopedA, scopedB] });
  await pocketCourses();
  expect(await heldEvents()).toEqual([stale, invalid]);
});

it('does not quarantine on a missing route, authorization, lock, server or network failure', async () => {
  for (const status of [400, 401, 403, 404, 423, 500, 503, 0]) {
    memoryDB();
    const rows = [await appendEvent(postA), await appendEvent(postB)];
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (!status) throw new TypeError('offline');
      if (status === 404) return rollback(status); // even an empty batch fails
      return Response.json({ error: 'route unavailable' }, { status });
    };
    await expect(flushOutbox()).rejects.toThrow();
    expect(await pendingEvents()).toEqual(rows);
    expect(await heldEvents()).toEqual([]);
    if (status !== 404) expect(calls).toBe(1);
  }
});

it('keeps unconfirmed halves when transport fails during isolation', async () => {
  memoryDB();
  const rows = [await appendEvent(postA), await appendEvent(postB)];
  globalThis.fetch = async (_, init) => {
    const { events } = JSON.parse(init.body);
    if (events.length > 1) return rollback(400);
    if (!events.length) return Response.json({ accepted: [], duplicates: [] });
    throw new TypeError('ACK lost');
  };
  await expect(flushOutbox()).rejects.toThrow('ACK lost');
  expect(await pendingEvents()).toEqual(rows);
  expect(await heldEvents()).toEqual([]);
});

it('does not attach an unscoped v1 snapshot, draft or pending event to a reused name', async () => {
  memoryDB();
  await saveSnapshot(snapshot);
  await savePocketDraft(course, date, key, draft);
  const event = await recordPocketRating(rating, key, date);
  await savePocketDraft(course, date, 'q:2', { response: 'legacy draft', confidence: null });
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push(url);
    if (url === '/api/mobile/courses') return Response.json({ courses: [scopedA] });
    if (url.includes('/snapshot/')) return Response.json({ ...snapshot, scope_id: scopeA });
    throw new Error('An unbound event cannot be sent: ' + init.method);
  };
  // This is the store-level sync entry point, before the shell has mounted.
  await flushOutbox();
  expect(requests).toEqual(['/api/mobile/courses']);
  expect(await readSnapshot(course)).toBeUndefined();
  expect(await heldEvents()).toEqual([event]);
  expect(await pendingEvents()).toEqual([]);
  await pullSnapshot(course);
  const fresh = await readPocketProgress(course, date);
  expect(fresh.scope_id).toBe(scopeA);
  expect(fresh.drafts).toEqual({});
  expect(fresh.completed).toEqual({});
  // An old tab adding a v1 row after the directory was checked cannot bypass the claim guard.
  const late = await appendEvent(rating);
  await flushOutbox({ courses: new Set([course]) });
  expect(await heldEvents()).toEqual([event, late]);
  await expect(savePocketDraft(course, date, key, draft)).rejects.toThrow('pack changed');
});

it('never promotes a same-day v1 draft on a direct scoped fetch', async () => {
  memoryDB();
  await saveSnapshot(snapshot);
  await savePocketDraft(course, date, key, draft);
  await saveSnapshot({ ...snapshot, scope_id: scopeA });
  expect((await readPocketProgress(course, date)).drafts).toEqual({});
});

it('retains a v1 outbox until the authenticated directory is available', async () => {
  memoryDB();
  const event = await appendEvent(rating);
  globalThis.fetch = async url => {
    expect(url).toBe('/api/mobile/courses');
    return Response.json({}, { status: 403 });
  };
  await expect(flushOutbox()).rejects.toThrow('Course list unavailable');
  expect(await pendingEvents()).toEqual([event]);
  expect(await heldEvents()).toEqual([]);
});

it('does not reissue a bisected request after a concurrent library restore', async () => {
  memoryDB();
  const rows = [await appendEvent(postA), await appendEvent(postB)];
  let posts = 0;
  globalThis.fetch = async (_, init) => {
    const { events } = JSON.parse(init.body);
    if (!events.length) return Response.json({ accepted: [], duplicates: [] });
    posts++;
    await clearOfflineLibrary();
    return rollback(404);
  };
  expect(await flushOutbox()).toEqual({ accepted: [], duplicates: [] });
  expect(posts).toBe(1);
  expect(await heldEvents()).toEqual(rows);
});

it('never sends extra text fields from older clients, even on an isolated export', async () => {
  memoryDB();
  await appendEvent({ ...postA, response: 'secret', answer: 'secret', draft: 'secret' });
  globalThis.fetch = async (_, init) => {
    expect(init.body).not.toContain('secret');
    return JSON.parse(init.body).events.length ? rollback(400) : Response.json({ accepted: [], duplicates: [] });
  };
  await flushOutbox();
  expect(JSON.stringify(await heldEvents())).not.toContain('secret');
});

it('only a matching scope can resume temporarily absent courses, never a rejected or restored rating', async () => {
  memoryDB();
  const waiting = await appendEvent(postA);
  let courses = [scopedB];
  globalThis.fetch = async () => Response.json({ courses });
  await pocketCourses();
  expect(await heldEvents()).toEqual([waiting]);
  courses = [{ ...scopedA, scope_id: 'c'.repeat(32) }, scopedB];
  await pocketCourses();
  expect(await pendingEvents()).toEqual([]);
  courses = [{ ...scopedA, name: 'Orbit 2' }, scopedB];
  await pocketCourses();
  expect(await pendingEvents()).toEqual([{ ...waiting, course: 'Orbit 2' }]);
  await removeOfflineCourse('Orbit 2', true);
  expect(await pendingEvents()).toEqual([]);
  await pocketCourses();
  expect(await pendingEvents()).toEqual([{ ...waiting, course: 'Orbit 2' }]);
  await removeOfflineCourse('Orbit 2', true);
  await clearOfflineLibrary();
  await pocketCourses();
  expect(await pendingEvents()).toEqual([]);
  expect(await heldEvents()).toEqual([{ ...waiting, course: 'Orbit 2' }]);
});

it('uses unambiguous choices, deliberate horizontal swipes and metadata-only targets', () => {
  expect(singleChoices('A. 12\nB. 15 C. 16')).toEqual([
    { label: 'A', value: '12' }, { label: 'B', value: '15' }, { label: 'C', value: '16' },
  ]);
  expect(singleChoices('A. 12 C. 16')).toEqual([]);
  expect(swipeRating(90, 18, 650)).toBe(4);
  expect(swipeRating(-40, 10, 65)).toBe(1);
  expect(swipeRating(-40, 75, 40)).toBeUndefined();
  expect(swipeRating(-23, 0, 20)).toBeUndefined();
  const question = { qid: 1, stem: 'private', answer: '12', label: '自测', options: '', analysis: '' };
  const pack = { ...snapshot, t0_questions: [], clozes: [], nodes: [],
    daily: { ...snapshot.daily, items: [{ kind: 'daily_review', qid: 1, question }] } };
  const [card] = buildDeck(pack, 'today', 'zh');
  expect(card.sourceLabel).toBe('自测');
  expect(card.target).toEqual({ kind: 'daily_review', qid: 1 });
  const [after] = buildDeck({ ...pack, daily: { items: [{ kind: 'review', card_id: 42, question }] } }, 'today', 'zh');
  expect(after.key).toBe(card.key);
  expect(after.target).toEqual({ kind: 'review', card_id: 42 });
});

it('uses the same T0 retest order in cloze and review and preserves choice identity across the deadline', () => {
  const q = {
    qid: 9, stem: 'private original stem', options: 'A. 12\nB. 15\nC. 16\nD. 18', answer: 'C',
    analysis: 'reason', closed_book_passes: 1, retest_at: date + 'T08:00:00Z',
  };
  const entry = {
    qid: q.qid, front: 'masked\n' + q.options + '\n____', masked_stem: 'masked', back: 'C', target: 'C',
  };
  const pack = { ...snapshot, t0_questions: [q], clozes: [entry] };
  const due = Date.parse(q.retest_at);
  const [before] = buildDeck(pack, 'cloze', 'zh', due - 1);
  const [after] = buildDeck(pack, 'cloze', 'zh', due);
  const [review] = buildDeck(pack, 't0', 'zh', due);
  expect(before.answer).toBe('C');
  expect(after.answer).not.toBe('C');
  expect(after.options).toBe(review.options);
  expect(after.check).toBe(review.check);
  expect(after.stem).toContain('masked');
  expect(after.stem).not.toContain(q.stem);
  expect(after.stem).not.toContain(q.options);
  const choice = singleChoices(after.options).find(option => option.value === '16')!.label;
  const saved = { ...rememberResponse(before, 'C'), confidence: null };
  expect(displayedResponse(after, saved)).toBe(choice);
  expect(pocketEvidence(after.check, displayedResponse(after, saved)).score).toBe(1);
  expect(pocketEvidence(after.check, 'C').score).toBe(0);
  expect(displayedResponse(before, { ...rememberResponse(after, choice), confidence: null })).toBe('C');
  expect(displayedResponse(after, { response: 'C', confidence: null })).toBe('');
  const [old] = buildDeck({ ...pack, clozes: [{ ...entry, masked_stem: undefined }] }, 'cloze', 'zh', due);
  expect(old.options).toBe(after.options);
  expect(old.stem).toBe(after.stem);
});

it('keeps digest reads separate from explicit summarization and clears on course switch', async () => {
  const study = createStudyStore();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([url, init.method ?? 'GET', init.body && JSON.parse(init.body)]);
    return Response.json({ course: 'Atlas', concept_id: 3, summary: [] });
  };
  await study.refreshNodeDigest('Atlas', 3);
  expect(study.nodeDigest.get()?.concept_id).toBe(3);
  expect(calls).toEqual([['/api/course/node-digest?course=Atlas&concept_id=3', 'GET', undefined]]);
  await study.summarizeNodeDigest('Atlas', 3);
  await study.setCourseStatus('Atlas', 'archived', '2026-Fall');
  await study.setEvergreen('Atlas', { card_id: 7 }, true);
  await studyApi.pairLan('012345');
  expect(calls.slice(1)).toEqual([
    ['/api/course/node-digest/summarize', 'POST', { course: 'Atlas', concept_id: 3 }],
    ['/api/course/status', 'POST', { course: 'Atlas', status: 'archived', term: '2026-Fall' }],
    ['/api/course/evergreen', 'POST', { course: 'Atlas', card_id: 7, evergreen: true }],
    ['/api/lan/pair', 'POST', { pin: '012345' }],
  ]);
  study.clearCourse();
  expect(study.nodeDigest.get()).toBeNull();
});
