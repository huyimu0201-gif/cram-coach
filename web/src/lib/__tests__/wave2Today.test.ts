import { expect, test } from 'bun:test';
import { clearTutorSessions, updateCourseKeys, UNDO_SNAPSHOT_KEY, validateNewName } from '../libraryState';
import { duration, gapText, itemKey, moveWithinBand, percent, validMinutes } from '../today';
import type { PriorityItem } from '../types';

class MemoryStorage implements Storage {
  constructor(public data: Record<string, string> = {}) {}
  get length() { return Object.keys(this.data).length; }
  getItem(key: string) { return this.data[key] ?? null; }
  key(index: number) { return Object.keys(this.data)[index] ?? null; }
  removeItem(key: string) { delete this.data[key]; }
  setItem(key: string, value: string) { this.data[key] = value; }
  clear() { this.data = {}; }
}

test('rename migrates exact course and session namespace including nested handoff data', () => {
  const local = new MemoryStorage({
    cc_course: 'A', cc_submitted_exams_A: '[{"course":"A","title":"A"}]',
    cc_tree_order_A: 'order', cc_tree_order_A_1: 'independent', cc_vision_recent_A: '[1,2]',
  });
  const session = new MemoryStorage({
    cc_draft_A: '{"course":"A","draft":"untouched"}', cc_tutor_sid_A_2: '8',
    cc_tutor_sid_A_1_2: '7', cc_active_exam_A: '5', 'naiwa.t0-red.A': '3',
    cc_tutor_draft_A_1: 'text', cc_capture_draft_A: 'legacy plain draft',
  });
  updateCourseKeys({ kind: 'rename', previous: 'A', course: 'A.*_2' }, local, session);
  expect(local.data).toEqual({
    cc_course: 'A.*_2', 'cc_submitted_exams_A.*_2': '[{"course":"A.*_2","title":"A"}]',
    'cc_tree_order_A.*_2': 'order', cc_tree_order_A_1: 'independent', 'cc_vision_recent_A.*_2': '[1,2]',
  });
  expect(session.data).toEqual({
    'cc_draft_A.*_2': '{"course":"A.*_2","draft":"untouched"}', 'cc_tutor_sid_A.*_2_2': '8',
    cc_tutor_sid_A_1_2: '7', 'cc_active_exam_A.*_2': '5', 'naiwa.t0-red.A.*_2': '3',
    cc_tutor_draft_A_1: 'text', 'cc_capture_draft_A.*_2': 'legacy plain draft',
  });
  clearTutorSessions('A.*_2', session);
  expect(session.getItem('cc_tutor_sid_A_1_2')).toBe('7');
  expect(session.getItem('cc_tutor_sid_A.*_2_2')).toBeNull();
});

test('single course restore, full restore and undo keep the right browser state', () => {
  const local = new MemoryStorage({
    cc_course: 'A', cc_tree_order_A: '7', cc_tree_order_B: '8', cc_unlocked_badges_v5: '[]',
    cc_theme: 'warm', 'naiwa.density': 'compact', unrelated: 'keep',
  });
  const session = new MemoryStorage({
    cc_tutor_sid_A_2: '9', cc_tutor_sid_B_3: '3', cc_draft_A: 'text', cc_tutor_draft_B: 'text',
    cc_active_exam_B: '20', cc_practice_hint_B: '5', 'naiwa.t0-red.A': '2', [UNDO_SNAPSHOT_KEY]: 'older',
  });
  updateCourseKeys({ kind: 'restore', course: 'B' }, local, session);
  expect(local.getItem('cc_course')).toBe('A');
  expect(session.getItem('cc_active_exam_B')).toBeNull();
  expect(session.getItem('cc_draft_A')).toBe('text');
  expect(session.getItem(UNDO_SNAPSHOT_KEY)).toBe('older');
  updateCourseKeys({ kind: 'restore', course: null, undoId: 'new' }, local, session);
  expect(local.data).toEqual({ cc_theme: 'warm', 'naiwa.density': 'compact', unrelated: 'keep' });
  expect(session.data).toEqual({ [UNDO_SNAPSHOT_KEY]: 'new' });
  updateCourseKeys({ kind: 'restore', course: null, undoId: 'next' }, local, session);
  expect(session.data).toEqual({ [UNDO_SNAPSHOT_KEY]: 'next' });
});

test('course name rejects empty, invisible, unchanged and existing names', () => {
  const check = (s: string) => validateNewName(s, 'Orbit', ['Orbit', 'Atlas']);
  for (const s of ['', ' ', ' A ', 'x\n', 'A\u200b', 'a'.repeat(121)]) expect(check(s)).toBe('invalid');
  expect(check('Orbit')).toBe('unchanged');
  expect(check('Atlas')).toBe('duplicate');
  expect(check('理论_01')).toBeNull();
});

test('missing forecasts and measured zeros remain distinguishable', () => {
  for (const v of [null, undefined, NaN]) {
    expect(percent(v)).toBe('—');
    expect(gapText(v, true)).toBe('—');
  }
  expect(percent(0)).toBe('0%');
  expect(percent(0.002)).toBe('<1%');
  expect(percent(.875)).toBe('88%');
  expect(gapText(-.22, false)).toBe('-22 pp');
  expect(gapText(.125, true)).toBe('+12.5 个百分点');
  expect(duration(60000, true)).toBe('1 分');
  expect(duration(61000, false)).toBe('1 min 1 s');
  expect(duration(0, false)).toBe('—');
});

test('queue edits never displace protected items or incomplete last steps', () => {
  const items = [0, 1, 2, 3].map(i => ({ question_id: i + 1, protected: i === 0, first_step_only: i === 3 } as PriorityItem));
  for (const [from, to] of [[0, 2], [3, 2], [0, -1], [1, 3], [1, 0], [1, 5]]) {
    expect(moveWithinBand(items, from, to)).toBe(items);
  }
  expect(moveWithinBand(items, 2, 1).map(itemKey)).toEqual(['q1', 'q3', 'q2', 'q4']);
  expect(items.map(itemKey)).toEqual(['q1', 'q2', 'q3', 'q4']);
  for (const n of [0, 1.1, 1441, -1, NaN]) expect(validMinutes(n)).toBe(false);
  for (const n of [1, 3, 15, 1440]) expect(validMinutes(n)).toBe(true);
});

test('a remote change updates this tab without overwriting the initiating tab selection', () => {
  const local = new MemoryStorage({ cc_course: 'New', cc_tree_order_New: '[4]' });
  const session = new MemoryStorage({ cc_tutor_sid_A_2: '6', cc_active_exam_A: '2' });
  updateCourseKeys({ kind: 'rename', previous: 'A', course: 'New' }, local, session, true);
  expect(session.data).toEqual({ cc_tutor_sid_New_2: '6', cc_active_exam_New: '2' });
  updateCourseKeys({ kind: 'restore', course: null, undoId: 'new-backup' }, local, session, true);
  expect(session.data).toEqual({ [UNDO_SNAPSHOT_KEY]: 'new-backup' });
  expect(local.data).toEqual({ cc_course: 'New', cc_tree_order_New: '[4]' });
});
