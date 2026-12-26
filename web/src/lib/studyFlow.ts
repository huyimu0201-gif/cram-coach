import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { PracticeState, TutorResponse, TutorTurn } from './types';

export type PracticeFocusPlan = {
  questionId: number;
  firstStepOnly: boolean;
  minutes: number;
  remaining: number;
};

export function planCheckpoint(plan: PracticeFocusPlan | null | undefined, state: PracticeState | null) {
  if (!plan || !state?.id || state.id !== plan.questionId || !state.step) return null;
  // The first explicit Next advances reading to the keywords step.
  return { ...plan, ready: state.step >= (plan.firstStepOnly ? 2 : 5) };
}

export function submitKey(event: ReactKeyboardEvent, multiline = true) {
  return event.key === 'Enter' && !event.defaultPrevented && !event.repeat &&
    !event.nativeEvent.isComposing && event.keyCode !== 229 && !event.altKey && !event.shiftKey &&
    (!multiline || event.metaKey || event.ctrlKey);
}

// Only convert consecutive, unambiguous choices to buttons. Never split
// a paragraph on an isolated letter or discard its original punctuation.
export function choiceRows(options: string) {
  const parts = Array.from(options.matchAll(/(?:^|\s+)([A-H])([ \t]*[.、．)）:：][ \t]*)/g));
  if (parts.length < 2 || options.slice(0, parts[0].index).trim()) return [];
  const choices = parts.map((part, i) => ({
    letter: part[1],
    label: part[1] + part[2].trim(),
    text: options.slice(part.index! + part[0].length, parts[i + 1]?.index).trim(),
  }));
  return choices.some(({ letter, text }, i) => letter !== 'ABCDEFGH'[i] || !text) ? [] : choices;
}

/** Pair a bare choice with its visible text for post-grade comparison. */
export function choiceText(answer: string, options: string) {
  if (!/^[A-H]{1,8}$/i.test(answer.trim())) return answer;
  const choices = choiceRows(options);
  const selected = [...answer.trim().toUpperCase()].map(letter => choices.find(c => c.letter === letter));
  if (selected.some(item => !item)) return answer;
  return selected.map(item => `${item!.label} ${item!.text}`).join('\n');
}

// Keep mathematical variables (A/B etc.) in setup lines and remap only
// the submitted answer field. This mirrors prepareRetest.toOriginal.
export function displayResponse(state: PracticeState, toDisplay: (text: string) => string) {
  const lines = state.line_grades?.map(line => line.text).join('\n') ?? '';
  return toDisplay(lines || state.transcript || '');
}

export function displayWording(state: PracticeState, toDisplay: (text: string) => string) {
  const text = state.exam_sentence;
  const key = state.answer;
  const mapped = toDisplay(key);
  if (!text || !key || key === mapped) return text;
  // Only the final answer immediately before its citation is a choice.
  const end = state.cite && text.endsWith(state.cite) ? text.length - state.cite.length : text.length;
  const start = text.lastIndexOf(key, end - 1);
  if (start < 0 || !/^[。.\s]*$/.test(text.slice(start + key.length, end))) return text;
  return text.slice(0, start) + mapped + text.slice(start + key.length);
}

function latestPromptIndex(turns: TutorTurn[], phase?: string) {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].kind === 'check_prompt' && turns[i].meta?.phase === phase) return i;
  }
  return -1;
}

/** Slice only public turns. Earlier work is available on demand while the
 * current problem, latest prompt and current hints remain in reading order. */
export function lessonTranscript(tutor: TutorResponse) {
  const { turns, phase, flow } = tutor;
  if (flow !== 'problem_first') {
    const start = turns.findIndex(turn => turn.step === tutor.session.current_step);
    return {
      history: start > 0 ? turns.slice(0, start) : [],
      visible: start > 0 ? turns.slice(start) : turns,
      worked: [] as TutorTurn[],
    };
  }
  const promptIndex = latestPromptIndex(turns, phase);
  const history: TutorTurn[] = [];
  const visible: TutorTurn[] = [];
  const worked: TutorTurn[] = [];
  for (const [i, turn] of turns.entries()) {
    const kind = turn.meta?.phase;
    if (kind === 'question' || kind === 'keywords') continue;
    if (kind === 'formula' || kind === 'derivation' || kind === 'worked_answer') {
      worked.push(turn);
    } else if (phase === 'graded' || (promptIndex >= 0 && i < promptIndex)) {
      history.push(turn);
    } else if (phase !== 'variant' || turn.kind !== 'check_prompt') {
      visible.push(turn);
    }
  }
  return { history, visible, worked };
}

export function wasAssisted(tutor: TutorResponse) {
  if (tutor.flow !== 'problem_first') return false;
  // The transfer task has separate evidence from the original.
  const variant = tutor.phase === 'variant' || tutor.phase === 'graded';
  return (!variant && tutor.tutor_mode === 'speedrun') || tutor.turns.some(turn =>
    turn.step === (variant ? 2 : 1) && (turn.kind === 'hint' || turn.kind === 'followup'),
  );
}
