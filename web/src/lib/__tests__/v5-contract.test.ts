import { describe, expect, it } from 'bun:test';
import { ApiError, MockSaveQueue } from '../api';
import {
  detectSectionTone,
  formatNumberParts,
  interleaveInlineMedia,
  isConceptValidForCourse,
  isOnboardingDone,
  markDemoCourse,
  markOnboardingDone,
  matchesMemoryFilter,
  readDemoCourses,
  readSubmittedExams,
  removeSubmittedExam,
  resetOnboardingDone,
  resolveTutorCompletionOutcome,
  shouldPreserveTutorDraft,
  unmarkDemoCourse,
  upsertSubmittedExam,
  validateBlueprintDraft,
} from '../v5Helpers';
import type { MockExam, TutorResponse } from '../types';
import { decodeMermaidEntities } from '../../components/ui/StrictMermaidDiagram';
import { getMotionTransition, solveSpring } from '../prismMotion';
import { OVERLAY_Z_ORDER } from '../overlayStack';
import { computeOrbitFrame } from '../../components/ui/ThinkingOrbCanvas';

describe('P0-02 MockSaveQueue strict failure tracking', () => {
  it('tracks sequential revisions and blocks flush when a save fails', async () => {
    const originalFetch = globalThis.fetch;
    let call = 0;
    globalThis.fetch = (async () => {
      call++;
      if (call === 1) {
        return new Response(JSON.stringify({ exam_id: 7, item_id: 1, revision: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'Answer too long' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    try {
      const q = new MockSaveQueue(0);
      const ok1 = await q.enqueue({ course: 'Atlas', exam_id: 7, item_id: 1, student_answer: 'C' });
      expect(ok1).toBe(true);
      expect(q.getRevision()).toBe(1);

      const ok2 = await q.enqueue({
        course: 'Atlas',
        exam_id: 7,
        item_id: 2,
        student_answer: 'x'.repeat(12001),
      });
      expect(ok2).toBe(false);
      expect(q.hasFailedItems()).toBe(true);

      const flushed = await q.flush();
      expect(flushed.ok).toBe(false);
      expect(flushed.failedItemIds).toEqual([2]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('P2-01 StrictMermaidDiagram decodeMermaidEntities', () => {
  it('preserves math comparisons like a < b > c without stripping middle text', () => {
    expect(decodeMermaidEntities('a #60; b #62; c')).toBe('a < b > c');
    expect(decodeMermaidEntities('#quot;矩形面积#quot;')).toBe('"矩形面积"');
    expect(decodeMermaidEntities('x #60; 0 且 y #62; 1')).toBe('x < 0 且 y > 1');
  });
});

describe('inline_media after_line interleaving', () => {
  it('places 0 before line 1, k after line k, preserves order, appends overflow', () => {
    const res = interleaveInlineMedia('line 1\nline 2\nline 3', [
      { media_id: 10, kind: 'question', page_id: 1, after_line: 0, mime: 'image/png', width: 100, height: 80 },
      { media_id: 11, kind: 'formula', page_id: 1, after_line: 0, mime: 'image/png', width: 100, height: 80 },
      { media_id: 12, kind: 'lecture', page_id: 2, after_line: 2, mime: 'image/png', width: 100, height: 80 },
      { media_id: 13, kind: 'answer', page_id: 3, after_line: 99, mime: 'image/png', width: 100, height: 80 },
    ]);
    expect(res.mediaBefore.map((m) => m.media_id)).toEqual([10, 11]);
    expect(res.lines[0].mediaAfter).toEqual([]);
    expect(res.lines[1].mediaAfter.map((m) => m.media_id)).toEqual([12]);
    expect(res.lines[2].mediaAfter).toEqual([]);
    expect(res.mediaOverflow.map((m) => m.media_id)).toEqual([13]);
  });
});

describe('P1-07 validateBlueprintDraft strict integer validation', () => {
  it('rejects decimals, zeros, and out-of-range totals', () => {
    expect(validateBlueprintDraft([{ type: 'choice', count: '1.5', points: '20' }]).valid).toBe(false);
    expect(validateBlueprintDraft([{ type: 'short', count: '1', points: '20.5' }]).valid).toBe(false);
    expect(validateBlueprintDraft([{ type: 'short', count: '0', points: '10' }]).valid).toBe(false);
    expect(validateBlueprintDraft([{ type: 'short', count: '101', points: '1' }]).valid).toBe(false);
    expect(validateBlueprintDraft([{ type: 'short', count: '1', points: '10080' }]).valid).toBe(false);
  });

  it('accepts valid integer blueprint groups and sums accurately', () => {
    const res = validateBlueprintDraft([
      { type: 'choice', count: '1', points: '20' },
      { type: 'calculation', count: '1', points: '35' },
      { type: 'short', count: '1', points: '45' },
    ]);
    expect(res.valid).toBe(true);
    expect(res.totalCount).toBe(3);
    expect(res.totalPoints).toBe(100);
  });
});

describe('ApiError 423 exam_locked detection', () => {
  it('exposes isExamLocked and lockedExam payload', () => {
    const lock = { exam_id: 9, mode: 'closed' as const, deadline: '2030-01-01T01:00:00+00:00', remaining_seconds: 1800 };
    const err = new ApiError('exam_locked', 423, { error: 'exam_locked', locked: true, exam: lock });
    expect(err.isExamLocked).toBe(true);
    expect(err.lockedExam).toEqual(lock);
  });
});

describe('P2-04 matchesMemoryFilter', () => {
  it('filters active and mastered states strictly', () => {
    expect(matchesMemoryFilter({ mastered: true }, 'active')).toBe(false);
    expect(matchesMemoryFilter({ mastered: false }, 'active')).toBe(true);
    expect(matchesMemoryFilter({ mastered: true }, 'mastered')).toBe(true);
    expect(matchesMemoryFilter({ mastered: false }, 'mastered')).toBe(false);
    expect(matchesMemoryFilter({ mastered: true }, 'all')).toBe(true);
  });
});

describe('NumberFlow & Lens section helpers', () => {
  it('formats number parts cleanly', () => {
    const parts = formatNumberParts(1234, { locales: 'en-US' });
    expect(parts.map((p) => p.value).join('')).toBe('1,234');
  });

  it('classifies epistemic markers accurately', () => {
    expect(detectSectionTone('🟡 生活化类比')).toBe('extra');
    expect(detectSectionTone('⚠️ 以下为模型推断')).toBe('inferred');
    expect(detectSectionTone('本课原页推导')).toBe('grounded');
  });
});

describe('Step 3B · Physics, Overlay Stack & ThinkingOrb', () => {
  it('solveSpring returns deterministic bounded timing and easing', () => {
    const a = solveSpring('snappy');
    const b = solveSpring('snappy');
    expect(a.durationMs).toBeGreaterThan(0);
    expect(a.durationMs).toBeLessThanOrEqual(2400);
    expect(a.easing).toBe(b.easing);
    expect(a.durationMs).toBe(b.durationMs);
  });

  it('getMotionTransition zeroes duration when off or OS reduced', () => {
    expect(getMotionTransition('snappy', 'off', false)).toEqual({ duration: 0 });
    expect(getMotionTransition('gentle', 'standard', true)).toEqual({ duration: 0 });
    const std = getMotionTransition('snappy', 'standard', false);
    expect('type' in std && std.type === 'spring').toBe(true);
    const subtle = getMotionTransition('snappy', 'subtle', false);
    expect('duration' in subtle && subtle.duration === 0.15).toBe(true);
  });

  it('OVERLAY_Z_ORDER preserves strict non-overlapping hierarchy', () => {
    expect(OVERLAY_Z_ORDER.drawer).toBeLessThan(OVERLAY_Z_ORDER.modal);
    expect(OVERLAY_Z_ORDER.modal).toBeLessThan(OVERLAY_Z_ORDER['little-tutor']);
    expect(OVERLAY_Z_ORDER['little-tutor']).toBeLessThan(OVERLAY_Z_ORDER.island);
    expect(OVERLAY_Z_ORDER.island).toBeLessThan(OVERLAY_Z_ORDER['lens-runner']);
    expect(OVERLAY_Z_ORDER['lens-runner']).toBeLessThan(OVERLAY_Z_ORDER['source-page']);
    expect(OVERLAY_Z_ORDER['source-page']).toBeLessThan(OVERLAY_Z_ORDER['command-palette']);
    expect(OVERLAY_Z_ORDER['command-palette']).toBeLessThan(OVERLAY_Z_ORDER.lightbox);
    expect(OVERLAY_Z_ORDER.lightbox).toBeLessThan(OVERLAY_Z_ORDER.toast);
  });

  it('computeOrbitFrame yields finite, positive-radius, z-sorted dots', () => {
    const frame = computeOrbitFrame(28, 1.25);
    expect(frame.dots.length).toBeGreaterThan(50);
    for (let i = 0; i < frame.dots.length; i++) {
      const d = frame.dots[i];
      expect(Number.isFinite(d.x)).toBe(true);
      expect(Number.isFinite(d.y)).toBe(true);
      expect(Number.isFinite(d.z)).toBe(true);
      expect(d.r).toBeGreaterThan(0);
      if (i > 0) {
        expect(d.z).toBeGreaterThanOrEqual(frame.dots[i - 1].z);
      }
    }
  });
});

function makeTutorBase(overrides: Partial<TutorResponse> = {}): TutorResponse {
  return {
    session: {
      id: 1,
      course: 'Atlas',
      concept_id: 3,
      mode: 'interactive',
      current_step: 5,
      hint_tier: 0,
      feynman_score: null,
      status: 'completed',
      created_at: '2026-12-25 00:00:00',
      updated_at: '2026-12-25 00:00:00',
    },
    turns: [],
    step_name: 'graded',
    pages: [1],
    truncated: false,
    practice_unlocked: true,
    ...overrides,
  };
}

describe('V5-07 resolveTutorCompletionOutcome', () => {
  it('never marks a 0-score or passed=false problem_first variant as passed', () => {
    const failedZero = makeTutorBase({
      flow: 'problem_first',
      passed: false,
      grading: {
        score: 0,
        passed: false,
        feedback: ['wrong'],
        lines: [],
        response: '21',
        media_id: null,
      },
    });
    expect(resolveTutorCompletionOutcome(failedZero)).toEqual({
      status: 'failed',
      isProblemFirst: true,
      score: 0,
      label: 'variant',
    });

    const partial = makeTutorBase({
      flow: 'problem_first',
      grading: {
        score: 60,
        feedback: ['partial'],
        lines: [],
        response: '20',
        media_id: null,
      },
    });
    expect(resolveTutorCompletionOutcome(partial).status).toBe('failed');
  });

  it('marks 100-score or passed=true variant and passed feynman gate as passed', () => {
    const passedVariant = makeTutorBase({
      flow: 'problem_first',
      passed: true,
      grading: {
        score: 100,
        passed: true,
        feedback: ['ok'],
        lines: [],
        response: '20',
        media_id: null,
      },
    });
    expect(resolveTutorCompletionOutcome(passedVariant).status).toBe('passed');

    const passedFeynman = makeTutorBase({
      flow: 'concept',
      turns: [
        {
          id: 9,
          session_id: 1,
          step: 5,
          role: 'assistant',
          kind: 'feynman_eval',
          content: 'good',
          created_at: '2026-12-25 00:00:00',
          meta: { score: 9, passed: true },
        },
      ],
    });
    expect(resolveTutorCompletionOutcome(passedFeynman)).toEqual({
      status: 'passed',
      isProblemFirst: false,
      score: 9,
      label: 'feynman',
    });
  });

  it('returns active while session is not completed', () => {
    const active = makeTutorBase({
      session: { ...makeTutorBase().session, status: 'active' },
    });
    expect(resolveTutorCompletionOutcome(active).status).toBe('active');
  });
});

describe('V5-01 shouldPreserveTutorDraft', () => {
  it('preserves draft on error, code, keep_draft, or null result', () => {
    expect(shouldPreserveTutorDraft(null)).toBe(true);
    expect(shouldPreserveTutorDraft(undefined)).toBe(true);
    expect(shouldPreserveTutorDraft(makeTutorBase({ error: 'handwriting_requires_job' }))).toBe(true);
    expect(shouldPreserveTutorDraft(makeTutorBase({ code: 'vision_unavailable' }))).toBe(true);
    expect(shouldPreserveTutorDraft(makeTutorBase({ keep_draft: true }))).toBe(true);
    expect(shouldPreserveTutorDraft(makeTutorBase())).toBe(false);
  });
});

describe('V5-06 isConceptValidForCourse', () => {
  it('rejects stale concept IDs from other courses or empty outlines', () => {
    expect(isConceptValidForCourse('NewCourse', 8, null)).toBe(false);
    expect(
      isConceptValidForCourse('NewCourse', 8, {
        concepts: [
          {
            id: 1,
            course: 'NewCourse',
            chapter: 'ch1',
            title: 'T',
            stars: 3,
            prereqs: [],
            assessment: 0,
            mastery: 0,
            active: 1,
            origin: 'source',
            mastery_level: null,
            question_count: 1,
            has_card: 0,
            core: true,
          },
        ],
        daily_hours: 2,
        days: 5,
        emergency: false,
        plan: [],
        plan_more: false,
      }),
    ).toBe(false);

    expect(
      isConceptValidForCourse('NewCourse', 1, {
        concepts: [
          {
            id: 1,
            course: 'NewCourse',
            chapter: 'ch1',
            title: 'T',
            stars: 3,
            prereqs: [],
            assessment: 0,
            mastery: 0,
            active: 1,
            origin: 'source',
            mastery_level: null,
            question_count: 1,
            has_card: 0,
            core: true,
          },
        ],
        daily_hours: 2,
        days: 5,
        emergency: false,
        plan: [],
        plan_more: false,
      }),
    ).toBe(true);
  });
});

describe('V5-05 submitted exam history & onboarding helpers', () => {
  it('persists, deduplicates, orders, and removes submitted exam reports', () => {
    const store = new Map<string, string>();
    const prevLS = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });

    try {
      const mkExam = (id: number, score: number): MockExam => ({
        exam_id: id,
        course: 'Atlas',
        title: `Exam ${id}`,
        mode: 'closed',
        duration_min: 60,
        total_points: 100,
        status: 'submitted',
        started_at: '2026-12-25T00:00:00+00:00',
        submitted_at: '2026-12-25T00:30:00+00:00',
        score,
        revision: 2,
        report: {
          score,
          total_points: 100,
          chapters: {},
          mistake_counts: {},
          review_count: 0,
          model_items: 0,
          dispute_count: 1,
        },
        items: [],
        deadline: '2026-12-25T01:00:00+00:00',
        remaining_seconds: 0,
      });

      upsertSubmittedExam(mkExam(1, 0));
      upsertSubmittedExam(mkExam(2, 85));
      upsertSubmittedExam(mkExam(1, 50));
      const list = readSubmittedExams('Atlas');
      expect(list.map((e) => e.exam_id)).toEqual([1, 2]);
      expect(list[0].score).toBe(50);

      removeSubmittedExam('Atlas', 1);
      expect(readSubmittedExams('Atlas').map((e) => e.exam_id)).toEqual([2]);

      resetOnboardingDone();
      expect(isOnboardingDone()).toBe(false);
      markOnboardingDone();
      expect(isOnboardingDone()).toBe(true);

      markDemoCourse('Atlas');
      markDemoCourse('Atlas');
      expect(readDemoCourses()).toEqual(['Atlas']);
      unmarkDemoCourse('Atlas');
      expect(readDemoCourses()).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevLS,
      });
    }
  });
});
