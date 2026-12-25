import { afterEach, expect, it } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { studyApi } from '../api';
import { appendEvent, flushOutbox, listOfflineCourses, pendingEvents, pullSnapshot, readSnapshot, storageStatus } from '../offlinePwa';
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
  const tables = { snapshots: new Map(), outbox: new Map() };
  let sequence = 0;
  const db = {
    close() {},
    transaction(name: keyof typeof tables) {
      const rows = tables[name];
      const tx = {
        objectStore: () => ({
          put: row => rows.set(row.course, row),
          add: row => rows.set(++sequence, { ...row, sequence }),
          get: key => ({ result: rows.get(key) }),
          delete: key => rows.delete(key),
          count: () => ({ result: rows.size }),
          getAll: (_, limit) => ({ result: Array.from(rows.values()).slice(0, limit) }),
          getAllKeys: () => ({ result: Array.from(rows.keys()) }),
        }),
        oncomplete: () => {},
      };
      queueMicrotask(() => tx.oncomplete());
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

it('keeps the shell offline and replays only cached snapshots on network failure', async () => {
  const origin = 'https://localhost';
  const listeners = new Map();
  const cache = new Map();
  const key = request => typeof request === 'string' ? request : request.url;
  let status = 200;
  let reads = 0;
  const worker = await Bun.file(new URL('../../../public/sw.js', import.meta.url)).text();
  runInNewContext(worker, {
    URL,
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
  await dispatch(path);
  status = 0;
  expect(await (await dispatch(path)).json()).toEqual({ course: 'Atlas' });
  status = 423;
  expect((await dispatch(path)).status).toBe(423);
  status = 0;
  await expect(dispatch(path)).rejects.toThrow('offline');
});

it('falls back only on network failure and removes locked snapshots', async () => {
  memoryDB();
  globalThis.fetch = async url => {
    expect(url).toBe('/api/mobile/snapshot/Atlas');
    return Response.json({ course: 'Atlas', nodes: [] });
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
  const a = await appendEvent({ kind: 'review', course: 'Atlas', card_id: 7, mastery_level: 3 });
  const b = await appendEvent({ kind: 't0_attempt', course: 'Sentinel', qid: 2, correct: false });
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
