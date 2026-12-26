import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, CircleCheck, Clock3, Eye, ShieldAlert } from 'lucide-react';
import { pocketEvidence } from '@/lib/recallAnswer';
import { savePocketDraft, type PocketDraft } from '@/lib/offlinePwa';
import { isMotionReduced } from '@/lib/prismMotion';
import { playSound } from '@/lib/prismSound';
import type { Lang, MobileEventInput } from '@/lib/types';
import { getLocalTimezone } from '@/lib/utils';
import { StreamMarkdown } from './ui/StreamMarkdown';
import { useRecallClock } from './RecallControls';
import { displayedResponse, rememberResponse, singleChoices, swipeRating, type PocketCard } from './PocketCards';

type Rating = 1 | 2 | 3 | 4;
type Props = {
  card: PocketCard;
  course: string;
  scope?: string;
  date: string;
  lang: Lang;
  closed: boolean;
  initial?: PocketDraft;
  recorded: boolean;
  onRate: (event: MobileEventInput, missed?: PocketDraft) => Promise<void>;
  onAdvance: () => void;
  onError: () => void;
};

function eventFor(card: PocketCard, course: string, closed: boolean, draft: PocketDraft, level: Rating): MobileEventInput {
  const { peeked, score, ...timing } = draft.evidence!;
  const effective = score === 0 ? 1 : level;
  const flags = {
    ...timing, course, closed_book: closed && !peeked, peeked_answer: peeked,
    uncertain: effective === 2 || effective === 3,
    ...(draft.confidence !== null && !peeked && { confidence: draft.confidence }),
  };
  return card.target.kind === 't0_attempt'
    ? { ...flags, ...card.target, correct: effective > 1 }
    : { ...flags, ...card.target, mastery_level: effective, ...(score !== undefined && { recall_score: score }) };
}

/** Persist evidence before exposing any reference. Never serialize typed text into a mobile event. */
export function PocketRecall({ card, course, scope, date, lang, closed, initial, recorded, onRate, onAdvance, onError }: Props) {
  const zh = lang === 'zh';
  const [draft, setDraft] = useState<PocketDraft>(initial ?? { response: '', confidence: null });
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; at: number } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const verdict = useRef<HTMLDivElement>(null);
  const { evidence, confidence } = draft;
  const response = displayedResponse(card, draft);
  const clock = useRecallClock(!evidence);
  const choices = card.check && /^[A-H]$/.test(card.check) ? singleChoices(card.options) : [];
  const levels: Rating[] = evidence?.score === 0 ? [1] : card.target.kind === 't0_attempt' ? [1, 3, 4] : [1, 2, 3, 4];

  useEffect(() => {
    if (!evidence && initial?.evidence) setDraft(initial);
  }, [initial, evidence]);

  useEffect(() => {
    if (evidence) verdict.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [evidence]);

  useEffect(() => {
    const element = panel.current;
    if (!evidence || !element) return;
    // Keep a deliberate lateral swipe out of the browser's fling recognizer.
    // Otherwise Chromium can swallow the first tap on Undo after a swipe.
    function horizontal(event: TouchEvent) {
      const start = drag.current;
      if (!event.cancelable || !start || event.touches.length !== 1) return;
      const point = event.touches[0];
      const dx = Math.abs(point.clientX - start.x);
      if (dx >= 6 && dx >= Math.abs(point.clientY - start.y) * 1.6) event.preventDefault();
    }
    element.addEventListener('touchmove', horizontal, { passive: false });
    return () => element.removeEventListener('touchmove', horizontal);
  }, [evidence]);

  function edit(next: PocketDraft) {
    if (writing.current || evidence) return;
    setDraft(next);
    // Serialize short local drafts in commit order. A late edit cannot replace
    // locked evidence, even when another tab revealed this card first.
    void savePocketDraft(course, date, card.key, next, scope).catch(onError);
  }

  async function reveal() {
    if (writing.current || evidence) return;
    writing.current = true;
    setBusy(true);
    clock.pause();
    const attempt = {
      ...pocketEvidence(card.check, response), occurred_at: new Date().toISOString(),
      timezone: getLocalTimezone(), duration_ms: clock.milliseconds(),
    };
    const locked = { ...draft, evidence: attempt };
    try {
      if (attempt.score === 0) await onRate(eventFor(card, course, closed, locked, 1), locked);
      else await savePocketDraft(course, date, card.key, locked, scope);
      setDraft(locked);
      playSound('flip');
    } catch {
      onError();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function rate(level: Rating) {
    if (!evidence || writing.current) return;
    if (recorded) return onAdvance();
    writing.current = true;
    setBusy(true);
    try {
      await onRate(eventFor(card, course, closed, draft, level));
      playSound(level >= 4 && !evidence.peeked ? 'checkPass' : 'pebble');
    } catch {
      onError();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if ((e.target as Element)?.closest?.('button:not(.pocket-options button), textarea, select, input, [contenteditable]')) return;
      if (!evidence && choices.some(c => c.label === e.key.toUpperCase())) {
        e.preventDefault();
        edit({ ...draft, ...rememberResponse(card, e.key.toUpperCase()) });
      } else if (!evidence && e.key === 'Enter' && response.trim()) {
        e.preventDefault();
        void reveal();
      } else if (evidence) {
        const level = e.key === 'ArrowRight' ? 4 : e.key === 'ArrowLeft' ? 1 : Number(e.key) as Rating;
        if (levels.includes(level) || (recorded && ['Enter', 'ArrowRight'].includes(e.key))) {
          e.preventDefault();
          void rate(level);
        }
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  function pointerDown(e: PointerEvent<HTMLElement>) {
    if (!evidence || busy || !e.isPrimary || e.button !== 0 || drag.current) return;
    if ((e.target as Element).closest('button,select,input,textarea,a,pre,table,.katex-display')) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function pointerMove(e: PointerEvent<HTMLElement>) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x;
    if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(e.clientY - start.y)) return;
    const element = e.currentTarget;
    element.dataset.drag = dx > 0 && evidence?.score !== 0 ? 'right' : 'left';
    if (!isMotionReduced()) {
      const x = Math.sign(dx) * Math.min(72, Math.sqrt(Math.abs(dx)) * 5);
      element.style.transform = 'translate3d(' + x + 'px,0,0) rotate(' + (x / 34) + 'deg)';
    }
  }

  function release(e: PointerEvent<HTMLElement>) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    drag.current = null;
    e.currentTarget.style.removeProperty('transform');
    delete e.currentTarget.dataset.drag;
    if (e.type !== 'pointerup') return;
    const result = swipeRating(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.at);
    if (result && (recorded || levels.includes(result))) void rate(result);
  }

  const hasAnswer = Boolean(response.trim());
  const short = card.stem.length <= 24 && !card.options;
  const optionText = (label: string) => {
    const choice = choices.find(c => c.label === label);
    return choice ? choice.label + ' · ' + choice.value : label;
  };
  const mine = optionText(response.trim());
  const reference = optionText(card.answer);
  const sideBySide = Boolean(mine && reference && mine.length < 15 && reference.length < 15);
  return (
    <article
      ref={panel}
      className="pocket-card"
      aria-busy={busy}
      data-testid="pocket-card"
      data-checked={Boolean(evidence)}
      onPointerDown={pointerDown} onPointerMove={pointerMove}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
    >
      <div className="pocket-labels">
        <span className="pocket-tag">{card.tier ?? (zh ? '回忆' : 'Recall')}</span>
        {card.red && <span className="pocket-red"><ShieldAlert size={15} />{zh ? '红牌' : 'Red'}</span>}
        {card.sourceLabel && <span>{card.sourceLabel}</span>}
        <span>{closed ? (zh ? '闭卷' : 'Closed book') : (zh ? '开卷 · 不计独立通过' : 'Open book')}</span>
        {card.minutes && <span className="pocket-time"><Clock3 size={14} />{card.minutes} {zh ? '分钟' : 'min'}</span>}
      </div>
      <div className="pocket-prompt" data-short={short} data-testid="pocket-stem">
        <StreamMarkdown content={card.stem} lang={lang} />
        {card.firstStep && !evidence && <p className="pocket-hint">
          {zh ? '时间只够起步，先写思路。草稿会保留到本轮结束。' : 'Short on time? Write the first step. Your draft stays in this round.'}
        </p>}
        {choices.length > 0 ? !evidence && (
          <div className="pocket-options" role="group" aria-label={zh ? '选择答案' : 'Choose an answer'}>
            {choices.map(({ label, value }) => (
              <button key={label} type="button" disabled={busy} data-testid={'pocket-choice-' + label}
                aria-pressed={response === label}
                onClick={() => edit({ ...draft, ...rememberResponse(card, label) })}>
                <span>{label}</span><StreamMarkdown content={value} lang={lang} />
                {response === label && <Check size={18} />}
              </button>
            ))}
          </div>
        ) : card.options && <StreamMarkdown content={card.options} lang={lang} className="pocket-raw-options" />}
      </div>
      {!evidence ? (
        <form className="pocket-compose" onSubmit={e => { e.preventDefault(); void reveal(); }}>
          <div className="pocket-input-title">
            <label htmlFor={choices.length ? undefined : 'pocket-input'}>{zh ? '我的作答' : 'My answer'}</label>
            <label className="pocket-confidence">
              <select aria-label={zh ? '答对的把握' : 'Confidence'} disabled={busy}
                value={confidence ?? ''} onChange={e => edit({ ...draft, confidence: e.target.value === '' ? null : Number(e.target.value) })}>
                <option value="">{zh ? '把握程度（选填）' : 'Confidence (optional)'}</option>
                {[0, 0.25, 0.5, 0.75, 1].map(level => (
                  <option key={level} value={level}>{Math.round(level * 100)}%</option>
                ))}
              </select>
              <ChevronDown size={15} />
            </label>
          </div>
          {choices.length ? (
            <p className="pocket-selection">
              {hasAnswer ? (zh ? '已选 ' : 'Selected ') + response : (zh ? '轻触选项，再核对答案' : 'Tap an option, then check your answer')}
            </p>
          ) : (
            <textarea id="pocket-input" data-testid="pocket-answer" rows={2} enterKeyHint="done"
              aria-label={zh ? '先写下答案' : 'Your answer'}
              placeholder={zh ? '凭记忆写下答案…' : 'Recall your answer…'}
              value={response} disabled={busy} maxLength={12000}
              spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="none"
              onChange={e => edit({ ...draft, ...rememberResponse(card, e.target.value) })}
              onKeyDown={e => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (hasAnswer) { e.currentTarget.blur(); void reveal(); }
              }} />
          )}
          <button data-testid="pocket-reveal" className={hasAnswer ? 'pocket-primary' : 'pocket-reveal'} disabled={busy}>
            {hasAnswer ? <><span>{zh ? '提交并核对' : 'Submit and check'}</span><ArrowRight size={18} /></>
              : <><Eye size={17} /><span>{zh ? '直接揭晓（记为未答出）' : 'Reveal and mark missed'}</span></>}
          </button>
        </form>
      ) : (
        <>
          <div ref={verdict} className="pocket-result" data-testid="pocket-result" data-compact={sideBySide} aria-live="polite">
            <div className="pocket-your" data-missed={evidence.score === 0}>
              <span>{zh ? '我的作答' : 'My answer'}</span>
              {choices.length && mine ? <StreamMarkdown content={mine} lang={lang} /> : <p>{mine || (zh ? '未作答' : 'No response')}</p>}
            </div>
            <div className="pocket-reference">
              <span>{zh ? '参考答案' : 'Reference'}
                {evidence.score === 1 && <CircleCheck size={16} />}</span>
              <StreamMarkdown content={reference || (zh ? '暂无标答，请对照资料自评。' : 'Use your notes to self-assess.')} lang={lang} />
            </div>
            {card.analysis && <StreamMarkdown content={card.analysis} lang={lang} className="pocket-analysis" />}
          </div>
          <div className="pocket-rate">
            <p className="pocket-hint">{evidence.score === 0 ? (
              recorded ? (zh ? '已记为未答出' : 'Marked missed') : (zh ? '未通过核对，只能记为未答出' : 'A failed check counts as missed')
            ) : <><ArrowLeft size={14} /> {zh ? '左滑未答出 · 右滑答对' : 'Swipe left to miss, right to pass'} <ArrowRight size={14} /></>}</p>
            {recorded ? (
              <button type="button" className="pocket-primary" data-testid="pocket-next" disabled={busy} onClick={onAdvance}>
                {zh ? '下一题' : 'Next'} <ArrowRight size={18} />
              </button>
            ) : <div className="pocket-ratings">
              {levels.map(level => (
                <button key={level} type="button" data-testid={'pocket-rate-' + level} data-level={level}
                  disabled={busy} onClick={() => void rate(level)}>
                  {(zh ? ['', '未答出', '猜对', '不确定', '答对'] : ['', 'Missed', 'Guess', 'Unsure', 'Correct'])[level]}
                </button>
              ))}
            </div>}
          </div>
        </>
      )}
    </article>
  );
}
