import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Brain,
  CheckCircle2,
  Eye,
  FileText,
  Layers,
  Loader2,
  PanelLeftOpen,
  Radar,
  RefreshCw,
  RotateCw,
  Sparkles,
  Tag,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost } from '@/lib/api';
import { MASTERY_LEVELS, MISTAKE_TAGS, PRACTICE_STEPS, mistakeTagLabel } from '@/lib/i18n';
import type {
  Lang,
  MasteryLevel,
  MistakeRadarResponse,
  MistakeTag,
  PracticeState,
  SrsCard,
} from '@/lib/types';
import { cn, formatDueRelative, formatTimeMs, getLocalTimezone } from '@/lib/utils';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { SourcePane } from '@/components/SourcePane';
import { toast } from '@/components/ui/sonner';

export interface PracticeViewProps {
  course: string;
  initialSubTab?: 'drill' | 'fsrs';
  onJumpToConcept: (conceptId: number) => void;
  lang: Lang;
}

export function PracticeView({
  course,
  initialSubTab = 'drill',
  onJumpToConcept,
  lang,
}: PracticeViewProps) {
  const [subTab, setSubTab] = useState<'drill' | 'fsrs'>(initialSubTab);

  // Six-step practice state
  const [state, setState] = useState<PracticeState | null>(null);
  const [loadingPractice, setLoadingPractice] = useState(false);
  const [busyPractice, setBusyPractice] = useState(false);
  const [intuitionText, setIntuitionText] = useState('');
  const [answerText, setAnswerText] = useState('');
  const [selectedMastery, setSelectedMastery] = useState<MasteryLevel | null>(null);
  const [selectedTag, setSelectedTag] = useState<MistakeTag | ''>('');
  const [gradeNote, setGradeNote] = useState('');
  const [questionStartMs, setQuestionStartMs] = useState(() => Date.now());
  const [sourceOpen, setSourceOpen] = useState(true);
  const [mobileSourceOpen, setMobileSourceOpen] = useState(false);

  // FSRS & Mistake Radar state
  const [cards, setCards] = useState<SrsCard[]>([]);
  const [radar, setRadar] = useState<MistakeRadarResponse | null>(null);
  const [loadingFsrs, setLoadingFsrs] = useState(false);
  const [generatingCards, setGeneratingCards] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [reviewTag, setReviewTag] = useState<MistakeTag | ''>('');
  const [reviewNote, setReviewNote] = useState('');
  const [cardShownAt, setCardShownAt] = useState(() => Date.now());
  const [lastReviewedInfo, setLastReviewedInfo] = useState<{ due_at: string; reps: number } | null>(null);
  const [submittingReview, setSubmittingReview] = useState(false);

  const loadPracticeStatus = useCallback(async () => {
    setLoadingPractice(true);
    try {
      const res = await apiPost<PracticeState>('status', { course, lang });
      setState(res);
      setQuestionStartMs(Date.now());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingPractice(false);
    }
  }, [course, lang]);

  const loadFsrsAndRadar = useCallback(async () => {
    setLoadingFsrs(true);
    try {
      const [qRes, rRes] = await Promise.all([
        apiPost<{ cards: SrsCard[] }>('review_queue', { course, limit: 100 }),
        apiPost<MistakeRadarResponse>('mistake_radar', { course }),
      ]);
      setCards(qRes.cards ?? []);
      setRadar(rRes);
      setFlipped(false);
      setCardShownAt(Date.now());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFsrs(false);
    }
  }, [course]);

  useEffect(() => {
    loadPracticeStatus();
  }, [loadPracticeStatus]);

  useEffect(() => {
    if (subTab === 'fsrs') {
      loadFsrsAndRadar();
    }
  }, [subTab, loadFsrsAndRadar]);

  const callPractice = async (action: string, params: Record<string, unknown> = {}) => {
    setBusyPractice(true);
    try {
      const res = await apiPost<PracticeState>(action, { course, lang, ...params });
      setState(res);
      if (action === 'next' || action === 'variant') {
        setIntuitionText('');
        setAnswerText('');
        setSelectedMastery(null);
        setSelectedTag('');
        setGradeNote('');
        setQuestionStartMs(Date.now());
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPractice(false);
    }
  };

  const handleSubmitIntuition = () => {
    if (!intuitionText.trim()) return;
    callPractice('submit-intuition', { intuition: intuitionText.trim() });
  };

  const handleGrade = () => {
    const payload: Record<string, unknown> = {
      answer: answerText.trim(),
      timezone: getLocalTimezone(),
      duration_ms: Math.max(0, Date.now() - questionStartMs),
    };
    if (selectedMastery !== null) payload.mastery_level = selectedMastery;
    if (selectedTag) payload.mistake_tag = selectedTag;
    if (gradeNote.trim()) payload.note = gradeNote.trim();
    callPractice('grade', payload);
  };

  const handleGenerateFlashcards = async () => {
    setGeneratingCards(true);
    try {
      const res = await apiPost<{ cards: SrsCard[] }>('flashcards', { course });
      toast.success(
        lang === 'zh'
          ? `已生成 ${res.cards.length} 张推理/迁移闪卡`
          : `Generated ${res.cards.length} flashcards`,
      );
      await loadFsrsAndRadar();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingCards(false);
    }
  };

  const currentCard = cards[0] ?? null;

  const handleReviewCard = async (level: MasteryLevel) => {
    if (!currentCard) return;
    setSubmittingReview(true);
    try {
      const payload: Record<string, unknown> = {
        course,
        card_id: currentCard.id,
        mastery_level: level,
        timezone: getLocalTimezone(),
        duration_ms: Math.max(0, Date.now() - cardShownAt),
      };
      if (reviewTag) payload.mistake_tag = reviewTag;
      if (reviewNote.trim()) payload.note = reviewNote.trim();

      const res = await apiPost<{ card: SrsCard }>('review', payload);
      setLastReviewedInfo({ due_at: res.card.due_at, reps: res.card.reps });
      toast.success(
        lang === 'zh'
          ? `已记录评分 · 下次复习 ${formatDueRelative(res.card.due_at, lang)}`
          : `Recorded · Next review ${formatDueRelative(res.card.due_at, lang)}`,
      );
      setReviewTag('');
      setReviewNote('');
      setFlipped(false);
      await loadFsrsAndRadar();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingReview(false);
    }
  };

  const maxTagCount = useMemo(() => {
    const vals = Object.values(radar?.by_tag ?? {});
    return Math.max(1, ...vals);
  }, [radar]);

  const maxChapterCount = useMemo(() => {
    const vals = Object.values(radar?.by_chapter ?? {});
    return Math.max(1, ...vals);
  }, [radar]);

  const step = state?.step ?? 0;

  return (
    <div className="mx-auto max-w-[1380px] px-3 pb-12 pt-20 max-lg:pt-28 sm:px-6 space-y-4">
      {/* Compact Sub-Tab Switcher (No duplicate course banner or red pushpin status bar!) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          className="inline-flex items-center rounded-2xl border border-[var(--line)] bg-[var(--side)]/70 p-1"
        >
          <button
            type="button"
            role="tab"
            data-testid="practice-tab-drill"
            aria-selected={subTab === 'drill'}
            onClick={() => setSubTab('drill')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs sm:text-sm font-medium transition-colors cursor-pointer',
              subTab === 'drill'
                ? 'bg-[var(--card)] text-[var(--accent)] font-semibold shadow-xs'
                : 'text-[var(--mute)] hover:text-[var(--ink)]',
            )}
          >
            <Sparkles className="size-3.5" />
            <span>{lang === 'zh' ? '六步刷题' : '6-Step Practice'}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="practice-tab-fsrs"
            aria-selected={subTab === 'fsrs'}
            onClick={() => setSubTab('fsrs')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs sm:text-sm font-medium transition-colors cursor-pointer',
              subTab === 'fsrs'
                ? 'bg-[var(--card)] text-[var(--accent)] font-semibold shadow-xs'
                : 'text-[var(--mute)] hover:text-[var(--ink)]',
            )}
          >
            <Brain className="size-3.5" />
            <span>{lang === 'zh' ? '今日 FSRS 复习 & 错因雷达' : 'FSRS Review & Radar'}</span>
          </button>
        </div>

        {subTab === 'drill' && state?.page_id ? (
          <button
            type="button"
            onClick={() => setMobileSourceOpen(true)}
            className="lg:hidden inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] cursor-pointer"
          >
            <FileText className="size-3.5 text-[var(--accent)]" />
            <span>{lang === 'zh' ? '查看题目原页' : 'Source Page'}</span>
          </button>
        ) : null}
      </div>

      {/* Sub-Tab 1: 6-Step Practice */}
      {subTab === 'drill' ? (
        <div
          className={cn(
            'grid gap-4 items-start',
            sourceOpen ? 'lg:grid-cols-[minmax(300px,0.85fr)_minmax(0,1.35fr)]' : 'grid-cols-1',
          )}
        >
          {sourceOpen ? (
            <div className="hidden lg:block sticky top-20 h-[calc(100vh-140px)]">
              <SourcePane
                course={course}
                pageId={state?.page_id ?? null}
                highlightCite={state?.cite || null}
                onClose={() => setSourceOpen(false)}
                lang={lang}
                className="h-full"
              />
            </div>
          ) : null}

          <section className="surface-card rounded-2xl overflow-hidden">
            {/* Step Strip */}
            <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--side)]/40 px-4 py-2.5 overflow-x-auto">
              <div className="flex items-center gap-1.5">
                {!sourceOpen ? (
                  <button
                    type="button"
                    onClick={() => setSourceOpen(true)}
                    className="hidden lg:inline-flex size-7 items-center justify-center rounded-lg border border-[var(--line)] text-[var(--mute)] hover:text-[var(--accent)] mr-1 cursor-pointer"
                    title={lang === 'zh' ? '显示原页预览' : 'Show source pane'}
                  >
                    <PanelLeftOpen className="size-3.5" />
                  </button>
                ) : null}
                {PRACTICE_STEPS.map((s) => (
                  <span
                    key={s.step}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs whitespace-nowrap',
                      step === s.step
                        ? 'bg-[var(--accent)] text-[var(--solid-ink)] font-semibold'
                        : step > s.step
                          ? 'bg-[var(--good-tint)] text-[var(--good)]'
                          : 'text-[var(--mute)]',
                    )}
                  >
                    <span className="font-mono text-[10px]">{s.step}</span>
                    <span className="hidden sm:inline">{lang === 'zh' ? s.zh : s.en}</span>
                  </span>
                ))}
              </div>
              {state && state.practice_remaining > 0 ? (
                <span className="shrink-0 rounded-full bg-[var(--tint)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                  {lang === 'zh'
                    ? `队列余 ${state.practice_remaining} 题`
                    : `${state.practice_remaining} left`}
                </span>
              ) : null}
            </div>

            <div className="p-5 sm:p-6 space-y-5">
              {loadingPractice ? (
                <div className="flex items-center justify-center py-14 text-[var(--mute)]">
                  <Loader2 className="size-5 animate-spin mr-2" />
                  <span className="text-sm">{lang === 'zh' ? '载入题目中...' : 'Loading...'}</span>
                </div>
              ) : !state || step === 0 ? (
                <div className="flex flex-col items-center justify-center py-14 text-center space-y-4">
                  <div className="text-base font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '准备好开始六步实战了吗？' : 'Ready to start a 6-step drill?'}
                  </div>
                  <button
                    type="button"
                    data-testid="practice-start-btn"
                    disabled={busyPractice}
                    onClick={() => callPractice('next')}
                    className="inline-flex items-center gap-2 rounded-2xl bg-[var(--solid)] px-5 py-2.5 text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 cursor-pointer disabled:opacity-60"
                  >
                    <span>{lang === 'zh' ? '抽取第一题' : 'Start First Question'}</span>
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              ) : (
                <>
                  {/* Question Stem */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--mute)]">
                      {state.chapter ? (
                        <span className="rounded-full bg-[var(--side)] px-2.5 py-0.5 font-medium text-[var(--ink)]">
                          {state.chapter}
                        </span>
                      ) : null}
                      {state.label ? (
                        <span className="rounded-full bg-[var(--warn-tint)] px-2.5 py-0.5 font-medium text-[var(--warn)]">
                          {state.label}
                        </span>
                      ) : null}
                      {state.cite ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSourceOpen(true);
                            if (window.innerWidth < 1024) setMobileSourceOpen(true);
                          }}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--tint)] px-2.5 py-0.5 font-medium text-[var(--accent)] cursor-pointer"
                        >
                          <FileText className="size-3" />
                          <span>{state.cite}</span>
                        </button>
                      ) : null}
                    </div>

                    <div
                      data-testid="practice-stem"
                      className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-4"
                    >
                      <StreamMarkdown content={state.stem} lang={lang} />
                      {state.options ? (
                        <div className="mt-3 border-t border-[var(--line)]/60 pt-2.5 text-sm text-[var(--mute)] whitespace-pre-wrap">
                          {state.options}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* Step 2+: Keywords */}
                  {step >= 2 && state.keywords.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-[var(--mute)]">
                        {lang === 'zh' ? '关键词映射' : 'Keyword Mapping'}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {state.keywords.map((kw, i) => (
                          <span
                            key={i}
                            className="rounded-xl border border-[var(--line)] bg-[var(--side)] px-3 py-1 text-xs text-[var(--ink)]"
                          >
                            {kw}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* Step 3: Intuition Input */}
                  {step === 3 ? (
                    <div className="space-y-2.5 rounded-2xl border border-[var(--accent)]/40 bg-[var(--tint)]/35 p-4">
                      <div className="text-xs font-semibold text-[var(--accent)]">
                        {lang === 'zh' ? '第 3 步 · 写下第一眼文字预判（不用写公式）' : 'Step 3 · Write your first intuition (words only)'}
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          data-testid="practice-intuition-input"
                          value={intuitionText}
                          onChange={(e) => setIntuitionText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSubmitIntuition();
                          }}
                          placeholder={
                            lang === 'zh'
                              ? '例：结果会随边长线性增大...'
                              : 'e.g., The result increases with length...'
                          }
                          className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-2 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid="practice-intuition-submit"
                          disabled={busyPractice || !intuitionText.trim()}
                          onClick={handleSubmitIntuition}
                          className="rounded-xl bg-[var(--solid)] px-4 py-2 text-sm font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                        >
                          {lang === 'zh' ? '提交预判' : 'Submit'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* Step 4+: Derivation & Grading */}
                  {step >= 4 && state.derivation.length > 0 ? (
                    <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/60 p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs font-semibold text-[var(--accent)]">
                        <span>{lang === 'zh' ? '锚点与逐步推导' : 'Anchor & Derivation'}</span>
                        {state.anchor ? <span className="font-mono">{state.anchor}</span> : null}
                      </div>
                      <ul className="space-y-1.5 text-sm">
                        {state.derivation.map((d, i) => (
                          <li key={i} className="leading-relaxed">
                            <StreamMarkdown content={d} lang={lang} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {/* Step 4: Answer + 6-level mastery + 7 mistake tags */}
                  {step === 4 ? (
                    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3.5">
                      <div>
                        <label className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                          {lang === 'zh' ? '输入你的作答' : 'Your Answer'}
                        </label>
                        <textarea
                          data-testid="practice-answer-input"
                          rows={2}
                          value={answerText}
                          onChange={(e) => setAnswerText(e.target.value)}
                          placeholder={lang === 'zh' ? '输入答案或关键步骤...' : 'Enter your answer...'}
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>

                      <div>
                        <div className="mb-1.5 text-xs font-medium text-[var(--mute)]">
                          {lang === 'zh' ? '掌握度自评（可选，6 档）' : 'Mastery Level (Optional)'}
                        </div>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                          {MASTERY_LEVELS.map((m) => (
                            <button
                              key={m.level}
                              type="button"
                              onClick={() =>
                                setSelectedMastery((prev) => (prev === m.level ? null : m.level))
                              }
                              className={cn(
                                'rounded-xl border px-2 py-1.5 text-xs font-medium transition-all cursor-pointer',
                                selectedMastery === m.level
                                  ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                                  : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:border-[var(--line-strong)]',
                              )}
                            >
                              {lang === 'zh' ? m.zh : m.en}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1.5 text-xs font-medium text-[var(--mute)]">
                          {lang === 'zh' ? '错因标签（可选，7 类）' : 'Mistake Tag (Optional)'}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {MISTAKE_TAGS.map((t) => (
                            <button
                              key={t.tag}
                              type="button"
                              onClick={() =>
                                setSelectedTag((prev) => (prev === t.tag ? '' : t.tag))
                              }
                              className={cn(
                                'rounded-full border px-2.5 py-1 text-xs transition-colors cursor-pointer',
                                selectedTag === t.tag
                                  ? 'border-[var(--warn)] bg-[var(--warn-tint)] text-[var(--warn)] font-semibold'
                                  : 'border-[var(--line)] bg-[var(--paper)] text-[var(--mute)] hover:text-[var(--ink)]',
                              )}
                            >
                              {lang === 'zh' ? t.zh : t.en}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={gradeNote}
                          onChange={(e) => setGradeNote(e.target.value)}
                          placeholder={lang === 'zh' ? '补充一条反思备注（可选）' : 'Optional reflection note'}
                          className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid="practice-grade-btn"
                          disabled={busyPractice}
                          onClick={handleGrade}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--solid)] px-5 py-2 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer disabled:opacity-50"
                        >
                          {busyPractice ? <Loader2 className="size-4 animate-spin" /> : null}
                          <span>{lang === 'zh' ? '批改并回验' : 'Grade Answer'}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* Step 5+: Answer & Feedback & Confidence & Tag */}
                  {step >= 5 ? (
                    <div
                      data-testid="practice-grade-result"
                      className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/75 p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <CheckCircle2
                            className={cn(
                              'size-4',
                              (state.graded_score ?? 0) >= 60
                                ? 'text-[var(--good)]'
                                : 'text-[var(--danger)]',
                            )}
                          />
                          <span className="text-sm font-semibold text-[var(--ink)]">
                            {lang === 'zh' ? '参考答案：' : 'Reference Answer: '}
                            <span className="font-mono text-[var(--accent)]">{state.answer || '—'}</span>
                          </span>
                        </div>
                        {state.graded_score !== null ? (
                          <span className="rounded-full bg-[var(--tint)] px-2.5 py-0.5 font-mono text-xs font-bold text-[var(--accent)]">
                            {state.graded_score}%
                          </span>
                        ) : null}
                      </div>

                      {state.feedback.length > 0 ? (
                        <ul className="space-y-1 text-sm">
                          {state.feedback.map((f, i) => (
                            <li key={i}>
                              <StreamMarkdown content={f} lang={lang} />
                            </li>
                          ))}
                        </ul>
                      ) : null}

                      {state.review ? (
                        <div className="rounded-xl bg-[var(--side)]/70 px-3 py-2 text-xs text-[var(--ink)]">
                          <StreamMarkdown content={state.review} lang={lang} />
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)]/60 pt-3">
                        <button
                          type="button"
                          onClick={() => callPractice('confidence', { uncertain: !state.uncertain })}
                          className={cn(
                            'rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                            state.uncertain
                              ? 'border-[var(--warn)] bg-[var(--warn-tint)] text-[var(--warn)]'
                              : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]',
                          )}
                        >
                          {state.uncertain
                            ? lang === 'zh'
                              ? '已标记：不确定/蒙对'
                              : 'Marked Uncertain'
                            : lang === 'zh'
                              ? '标记为蒙对/不确定'
                              : 'Mark Uncertain'}
                        </button>

                        <select
                          aria-label={lang === 'zh' ? '更改错因标签' : 'Update mistake tag'}
                          value={state.srs?.mistake_tag || ''}
                          onChange={(e) => {
                            if (e.target.value) callPractice('tag', { tag: e.target.value });
                          }}
                          className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-xs text-[var(--ink)]"
                        >
                          <option value="">{lang === 'zh' ? '更改错因标签' : 'Change mistake tag'}</option>
                          {MISTAKE_TAGS.map((t) => (
                            <option key={t.tag} value={t.tag}>
                              {lang === 'zh' ? t.zh : t.en}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => callPractice('variant')}
                          className="inline-flex items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                        >
                          <RefreshCw className="size-3.5" />
                          <span>{lang === 'zh' ? '单条件变式' : 'Variant'}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* Step 6 Exam Sentence */}
                  {step === 6 && state.exam_sentence ? (
                    <div className="rounded-2xl border border-[var(--good)]/40 bg-[var(--good-tint)]/60 p-4 text-sm text-[var(--ink)]">
                      <div className="mb-1 text-xs font-semibold text-[var(--good)]">
                        {lang === 'zh' ? '考场规范表述' : 'Exam Wording'}
                      </div>
                      <StreamMarkdown content={state.exam_sentence} lang={lang} />
                    </div>
                  ) : null}

                  {/* Action Footer for Steps 1, 2, 5, 6 */}
                  {(step === 1 || step === 2 || step === 5 || step === 6) && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        data-testid="practice-next-btn"
                        disabled={busyPractice}
                        onClick={() => callPractice('next')}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer disabled:opacity-50"
                      >
                        {busyPractice ? <Loader2 className="size-4 animate-spin" /> : null}
                        <span>
                          {step === 6
                            ? lang === 'zh'
                              ? '下一题'
                              : 'Next Question'
                            : lang === 'zh'
                              ? `下一步 (${step + 1}/6)`
                              : `Next Step (${step + 1}/6)`}
                        </span>
                        <ArrowRight className="size-4" />
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      ) : (
        /* Sub-Tab 2: FSRS Review Queue & Mistake Radar */
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.95fr)] items-start">
          {/* Left: FSRS Flashcard Queue */}
          <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="size-4 text-[var(--accent)]" />
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '今日 FSRS 复习队列' : 'Due FSRS Queue'}
                </h2>
                <span className="rounded-full bg-[var(--tint)] px-2.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent)]">
                  {cards.length}
                </span>
              </div>
              <button
                type="button"
                data-testid="fsrs-generate-btn"
                disabled={generatingCards}
                onClick={handleGenerateFlashcards}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
              >
                {generatingCards ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5 text-[var(--accent)]" />
                )}
                <span>{lang === 'zh' ? '生成本课推理闪卡' : 'Generate Flashcards'}</span>
              </button>
            </div>

            {lastReviewedInfo ? (
              <div
                data-testid="fsrs-last-due"
                className="rounded-xl border border-[var(--good)]/35 bg-[var(--good-tint)]/60 px-3.5 py-2 text-xs text-[var(--good)] flex items-center justify-between"
              >
                <span>
                  {lang === 'zh'
                    ? `上次评分已调度 · 新到期时间：${formatDueRelative(lastReviewedInfo.due_at, lang)}`
                    : `Scheduled · Next due: ${formatDueRelative(lastReviewedInfo.due_at, lang)}`}
                </span>
                <span className="font-mono text-[11px]">{lastReviewedInfo.due_at.slice(0, 16).replace('T', ' ')} UTC</span>
              </div>
            ) : null}

            {loadingFsrs ? (
              <div className="flex items-center justify-center py-14 text-[var(--mute)]">
                <Loader2 className="size-5 animate-spin mr-2" />
                <span className="text-sm">{lang === 'zh' ? '载入复习队列...' : 'Loading queue...'}</span>
              </div>
            ) : !currentCard ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--line)] py-14 px-6 text-center space-y-3">
                <CheckCircle2 className="size-8 text-[var(--good)]" />
                <div className="text-sm font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '当前没有已到期的 FSRS 卡片' : 'No FSRS cards currently due'}
                </div>
                <button
                  type="button"
                  disabled={generatingCards}
                  onClick={handleGenerateFlashcards}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer"
                >
                  <Sparkles className="size-3.5" />
                  <span>{lang === 'zh' ? '生成本课推理闪卡' : 'Generate Reasoning Flashcards'}</span>
                </button>
              </div>
            ) : (
              <div
                data-testid="fsrs-card"
                className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/75 p-5 space-y-4"
              >
                <div className="flex items-center justify-between text-xs text-[var(--mute)]">
                  <span className="rounded-full bg-[var(--tint)] px-2.5 py-0.5 font-medium text-[var(--accent)]">
                    {currentCard.card_type}
                  </span>
                  <span className="font-mono">
                    #{currentCard.id} · reps {currentCard.reps}
                  </span>
                </div>

                {/* Front Side — Always shown */}
                <div data-testid="fsrs-card-front" className="min-h-[96px]">
                  <StreamMarkdown content={currentCard.front} lang={lang} />
                </div>

                {/* Back Side — Strictly hidden until flipped! */}
                {!flipped ? (
                  <div className="pt-2">
                    <button
                      type="button"
                      data-testid="fsrs-flip-btn"
                      onClick={() => setFlipped(true)}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--solid)] py-2.5 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 transition-all cursor-pointer"
                    >
                      <RotateCw className="size-4" />
                      <span>{lang === 'zh' ? '翻面核对答案与出处' : 'Flip to Reveal Back & Source'}</span>
                    </button>
                  </div>
                ) : (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    data-testid="fsrs-card-back"
                    className="space-y-4 border-t border-[var(--line)] pt-4"
                  >
                    <div className="rounded-xl bg-[var(--card)] p-4 border border-[var(--line)]/80">
                      <StreamMarkdown content={currentCard.back} lang={lang} />
                      {currentCard.source_ref ? (
                        <div className="mt-2.5 inline-flex items-center gap-1 rounded-full bg-[var(--tint)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent)]">
                          <FileText className="size-3" />
                          <span>{currentCard.source_ref}</span>
                        </div>
                      ) : null}
                    </div>

                    {/* Optional mistake tag + note before rating */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {MISTAKE_TAGS.map((t) => (
                          <button
                            key={t.tag}
                            type="button"
                            onClick={() => setReviewTag((prev) => (prev === t.tag ? '' : t.tag))}
                            className={cn(
                              'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer',
                              reviewTag === t.tag
                                ? 'border-[var(--warn)] bg-[var(--warn-tint)] text-[var(--warn)] font-semibold'
                                : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]',
                            )}
                          >
                            {lang === 'zh' ? t.zh : t.en}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={reviewNote}
                        onChange={(e) => setReviewNote(e.target.value)}
                        placeholder={lang === 'zh' ? '记一条复习备注（可选）' : 'Optional review note'}
                        className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    {/* 6-Level Mastery Rating Buttons */}
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                      {MASTERY_LEVELS.map((m) => (
                        <button
                          key={m.level}
                          type="button"
                          data-testid={`fsrs-rate-${m.level}`}
                          disabled={submittingReview}
                          onClick={() => handleReviewCard(m.level)}
                          className={cn(
                            'flex flex-col items-center justify-center rounded-xl border px-2 py-2 text-xs font-semibold transition-all cursor-pointer disabled:opacity-50',
                            m.tone === 'danger' &&
                              'border-[var(--danger)]/35 bg-[var(--danger-tint)]/60 text-[var(--danger)] hover:bg-[var(--danger-tint)]',
                            m.tone === 'warn' &&
                              'border-[var(--warn)]/35 bg-[var(--warn-tint)]/60 text-[var(--warn)] hover:bg-[var(--warn-tint)]',
                            m.tone === 'accent' &&
                              'border-[var(--accent)]/35 bg-[var(--tint)]/70 text-[var(--accent)] hover:bg-[var(--tint)]',
                            m.tone === 'good' &&
                              'border-[var(--good)]/35 bg-[var(--good-tint)]/70 text-[var(--good)] hover:bg-[var(--good-tint)]',
                          )}
                        >
                          <span className="font-mono text-sm">{m.level}</span>
                          <span className="text-[11px]">{lang === 'zh' ? m.shortZh : m.shortEn}</span>
                        </button>
                      ))}
                    </div>
                  </motion.div>
                )}
              </div>
            )}
          </section>

          {/* Right: Mistake Radar */}
          <section data-testid="mistake-radar" className="surface-card rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex items-center gap-2">
              <Radar className="size-4 text-[var(--warn)]" />
              <h2 className="text-base font-bold text-[var(--ink)]">
                {lang === 'zh' ? '错因雷达与薄弱点' : 'Mistake Radar & Weak Points'}
              </h2>
            </div>

            {/* By Mistake Tag */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mute)]">
                <Tag className="size-3.5" />
                <span>{lang === 'zh' ? '错因分布' : 'By Mistake Tag'}</span>
              </div>
              {Object.keys(radar?.by_tag ?? {}).length === 0 ? (
                <p className="text-xs text-[var(--mute)]">
                  {lang === 'zh' ? '暂无错因记录，完成刷题或 FSRS 评分后自动聚合。' : 'No mistake records yet.'}
                </p>
              ) : (
                <div className="space-y-2">
                  {Object.entries(radar?.by_tag ?? {})
                    .sort((a, b) => b[1] - a[1])
                    .map(([tag, count]) => (
                      <div key={tag} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[var(--ink)]">{mistakeTagLabel(tag, lang)}</span>
                          <span className="font-mono text-[var(--mute)]">{count}</span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--side)]">
                          <div
                            className="h-full rounded-full bg-[var(--warn)]"
                            style={{ width: `${Math.round((count / maxTagCount) * 100)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>

            {/* By Chapter */}
            {Object.keys(radar?.by_chapter ?? {}).length > 0 ? (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--mute)]">
                  {lang === 'zh' ? '章节薄弱热力' : 'By Chapter'}
                </div>
                <div className="space-y-2">
                  {Object.entries(radar?.by_chapter ?? {}).map(([ch, count]) => (
                    <div key={ch} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="truncate text-[var(--ink)]">{ch}</span>
                        <span className="font-mono text-[var(--mute)]">{count}</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--side)]">
                        <div
                          className="h-full rounded-full bg-[var(--danger)]"
                          style={{ width: `${Math.round((count / maxChapterCount) * 100)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Weak Points (Click to jump straight to Tutor!) */}
            {(radar?.weak_points?.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mute)]">
                  <AlertTriangle className="size-3.5 text-[var(--danger)]" />
                  <span>{lang === 'zh' ? '优先补漏考点（点击直达私教）' : 'Priority Weak Points'}</span>
                </div>
                <div className="space-y-1.5">
                  {radar!.weak_points.map((wp, idx) => (
                    <button
                      key={`${wp.concept_id ?? 'x'}-${idx}`}
                      type="button"
                      disabled={wp.concept_id === null}
                      onClick={() => {
                        if (wp.concept_id !== null) onJumpToConcept(wp.concept_id);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-left text-xs hover:border-[var(--accent)] transition-colors cursor-pointer disabled:cursor-default"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[var(--ink)]">
                          {wp.title || wp.chapter}
                        </div>
                        <div className="truncate text-[11px] text-[var(--mute)]">{wp.chapter}</div>
                      </div>
                      <span className="shrink-0 rounded-full bg-[var(--danger-tint)] px-2 py-0.5 font-mono text-xs font-semibold text-[var(--danger)]">
                        {wp.count}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Recent Notes */}
            {(radar?.recent_notes?.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--mute)]">
                  {lang === 'zh' ? '最近复习备注' : 'Recent Review Notes'}
                </div>
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {radar!.recent_notes.map((n, i) => (
                    <div
                      key={i}
                      className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/70 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between text-[11px] text-[var(--mute)] mb-0.5">
                        <span>{n.mistake_tag ? mistakeTagLabel(n.mistake_tag, lang) : 'Note'}</span>
                        <span>{formatTimeMs(n.review_time_ms)}</span>
                      </div>
                      <div className="text-[var(--ink)]">{n.note}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        </div>
      )}

      {/* Mobile Source Drawer */}
      <AnimatePresence>
        {mobileSourceOpen ? (
          <div className="fixed inset-0 z-50 flex items-end lg:hidden">
            <div
              className="fixed inset-0 bg-black/40 backdrop-blur-xs"
              onClick={() => setMobileSourceOpen(false)}
            />
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="relative z-10 w-full p-2"
            >
              <SourcePane
                course={course}
                pageId={state?.page_id ?? null}
                highlightCite={state?.cite || null}
                onClose={() => setMobileSourceOpen(false)}
                lang={lang}
                mode="drawer"
              />
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
