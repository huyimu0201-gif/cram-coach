import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  ApiError, attachJobStream, clearStudyCache, importCoursePackage,
  setExamLockedHandler, startModelJob, studyApi,
} from '../api';
import { createStudyStore } from '../workspaceStore';

const nativeFetch = globalThis.fetch;
const nativeSource = globalThis.EventSource;
let stream: FakeStream;
class FakeStream extends EventTarget {
  closes = 0;
  constructor(readonly url: string) { super(); stream = this; }
  close() { this.closes++; }
  emit(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

beforeEach(() => { globalThis.EventSource = FakeStream as unknown as typeof EventSource; });
afterEach(() => {
  globalThis.EventSource = nativeSource;
  globalThis.fetch = nativeFetch;
  setExamLockedHandler(null);
  clearStudyCache();
});

describe('Jobs named SSE', () => {
  it('forwards evidence, pauses and deltas, then replaces the draft exactly once', () => {
    const events: unknown[] = [];
    attachJobStream('x/y', {
      onStatus: f => events.push(f.stage, f.evidence_hops?.[0].tier),
      onProgress: f => events.push(f.current),
      onPaused: () => events.push('paused'),
      onDelta: d => events.push(d),
      onDone: result => events.push(result),
    });
    expect(stream.url).toBe('/events/x%2Fy?format=sse');
    stream.emit('status', {
      state: 'paused', stage: 'evidence', evidence_hops: [{ tier: 'T0' }], progress: { current: 3 },
    });
    stream.emit('delta', { delta: '半句' });
    stream.emit('done', { state: 'done', result: { text: '全文' } });
    stream.emit('delta', { delta: 'late' });
    stream.dispatchEvent(new Event('error'));
    expect(events).toEqual(['evidence', 'T0', 3, 'paused', '半句', { text: '全文' }]);
    expect(stream.closes).toBe(1);
  });

  it('distinguishes named errors and cancelled terminal frames from disconnects', () => {
    const events: unknown[] = [];
    const callbacks = {
      onError: (err: Error, result: unknown) => events.push(err.message, result),
      onCancelled: () => events.push('cancelled'),
      onDone: () => events.push('done'),
    };
    attachJobStream('a', callbacks);
    stream.emit('error', { state: 'done', error: 'conflict', result: { keep_draft: true } });
    attachJobStream('b', callbacks);
    stream.emit('error', { state: 'cancelled', error: 'Cancelled' });
    expect(events).toEqual(['conflict', { keep_draft: true }, 'cancelled']);
  });

  it('polls the same job through a non-terminal snapshot without replaying deltas', async () => {
    const calls: unknown[] = [];
    globalThis.fetch = (async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json(calls.length === 1 ? { state: 'running' } : { state: 'done', result: 7 });
    }) as typeof fetch;
    const done = new Promise<number>((resolve, reject) => {
      attachJobStream<number>('a', { onDone: resolve, onError: reject });
      stream.dispatchEvent(new Event('error'));
      stream.dispatchEvent(new Event('error'));
    });
    expect(await done).toBe(7);
    expect(calls).toEqual(Array(2).fill({ action: 'poll', job: 'a' }));
    expect(stream.closes).toBe(1);
  });

  it('aborts an in-flight poll and sends exactly one cancel', async () => {
    const controller = new AbortController();
    let signal: AbortSignal | null | undefined;
    const calls: string[] = [];
    globalThis.fetch = (async (_url, init) => {
      const { action } = JSON.parse(String(init?.body));
      calls.push(action);
      if (action === 'cancel') return Response.json({ state: 'cancelled' });
      signal = init?.signal;
      return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal?.reason)));
    }) as typeof fetch;
    const handle = attachJobStream('x', {
      onCancelled: () => calls.push('cancelled'),
      onError: () => calls.push('error'),
    }, { signal: controller.signal });
    stream.dispatchEvent(new Event('error'));
    controller.abort();
    await handle.cancel();
    expect(signal?.aborted).toBe(true);
    expect(calls).toEqual(['poll', 'cancel', 'cancelled']);
  });

  it('cancels a pending start by its assigned id and never retries a start', async () => {
    const controller = new AbortController();
    const calls: unknown[] = [];
    globalThis.fetch = (async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)));
      controller.abort();
      return Response.json({ job: 'pending' });
    }) as typeof fetch;
    await startModelJob('explain', {}, {}, { signal: controller.signal });
    await expect(startModelJob('explain', {}, {}, { signal: controller.signal })).rejects.toThrow();
    expect(calls).toEqual([
      { action: 'start', task: 'explain', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { action: 'cancel', job: 'pending' },
    ]);
  });

  it('reports invalid frames and retains data-only compatibility', () => {
    const events: string[] = [];
    attachJobStream('x', { onDelta: d => events.push(d), onError: () => events.push('error') });
    stream.emit('message', { delta: 'ok' });
    stream.dispatchEvent(new MessageEvent('message', { data: '{' }));
    expect(events).toEqual(['ok', 'error']);
    expect(stream.closes).toBe(1);
  });
});

describe('2.5A transport and study slots', () => {
  it('reuses 304 data only after server validation and drops it on lock', async () => {
    const tags: (string | null)[] = [];
    const locked: string[] = [];
    setExamLockedHandler(course => locked.push(course));
    globalThis.fetch = (async (_url, init) => {
      tags.push(new Headers(init?.headers).get('If-None-Match'));
      if (tags.length === 2) return new Response(null, { status: 304 });
      if (tags.length === 3) return Response.json({ error: 'exam_locked', exam: {} }, { status: 423 });
      return Response.json({ files: [] }, { headers: { ETag: '"1"' } });
    }) as typeof fetch;
    const a = await studyApi.tiers('A');
    expect(await studyApi.tiers('A')).toBe(a);
    await expect(studyApi.tiers('A')).rejects.toBeInstanceOf(ApiError);
    expect(await studyApi.tiers('A')).not.toBe(a);
    expect(tags).toEqual([null, '"1"', '"1"', null]);
    expect(locked).toEqual(['A']);
  });

  it('sends drill filters and 24h per request and records a peek exactly once', async () => {
    const calls: unknown[] = [];
    globalThis.fetch = (async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({ recommendations: [{ qid: 2, red_card: 1 }, { qid: 3, red_card: 0 }] });
    }) as typeof fetch;
    const ui = createStudyStore();
    ui.setCram24h(true);
    ui.filters.set({ only_mistakes: true, min_stars: 2 });
    await studyApi.next('A', ui.drillOptions());
    await ui.attempt('A', { qid: 2, peeked_answer: true });
    expect(calls).toEqual([
      { action: 'next', course: 'A', only_mistakes: true, min_stars: 2, cram_24h_mode: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { action: 't0_attempt', course: 'A', qid: 2, peeked_answer: true, cram_24h_mode: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    ]);
    expect(ui.redCards.get()).toEqual([{ qid: 2, red_card: 1 }]);
    ui.setCram24h(false);
    expect(ui.mastery.get()).toBeNull();
    expect(ui.redCards.get()).toEqual([]);
  });

  it('rolls back a rejected file change and never republishes after clearing the course', async () => {
    const ui = createStudyStore();
    globalThis.fetch = (async (_url, init) => {
      const { action } = JSON.parse(String(init?.body));
      if (action === 'file_tier') return Response.json({ error: 'conflict' }, { status: 409 });
      return Response.json({ files: [{ course: 'A', file_id: 4, tier: 'T2' }] });
    }) as typeof fetch;
    const files = await ui.refreshTiers('A');
    const attempt = ui.setFileTier('A', 4, 'T0');
    expect(ui.fileTiers.get()[0].tier).toBe('T0');
    await expect(attempt).rejects.toThrow('conflict');
    expect(ui.fileTiers.get()).toBe(files);
    const old = ui.refreshTiers('A');
    ui.clearCourse();
    await old;
    expect(ui.fileTiers.get()).toEqual([]);
  });

  it('transfers raw zip bytes without implicit overwrite', async () => {
    const paths: string[] = [];
    const blob = new Blob(['archive']);
    globalThis.fetch = (async (url, init) => {
      paths.push(String(url));
      expect(init?.body).toBe(blob);
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/zip');
      return Response.json({ ok: true });
    }) as typeof fetch;
    await importCoursePackage('A B', blob);
    await importCoursePackage('A B', blob, { replace: true });
    expect(paths).toEqual(['/restore/course/A%20B', '/restore/course/A%20B?replace=1']);
  });
});
