import { useRef, useState, type ReactNode } from 'react';
import { pocketEvidence } from '@/lib/recallAnswer';
import { playSound } from '@/lib/prismSound';
import type { Lang, MobileEventInput } from '@/lib/types';
import { getLocalTimezone } from '@/lib/utils';
import { ConfidencePicker, useRecallClock } from './RecallControls';

type Attempt = ReturnType<typeof pocketEvidence> & {
  occurred_at: string;
  timezone: string;
  duration_ms: number;
};

/** Lock the response before revealing the key. Typed answers stay on-device. */
export function PocketRecall({ course, lang, closed, target, qid, cardId, record, children }: {
  course: string;
  lang: Lang;
  closed: boolean;
  target?: string;
  qid?: number;
  cardId?: number;
  record: (event: MobileEventInput) => Promise<boolean>;
  children: ReactNode;
}) {
  const zh = lang === 'zh';
  const [response, setResponse] = useState('');
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [active, setActive] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confidence, setConfidence] = useState<number | null>(null);
  const clock = useRecallClock(active && !attempt);
  const pending = useRef(false);

  async function save(result: Attempt, level: 1 | 2 | 3 | 4) {
    if (saved || pending.current) return;
    pending.current = true;
    try {
      const { score, peeked, ...timing } = result;
      const fields = {
        ...timing, course, closed_book: closed && !peeked, peeked_answer: peeked,
        ...(confidence !== null && !peeked && { confidence }),
      };
      const effective = score === 0 ? 1 : level;
      const ok = await record(cardId !== undefined
        ? { ...fields, kind: 'review', card_id: cardId, mastery_level: effective, recall_score: score }
        : { ...fields, kind: 't0_attempt', qid: qid!, correct: effective >= 4 });
      setSaved(ok);
    } finally {
      pending.current = false;
    }
  }

  function reveal() {
    clock.pause();
    const evidence = {
      ...pocketEvidence(target, response), occurred_at: new Date().toISOString(),
      timezone: getLocalTimezone(), duration_ms: clock.milliseconds(),
    };
    setAttempt(evidence);
    playSound('flip');
    // A reveal without an answer or a failed exact check cannot be upgraded
    // by self-rating the answer after seeing it.
    if (evidence.score === 0) void save(evidence, 1);
  }

  if (!attempt) {
    return (
      <div className="space-y-2">
        <input
          aria-label={zh ? '先写下答案' : 'Your answer'} placeholder={zh ? '先写下答案' : 'Your answer'}
          className="w-full rounded-xl border border-[var(--line)] px-3 py-2 text-sm"
          value={response} onChange={event => setResponse(event.target.value)}
          onFocus={() => setActive(true)} autoComplete="off" spellCheck={false}
        />
        {active && <ConfidencePicker lang={lang} value={confidence} onChange={setConfidence} />}
        <button type="button" onClick={reveal}
          className="w-full rounded-xl bg-[var(--tint)] py-2.5 text-xs font-semibold text-[var(--accent)] cursor-pointer">
          {response.trim()
            ? (zh ? '提交并核对' : 'Submit and check')
            : (zh ? '直接揭晓（记为未答出）' : 'Reveal and mark missed')}
        </button>
      </div>
    );
  }

  const levels = attempt.score === 0 ? [1] as const
    : cardId !== undefined ? [1, 2, 3, 4] as const : [1, 4] as const;
  return (
    <div className="space-y-2.5">
      {response && <p className="text-xs break-words">{zh ? '我的答案　' : 'My answer  '}{response}</p>}
      {children}
      {!closed && <p className="text-xs text-[var(--mute)]">{zh ? '开卷练习，不计独立通过' : 'Open-book practice'}</p>}
      {saved ? (
        <p role="status" className="text-xs text-[var(--mute)]">
          {attempt.score === 0 ? (zh ? '已记录未答出' : 'Miss recorded') : (zh ? '已记录' : 'Saved')}
        </p>
      ) : (
        <div className="flex gap-1.5">
          {levels.map(level => (
            <button key={level} type="button" onClick={() => void save(attempt, level)}
              className="flex-1 rounded-xl border border-[var(--line)] py-2 text-xs font-semibold cursor-pointer">
              {zh ? ['', '没答出', '猜对', '困难', '答对'][level] : ['', 'Missed', 'Guess', 'Hard', 'Correct'][level]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
