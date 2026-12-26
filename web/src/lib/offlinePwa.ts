import { ApiError, studyApi } from './api';
import type { MobileEvent, MobileEventInput, MobileSnapshot, SyncEventsResult } from './types';

export function storageStatus(nav = navigator, standalone = globalThis.matchMedia?.('(display-mode: standalone)').matches ?? false) {
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  standalone ||= (nav as Navigator & { standalone?: boolean }).standalone === true;
  // Browser eviction is possible, not a predictable seven-day expiry.
  return { ios, standalone, sevenDayRisk: ios && !standalone, secure: globalThis.isSecureContext === true };
}

export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persisted?.()) || (await navigator.storage?.persist?.()) || false;
  } catch {
    return false;
  }
}

export type PocketCourse = { name: string; locked: boolean; scope_id?: string; previousName?: string };
export type PocketDraft = {
  response: string;
  originalOrder?: boolean;
  confidence: number | null;
  evidence?: {
    occurred_at: string;
    timezone: string;
    duration_ms: number;
    peeked: boolean;
    score?: number;
  };
};

export type PocketProgress = {
  course: string;
  scope_id?: string;
  date: string;
  completed: Record<string, string>;
  drafts: Record<string, PocketDraft>;
};
type Undo = { key: string; date: string; draft: PocketDraft };
type Local = {
  undo?: Undo;
  readyAt?: number;
  sent?: boolean;
  sentCourse?: string;
  held?: 'restore' | 'removed' | 'absent' | 'rejected' | 'legacy';
};
type Queued = MobileEvent & { sequence: number; local?: Local };
type StoreName = 'snapshots' | 'outbox' | 'progress' | 'meta';
type Change = 'progress' | 'sync' | 'unreachable' | 'permission' | 'library';
const undoGrace = 10_000;
const signals = new Set<(event: Change) => void>();
let channel: BroadcastChannel | undefined;

function emit(event: Change, broadcast = true) {
  for (const listener of signals) listener(event);
  if (broadcast) channel?.postMessage(event);
}

function connectChannel() {
  if (!channel && typeof BroadcastChannel !== 'undefined' && typeof window !== 'undefined') {
    channel = new BroadcastChannel('naiwa-pocket');
    channel.onmessage = e => emit(e.data, false);
  }
}

export function watchPocket(listener: (event: Change) => void) {
  connectChannel();
  signals.add(listener);
  return () => { signals.delete(listener); };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Preserve v1 snapshots and pending event IDs when upgrading an installed PWA.
    const request = indexedDB.open('cram-coach-offline', 2);
    request.onupgradeneeded = e => {
      if (e.oldVersion < 1) {
        request.result.createObjectStore('snapshots', { keyPath: 'course' });
        const outbox = request.result.createObjectStore('outbox', { keyPath: 'sequence', autoIncrement: true });
        outbox.createIndex('event_id', 'event_id', { unique: true });
      }
      if (e.oldVersion < 2) {
        request.result.createObjectStore('progress', { keyPath: 'course' });
        request.result.createObjectStore('meta');
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Await only IndexedDB requests inside work. Wait for commit, since a successful
// request can still be rolled back by the transaction (e.g. quota exceeded).
async function transaction<T>(
  names: StoreName[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(names, mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted'));
    });
    try {
      const value = await work(tx);
      await committed;
      return value;
    } catch (error) {
      try { tx.abort(); } catch { /* Already rolled back. */ }
      await committed.catch(() => {});
      throw error;
    }
  } finally {
    db.close();
  }
}

async function writeSnapshot(snapshot: MobileSnapshot, epoch?: number) {
  await transaction(['snapshots', 'meta', 'progress'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    if (epoch !== undefined && epoch !== (await result(meta.get('epoch')) ?? 0)) {
      throw new Error('Library changed while fetching snapshot');
    }
    if (snapshot.scope_id) meta.put(true, 'scoped');
    else if (await result(meta.get('scoped'))) throw new Error('Unverified review pack');
    tx.objectStore('snapshots').put(snapshot);
    const date = snapshotDay(snapshot);
    let state = await progress(tx, snapshot.course, date);
    if (snapshot.scope_id !== state.scope_id) {
      state = { course: snapshot.course, date, completed: {}, drafts: {} };
    }
    if (snapshot.scope_id) state.scope_id = snapshot.scope_id;
    tx.objectStore('progress').put(state);
  });
}

export function saveSnapshot(snapshot: MobileSnapshot) {
  return writeSnapshot(snapshot);
}

export function readSnapshot(course: string): Promise<MobileSnapshot | undefined> {
  return transaction(['snapshots'], 'readonly', tx => result(tx.objectStore('snapshots').get(course)));
}

export async function listOfflineCourses() {
  return (await transaction(['snapshots'], 'readonly', tx => result(tx.objectStore('snapshots').getAllKeys()))).map(String);
}

export async function invalidateSnapshots(courses?: string[]) {
  await transaction(['snapshots', 'progress', 'meta'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    meta.put((await result(meta.get('epoch')) ?? 0) + 1, 'epoch');
    for (const table of ['snapshots', 'progress']) {
      const store = tx.objectStore(table);
      if (courses) courses.forEach(course => store.delete(course));
      else store.clear();
    }
  });
}

function offline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function timed<T>(read: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (parent?.aborted) cancel();
  else parent?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 7000);
  try {
    return await read(controller.signal);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', cancel);
  }
}

export function networkFailure(error: unknown) {
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'AbortError');
}

function currentEpoch() {
  return transaction(['meta'], 'readonly', async tx =>
    (await result<number | undefined>(tx.objectStore('meta').get('epoch'))) ?? 0);
}

export async function pocketCourses(parent?: AbortSignal): Promise<PocketCourse[]> {
  if (offline()) throw new TypeError('Offline');
  const epoch = await currentEpoch();
  const directory: PocketCourse[] = await timed(async signal => {
    const response = await fetch('/api/mobile/courses', { cache: 'no-store', signal });
    if (response.status === 204 && response.headers.get('X-NaiWa-Offline') === '1') throw new TypeError('Offline');
    if (!response.ok) {
      if ([401, 403].includes(response.status)) await invalidateSnapshots();
      throw new ApiError('Course list unavailable', response.status);
    }
    return (await response.json()).courses;
  }, parent);
  if (!Array.isArray(directory) || directory.some(row => !row || typeof row.name !== 'string'
    || !row.name || typeof row.locked !== 'boolean' || typeof row.scope_id !== 'string' || !row.scope_id)) {
    throw new Error('Invalid course list');
  }
  await changeLibrary({ directory, epoch });
  return directory;
}

export async function pullSnapshot(course: string, timezone?: string, fallback = true, parent?: AbortSignal): Promise<MobileSnapshot> {
  const epoch = await currentEpoch();
  let snapshot;
  try {
    if (offline()) throw new TypeError('Offline');
    snapshot = await timed(signal => studyApi.mobileSnapshot(course, timezone, signal), parent);
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404, 423].includes(error.status)) {
      await invalidateSnapshots([course]);
    } else if (fallback && networkFailure(error)) {
      const cached = await readSnapshot(course);
      if (cached) return cached;
    }
    throw error;
  }
  if (parent?.aborted) throw new DOMException('Snapshot request canceled', 'AbortError');
  if (snapshot.course !== course) throw new Error('Snapshot course mismatch');
  await writeSnapshot(snapshot, epoch);
  return snapshot;
}

export function snapshotDay(snapshot: MobileSnapshot) {
  return snapshot.daily?.date ?? snapshot.generated_at.slice(0, 10);
}

async function progress(tx: IDBTransaction, course: string, date: string): Promise<PocketProgress> {
  const existing: PocketProgress | undefined = await result(tx.objectStore('progress').get(course));
  return existing?.date === date ? existing : { course, date, drafts: {}, completed: {} };
}

export function readPocketProgress(course: string, date: string) {
  return transaction(['progress'], 'readonly', tx => progress(tx, course, date));
}

async function liveProgress(tx: IDBTransaction, course: string, date: string) {
  const current: PocketProgress | undefined = await result(tx.objectStore('progress').get(course));
  if (current?.date === date) return current;
  // A v1 installation may contain a snapshot without a progress row.
  const snapshot: MobileSnapshot | undefined = await result(tx.objectStore('snapshots').get(course));
  if (!snapshot || snapshotDay(snapshot) !== date) throw new Error('Review pack changed');
  return progress(tx, course, date);
}

export async function savePocketDraft(course: string, date: string, key: string, draft: PocketDraft, scope?: string) {
  await transaction(['snapshots', 'progress'], 'readwrite', async tx => {
    const state = await liveProgress(tx, course, date);
    if (state.scope_id !== scope) throw new Error('Review pack changed');
    if (state.completed[key] || state.drafts[key]?.evidence) {
      if (draft.evidence) throw new Error('Answer already locked');
      return;
    }
    state.drafts[key] = draft;
    tx.objectStore('progress').put(state);
  });
  if (draft.evidence) emit('progress');
}

export function createMobileEvent(input: MobileEventInput): MobileEvent {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const event_id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return { ...input, occurred_at: input.occurred_at ?? new Date().toISOString(), event_id };
}

export async function appendEvent(input: MobileEventInput) {
  const event = createMobileEvent(input);
  await transaction(['outbox'], 'readwrite', tx => { tx.objectStore('outbox').add(event); });
  emit('progress');
  return event;
}

export async function recordPocketRating(input: MobileEventInput, key: string, date: string, missed?: PocketDraft) {
  const event = createMobileEvent(input);
  await transaction(['snapshots', 'outbox', 'progress'], 'readwrite', async tx => {
    const state = await liveProgress(tx, input.course, date);
    if (state.scope_id !== input.scope_id) throw new Error('Review pack changed');
    // A peek or a failed objective check must commit the miss in the same
    // transaction that locks the response, even if the page closes on reveal.
    if (missed && (state.drafts[key]?.evidence || missed.evidence?.score !== 0)) {
      throw new Error('Answer already locked');
    }
    const draft = missed ?? state.drafts[key];
    if (state.completed[key] || !draft?.evidence || draft.evidence.occurred_at !== input.occurred_at) {
      throw new Error('Answer changed');
    }
    const local: Local = { undo: { key, date, draft }, readyAt: Date.now() + undoGrace };
    tx.objectStore('outbox').add({ ...event, local });
    state.completed[key] = event.event_id;
    delete state.drafts[key];
    tx.objectStore('progress').put(state);
  });
  emit('progress');
  scheduleRetry(undoGrace);
  return event;
}

// The outbox claim and undo use mutually exclusive write transactions. Once a
// request leaves this device an ACK might be lost: never offer a false undo.
export async function undoPocketRating(eventId: string) {
  const undone = await transaction(['progress', 'outbox'], 'readwrite', async tx => {
    const store = tx.objectStore('outbox');
    const row: Queued | undefined = await result(store.index('event_id').get(eventId));
    const undo = row?.local?.undo;
    if (!row || !undo || row.local?.sent) return false;
    const state = await progress(tx, row.course, undo.date);
    if (state.completed[undo.key] !== eventId) return false;
    delete state.completed[undo.key];
    // Undo only the rating. A revealed or mismatched attempt stays locked.
    state.drafts[undo.key] = undo.draft;
    tx.objectStore('progress').put(state);
    store.delete(row.sequence);
    return true;
  });
  emit('progress');
  return undone;
}

export async function restartPocketRound(course: string, date: string, keys: string[]) {
  await transaction(['progress', 'snapshots', 'outbox'], 'readwrite', async tx => {
    const state = await liveProgress(tx, course, date);
    const ids = new Set(keys.map(key => state.completed[key]));
    for (const key of keys) delete state.completed[key];
    tx.objectStore('progress').put(state);
    const store = tx.objectStore('outbox');
    for (const row of await result<Queued[]>(store.getAll())) {
      if (row.local?.undo && ids.has(row.event_id)) {
        delete row.local.undo;
        store.put(row);
      }
    }
  });
  emit('progress');
}

const scoreFields = new Set([
  'event_id', 'occurred_at', 'course', 'scope_id', 'kind', 'card_id', 'qid', 'concept_id',
  'mastery_level', 'recall_score', 'correct', 'confidence', 'duration_ms', 'timezone',
  'closed_book', 'used_hint', 'peeked_answer', 'uncertain',
]);
function payload(row: Queued): MobileEvent {
  // Also sanitize old IndexedDB rows. Draft text never belongs in a POST or export.
  const event = Object.fromEntries(Object.entries(row).filter(([key]) => scoreFields.has(key))) as MobileEvent;
  // An ACK can be lost. Retry exactly the submitted payload after a rename.
  return row.local?.sentCourse ? { ...event, course: row.local.sentCourse } : event;
}

async function allRows(): Promise<Queued[]> {
  return transaction(['outbox'], 'readonly', tx => result(tx.objectStore('outbox').getAll()));
}

export async function pendingEvents() {
  return (await allRows()).filter(row => !row.local?.held).map(payload);
}

export async function heldEvents() {
  return (await allRows()).filter(row => row.local?.held).map(payload);
}

export async function pocketQueueInfo(course: string, date: string) {
  const rows = await allRows();
  const pending = rows.filter(row => !row.local?.held);
  const last = pending.filter(row => row.course === course && row.local?.undo?.date === date).at(-1);
  return {
    count: pending.length, held: rows.length - pending.length,
    paused: rows.filter(row => row.local?.held === 'absent').length,
    undo: last ? { id: last.event_id, key: last.local!.undo!.key } : null,
  };
}

// Reconcile a local library operation or a directory from another device.
// Read all affected rows before moving any: a name can have been reused.
type LibraryUpdate = { directory: PocketCourse[]; epoch: number } | {
  previous?: string; next?: string; archived?: boolean;
};

async function changeLibrary(update: LibraryUpdate) {
  if (typeof indexedDB === 'undefined') return;
  const remote = 'directory' in update;
  const directory = remote ? update.directory : [];
  const scopes = new Map(directory.filter(row => row.scope_id).map(row => [row.scope_id, row]));
  const liveNames = new Set(directory.map(row => row.name));
  function resolve(course: string, scope?: string): PocketCourse | undefined {
    // Names can be reused. Never promote a legacy pack or event to a new
    // identity just because its course happens to have the same title.
    if (remote) return scope ? scopes.get(scope) : undefined;
    if (!update.previous || course === update.next) return;
    if (course !== update.previous) return { name: course, locked: false };
    if (update.next) return { name: update.next, locked: false };
  }
  let resumed = false;
  const changed = await transaction(['snapshots', 'progress', 'outbox', 'meta'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    const epoch = await result(meta.get('epoch')) ?? 0;
    if (remote && epoch !== update.epoch) return false;
    if (remote) meta.put(true, 'scoped');
    const snapshots = tx.objectStore('snapshots');
    const progress = tx.objectStore('progress');
    const states = new Map((await result<PocketProgress[]>(progress.getAll())).map(row => [row.course, row]));
    const keys = new Set([...states.keys(), ...(await result(snapshots.getAllKeys())).map(String)]);
    const moves: { name: string; pack?: MobileSnapshot; state?: PocketProgress }[] = [];
    let dirty = false;
    for (const course of keys) {
      const state = states.get(course);
      const target = resolve(course, state?.scope_id);
      if (target?.name === course && !target.locked) continue;
      if (target && target.name !== course) target.previousName = course;
      if (target && !target.locked) {
        moves.push({ name: target.name, state, pack: await result(snapshots.get(course)) });
      }
      snapshots.delete(course);
      progress.delete(course);
      dirty = true;
    }
    for (const { name, state, pack } of moves) {
      if (state) progress.put({ ...state, course: name });
      if (pack) {
        for (const node of pack.nodes ?? []) node.course = name;
        snapshots.put({ ...pack, course: name });
      }
    }
    const outbox = tx.objectStore('outbox');
    for (const row of await result<Queued[]>(outbox.getAll())) {
      if (row.local?.held && row.local.held !== 'absent') continue;
      const target = resolve(row.course, row.scope_id);
      if (row.local?.held === 'absent' && remote) {
        if (!target || target.locked) continue;
        delete row.local.held;
        resumed = true;
      } else if (target?.name === row.course) continue;
      if (target) {
        if (row.local?.sent && target.name !== row.course) row.local.sentCourse ??= row.course;
        row.course = target.name;
      } else {
        // Keep only the scores for deliberate export, never the typed answers.
        const held = !row.scope_id ? 'legacy'
          : remote ? (liveNames.has(row.course) ? 'restore' : 'absent')
            : update.archived ? 'absent' : update.previous ? 'removed' : 'restore';
        if (row.local?.held === held) continue;
        row.local = { held, sent: row.local?.sent, sentCourse: row.local?.sentCourse };
      }
      outbox.put(row);
      dirty = true;
    }
    // Explicit changes must invalidate even in-flight, first-time downloads.
    if (dirty || !remote) meta.put(epoch + 1, 'epoch');
    return dirty || !remote;
  });
  if (changed) {
    connectChannel();
    emit('library');
  }
  if (resumed) scheduleRetry();
}

export const renameOfflineCourse = (previous: string, next: string) =>
  previous && next && previous !== next ? changeLibrary({ previous, next }) : Promise.resolve();
export const removeOfflineCourse = (course: string, archived = false) =>
  course ? changeLibrary({ previous: course, archived }) : Promise.resolve();
export const clearOfflineLibrary = () => changeLibrary({});

type SyncOptions = { courses?: Set<string>; automatic?: boolean };

async function claim({ courses, automatic }: SyncOptions) {
  return transaction(['outbox', 'meta'], 'readwrite', async tx => {
    const store = tx.objectStore('outbox');
    const batch: Queued[] = [];
    const rows = await result<Queued[]>(store.getAll());
    // A sync may start before the UI has read the directory. Validate first,
    // then check again inside the claim to catch late writes from a v1 tab.
    if (rows.some(row => !row.scope_id && !row.local?.held)
      && !await result(tx.objectStore('meta').get('scoped'))) return null;
    for (const row of rows) {
      if (!row.scope_id && !row.local?.held) {
        store.put({ ...row, local: { held: 'legacy' } });
        continue;
      }
      if (row.local?.held || (courses && !courses.has(row.course))) continue;
      if (automatic && (row.local?.readyAt ?? 0) > Date.now()) break;
      if (!row.local?.sent) {
        row.local = { sent: true };
        store.put(row);
      }
      batch.push(row);
      if (batch.length >= 200) break;
    }
    return batch;
  });
}

function rollbackResponse(error: unknown) {
  if (!(error instanceof ApiError)) return false;
  // Only these responses originate in the server's rolled-back replay path.
  // In particular a proxy's generic 400/404 is not a verdict on any rating.
  const message = (error.payload as { error?: string } | null)?.error;
  return error.status === 404 ? message === '未覆盖 / No coverage'
    : error.status === 400 && (message === 'Missing field' || message === '请检查输入和学习步骤 / Check input and study step');
}

async function deliver(rows: Queued[], summary: SyncEventsResult, split = false): Promise<boolean> {
  if (split) {
    // Another tab may have changed the library between the original POST and
    // this retry. Never replay a now-isolated row or a changed identity.
    const pending = await transaction(['outbox'], 'readonly', async tx => {
      const store = tx.objectStore('outbox');
      return Promise.all(rows.map(row => result<Queued | undefined>(store.get(row.sequence))));
    });
    if (!pending.every((row, index) => row && !row.local?.held
      && row.event_id === rows[index].event_id && row.course === rows[index].course)) return false;
  }
  let reply: SyncEventsResult;
  try {
    reply = await timed(signal => studyApi.syncEvents(rows.map(payload), signal));
  } catch (error) {
    if (!rollbackResponse(error)) throw error;
    // Check the route with an empty, non-mutating batch. An unavailable
    // endpoint must leave the whole batch pending, including singletons.
    if (!split || rows.length === 1) {
      const check = await timed(signal => studyApi.syncEvents([], signal));
      if (!Array.isArray(check.accepted) || !Array.isArray(check.duplicates)
        || check.accepted.length || check.duplicates.length) throw error;
    }
    if (rows.length > 1) {
      const middle = Math.floor(rows.length / 2);
      return await deliver(rows.slice(0, middle), summary, true)
        && await deliver(rows.slice(middle), summary, true);
    }
    await transaction(['outbox'], 'readwrite', async tx => {
      const store = tx.objectStore('outbox');
      const current = await result<Queued | undefined>(store.get(rows[0].sequence));
      if (current && !current.local?.held && current.event_id === rows[0].event_id) {
        store.put({ ...current, local: { held: 'rejected', sentCourse: current.local?.sentCourse } });
      }
    });
    emit('progress');
    return true;
  }
  if (!Array.isArray(reply.accepted) || !Array.isArray(reply.duplicates)) {
    throw new Error('Invalid sync acknowledgement');
  }
  const accepted = new Set(reply.accepted);
  const duplicates = new Set(reply.duplicates);
  const done = rows.filter(row => accepted.has(row.event_id) !== duplicates.has(row.event_id));
  if (done.length) {
    await transaction(['outbox'], 'readwrite', async tx => {
      const store = tx.objectStore('outbox');
      for (const row of done) {
        const current = await result<Queued | undefined>(store.get(row.sequence));
        if (!current || current.local?.held || current.event_id !== row.event_id) continue;
        store.delete(row.sequence);
        (accepted.has(row.event_id) ? summary.accepted : summary.duplicates).push(row.event_id);
      }
    });
  }
  return done.length === rows.length;
}

async function flush(options: SyncOptions) {
  const summary: SyncEventsResult = { accepted: [], duplicates: [] };
  try {
    while (true) {
      if (offline()) throw new TypeError('Offline');
      let rows = await claim(options);
      if (!rows) {
        const directory = await pocketCourses();
        const allowed = directory.filter(c => !c.locked && (!options.courses || options.courses.has(c.name)));
        rows = await claim({ ...options, courses: new Set(allowed.map(c => c.name)) });
        if (!rows) throw new Error('Library changed during sync');
      }
      emit('progress');
      if (!rows.length || !await deliver(rows, summary) || rows.length < 200) break;
    }
    return summary;
  } finally {
    if (summary.accepted.length || summary.duplicates.length) emit('sync');
  }
}

let syncTail = Promise.resolve();
export function flushOutbox(options: SyncOptions = {}): Promise<SyncEventsResult> {
  // A plain HTTP LAN tab can lack Web Locks. IndexedDB claims still exclude
  // undo, and the desktop accepts concurrent retries by event_id only once.
  const request = syncTail.then(async () => globalThis.navigator?.locks
    ? await navigator.locks.request('naiwa-outbox', () => flush(options))
    : flush(options));
  syncTail = request.then(() => {}, () => {});
  return request;
}

let timer: number | undefined;
let retryAt = 0;
function scheduleRetry(delay = 0) {
  if (typeof window === 'undefined' || offline() || document.hidden) return;
  if (timer !== undefined && retryAt <= Date.now() + delay) return;
  window.clearTimeout(timer);
  retryAt = Date.now() + delay;
  timer = window.setTimeout(() => {
    timer = undefined;
    void automaticSync();
  }, delay);
}

async function automaticSync() {
  if (offline() || document.hidden) return;
  try {
    const rows = await allRows();
    const pending = rows.find(row => !row.local?.held);
    if (!pending && !rows.some(row => row.local?.held === 'absent')) return;
    const wait = (pending?.local?.readyAt ?? 0) - Date.now();
    if (wait > 0) return scheduleRetry(wait);
    const directory = await pocketCourses();
    const courses = new Set(directory.filter(c => !c.locked).map(c => c.name));
    await flushOutbox({ courses, automatic: true });
    const next = (await allRows()).find(row => !row.local?.held && courses.has(row.course));
    if (next) scheduleRetry(Math.max(1000, (next.local?.readyAt ?? 0) - Date.now()));
  } catch (error) {
    // An unreachable LAN often reports navigator.onLine=true (cellular).
    // Keep original event IDs and retry only while there is outstanding work.
    if (networkFailure(error) || (error instanceof ApiError && error.status >= 500)) {
      emit('unreachable');
      scheduleRetry(30_000);
    } else if (error instanceof ApiError) emit('permission');
  }
}

export function registerOfflinePwa() {
  connectChannel();
  window.addEventListener('online', () => scheduleRetry());
  window.addEventListener('pageshow', () => scheduleRetry());
  document.addEventListener('visibilitychange', () => scheduleRetry());
  scheduleRetry();
  if (window.isSecureContext && navigator.serviceWorker) {
    return navigator.serviceWorker.register('/sw.js');
  }
}
