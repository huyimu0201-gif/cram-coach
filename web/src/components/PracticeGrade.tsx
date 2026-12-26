import { useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, RefreshCw, ShieldCheck } from 'lucide-react';
import { computeWeightedChecklist, scoreChecklist, splitScoringPoints, type prepareRetest } from '@/lib/antiFakeMastery';
import { MASTERY_LEVELS, MISTAKE_TAGS } from '@/lib/i18n';
import { choiceText, displayResponse, displayWording } from '@/lib/studyFlow';
import type { Lang, PracticeState } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Timing } from './PracticeControls';
import { LineChecks, StudyComparison } from './StudyPrimitives';
import { InlineMediaText } from './ui/InlineMediaText';
import { StreamMarkdown } from './ui/StreamMarkdown';
import { TraceCapsule } from './ui/TraceCapsule';

export function PracticeGrade({ course, state, retest, lang, busy, onGradeChange, onJumpToConcept, onImage }: {
  course: string;
  state: PracticeState;
  retest: ReturnType<typeof prepareRetest>;
  lang: Lang;
  busy: boolean;
  onGradeChange: (action: 'confidence' | 'tag', params: Record<string, unknown>) => void;
  onJumpToConcept: (id: number) => void;
  onImage: (src: string, alt: string, meta?: string) => void;
}) {
  const zh = lang === 'zh';
  const { step } = state;
  const [checkedPoints, setCheckedPoints] = useState<number[]>([]);
  const scoringPoints = useMemo(
    () => (step >= 5 && !state.options && state.answer ? splitScoringPoints(state.answer) : []),
    [step, state.options, state.answer],
  );
  const checklistResult = useMemo(
    () => scoreChecklist(scoringPoints, checkedPoints, 100),
    [scoringPoints, checkedPoints],
  );
  const weightedChecklist = useMemo(
    () => computeWeightedChecklist(scoringPoints, checkedPoints, state.rubric),
    [scoringPoints, checkedPoints, state.rubric],
  );
  const feedbackMedia = state.inline_media?.filter(m => m.kind !== 'question') ?? [];
  const revealed = state.tutor_mode === 'speedrun';
  const reviewTagCurrent = state.srs?.mistake_tag || '';
  const canUpdateTag = state.graded_score != null && state.graded_score < 100;
  const simple = state.line_grades?.length === 1 && state.graded_score === 100;
  const checks = <LineChecks lines={state.line_grades} lang={lang} mapChoice={retest.toDisplay} />;
  return (
    <>
      {step === 6 && state.exam_sentence && (
        <div className="study-prose study-wording">
          <h2 className="study-eyebrow">{zh ? '考场表述' : 'Exam wording'}</h2>
          <StreamMarkdown content={displayWording(state, retest.toDisplay).replace(/^🟡\s*/, '')} lang={lang} />
        </div>
      )}
      <StudyComparison
        response={choiceText(displayResponse(state, retest.toDisplay), retest.options)}
        reference={choiceText(retest.toDisplay(state.answer), retest.options)}
        lang={lang} score={state.graded_score} assisted={state.assisted} peeked={revealed}
      >
        <Timing data={state.srs} lang={lang} />
      </StudyComparison>
      {step === 5 && (
        <>
          {state.analysis && (
            <div className="study-prose">
              <h2 className="study-eyebrow">{zh ? '解析' : 'Explanation'}</h2>
              {retest.options !== state.options && (
                <p className="study-caption">{zh ? '原文解析保留原题选项顺序。' : 'The explanation uses the original option order.'}</p>
              )}
              <StreamMarkdown content={state.analysis} lang={lang} />
            </div>
          )}
          {!simple && checks}
          {scoringPoints.length >= 2 ? (
            <div
              data-testid="scoring-checklist-card"
              className="rounded-xl border border-[var(--accent)]/35 bg-[var(--card)] p-3.5 space-y-2.5 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-[var(--ink)] inline-flex items-center gap-1.5">
                  <ShieldCheck className="size-3.5 text-[var(--accent)]" />
                  <span>{lang === 'zh' ? '防假会 · 采分点勾选自检' : 'Self-Check Scoring Points'}</span>
                </span>
                <span
                  data-testid="scoring-checklist-badge"
                  className={cn(
                    'rounded-full px-2 py-0.5 font-mono text-xs font-bold cc-tabular',
                    checklistResult.perfect
                      ? 'cc-badge-good'
                      : checklistResult.redCard
                        ? 'cc-badge-danger'
                        : 'cc-badge-warn',
                  )}
                >
                  {weightedChecklist.hasWeights
                    ? lang === 'zh'
                      ? `${checklistResult.hits}/${scoringPoints.length} 项 · ${weightedChecklist.earnedWeight}/${weightedChecklist.totalWeight} 分 (${weightedChecklist.weightedPct}%)`
                      : `${checklistResult.hits}/${scoringPoints.length} items · ${weightedChecklist.earnedWeight}/${weightedChecklist.totalWeight} pts (${weightedChecklist.weightedPct}%)`
                    : lang === 'zh'
                      ? `${checklistResult.hits}/${scoringPoints.length} 项 · 覆盖率 ${Math.round(checklistResult.rate * 100)}%`
                      : `${checklistResult.hits}/${scoringPoints.length} items · ${Math.round(checklistResult.rate * 100)}% coverage`}
                </span>
              </div>
              <div className="space-y-1.5">
                {scoringPoints.map((pt) => {
                  const checked = checkedPoints.includes(pt.id);
                  return (
                    <label
                      key={pt.id}
                      className={cn(
                        'flex items-start gap-2 rounded-lg border px-2.5 py-2 min-h-[var(--control-h)] cursor-pointer transition-colors',
                        checked
                          ? 'border-[var(--good)]/40 bg-[var(--good-tint)]/45'
                          : 'border-[var(--line)] bg-[var(--paper)]/70 hover:border-[var(--accent)]/50',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setCheckedPoints((prev) =>
                            prev.includes(pt.id)
                              ? prev.filter((id) => id !== pt.id)
                              : [...prev, pt.id],
                          )
                        }
                        className="mt-0.5"
                      />
                      <span className="flex-1 text-[var(--ink)] leading-snug">{pt.text}</span>
                      {pt.core ? (
                        <span className="cc-tier-t0 shrink-0 rounded-full px-1.5 py-0.5 text-xs font-semibold">
                          {lang === 'zh' ? '核心必答' : 'Core'}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
              {checklistResult.redCard ? (
                <p className="text-sm text-[var(--danger)]">
                  {lang === 'zh'
                    ? '漏掉核心采分点，建议标为不确定/回炉再练一次。'
                    : 'Core scoring point missed — consider marking for retest.'}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      <div className="study-grade-tools">
        <details className="study-details" key={`review-${state.id}-${step}`}>
          <summary><ChevronDown size={15} />{zh ? '预判、推导与评分依据' : 'Reasoning and grading details'}</summary>
          <div className="study-stack study-prose">
            {(simple || step === 6) && checks}
            {state.intuition && !revealed && (
              <p className="study-caption">
                {zh ? '我的预判' : 'My prediction'} · {retest.toDisplay(state.intuition)}
              </p>
            )}
            {state.transcript && <p className="study-caption">OCR · {state.transcript}</p>}
            {state.keywords.length > 0 && <p className="study-caption">{state.keywords.join(' · ')}</p>}
            {state.derivation.map((item, i) => <StreamMarkdown key={i} content={retest.toDisplay(item)} lang={lang} />)}
            {state.feedback.map((item, i) => <StreamMarkdown key={i} content={retest.toDisplay(item)} lang={lang} />)}
            {!!feedbackMedia.length && (
              <InlineMediaText
                course={course} content="" inlineMedia={feedbackMedia}
                onOpenImage={onImage}
                lang={lang}
              />
            )}
            {state.srs?.note && <p>{state.srs.note}</p>}
            <TraceCapsule trace={state.trace} onJumpToConcept={onJumpToConcept} lang={lang} />
          </div>
        </details>
        {!revealed && (
          <div className="study-row study-self-rate">
            <button
              type="button"
              className="study-quiet"
              aria-pressed={state.uncertain}
              onClick={() => onGradeChange('confidence', { uncertain: !state.uncertain })}
              disabled={busy}
            >
              {state.uncertain ? <CheckCircle2 size={15} /> : <RefreshCw size={15} />}
              {state.uncertain ? zh ? '已标不确定，可撤销' : 'Undo unsure' : zh ? '我不确定' : 'Mark unsure'}
            </button>
            {!state.assisted && (
              <select
                aria-label={zh ? '自评掌握度' : 'Self-assessed mastery'}
                value={state.srs?.mastery_level ?? ''}
                disabled={busy}
                onChange={event => {
                  const level = Number(event.target.value);
                  onGradeChange('confidence', { uncertain: level === 2 || level === 3, mastery_level: level });
                }}
              >
                <option value="" disabled>{zh ? '自评掌握度' : 'Mastery'}</option>
                {MASTERY_LEVELS.filter(row => state.graded_score == null || (state.graded_score === 100) === (row.level >= 2))
                  .map(row => <option key={row.level} value={row.level}>{row[lang]}</option>)}
              </select>
            )}
            {canUpdateTag && (
              <select
                aria-label={zh ? '修改错因' : 'Update mistake type'}
                value={reviewTagCurrent}
                disabled={busy}
                onChange={event => onGradeChange('tag', { tag: event.target.value })}
              >
                <option value="" disabled>{zh ? '标记错因' : 'Mistake type'}</option>
                {MISTAKE_TAGS.map(row => <option key={row.tag} value={row.tag}>{row[lang]}</option>)}
              </select>
            )}
          </div>
        )}
      </div>
    </>
  );
}
