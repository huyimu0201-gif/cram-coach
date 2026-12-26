import { useLayoutEffect } from 'react';
import type { createStore } from './workspaceStore';
import type { createRecallClock } from './recallClock';
import type { prepareRetest } from './antiFakeMastery';

interface Options {
  type: 'practice' | 'tutor';
  course: string;
  /** undefined while loading, null once the server confirms no attempt is open. */
  attempt: string | null | undefined;
  store: ReturnType<typeof createStore<string>>;
  clock: ReturnType<typeof createRecallClock>;
  mapping?: ReturnType<typeof prepareRetest>;
}

/** Only persist unsubmitted text in this tab. Save original choice labels so
 * remapping on a later visit cannot change the meaning of a selected option. */
export function useAttemptDraft({ type, course, attempt, store, clock, mapping }: Options) {
  useLayoutEffect(() => {
    if (attempt === undefined || !course) return;
    const key = (type === 'practice' ? 'cc_draft_' : 'cc_tutor_draft_') + course;
    try {
      if (attempt === null) {
        sessionStorage.removeItem(key);
        return;
      }
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const value = JSON.parse(raw);
        if (value?.course === course && value.attempt === attempt && typeof value.text === 'string') {
          if (!store.get()) {
            store.set(mapping ? mapping.toDisplay(value.text) : value.text);
            const ms = value.elapsed;
            if (Number.isSafeInteger(ms) && ms > 0 && ms < 86_400_000) clock.reset(ms);
          }
        } else sessionStorage.removeItem(key);
      }
    } catch { /* Private browsing may disable storage. */ }
    return store.subscribe(() => {
      try {
        const draft = store.get();
        if (draft) {
          const text = mapping ? mapping.toOriginal(draft) : draft;
          sessionStorage.setItem(key, JSON.stringify({ course, attempt, text, elapsed: clock.milliseconds() }));
        } else sessionStorage.removeItem(key);
      } catch { /* Keep the in-memory answer usable on quota failure. */ }
    });
  }, [type, course, attempt, store, clock, mapping]);
}
