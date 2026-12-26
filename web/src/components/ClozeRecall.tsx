import { useState } from 'react';
import { ArrowRight, Eye } from 'lucide-react';
import { scoreCloze, type ClozeItem } from '@/lib/clozeEngine';
import { playSound } from '@/lib/prismSound';
import type { Lang, ReviewInput } from '@/lib/types';
import { getLocalTimezone } from '@/lib/utils';
import { submitKey } from '@/lib/studyFlow';
import { ConfidencePicker, useRecallClock } from './RecallControls';
import { StreamMarkdown } from './ui/StreamMarkdown';

/** A fresh instance per attempt prevents a revealed answer leaking into a retest. */
export function ClozeRecall({ item, lang, busy, onSkip, onReview, closedBook = true }: {
  item: ClozeItem;
  lang: Lang;
  busy: boolean;
  closedBook?: boolean;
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
  const assisted = peeked || !closedBook;

  function reveal(indices: number[]) {
    setRevealed(indices);
    setPeeked(true);
    playSound('flip');
  }

  function check() {
    if (busy || !attempted || checked) return;
    const result = scoreCloze(item, responses);
    setChecked(result);
    playSound(result.perfect && !assisted ? 'checkPass' : 'pebble');
  }

  return (
    <div className="study-stack">
      <div className="study-between">
        <span className="study-eyebrow">
          {zh ? `回忆 ${item.answers.length} 个采分点` : `Recall ${item.answers.length} key points`}
        </span>
        {!peeked && !checked && (
          <button type="button" className="study-quiet" disabled={busy} onClick={onSkip}>
            {zh ? '跳过' : 'Skip'}<ArrowRight size={15} />
          </button>
        )}
      </div>
      <StreamMarkdown content={item.prompt} className="study-question" lang={lang} />
      <div className="study-cloze">
        {item.fragments.map((frag, fi) => {
          if (frag.kind === 'text') return <span key={fi}>{frag.text}</span>;
          const i = frag.index;
          const visible = checked !== null || revealed.includes(i);
          return (
            <span key={fi} className="study-cloze-pair">
              <input
                aria-label={(zh ? '填写采分点 ' : 'Answer ') + (i + 1)}
                data-testid={'cloze-input-' + i}
                type="text"
                autoComplete="off"
                spellCheck={false}
                readOnly={busy || checked !== null}
                placeholder={String(i + 1)}
                value={responses[i] ?? ''}
                onChange={event => {
                  const next = responses.slice();
                  next[i] = event.target.value;
                  setResponses(next);
                }}
                onKeyDown={event => {
                  if (!submitKey(event, i !== item.answers.length - 1)) return;
                  event.preventDefault();
                  check();
                }}
              />
              <button
                type="button"
                data-testid={'cloze-blank-' + i}
                data-revealed={visible}
                data-hit={checked?.hits[i]}
                aria-pressed={visible}
                disabled={busy || checked !== null}
                onClick={() => reveal(visible ? revealed.filter(n => n !== i) : [...revealed, i])}
                className="study-quiet"
              >
                {checked ? (checked.hits[i] ? '✓ ' : '✗ ') : ''}
                {visible ? item.answers[i] : (zh ? '揭晓 ' : 'Reveal ') + (i + 1)}
              </button>
            </span>
          );
        })}
      </div>
      {!checked && !peeked && <ConfidencePicker lang={lang} value={confidence} onChange={setConfidence} />}
      {assisted && (
        <span className="study-assistance" role="status">
          {peeked ? zh ? '已看答案，本次不计闭卷通过' : 'Revealed · assisted attempt'
            : zh ? '开卷复习按辅助回忆记录' : 'Open-book review counts as assisted'}
        </span>
      )}
      <div className="study-between">
        {checked ? (
          <strong role="status" className="study-score" data-perfect={checked.perfect && !assisted}>
            {checked.correct}/{checked.total} · {checked.score}%
          </strong>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              className="study-quiet"
              onClick={() => reveal(item.answers.map((_, i) => i))}
            >
              <Eye size={15} />{zh ? '全部揭晓' : 'Reveal all'}
            </button>
            <button
              type="button"
              disabled={busy || !attempted}
              data-testid="cloze-check"
              onClick={check}
              className="study-primary"
            >
              {zh ? '核对填空' : 'Check answers'}
            </button>
          </>
        )}
        {(checked || peeked) && (
          <div className="study-row">
            {([
              [1, '再来', 'Again'],
              [3, '不确定', 'Hard'],
              [4, '掌握', 'Good'],
            ] as const).filter(([level]) => level === 1 || (!assisted && checked?.perfect)).map(([level, zhLabel, enLabel]) => (
              <button
                key={level}
                type="button"
                data-testid={`cloze-rate-${level}`}
                disabled={busy}
                onClick={() => onReview({
                  card_id: item.cardId,
                  mastery_level: level,
                  closed_book: Boolean(checked?.perfect && !assisted),
                  peeked_answer: peeked,
                  uncertain: level === 3,
                  timezone: getLocalTimezone(),
                  duration_ms: clock.milliseconds(),
                  ...(checked && !peeked && { recall_score: checked.correct / checked.total }),
                  ...(checked && !peeked && confidence !== null && { confidence }),
                })}
                className={level === 4 ? 'study-primary' : 'study-secondary'}
              >
                {zh ? zhLabel : enLabel}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
