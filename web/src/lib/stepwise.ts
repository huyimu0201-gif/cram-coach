import type { TutorResponse } from './types';

export const problemStages = [
  { id: 'intuition', zh: '1 原理', en: '1 Rule' },
  { id: 'setup', zh: '2 设定', en: '2 Setup' },
  { id: 'solve', zh: '3 求解', en: '3 Solve' },
  { id: 'variant', zh: '4 变式', en: '4 Variant' },
  { id: 'graded', zh: '5 核分', en: '5 Grade' },
] as const;

type GateState = Pick<TutorResponse,
  'flow' | 'phase' | 'tutor_mode' | 'speedrun_available' | 'can_reveal_step' | 'session'>;

/** Treat the server's session and availability as authoritative, including on resume. */
export function gateControls(tutor: GateState | null) {
  const waiting = Boolean(
    tutor?.flow === 'problem_first' &&
    tutor.session.status === 'active' &&
    tutor.session.current_step === 1 &&
    tutor.tutor_mode === 'gated',
  );
  return {
    waiting,
    canSpeedrun: waiting && tutor?.speedrun_available === true,
    canReveal: !waiting || tutor?.can_reveal_step === true,
    canHint: (tutor?.session.hint_tier ?? 0) < 2,
  };
}

export function gatePlaceholder(phase: string | undefined, zh: boolean) {
  if (phase === 'setup') {
    return zh ? '写出代入式或对应的关键条件…' : 'Substitute the givens or identify a key condition…';
  }
  if (phase === 'solve') {
    return zh ? '写出你的结论，可逐行补充步骤…' : 'Give your conclusion and any supporting steps…';
  }
  return zh ? '写出起始公式或判断依据…' : 'Start with a formula or principle…';
}
