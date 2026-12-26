import { describe, expect, it } from 'bun:test';
import { gateControls, gatePlaceholder, problemStages } from '../stepwise';
import type { TutorSession } from '../types';

const session: TutorSession = {
  id: 1, course: 'Demo', concept_id: 2, current_step: 1, hint_tier: 0,
  mode: 'interactive', feynman_score: null, status: 'active', created_at: '', updated_at: '',
};
const first = { session, flow: 'problem_first' as const, tutor_mode: 'gated' as const };

describe('Stepwise tutor controls', () => {
  it('keeps all three original gates private until the server permits a reveal', () => {
    expect(problemStages.map((p) => p.id)).toEqual(['intuition', 'setup', 'solve', 'variant', 'graded']);
    for (const phase of ['intuition', 'setup', 'solve']) {
      expect(gateControls({ ...first, phase })).toEqual({
        waiting: true, canSpeedrun: false, canReveal: false, canHint: true,
      });
      expect(gatePlaceholder(phase, true)).not.toEqual(gatePlaceholder(phase, false));
    }
    const used = { ...first, session: { ...session, hint_tier: 2 }, can_reveal_step: true };
    expect(gateControls(used)).toMatchObject({ canReveal: true, canHint: false });
  });

  it('honours availability on resume and never re-opens a completed speedrun', () => {
    const available = { ...first, speedrun_available: true };
    expect(gateControls(available).canSpeedrun).toBe(true);
    for (const state of [
      null,
      { ...available, session: { ...session, status: 'completed' as const } },
      { ...available, session: { ...session, current_step: 2 } },
      { ...available, flow: 'concept' as const },
      { ...available, tutor_mode: 'speedrun' as const },
    ]) {
      expect(gateControls(state)).toMatchObject({ canSpeedrun: false, waiting: false });
    }
  });
});
