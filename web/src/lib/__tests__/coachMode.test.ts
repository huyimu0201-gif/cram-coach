import { expect, it } from 'bun:test';
import { apiPost, clearStudyCache } from '../api';
import { createCoachModes } from '../workspaceStore';
import type { CourseInfo } from '../types';

it('updates modes immediately, serializes per course and rebases failed saves', async () => {
  const original = globalThis.fetch;
  const pending: ((response: Response) => void)[] = [];
  const sent: string[] = [];
  globalThis.fetch = (async (_, init) => {
    const body = JSON.parse(String(init?.body));
    sent.push(body.course + '/' + body.coach_mode);
    return new Promise<Response>(resolve => pending.push(resolve));
  }) as typeof fetch;
  try {
    const modes = createCoachModes();
    const a = modes.forCourse('A');
    const first = modes.change('A', 'free');
    expect(a.get()).toBe('free');
    const stale = modes.snapshot();
    const second = modes.change('A', 'strict');
    expect(a.get()).toBe('strict');
    const other = modes.change('B', 'free');
    expect(sent).toEqual(['A/free', 'B/free']);
    pending[1](Response.json({ coach_mode: 'free' }));
    pending[0](Response.json({ coach_mode: 'free' }));
    await Promise.all([first, other]);
    expect(sent[2]).toBe('A/strict');
    pending[2](Response.json({ error: 'failed' }, { status: 500 }));
    await expect(second).rejects.toThrow('failed');
    stale([{ name: 'A', coach_mode: 'strict' } as CourseInfo]);
    expect(a.get()).toBe('free');
    expect(modes.forCourse('B').get()).toBe('free');
    await modes.change('A', 'free');
    expect(sent).toHaveLength(3);
  } finally {
    globalThis.fetch = original;
  }
});

it('does not invalidate in-flight outline reads on coach_mode writes', async () => {
  const original = globalThis.fetch;
  const actions: string[] = [];
  let finish!: (response: Response) => void;
  globalThis.fetch = (async (_, init) => {
    const { action } = JSON.parse(String(init?.body));
    actions.push(action);
    if (actions.length === 1) return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json({ coach_mode: 'free' });
  }) as typeof fetch;
  clearStudyCache();
  try {
    const outline = apiPost('outline', { course: 'A' });
    await Promise.resolve();
    await createCoachModes().change('A', 'free');
    finish(Response.json({ concepts: [] }));
    await outline;
    expect(actions).toEqual(['outline', 'coach_mode']);
  } finally {
    globalThis.fetch = original;
    clearStudyCache();
  }
});
