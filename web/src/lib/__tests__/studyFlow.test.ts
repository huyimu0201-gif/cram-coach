import { describe, expect, it } from 'bun:test';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { prepareRetest } from '../antiFakeMastery';
import { shortcutFor } from '../shortcuts';
import {
  choiceRows, choiceText, displayResponse, displayWording, lessonTranscript, planCheckpoint,
  submitKey, wasAssisted,
} from '../studyFlow';
import type { PracticeState, TutorResponse, TutorTurn } from '../types';

function turn(kind: TutorTurn['kind'], phase: string, step = 1): TutorTurn {
  return { kind, step, meta: { phase } } as TutorTurn;
}

const gated = {
  flow: 'problem_first',
  phase: 'setup',
  turns: [
    turn('teach', 'question'),
    turn('teach', 'keywords'),
    turn('check_prompt', 'intuition'),
    turn('student_reply', 'intuition'),
    turn('check_prompt', 'setup'),
    turn('hint', 'setup'),
  ],
} as TutorResponse;

describe('lesson transcript', () => {
  it('shows only the latest prompt and its hints, keeping earlier work in history', () => {
    const { visible, worked, history } = lessonTranscript(gated);
    expect(visible.map(t => t.kind)).toEqual(['check_prompt', 'hint']);
    expect(history.map(t => t.meta.phase)).toEqual(['intuition', 'intuition']);
    expect(worked).toHaveLength(0);
    expect(wasAssisted(gated)).toBe(true);
  });

  it('separates the worked answer from transfer work and assistance', () => {
    const variant = {
      ...gated,
      tutor_mode: 'speedrun' as const,
      phase: 'variant',
      turns: [
        ...gated.turns, turn('teach', 'formula'), turn('reveal', 'worked_answer'),
        turn('check_prompt', 'variant', 2),
      ],
    };
    expect(wasAssisted(variant)).toBe(false);
    expect(lessonTranscript(variant).visible).toHaveLength(0);
    expect(lessonTranscript(variant).worked.map(t => t.meta.phase)).toEqual(['formula', 'worked_answer']);
    variant.turns.push(turn('hint', 'variant', 2));
    expect(wasAssisted(variant)).toBe(true);
    const grade = lessonTranscript({ ...variant, phase: 'graded' });
    expect(grade.visible).toHaveLength(0);
    expect(grade.history.at(-1)?.kind).toBe('hint');
  });

  it('continues to read step-based concept sessions', () => {
    const concept = {
      flow: 'concept',
      session: { current_step: 2 },
      turns: [turn('teach', ''), turn('teach', '', 2), turn('check_prompt', '', 2)],
    } as TutorResponse;
    expect(lessonTranscript(concept).history).toHaveLength(1);
    expect(lessonTranscript(concept).visible).toHaveLength(2);
  });
});

describe('limited practice', () => {
  it('requires the matching question and an explicit transition to finish each plan item', () => {
    const plan = { questionId: 3, firstStepOnly: true, minutes: 2, remaining: 1 };
    const state = (step: number) => ({ id: 3, step }) as PracticeState;
    expect(planCheckpoint(plan, null)).toBeNull();
    expect(planCheckpoint(plan, state(0))).toBeNull();
    expect(planCheckpoint(plan, { ...state(5), id: 4 })).toBeNull();
    expect(planCheckpoint(plan, state(1))?.ready).toBe(false);
    expect(planCheckpoint(plan, state(2))?.ready).toBe(true);
    const full = { ...plan, firstStepOnly: false, remaining: 0 };
    expect(planCheckpoint(full, state(4))?.ready).toBe(false);
    expect(planCheckpoint(full, state(5))?.ready).toBe(true);
    expect(planCheckpoint(full, state(6))?.remaining).toBe(0);
  });
});

describe('choice retests', () => {
  const options = 'A. 8 B. 12 C. 16 D. 24';
  const retest = prepareRetest(options, {
    qid: 2, retest_at: '2026-01-01T00:00:00Z', closed_book_passes: 1,
  }, Date.UTC(2026, 0, 2));
  it('avoids turning ambiguous paragraphs into clickable choices', () => {
    expect(choiceRows('The angle A. B. is known')).toEqual([]);
    expect(choiceRows('A. a C. c')).toEqual([]);
    expect(choiceRows('A. B. C.')).toEqual([]);
    expect(choiceRows('A. 1\nB. 2')).toHaveLength(2);
    expect(choiceText('B', 'A. 1\nB. 2')).toBe('B. 2');
    expect(choiceText('B/C', 'A. 1\nB. 2')).toBe('B/C');
  });
  it('maps the final response and exam wording back to displayed letters, preserving variables', () => {
    const mapped = retest.toDisplay('C');
    expect(mapped).not.toBe('C');
    const state = {
      answer: 'C',
      cite: '(workbook p.2)',
      exam_sentence: 'Based on C=A+B, the answer is C. (workbook p.2)',
      line_grades: [{ text: 'C=A+B' }, { text: 'C' }],
    } as PracticeState;
    expect(displayResponse(state, retest.toDisplay)).toBe('C=A+B\n' + mapped);
    expect(displayWording(state, retest.toDisplay)).toBe(`Based on C=A+B, the answer is ${mapped}. (workbook p.2)`);
    expect(choiceText(mapped, retest.options)).toBe(mapped + '. 16');
    expect(retest.toOriginal(mapped)).toBe('C');
  });
});

describe('study keyboard', () => {
  it('keeps Enter available to IME and multiline answers', () => {
    const enter = { key: 'Enter', ctrlKey: false, metaKey: false, nativeEvent: {} } as ReactKeyboardEvent;
    expect(submitKey(enter)).toBe(false);
    expect(submitKey(enter, false)).toBe(true);
    expect(submitKey({ ...enter, ctrlKey: true })).toBe(true);
    expect(submitKey({ ...enter, metaKey: true })).toBe(true);
    expect(submitKey({ ...enter, ctrlKey: true, repeat: true })).toBe(false);
    expect(submitKey({ ...enter, ctrlKey: true, keyCode: 229 })).toBe(false);
    expect(submitKey({ ...enter, nativeEvent: { isComposing: true } as KeyboardEvent }, false)).toBe(false);
  });
  it('accepts all six rating keys outside editable controls', () => {
    for (const key of '012345') {
      expect(shortcutFor({ key } as KeyboardEvent)).toBe(key);
      expect(shortcutFor({ key, target: { isContentEditable: true } } as unknown as KeyboardEvent)).toBeUndefined();
    }
  });
});
