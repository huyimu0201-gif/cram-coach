import type { CourseStatus } from './types';
import { clearStudyCache } from './api';
import { clearOfflineLibrary, removeOfflineCourse, renameOfflineCourse } from './offlinePwa';

export type LibraryChange =
  | { kind: 'rename'; previous: string; course: string }
  | { kind: 'restore'; course: string | null; undoId?: string }
  | { kind: 'delete' | 'recover'; course: string }
  | { kind: 'status'; course: string; status: CourseStatus };

export const UNDO_SNAPSHOT_KEY = 'naiwa.undo-snapshot';
const channel = 'naiwa-library-changed';
const localKeys = ['cc_tree_order_', 'cc_sprint_order_', 'cc_submitted_exams_', 'cc_vision_recent_', 'cc_capture_draft_'];
const sessionKeys = ['naiwa.t0-red.', 'cc_capture_draft_', 'cc_active_exam_', 'cc_practice_hint_', 'cc_draft_', 'cc_tutor_draft_'];
const selection = 'cc_course';
const tutorPrefix = 'cc_tutor_sid_';

// Course names may contain underscores, regex syntax and numeric suffixes.
// Match the final concept id separately so e.g. A never moves A_1's draft.
function identify(key: string, prefixes: string[]): [string, string, string] | null {
  if (prefixes === sessionKeys && key.startsWith(tutorPrefix)) {
    const match = /^(.+)(_\d+)$/u.exec(key.slice(tutorPrefix.length));
    return match ? [tutorPrefix, match[1], match[2]] : null;
  }
  const prefix = prefixes.find(p => key.startsWith(p));
  return prefix ? [prefix, key.slice(prefix.length), ''] : null;
}

function renameValue(prefix: string, raw: string, old: string, next: string): string {
  if (!['cc_submitted_exams_', 'cc_capture_draft_', 'cc_draft_', 'cc_tutor_draft_'].includes(prefix)) return raw;
  try {
    const convert = (item: unknown) => item && typeof item === 'object' && 'course' in item && item.course === old
      ? { ...item, course: next } : item;
    const value = JSON.parse(raw);
    return JSON.stringify(Array.isArray(value) ? value.map(convert) : convert(value));
  } catch { return raw; }
}

export function clearTutorSessions(course: string, storage: Storage) {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    if (key && key.startsWith(tutorPrefix) && identify(key, sessionKeys)?.[1] === course) storage.removeItem(key);
  }
}

export function affectedCourse(change: LibraryChange) {
  return change.kind === 'rename' ? change.previous : change.course;
}

export function updateCourseKeys(change: LibraryChange, local: Storage, session: Storage, sessionOnly = false) {
  if (change.kind === 'status') return;
  const old = affectedCourse(change);
  const next = change.kind === 'rename' ? change.course : null;
  for (const [storage, prefixes] of [[session, sessionKeys], [local, localKeys]] as const) {
    if (sessionOnly && storage === local) continue;
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => k !== null);
    for (const key of keys) {
      const parts = identify(key, prefixes);
      if (!parts || (old !== null && parts[1] !== old)) continue;
      const [prefix, name, suffix] = parts;
      if (next) {
        if (next === name) continue;
        const raw = storage.getItem(key);
        if (raw !== null) storage.setItem(prefix + next + suffix, renameValue(prefix, raw, name, next));
      }
      storage.removeItem(key);
    }
  }
  if (!sessionOnly && (old === null || old === local.getItem(selection))) {
    if (next) local.setItem(selection, next);
    else local.removeItem(selection);
  }
  if (old === null) {
    if (!sessionOnly) for (const key of ['cc_demo_courses_v5', 'cc_study_days_v5', 'cc_unlocked_badges_v5']) local.removeItem(key);
    if (change.kind === 'restore' && change.undoId) session.setItem(UNDO_SNAPSHOT_KEY, change.undoId);
    else session.removeItem(UNDO_SNAPSHOT_KEY);
  }
}

/** Server commit succeeded. Do not retry it if a browser storage API fails. */
export async function reconcileLibrary(change: LibraryChange, fromOtherTab = false) {
  clearStudyCache();
  let incomplete = false;
  try {
    // The author of the change already updated this origin's shared storage.
    updateCourseKeys(change, localStorage, sessionStorage, fromOtherTab);
  } catch { incomplete = true; }
  if (!fromOtherTab) {
    try {
      if (change.kind === 'rename') await renameOfflineCourse(change.previous, change.course);
      else if (change.kind === 'restore' && change.course === null) await clearOfflineLibrary();
      else if (change.kind === 'delete' || change.kind === 'restore' || change.kind === 'recover'
        || (change.kind === 'status' && change.status === 'archived')) {
        await removeOfflineCourse(change.course!, change.kind === 'status' && change.status === 'archived');
      }
    } catch { incomplete = true; }
    if (typeof BroadcastChannel !== 'undefined') {
      const bus = new BroadcastChannel(channel);
      bus.postMessage(change);
      bus.close();
    }
  }
  return { incomplete };
}

export function onLibraryChange(receive: (change: LibraryChange) => void) {
  if (typeof BroadcastChannel === 'undefined') return;
  const bus = new BroadcastChannel(channel);
  bus.onmessage = event => receive(event.data);
  return () => bus.close();
}

export function validateNewName(name: string, previous: string, existing: readonly string[]) {
  if (!name || name !== name.trim() || /[\p{C}\p{Zl}\p{Zp}]/u.test(name) || Array.from(name).length > 120) return 'invalid';
  if (name === previous) return 'unchanged';
  if (existing.includes(name)) return 'duplicate';
  return null;
}
