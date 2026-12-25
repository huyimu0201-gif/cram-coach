import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { preloadable } from '../preloadable';
import { apiPost, clearStudyCache } from '../api';
import { expect, it } from 'bun:test';
import { QueryCache, optimisticUpdate } from '../queryCache';
import { createStore } from '../workspaceStore';

it('coalesces requests, returns stale synchronously, then publishes the fresh value', async () => {
  const q = new QueryCache(3, 0);
  let resolve!: (value: number) => void;
  const loader = () => new Promise<number>(done => { resolve = done; });
  const first = q.load('A/tree', loader);
  expect(q.load('A/tree', loader)).toBe(first);
  resolve(10);
  await first;
  const updates: number[] = [];
  expect(await q.swr('A/tree', loader, x => updates.push(x))).toBe(10);
  expect(q.peek('A/tree')?.data).toBe(10);
  const pending = q.load('A/tree', loader);
  resolve(11);
  await pending;
  expect(updates).toEqual([11]);
});

it('invalidates by course prefix without letting late responses repopulate the cache', async () => {
  const q = new QueryCache(2);
  await q.load('AB/tree', async () => 1);
  const late = q.load('A/tree', async () => 2);
  q.invalidate('A/');
  await late;
  expect(q.peek('A/tree')).toBeUndefined();
  expect(q.peek('AB/tree')?.data).toBe(1);
  await q.load('C/tree', async () => 3);
  q.peek('AB/tree');
  await q.load('D/tree', async () => 4);
  expect(q.peek('C/tree')).toBeUndefined();
  await expect(q.load('X', async () => { throw Error('offline'); })).rejects.toThrow('offline');
  expect(await q.load('X', async () => 5)).toBe(5);
});

it('rolls back each mutation and preserves newer edits when writes settle out of order', async () => {
  for (const kind of ['file-tier','mistake','stars','favorite','fsrs','todo'] as const) {
    const store = createStore(1);
    let fail!: () => void;
    const pending = optimisticUpdate(kind, store, n => n + 1,
      () => new Promise((_, reject) => { fail = () => reject(Error('conflict')); }));
    expect(store.get()).toBe(2);
    await optimisticUpdate(kind, store, n => n * 3, async () => true);
    expect(store.get()).toBe(6);
    fail();
    await expect(pending).rejects.toThrow('conflict');
    expect(store.get()).toBe(3);
  }
});

it('does not restore sensitive data after a course reset', async () => {
  const store = createStore('A');
  const write = optimisticUpdate('favorite', store, () => 'A+', async () => { throw Error('locked'); });
  store.set('');
  await expect(write).rejects.toThrow('locked');
  expect(store.get()).toBe('');
});

it('a preloaded route mounts synchronously without suspending or reloading', async () => {
  let runs = 0;
  const Component = preloadable(async () => {
    runs++;
    return { default: ({ label }: { label: string }) => createElement('p', null, label) };
  });
  Component.preload();
  Component.preload();
  await Promise.resolve();
  await Promise.resolve();
  expect(renderToString(createElement(Component, { label: 'ready' }))).toBe('<p>ready</p>');
  expect(runs).toBe(1);
});

it('shares in-flight permission checks, never a completed lock decision, and isolates writes', async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  clearStudyCache();
  try {
    globalThis.fetch = (async (_, init) => {
      const { course, action } = JSON.parse(String(init?.body));
      requests.push(course + '/' + action);
      return Response.json({ locked: false });
    }) as typeof fetch;
    const read = () => apiPost('tree', { course: 'AB' });
    const first = await read();
    await apiPost('file_tier', { course: 'A', file_id: 1, tier: 'T0' });
    const [one, two] = await Promise.all([read(), read()]);
    expect(one).toBe(first);
    expect(two).toBe(first);
    expect(await read()).toBe(first);
    expect(requests).toEqual(['AB/tree', 'A/file_tier', 'AB/exam_lock', 'AB/exam_lock']);
  } finally {
    globalThis.fetch = original;
    clearStudyCache();
  }
});
