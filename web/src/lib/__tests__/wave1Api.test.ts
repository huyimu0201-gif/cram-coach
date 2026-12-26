import { afterEach, beforeEach, expect, it } from 'bun:test';
import { apiPost, clearStudyCache, studyApi } from '../api';
import { getLocalTimezone } from '../utils';

const originalFetch = globalThis.fetch;
const calls: Array<Record<string, unknown>> = [];
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = (async (url, init) => {
    expect(String(url)).toBe('/api');
    calls.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  clearStudyCache();
});

it('forwards the device zone without overriding an explicit study zone', async () => {
  const timezone = getLocalTimezone();
  await studyApi.priorityQueue('Orbit', { energy: 'rescue' });
  await studyApi.panorama('Orbit', { offset: 7, minutes: 30 });
  await studyApi.drill('Orbit', 7, null);
  await studyApi.examReadiness('Orbit', 'America/New_York');
  await apiPost('start', { course: 'Orbit', task: 'mock_create' });
  await apiPost('flashcards', { course: 'Orbit' });
  await studyApi.optimizeSrs('Orbit');
  expect(calls).toEqual([
    { action: 'priority_queue', course: 'Orbit', energy: 'rescue', timezone },
    { action: 'panorama', course: 'Orbit', minutes: 30, offset: 7, timezone },
    { action: 'drill', course: 'Orbit', question_id: 7, concept_id: null, timezone },
    { action: 'exam_readiness', course: 'Orbit', timezone: 'America/New_York' },
    { action: 'start', task: 'mock_create', course: 'Orbit', timezone },
    { action: 'flashcards', course: 'Orbit', timezone },
    { action: 'srs_optimize', course: 'Orbit' },
  ]);
});

it('preserves explicit zero confidence, fractional recall and the independent-attempt flag', async () => {
  const fields = {
    duration_ms: 31_000, confidence: 0, recall_score: 0.5,
    closed_book: false, peeked_answer: true, timezone: 'Asia/Tokyo',
  };
  await studyApi.review('Atlas', { card_id: 12, mastery_level: 2, ...fields });
  expect(calls).toEqual([{ action: 'review', course: 'Atlas', card_id: 12, mastery_level: 2, ...fields }]);
});

it('sends exact deletion confirmation and scoped undo identifiers only once', async () => {
  await studyApi.renameCourse('Orbit', 'New');
  await studyApi.deleteCourse('New', 'New');
  await studyApi.courseTrash();
  await studyApi.undoDelete('New', 'opaque');
  expect(calls).toEqual([
    { action: 'course_rename', course: 'Orbit', new_name: 'New' },
    { action: 'course_delete', course: 'New', confirm: 'New' },
    { action: 'course_trash' },
    { action: 'course_undo', course: 'New', undo_id: 'opaque' },
  ]);
});

it('separates health, checkpoint and confirmed local restore requests', async () => {
  await studyApi.backupHealth(true);
  await studyApi.listSnapshots();
  await studyApi.createSnapshot();
  await studyApi.restoreSnapshot('day-manual-id');
  expect(calls).toEqual([
    { action: 'backup_health', retry: true },
    { action: 'snapshot_list' },
    { action: 'snapshot_create' },
    { action: 'snapshot_restore', snapshot_id: 'day-manual-id', confirm: true },
  ]);
});
