import { useEffect, useState } from 'react';
import { createRecallClock } from '@/lib/recallClock';
import type { Lang } from '@/lib/types';
import { cn } from '@/lib/utils';

export function useRecallClock(active: boolean) {
  const [clock] = useState(() => createRecallClock());
  useEffect(() => {
    if (!active) return;
    const update = () => document.hidden ? clock.pause() : clock.resume();
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      clock.pause();
      document.removeEventListener('visibilitychange', update);
    };
  }, [active, clock]);
  return clock;
}

export function ConfidencePicker({ lang, value, onChange }: {
  lang: Lang;
  value: number | null;
  onChange: (confidence: number | null) => void;
}) {
  return (
    <fieldset className="flex flex-wrap items-center gap-1.5">
      <legend className="mb-1 text-xs text-[var(--mute)]">
        {lang === 'zh' ? '作答前的把握（可选）' : 'Predicted chance of success (optional)'}
      </legend>
      {[0, 0.25, 0.5, 0.75, 1].map(chance => (
        <button
          key={chance}
          type="button"
          aria-pressed={value === chance}
          onClick={() => onChange(chance === value ? null : chance)}
          className={cn(
            'rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer',
            value === chance
              ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
              : 'border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)]',
          )}
        >
          {Math.round(chance * 100)}%
        </button>
      ))}
    </fieldset>
  );
}
