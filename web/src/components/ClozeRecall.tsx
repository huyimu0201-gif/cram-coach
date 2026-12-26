import { useState } from 'react';
import { scoreCloze, type ClozeItem } from '@/lib/clozeEngine';
import { playSound } from '@/lib/prismSound';
import type { Lang, ReviewInput } from '@/lib/types';
import { cn, getLocalTimezone } from '@/lib/utils';
import { ConfidencePicker, useRecallClock } from './RecallControls';
import { StreamMarkdown } from './ui/StreamMarkdown';

/** A fresh instance per attempt prevents a revealed answer leaking into a retest. */
export function ClozeRecall({ item, lang, busy, onSkip, onReview }: {
  item: ClozeItem;
  lang: Lang;
  busy: boolean;
  onSkip: () => void;
  onReview: (input: ReviewInput) => void;
}) {
  const [responses, setResponses] = useState<string[]>([]);
  const [revealed, setRevealed] = useState<number[]>([]);
  const [peeked, setPeeked] = useState(false);
  const [checked, setChecked] = useState<ReturnType<typeof scoreCloze> | null>(null);
  const [confidence, setConfidence] = useState<number | null>(null);
  const clock = useRecallClock(!checked && !peeked && !busy);
  const zh = lang === 'zh';
  const attempted = responses.some(x => x?.trim());

  function reveal(indices: number[]) {
    setRevealed(indices);
    setPeeked(true);
    playSound('flip');
  }

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/75 p-5 space-y-4">
      <div className="cc-reading-column text-sm font-semibold text-[var(--ink)] leading-relaxed">
        <StreamMarkdown content={item.prompt} lang={lang} />
      </div>
      <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-4 text-sm leading-loose cc-reading-column">
        {item.fragments.map((frag, fi) => {
          if (frag.kind === 'text') return <span key={fi}>{frag.text}</span>;
          const i = frag.index;
          const visible = checked !== null || revealed.includes(i);
          return (
            <span key={fi} className="inline-flex flex-wrap gap-1 items-center max-w-full align-middle">
              <input
                aria-label={(zh ? '填写采分点 ' : 'Answer ') + (i + 1)}
                data-testid={'cloze-input-' + i}
                type="text" autoComplete="off" spellCheck={false}
                disabled={busy || checked !== null}
                className="w-32 max-w-full rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-sm"
                value={responses[i] ?? ''}
                onChange={event => {
                  const next = responses.slice();
                  next[i] = event.target.value;
                  setResponses(next);
                }}
              />
              <button
                type="button"
                data-testid={'cloze-blank-' + i}
                data-revealed={visible ? 'true' : 'false'}
                disabled={busy || checked !== null}
                onClick={() => reveal(visible ? revealed.filter(n => n !== i) : [...revealed, i])}
                className="cc-cloze-capsule break-all"
              >
                {checked ? (checked.hits[i] ? '✓ ' : '✗ ') : ''}
                {visible ? item.answers[i] : (zh ? '揭晓 ' : 'Reveal ') + (i + 1)}
              </button>
            </span>
          );
        })}
      </div>
      {!checked && !peeked ? (
        <ConfidencePicker lang={lang} value={confidence} onChange={setConfidence} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {checked ? (
          <span role="status" className="font-semibold">
            {checked.correct}/{checked.total} · {checked.score}%
          </span>
        ) : (
          <>
            <button
              type="button" disabled={busy || !attempted}
              data-testid="cloze-check"
              onClick={() => setChecked(scoreCloze(item, responses))}
              className="rounded-xl bg-[var(--solid)] px-3 py-1.5 font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
            >
              {zh ? '核对填空' : 'Check answers'}
            </button>
            <button
              type="button" disabled={busy}
              onClick={() => reveal(item.answers.map((_, i) => i))}
              className="rounded-xl border border-[var(--line)] px-3 py-1.5 cursor-pointer"
            >
              {zh ? '一键全揭晓' : 'Reveal All'}
            </button>
          </>
        )}
        {peeked ? <span>{zh ? '已看答案，本次不计闭卷通过' : 'Revealed · assisted attempt'}</span> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--line)]/60">
        <button
          type="button" disabled={busy || peeked || checked !== null} onClick={onSkip}
          className="rounded-xl border border-[var(--line)] px-3.5 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
        >
          {zh ? '跳过下一张 →' : 'Skip →'}
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            [1, '再来', 'Again', 'cc-badge-danger'],
            [3, '不确定', 'Hard', 'cc-badge-warn'],
            [4, '秒记住', 'Good', 'cc-badge-good'],
          ] as const).map(([level, zhLabel, enLabel, cls]) => (
            <button
              key={level}
              type="button"
              disabled={busy || (attempted && !checked && !peeked) || (level > 1 && (peeked || !checked?.perfect))}
              onClick={() => onReview({
                card_id: item.cardId,
                mastery_level: level,
                closed_book: Boolean(checked?.perfect && !peeked),
                peeked_answer: peeked,
                uncertain: level === 3,
                timezone: getLocalTimezone(),
                duration_ms: clock.milliseconds(),
                ...(checked && !peeked && { recall_score: checked.correct / checked.total }),
                ...(checked && !peeked && confidence !== null && { confidence }),
              })}
              className={cn('rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50', cls)}
            >
              {zh ? zhLabel : enLabel}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
