import { ApiError, studyApi } from './api';
import type { MobileEvent, MobileEventInput, MobileSnapshot, SyncEventsResult } from './types';

export function storageStatus(nav = navigator, standalone = globalThis.matchMedia?.('(display-mode: standalone)').matches ?? false) {
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  standalone ||= (nav as Navigator & { standalone?: boolean }).standalone === true;
  // Safari may evict data after seven days without interaction. This is a risk
  // flag, not an expiry prediction; the browser does not expose that timer.
  return { ios, standalone, sevenDayRisk: ios && !standalone, secure: globalThis.isSecureContext === true };
}

export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persisted?.()) || (await navigator.storage?.persist?.()) || false;
  } catch {
    return false;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cram-coach-offline', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('snapshots', { keyPath: 'course' });
      // Keep insertion order even when the device clock moves backwards.
      const outbox = request.result.createObjectStore('outbox', { keyPath: 'sequence', autoIncrement: true });
      outbox.createIndex('event_id', 'event_id', { unique: true });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// Wait for commit: request.onsuccess can precede a quota/transaction abort.
async function transaction<T>(
  name: 'snapshots' | 'outbox', mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode);
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted'));
      try {
        const request = run(tx.objectStore(name));
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function saveSnapshot(snapshot: MobileSnapshot) {
  await transaction('snapshots', 'readwrite', store => store.put(snapshot));
}

export function readSnapshot(course: string): Promise<MobileSnapshot | undefined> {
  return transaction('snapshots', 'readonly', store => store.get(course));
}

export async function listOfflineCourses() {
  return (await transaction('snapshots', 'readonly', store => store.getAllKeys())).map(String);
}

export async function pullSnapshot(course: string): Promise<MobileSnapshot> {
  let snapshot;
  try {
    snapshot = await studyApi.mobileSnapshot(course);
  } catch (error) {
    if (error instanceof ApiError) {
      if ([401, 403, 404, 423].includes(error.status)) {
        await transaction('snapshots', 'readwrite', store => store.delete(course));
      }
    } else if (error instanceof TypeError) {
      const cached = await readSnapshot(course);
      if (cached) return cached;
    }
    throw error;
  }
  if (snapshot.course !== course) throw new Error('Snapshot course mismatch');
  await saveSnapshot(snapshot);
  return snapshot;
}

export function createMobileEvent(input: MobileEventInput): MobileEvent {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const event_id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return { ...input, occurred_at: input.occurred_at ?? new Date().toISOString(), event_id };
}

export async function appendEvent(input: MobileEventInput) {
  const event = createMobileEvent(input);
  await transaction('outbox', 'readwrite', store => store.add(event));
  return event;
}

type Queued = MobileEvent & { sequence: number };
function batch(limit?: number): Promise<Queued[]> {
  return transaction('outbox', 'readonly', store => store.getAll(undefined, limit));
}

function payload({ sequence: _, ...event }: Queued): MobileEvent {
  return event;
}

export async function pendingEvents() {
  return (await batch()).map(payload);
}

export async function flushOutbox(): Promise<SyncEventsResult> {
  const result: SyncEventsResult = { accepted: [], duplicates: [] };
  while (true) {
    const rows = await batch(200);
    if (!rows.length) break;
    const reply = await studyApi.syncEvents(rows.map(payload));
    const acknowledged = new Set([...reply.accepted, ...reply.duplicates]);
    const done = rows.filter(row => acknowledged.has(row.event_id));
    if (done.length) {
      await transaction('outbox', 'readwrite', store => {
        for (const row of done) store.delete(row.sequence);
        return store.count();
      });
    }
    result.accepted.push(...reply.accepted);
    result.duplicates.push(...reply.duplicates);
    if (done.length < rows.length || rows.length < 200) break;
  }
  return result;
}

export function registerOfflinePwa() {
  // Foreground retry also works on platforms without Background Sync.
  const retry = () => { void flushOutbox().catch(() => { /* Unacknowledged events remain queued. */ }); };
  window.addEventListener('online', retry);
  if (navigator.onLine) retry();
  if (window.isSecureContext && navigator.serviceWorker) {
    return navigator.serviceWorker.register('/sw.js');
  }
}
