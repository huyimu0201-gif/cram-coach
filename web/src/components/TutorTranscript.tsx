import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, FileText, Lightbulb } from 'lucide-react';
import { getMediaUrl } from '@/lib/api';
import { RUBRIC_DIM_META, mistakeTagLabel } from '@/lib/i18n';
import { lessonTranscript, wasAssisted } from '@/lib/studyFlow';
import { cn } from '@/lib/utils';
import { detectSectionTone } from '@/lib/v5Helpers';
import type { Lang, LensMeta, LensSection, LittleSourceRef, PageRecord, RubricItem, TutorResponse, TutorTurn } from '@/lib/types';
import { LineChecks, StudyComparison } from './StudyPrimitives';
import { CodeSnippetCard } from './ui/CodeSnippetCard';
import { InlineMediaText } from './ui/InlineMediaText';
import { StreamMarkdown } from './ui/StreamMarkdown';
import { TraceCapsule } from './ui/TraceCapsule';

type Context = {
  course: string;
  lang: Lang;
  lenses: LensMeta[];
  pagesForMd: PageRecord[];
  handleOpenCitation: (page: number, cite?: string) => void;
  onSelectConcept: (id: number) => void;
  onOpenMemory?: () => void;
  setLightbox: (image: { src: string; alt: string; meta?: string }) => void;
};

function RubricGrid({ rubric, lang }: { rubric: RubricItem[]; lang: Lang }) {
  return (
    <div data-testid="feynman-rubric" className="mt-3 grid gap-2 sm:grid-cols-2 border-t border-[var(--line)]/60 pt-2.5">
      {rubric.map((r) => {
        const meta = RUBRIC_DIM_META[r.dimension] ?? { zh: r.dimension, en: r.dimension, weight: 2 };
        const toneCls =
          r.status === 'met'
            ? 'border-[var(--good)]/40 bg-[var(--good-tint)]/55'
            : r.status === 'contradicted'
              ? 'border-[var(--danger)]/50 bg-[var(--danger-tint)]/65'
              : 'border-[var(--warn)]/45 bg-[var(--warn-tint)]/55';
        const badgeCls =
          r.status === 'met'
            ? 'cc-badge-good'
            : r.status === 'contradicted'
              ? 'cc-badge-danger'
              : 'cc-badge-warn';
        const statusLabel =
          r.status === 'met'
            ? lang === 'zh' ? '达成' : 'met'
            : r.status === 'contradicted'
              ? lang === 'zh' ? '冲突' : 'contradicted'
              : lang === 'zh' ? '缺失' : 'missing';
        return (
          <div key={r.id} className={cn('rounded-xl border p-2.5 text-sm space-y-1', toneCls)}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--ink)]">
                {lang === 'zh' ? meta.zh : meta.en} · {meta.weight}pt
              </span>
              <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-semibold', badgeCls)}>
                {statusLabel}
              </span>
            </div>
            {r.reference ? (
              <div className="text-[var(--ink)]">
                <span className="font-medium">{lang === 'zh' ? '核对：' : 'Ref: '}</span>
                {r.reference}
              </div>
            ) : null}
            {r.evidence ? (
              <blockquote className="border-l-2 border-[var(--accent)]/60 pl-2 italic text-[var(--ink)]/90">
                “{r.evidence}”
              </blockquote>
            ) : null}
            {r.feedback ? <div className="text-[var(--ink)]">{r.feedback}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

function LessonTurn({ turn, context, archive = false }: {
  turn: TutorTurn;
  context: Context;
  archive?: boolean;
}) {
  const { course, lang, lenses, pagesForMd, handleOpenCitation, onSelectConcept, onOpenMemory, setLightbox } = context;
  const zh = lang === 'zh';
  const isUser = turn.role === 'user';
  const isHint = turn.kind === 'hint';
  const isEval = turn.kind === 'feynman_eval';
  const evalScore = typeof turn.meta?.score === 'number' ? turn.meta.score : null;
  const evalPassed = Boolean(turn.meta?.passed);
  const evalGaps = Array.isArray(turn.meta?.gaps)
    ? (turn.meta.gaps as string[])
    : [];
  const evalRubric = Array.isArray(turn.meta?.rubric)
    ? (turn.meta.rubric as RubricItem[])
    : [];
  const evalReteach =
    typeof turn.meta?.reteach === 'string' ? turn.meta.reteach : '';
  const detourTag = turn.meta?.detour;
  const lensSections = Array.isArray(turn.meta?.sections)
    ? (turn.meta.sections as LensSection[])
    : [];
  const lensSources = Array.isArray(turn.meta?.sources)
    ? (turn.meta.sources as LittleSourceRef[])
    : [];
  const turnLensId =
    typeof turn.meta?.lens_id === 'string' ? turn.meta.lens_id : null;
  const turnLensTitle = turnLensId
    ? lenses.find((l) => l.id === turnLensId)?.title ?? turnLensId
    : null;
  const label = isUser ? zh ? '我的作答' : 'You'
    : isHint ? zh ? '提示' : 'Hint'
    : isEval ? zh ? '费曼复述' : 'Teach-back'
    : detourTag === 'push' ? zh ? '先修复习' : 'Prerequisite'
    : detourTag === 'pop' ? zh ? '回到主线' : 'Back to lesson'
    : turn.kind === 'followup' ? turnLensTitle || (zh ? '追问解答' : 'Follow-up')
    : turn.meta?.phase === 'formula' ? zh ? '起始公式' : 'Formula'
    : turn.meta?.phase === 'worked_answer' ? zh ? '原题解析' : 'Worked answer'
    : turn.kind === 'check_prompt' ? zh ? '想一想' : 'Your turn'
    : '';
  return (
    <div
      data-testid={`tutor-turn-${turn.kind}`}
      data-little-source={!isUser ? 'tutor' : undefined}
      data-little-id={!isUser ? turn.id : undefined}
      className="study-turn"
      data-kind={turn.kind}
      data-user={isUser}
      data-archive={archive}
    >
      {label && (archive || turn.kind !== 'check_prompt') && (
        <div className="study-turn-heading">
          {isHint && <Lightbulb size={15} aria-hidden />}
          <span>{label}</span>
          {evalScore !== null && (
            <strong data-testid="feynman-score-badge" className={evalPassed ? 'text-[var(--good)]' : 'text-[var(--warn)]'}>
              {isEval ? `${evalScore}/10` : `${evalScore}%`}
            </strong>
          )}
        </div>
      )}
      {isUser ? (
        <div className="whitespace-pre-wrap text-sm leading-relaxed">
          {turn.content}
        </div>
      ) : lensSections.length > 0 ? (
        <div className="space-y-2">
          {lensSections.map((sec, si) => {
            const tone = detectSectionTone(`${sec.title}\n${sec.content}`);
            return (
              <div
                key={si}
                className={cn(
                  'rounded-xl border border-l-[3px] p-2.5 space-y-1',
                  tone === 'inferred'
                    ? 'border-[var(--danger)]/35 border-l-[var(--danger)] bg-[var(--danger-tint)]/30'
                    : tone === 'extra'
                      ? 'border-[var(--warn)]/40 border-l-[var(--warn)] bg-[var(--warn-tint)]/35'
                      : 'border-[var(--line)]/70 border-l-[var(--accent)] bg-[var(--card)]/70',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-sm font-bold text-[var(--ink)]">{sec.title}</span>
                  {tone === 'inferred' ? (
                    <span className="cc-badge-danger rounded-full px-1.5 py-0.5 text-xs font-semibold">
                      {lang === 'zh' ? '推断/自编内容' : 'Inferred'}
                    </span>
                  ) : tone === 'extra' ? (
                    <span className="cc-badge-warn rounded-full px-1.5 py-0.5 text-xs font-semibold">
                      {lang === 'zh' ? '资料外类比' : 'Analogy'}
                    </span>
                  ) : null}
                </div>
                <StreamMarkdown
                  content={sec.content}
                  pages={pagesForMd}
                  onOpenPage={handleOpenCitation}
                  lang={lang}
                  className="text-xs leading-relaxed"
                />
              </div>
            );
          })}
        </div>
      ) : (
        <InlineMediaText
          course={course}
          content={turn.content}
          inlineMedia={turn.inline_media}
          pages={pagesForMd}
          onOpenPage={handleOpenCitation}
          onOpenImage={(src, alt, meta) => setLightbox({ src, alt, meta })}
          lang={lang}
        />
      )}

      {lensSources.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {lensSources.map((src, si) => (
            <button
              key={si}
              type="button"
              title={src.quote}
              onClick={() => handleOpenCitation(src.page_id, src.cite)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--tint)] px-2 py-0.5 text-xs font-medium text-[var(--accent)] cursor-pointer"
            >
              <FileText className="size-2.5" />
              <span>{src.cite}</span>
            </button>
          ))}
        </div>
      ) : null}

      {/* v4 4-Dimension Rubric OR v3 fallback gaps/reteach */}
      {isEval && evalRubric.length > 0 ? (
        <RubricGrid rubric={evalRubric} lang={lang} />
      ) : isEval && evalGaps.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--line)]/60 pt-2.5">
          {evalGaps.map((gap, gi) => (
            <span
              key={gi}
              className="inline-flex items-center rounded-full bg-[var(--danger-tint)] border border-[var(--danger)]/35 px-2.5 py-0.5 text-xs font-medium text-[var(--danger)]"
            >
              {gap}
            </span>
          ))}
        </div>
      ) : null}

      {isEval && evalReteach ? (
        <div className="mt-2.5 rounded-xl bg-[var(--card)]/85 px-3 py-2 text-xs text-[var(--ink)]">
          <span className="font-semibold text-[var(--accent)] mr-1.5">
            {lang === 'zh' ? '补漏建议：' : 'Reteach:'}
          </span>
          {evalReteach}
        </div>
      ) : null}
      {archive && !isUser && (
        <TraceCapsule
          trace={turn.trace}
          onOpenPage={handleOpenCitation}
          onJumpToConcept={onSelectConcept}
          onOpenMemory={onOpenMemory}
          onOpenMedia={mid => setLightbox({ src: getMediaUrl(course, mid), alt: `Media #${mid}` })}
          lang={lang}
        />
      )}
    </div>
  );
}

function Problem({ tutor, context, assisted }: { tutor: TutorResponse; context: Context; assisted: boolean }) {
  const { problem, phase } = tutor;
  if (!problem) return null;
  const { course, lang, handleOpenCitation, setLightbox } = context;
  const zh = lang === 'zh';
  const question = tutor.turns.find(turn => turn.meta?.phase === 'question');
  const source = problem.source === 'paper' ? zh ? '历年真题' : 'Past paper'
    : problem.source === 'generated' ? zh ? '自编题' : 'Generated problem'
    : zh ? '例题' : 'Example';
  return (
    <article data-testid="problem-first-card" className="study-problem">
      <div className="study-between">
        <span className="study-eyebrow">
          {source}{problem.number ? ` ${problem.number}` : ''}
          {problem.points != null && (zh ? ` · ${problem.points} 分` : ` · ${problem.points} pts`)}
        </span>
        <button
          type="button"
          data-testid="tutor-open-source"
          className="study-quiet"
          title={problem.cite}
          onClick={() => handleOpenCitation(problem.page_id, problem.cite)}
        >
          <FileText size={15} aria-hidden />
          <span className="study-citation">{problem.cite.replace(/^\(|\)$/g, '')}</span>
          {phase !== 'graded' && !assisted && (zh ? '查看会记为参阅' : 'Assisted if opened')}
        </button>
      </div>
      <div
        className="study-question-layout"
        data-media={Boolean(question?.inline_media?.length)}
        data-little-source={question ? 'tutor' : undefined}
        data-little-id={question?.id}
      >
        <div>
          <StreamMarkdown content={problem.stem} className="study-question" lang={lang} />
          {problem.options && <StreamMarkdown content={problem.options} className="study-options" lang={lang} />}
        </div>
        {!!question?.inline_media?.length && (
          <div className="study-illustration">
            <InlineMediaText
              course={course}
              content=""
              inlineMedia={question.inline_media}
              onOpenImage={(src, alt, meta) => setLightbox({ src, alt, meta })}
              lang={lang}
            />
          </div>
        )}
      </div>
      {problem.snippet && (
        <CodeSnippetCard
          language={problem.snippet.language}
          source={problem.snippet.text}
          cite={problem.snippet.cite}
          onOpenPage={() => handleOpenCitation(problem.snippet!.page_id, problem.snippet!.cite)}
          lang={lang}
        />
      )}
      {!!problem.keywords.length && (
        <div className="study-keywords">
          {problem.keywords.map((word, index) => <span key={index}>{word}</span>)}
        </div>
      )}
    </article>
  );
}

export function TutorTranscript({ tutor, ...context }: Context & { tutor: TutorResponse }) {
  const { lang } = context;
  const zh = lang === 'zh';
  const { history, visible, worked } = lessonTranscript(tutor);
  const { phase, variant, grading } = tutor;
  const assisted = wasAssisted(tutor);
  const transfer = phase === 'variant' || phase === 'graded';
  const speedrun = tutor.tutor_mode === 'speedrun';
  const reveal = worked.find(turn => turn.meta?.phase === 'worked_answer');
  const last = history.filter(turn => turn.role === 'user' && !turn.meta?.followup).at(-1);
  return (
    <>
      {!transfer && tutor.problem && <Problem tutor={tutor} context={context} assisted={assisted} />}
      {transfer && reveal && (
        <div className="study-solution" data-little-source="tutor" data-little-id={reveal.id}>
          <div className="study-row">
            {speedrun && <span className="study-assistance">{zh ? '考前速通 · 已看原题答案' : 'Speedrun · original revealed'}</span>}
            <StreamMarkdown content={reveal.content} pages={context.pagesForMd} onOpenPage={context.handleOpenCitation} lang={lang} />
          </div>
          <details className="study-details">
            <summary><ChevronDown size={15} />{zh ? '查看原题与推导' : 'Original and derivation'}</summary>
            <div className="study-stack">
              <Problem tutor={tutor} context={context} assisted={assisted} />
              {worked.map(turn => <LessonTurn key={turn.id} turn={turn} context={context} archive />)}
            </div>
          </details>
        </div>
      )}
      {history.length > 0 && (
        <details className="study-details study-history" key={`history-${phase}`}>
          <summary>
            <ChevronDown size={15} />
            {zh ? '回看前面的步骤' : 'Previous steps'}
            {!transfer && last && <span className="study-previous">{last.content}</span>}
          </summary>
          <div className="study-stack">
            {history.map(turn => <LessonTurn key={turn.id} turn={turn} context={context} archive />)}
          </div>
        </details>
      )}
      {variant && phase === 'variant' && (
        <article data-testid="problem-first-variant" className="study-problem">
          <div className="study-between">
            <span className="study-eyebrow">{zh ? '单条件变式' : 'One change'}</span>
            {variant.verified ? (
              <span className="study-verified"><CheckCircle2 size={15} />{zh ? '已独立验算' : 'Verified'}</span>
            ) : (
              <span className="study-assistance"><AlertTriangle size={15} />{zh ? '变式待核对' : 'Unverified variant'}</span>
            )}
          </div>
          {variant.change?.after && (
            <div className="study-change">
              <span>{zh ? '条件变化' : 'Changed condition'}</span>
              {variant.change.before && <><del>{variant.change.before}</del><ArrowRight size={15} /></>}
              <ins>{variant.change.after}</ins>
            </div>
          )}
          <StreamMarkdown className="study-question" content={variant.stem} lang={lang} />
          {variant.options && <StreamMarkdown className="study-options" content={variant.options} lang={lang} />}
        </article>
      )}
      {grading && phase === 'graded' && (
        <section data-testid="problem-first-grading" className="study-stack">
          {variant && <StreamMarkdown className="study-question" content={variant.stem} lang={lang} />}
          {variant?.options && <StreamMarkdown className="study-options" content={variant.options} lang={lang} />}
          <StudyComparison
            response={grading.response}
            reference={grading.answer}
            score={grading.score}
            assisted={assisted}
            peeked={'peeked_answer' in grading && grading.peeked_answer === true}
            lang={lang}
          >
            {grading.mistake_tag && <span className="study-assistance">{mistakeTagLabel(grading.mistake_tag, lang)}</span>}
          </StudyComparison>
          {tutor.transcript && <p className="study-caption">OCR · {tutor.transcript}</p>}
          <LineChecks lines={grading.lines} lang={lang} />
        </section>
      )}
      <div className="study-current" aria-live="polite">
        {visible.map(turn => <LessonTurn key={turn.id} turn={turn} context={context} />)}
      </div>
    </>
  );
}
