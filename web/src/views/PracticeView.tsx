import { bindShortcuts } from '@/lib/shortcuts';
import { useOverlayGuard } from '@/lib/overlayStack';
import { createStore, useStore, useWorkspace } from '@/lib/workspaceStore';
import { optimisticUpdate } from '@/lib/queryCache';
import { computeWeightedChecklist, prepareRetest, scoreChecklist, splitScoringPoints } from '@/lib/antiFakeMastery';
import { buildClozeDeck } from '@/lib/clozeEngine';
import { EMPTY_ASSETS } from '@/lib/assets';
import { DraftSlot, useDraft } from '@/components/ui/DraftSlot';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import {
  AlertTriangle,
  ArrowRight,
  Brain,
  CheckCircle2,
  FileText,
  ImagePlus,
  Layers,
  Loader2,
  PanelLeftOpen,
  Radar,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Zap,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, getMediaUrl, uploadMedia } from '@/lib/api';
import { MASTERY_LEVELS, MISTAKE_TAGS, PRACTICE_STEPS, mistakeTagLabel } from '@/lib/i18n';
import type {
  Lang,
  MasteryLevel,
  MediaItem,
  MistakeRadarResponse,
  MistakeTag,
  PracticeState,
  SrsCard,
} from '@/lib/types';
import { cn, formatDueRelative, formatTimeMs, getLocalTimezone } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { SourcePane } from '@/components/SourcePane';
import { DropzoneField } from '@/components/ui/DropzoneField';
import { DataTable } from '@/components/ui/DataTable';
import { NumberFlow } from '@/components/ui/NumberFlow';
import { EmptyIllustration } from '@/components/ui/OpticalBadge';
import { TraceCapsule } from '@/components/ui/TraceCapsule';
import { InlineMediaText } from '@/components/ui/InlineMediaText';
import { PrismImageLightbox, PrismProgressBar } from '@/components/ui/PrismPrimitives';
import { toast } from '@/components/ui/sonner';

export interface PracticeViewProps {
  course: string;
  initialSubTab?: 'drill' | 'fsrs';
  onDueCountChange: (count: number) => void;
  onJumpToConcept: (conceptId: number) => void;
  onRunLens?: (lensId: string, opts?: { conceptId?: number | null; questionId?: number | null; topic?: string }) => void;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onOpenSettings: () => void;
  lang: Lang;
}

export function PracticeView({
  course,
  initialSubTab = 'drill',
  onDueCountChange,
  onJumpToConcept,
  onRunLens,
  onRunAsyncJob,
  onOpenSettings,
  lang,
}: PracticeViewProps) {
  const { study } = useWorkspace();
  const drillFilters = useStore(study.filters);
  const [subTab, setSubTab] = useState<'drill' | 'fsrs' | 'cloze'>(initialSubTab);
  const [checkedPoints, setCheckedPoints] = useState<number[]>([]);
  const [clozeRevealed, setClozeRevealed] = useState<Record<string, boolean>>({});
  const [clozeIdx, setClozeIdx] = useState(0);
  const [evergreenBusy, setEvergreenBusy] = useState(false);

  // Sync sub-tab when parent navigates directly to FSRS
  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  // Six-step practice state
  const [state, setState] = useState<PracticeState | null>(null);
  const [loadingPractice, setLoadingPractice] = useState(false);
  const [busyPractice, setBusyPractice] = useState(false);
  const [intuitionTextDraft, setIntuitionText] = useDraft('');
  const [answerTextDraft, setAnswerText] = useDraft('');
  const [selectedMastery, setSelectedMastery] = useState<MasteryLevel | null>(null);
  const [selectedTag, setSelectedTag] = useState<MistakeTag | ''>('');
  const [gradeNoteDraft, setGradeNote] = useDraft('');
  const [gradePhoto, setGradePhoto] = useState<MediaItem | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [questionStartMs, setQuestionStartMs] = useState(() => Date.now());
  const [sourceOpen, setSourceOpen] = useState(true);
  const [mobileSourceOpen, setMobileSourceOpen] = useState(false);

  // FSRS & Mistake Radar state
  const cardStore = useMemo(() => createStore<SrsCard[]>([]), [course]);
  const cards = useStore(cardStore);
  const queueVersion = useRef(0);
  const courseVersion = useRef(0);
  useEffect(() => () => {
    queueVersion.current++;
    courseVersion.current++;
  }, [course]);
  const [radar, setRadar] = useState<MistakeRadarResponse | null>(null);
  const [loadingFsrs, setLoadingFsrs] = useState(false);
  const [generatingCards, setGeneratingCards] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [reviewTag, setReviewTag] = useState<MistakeTag | ''>('');
  const [reviewNoteDraft, setReviewNote] = useDraft('');
  const [cardShownAt, setCardShownAt] = useState(() => Date.now());
  const [lastReviewedInfo, setLastReviewedInfo] = useState<{ due_at: string; reps: number } | null>(null);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; meta?: string } | null>(null);

  // Resolve once on entry. Changes in due time must not reorder a live answer.
  const [retest, setRetest] = useState(() => prepareRetest(''));
  const enterQuestion = useCallback(async (res: PracticeState) => {
    const version = courseVersion.current;
    const mastery = res.options && res.id != null
      ? await study.refreshMastery(course).catch(() => null)
      : null;
    if (version !== courseVersion.current) return;
    setRetest(prepareRetest(res.options || '', mastery?.recommendations?.find(r => r.qid === res.id)));
    setState(res);
  }, [course, study]);

  const loadPracticeStatus = useCallback(async () => {
    const version = courseVersion.current;
    setLoadingPractice(true);
    try {
      const res = await apiPost<PracticeState>('status', { course, lang });
      if (courseVersion.current !== version) return;
      await enterQuestion(res);
      setQuestionStartMs(Date.now());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingPractice(false);
    }
  }, [course, lang, enterQuestion]);

  const loadFsrsAndRadar = useCallback(async () => {
    const version = ++queueVersion.current;
    const current = () => version === queueVersion.current;
    const receiveCards = ({ cards: list = [] }: { cards: SrsCard[] }) => {
      if (!current()) return;
      if (cardStore.get()[0]?.id !== list[0]?.id) {
        setFlipped(false);
        setCardShownAt(Date.now());
        setReviewTag('');
        setReviewNote('');
      }
      cardStore.set(list);
      onDueCountChange(list.length);
    };
    const receiveRadar = (data: MistakeRadarResponse) => {
      if (current()) setRadar(data);
    };
    setLoadingFsrs(true);
    try {
      const [qRes, rRes] = await Promise.all([
        apiPost<{ cards: SrsCard[] }>('review_queue', { course, limit: 100, ...study.drillOptions() }, receiveCards),
        apiPost<MistakeRadarResponse>('mistake_radar', { course }, receiveRadar),
      ]);
      receiveCards(qRes);
      receiveRadar(rRes);
    } catch (err) {
      if (current()) toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      if (current()) setLoadingFsrs(false);
    }
  }, [course, cardStore, onDueCountChange, setReviewNote, study]);

  useEffect(() => {
    loadPracticeStatus();
  }, [loadPracticeStatus]);

  useEffect(() => {
    if (subTab === 'fsrs' || subTab === 'cloze') {
      loadFsrsAndRadar();
    }
  }, [subTab, loadFsrsAndRadar]);

  useEffect(() => {
    setCheckedPoints([]);
  }, [state?.id, state?.step]);

  const callPractice = async (action: string, params: Record<string, unknown> = {}) => {
    const version = courseVersion.current;
    setBusyPractice(true);
    try {
      const filters = action === 'next' || action === 'practice' ? study.drillOptions() : {};
      const res = await apiPost<PracticeState>(action, { course, lang, ...filters, ...params });
      if (version !== courseVersion.current) return;
      if ((action === 'next' && res.step === 1) || action === 'variant' || state?.id !== res.id || state?.options !== res.options) {
        await enterQuestion(res);
      } else {
        setState(res);
      }
      if (action === 'next' || action === 'variant') {
        setIntuitionText('');
        setAnswerText('');
        setSelectedMastery(null);
        setSelectedTag('');
        setGradeNote('');
        setQuestionStartMs(Date.now());
      }
      if (action === 'grade' && typeof res.score === 'number') {
        playSound(res.score >= 60 ? 'checkPass' : 'checkMiss');
      } else {
        playSound('pebble');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPractice(false);
    }
  };

  const handleSubmitIntuition = () => {
    if (!intuitionTextDraft.get().trim()) return;
    callPractice('submit-intuition', { intuition: retest.toOriginal(intuitionTextDraft.get().trim()) });
  };

  const handleGrade = async () => {
    const payload: Record<string, unknown> = {
      answer: retest.toOriginal(answerTextDraft.get().trim()),
      timezone: getLocalTimezone(),
      duration_ms: Math.max(0, Date.now() - questionStartMs),
    };
    if (selectedMastery !== null) payload.mastery_level = selectedMastery;
    if (selectedTag) payload.mistake_tag = selectedTag;
    if (gradeNoteDraft.get().trim()) payload.note = gradeNoteDraft.get().trim();

    if (gradePhoto) {
      setBusyPractice(true);
      try {
        const res = await onRunAsyncJob<PracticeState & { error?: string }>(
          'grade',
          { course, lang, ...payload, media_id: gradePhoto.id },
          lang === 'zh' ? '正在转录手写答卷并评分...' : 'Transcribing handwriting & grading...',
        );
        if (!res) return;
        if (res.error) {
          toast.error(res.error);
          return;
        }
        setState(res);
        setGradePhoto(null);
        playSound(typeof res.score === 'number' && res.score >= 60 ? 'checkPass' : 'checkMiss');
      } finally {
        setBusyPractice(false);
      }
      return;
    }

    await callPractice('grade', payload);
  };

  const handleGenerateFlashcards = async () => {
    setGeneratingCards(true);
    try {
      const res = await apiPost<{ cards: SrsCard[] }>('flashcards', { course });
      playSound('crystal');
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
    if (!currentCard || submittingReview) return;
    const version = ++queueVersion.current;
    setSubmittingReview(true);
    setFlipped(false);
    try {
      const payload: Record<string, unknown> = {
        course,
        card_id: currentCard.id,
        mastery_level: level,
        timezone: getLocalTimezone(),
        duration_ms: Math.max(0, Date.now() - cardShownAt),
      };
      if (reviewTag) payload.mistake_tag = reviewTag;
      if (reviewNoteDraft.get().trim()) payload.note = reviewNoteDraft.get().trim();

      const res = await optimisticUpdate<SrsCard[], { card: SrsCard }>(
        'fsrs', cardStore, list => list.filter(card => card.id !== currentCard.id),
        () => apiPost<{ card: SrsCard }>('review', payload),
      );
      if (version !== queueVersion.current) return;
      setCardShownAt(Date.now());
      setLastReviewedInfo({ due_at: res.card.due_at, reps: res.card.reps });
      playSound(level >= 3 ? 'checkPass' : 'checkMiss');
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
      if (version !== queueVersion.current) return;
      setFlipped(true);
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingReview(false);
    }
  };

  const hasOverlay = useOverlayGuard();
  useEffect(() => {
    if (subTab !== 'fsrs' || !currentCard || loadingFsrs || submittingReview || lightbox) return;
    const rate = (level: MasteryLevel) => {
      if (hasOverlay() || !flipped) return false;
      void handleReviewCard(level);
    };
    return bindShortcuts({
      Space: () => {
        if (hasOverlay() || flipped) return false;
        playSound('flip');
        setFlipped(true);
      },
      '1': () => rate(1), '2': () => rate(2), '3': () => rate(3), '4': () => rate(4),
    });
  }, [subTab, currentCard, loadingFsrs, submittingReview, lightbox, flipped, hasOverlay, handleReviewCard]);

  const maxTagCount = useMemo(() => {
    const vals = Object.values(radar?.by_tag ?? {});
    return Math.max(1, ...vals);
  }, [radar]);

  const maxChapterCount = useMemo(() => {
    const vals = Object.values(radar?.by_chapter ?? {});
    return Math.max(1, ...vals);
  }, [radar]);

  const weakColumns = useMemo<ColumnDef<MistakeRadarResponse['weak_points'][number], unknown>[]>(
    () => [
      {
        accessorKey: 'title',
        header: lang === 'zh' ? '考点 / 章节' : 'Concept / Chapter',
        cell: ({ row }) => (
          <div>
            <div className="font-semibold text-[var(--ink)]">{row.original.title || row.original.chapter}</div>
            <div className="text-[10px] text-[var(--mute)]">{row.original.chapter}</div>
          </div>
        ),
      },
      {
        accessorKey: 'count',
        header: lang === 'zh' ? '错次' : 'Misses',
        cell: (info) => (
          <span className="cc-badge-danger rounded-full px-2 py-0.5 font-mono text-[10px] font-bold">
            {String(info.getValue())}
          </span>
        ),
      },
      {
        id: 'actions',
        header: lang === 'zh' ? '操作' : 'Action',
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            {row.original.concept_id !== null ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToConcept(row.original.concept_id!);
                }}
                className="rounded-lg bg-[var(--tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)] cursor-pointer"
              >
                {lang === 'zh' ? '精讲' : 'Tutor'}
              </button>
            ) : null}
            {onRunLens ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRunLens('explain_twice', {
                    conceptId: row.original.concept_id,
                    topic: row.original.title || row.original.chapter,
                  });
                }}
                className="rounded-lg border border-[var(--line)] px-2 py-0.5 text-[10px] text-[var(--ink)] cursor-pointer"
              >
                {lang === 'zh' ? '透镜' : 'Lens'}
              </button>
            ) : null}
          </div>
        ),
      },
    ],
    [lang, onJumpToConcept, onRunLens],
  );

  const step = state?.step ?? 0;
  const clozeDeck = useMemo(() => buildClozeDeck(cards, '', 40), [cards]);
  const currentCloze = clozeDeck[clozeIdx % Math.max(1, clozeDeck.length)] ?? null;
  const scoringPoints = useMemo(
    () => (step >= 5 && !state?.options && state?.answer ? splitScoringPoints(state.answer) : []),
    [step, state?.options, state?.answer],
  );
  const checklistResult = useMemo(
    () => scoreChecklist(scoringPoints, checkedPoints, 100),
    [scoringPoints, checkedPoints],
  );
  const weightedChecklist = useMemo(
    () => computeWeightedChecklist(scoringPoints, checkedPoints, state?.rubric),
    [scoringPoints, checkedPoints, state?.rubric],
  );
  const isShuffledRetest = retest.displayToOriginal.some((v, i) => v !== i);

  const handleToggleCardEvergreen = async (card: SrsCard) => {
    setEvergreenBusy(true);
    try {
      const next = !card.evergreen;
      await study.setEvergreen(course, { card_id: card.id }, next);
      cardStore.set(cardStore.get().map((c) => (c.id === card.id ? { ...c, evergreen: next } : c)));
      playSound('snap');
      toast.success(next ? (lang === 'zh' ? '已设为常青（保留率 0.80）' : 'Marked evergreen') : lang === 'zh' ? '已取消常青星标' : 'Unmarked evergreen');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setEvergreenBusy(false);
    }
  };
  const cardMedia = currentCard?.media ?? [];
  const isVisionCard = currentCard?.card_type === 'vision';
  const frontMedia = isVisionCard ? cardMedia.slice(0, 1) : [];
  const backMedia = isVisionCard ? cardMedia.slice(1) : cardMedia;

  return (
    <div className="mx-auto max-w-[1380px] px-3 pb-12 pt-20 max-xl:pt-28 sm:px-6 space-y-4">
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
          <button
            type="button"
            role="tab"
            data-testid="practice-tab-cloze"
            aria-selected={subTab === 'cloze'}
            onClick={() => setSubTab('cloze')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs sm:text-sm font-medium transition-colors cursor-pointer',
              subTab === 'cloze'
                ? 'bg-[var(--card)] text-[var(--accent)] font-semibold shadow-xs'
                : 'text-[var(--mute)] hover:text-[var(--ink)]',
            )}
          >
            <Zap className="size-3.5" />
            <span>{lang === 'zh' ? '48h 挖空速背' : '48h Cloze'}</span>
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
                onRunAsyncJob={onRunAsyncJob}
                onOpenSettings={onOpenSettings}
                lang={lang}
                className="h-full"
              />
            </div>
          ) : null}

          <section className="surface-card rounded-2xl overflow-hidden cc-reading-prose">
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
                        ? 'cc-badge-accent font-semibold'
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
                      className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/75 p-4"
                    >
                      <div className="cc-reading-column">
                        <StreamMarkdown content={state.stem} lang={lang} />
                      </div>
                      {state.options ? (
                        <div className="mt-3 border-t border-[var(--line)]/60 pt-2.5 space-y-2">
                          {isShuffledRetest ? (
                            <div
                              data-testid="retest-shuffled-badge"
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--good)]/40 bg-[var(--good-tint)]/70 px-2.5 py-0.5 text-[10px] font-semibold text-[var(--good)]"
                            >
                              <ShieldCheck className="size-3" />
                              <span>{lang === 'zh' ? '选项已防背位置洗牌' : 'Options shuffled to prevent rote position recall'}</span>
                            </div>
                          ) : null}
                          <div className="text-sm text-[var(--mute)] whitespace-pre-wrap cc-reading-column">
                            {retest.options}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>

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

                  {step === 3 ? (
                    <div className="space-y-2.5 rounded-2xl border border-[var(--accent)]/40 bg-[var(--tint)]/35 p-4">
                      <div className="text-xs font-semibold text-[var(--accent)]">
                        {lang === 'zh' ? '第 3 步 · 写下第一眼文字预判（不用写公式）' : 'Step 3 · Write your first intuition'}
                      </div>
                      <DraftSlot store={intuitionTextDraft}>{(intuitionText) => (
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            data-testid="practice-intuition-input"
                            value={intuitionText}
                            onChange={(e) => setIntuitionText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleSubmitIntuition();
                            }}
                            placeholder={lang === 'zh' ? '例：结果会随边长线性增大...' : 'e.g., Increases with length...'}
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
                      )}</DraftSlot>
                    </div>
                  ) : null}

                  {step >= 4 && state.derivation.length > 0 ? (
                    <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/65 p-4 space-y-2">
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

                  {step === 4 ? (
                    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3.5">
                      <div>
                        <label className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                          {lang === 'zh' ? '输入你的作答' : 'Your Answer'}
                        </label>
                        <DraftSlot store={answerTextDraft}>{(answerText) => (
                          <textarea
                            data-testid="practice-answer-input"
                            rows={2}
                            value={answerText}
                            onChange={(e) => setAnswerText(e.target.value)}
                            placeholder={lang === 'zh' ? '输入答案或关键步骤...' : 'Enter your answer...'}
                            className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        )}</DraftSlot>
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
                              onClick={() => setSelectedMastery((prev) => (prev === m.level ? null : m.level))}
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
                              onClick={() => setSelectedTag((prev) => (prev === t.tag ? '' : t.tag))}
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

                      <div className="flex flex-wrap items-center gap-2">
                        <DropzoneField
                          compact
                          accept={{ 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'] }}
                          maxSize={6 * 1024 * 1024}
                          disabled={uploadingPhoto}
                          onFiles={async (files) => {
                            if (!files[0]) return;
                            setUploadingPhoto(true);
                            try {
                              const media = await uploadMedia(course, files[0]);
                              setGradePhoto(media);
                              if (retest.displayToOriginal.some((value, index) => index !== value)) {
                                toast.info(lang === 'zh'
                                  ? '本次选项已打乱。手写请写出选项内容，别只写字母，识别后可能误判。请在作答框补填本次选项字母。'
                                  : 'Shuffled options. Write the option text in your photo, since letters alone may be misgraded. Also type the displayed letters.');
                              }
                              playSound('glint');
                              toast.success(lang === 'zh' ? `已上传手写稿 #${media.id}` : `Uploaded #${media.id}`);
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : String(err));
                            } finally {
                              setUploadingPhoto(false);
                            }
                          }}
                          onReject={(msg) => toast.error(msg)}
                          className="flex-1 min-w-[200px]"
                        >
                          <div className="flex items-center gap-2 text-xs text-[var(--mute)]">
                            {uploadingPhoto ? (
                              <Loader2 className="size-3.5 animate-spin text-[var(--accent)]" />
                            ) : (
                              <ImagePlus className="size-3.5 text-[var(--accent)]" />
                            )}
                            <span>
                              {gradePhoto
                                ? lang === 'zh' ? `已附手写图 #${gradePhoto.id}（提交将先识别转录）` : `Photo #${gradePhoto.id} attached`
                                : lang === 'zh' ? '可选：上传手写过程图 (PNG/JPEG)' : 'Optional: handwriting photo'}
                            </span>
                          </div>
                        </DropzoneField>
                        {gradePhoto ? (
                          <button
                            type="button"
                            onClick={() => setGradePhoto(null)}
                            className="rounded-lg border border-[var(--line)] px-2 py-1 text-[11px] text-[var(--danger)] cursor-pointer"
                          >
                            {lang === 'zh' ? '移除' : 'Clear'}
                          </button>
                        ) : null}
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <DraftSlot store={gradeNoteDraft}>{(gradeNote) => (
                          <input
                            type="text"
                            value={gradeNote}
                            onChange={(e) => setGradeNote(e.target.value)}
                            placeholder={lang === 'zh' ? '补充一条反思备注（可选）' : 'Optional reflection note'}
                            className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        )}</DraftSlot>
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
                              (state.graded_score ?? 0) >= 60 ? 'text-[var(--good)]' : 'text-[var(--danger)]',
                            )}
                          />
                          <span className="text-sm font-semibold text-[var(--ink)]">
                            {lang === 'zh' ? '参考答案：' : 'Reference Answer: '}
                            <span className="font-mono text-[var(--accent)]">{retest.toDisplay(state.answer || '—')}</span>
                          </span>
                        </div>
                        {state.graded_score !== null ? (
                          <span className="rounded-full bg-[var(--tint)] px-2.5 py-0.5 font-mono text-xs font-bold text-[var(--accent)]">
                            {state.graded_score}%
                          </span>
                        ) : null}
                      </div>

                      {state.transcript ? (
                        <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs text-[var(--mute)]">
                          <span className="font-semibold text-[var(--ink)] mr-1">OCR:</span>
                          {state.transcript}
                        </div>
                      ) : null}

                      {state.line_grades && state.line_grades.length > 0 ? (
                        <div className="space-y-1.5">
                          {state.line_grades.map((lg) => (
                            <div
                              key={lg.number}
                              className={cn(
                                'flex flex-wrap items-start gap-2 rounded-xl border border-l-[3px] px-2.5 py-2 text-xs',
                                lg.mark === '✓'
                                  ? 'border-[var(--good)]/25 border-l-[var(--good)] bg-[var(--good-tint)]/55 text-[var(--good)]'
                                  : 'border-[var(--danger)]/25 border-l-[var(--danger)] bg-[var(--danger-tint)]/55 text-[var(--danger)]',
                              )}
                            >
                              <span
                                className={cn(
                                  'inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-bold shrink-0',
                                  lg.mark === '✓' ? 'cc-badge-good' : 'cc-badge-danger',
                                )}
                              >
                                {lg.mark} L{String(lg.number).padStart(2, '0')}
                              </span>
                              <span className="text-[var(--ink)]">{retest.toDisplay(lg.text)}</span>
                              {lg.reason ? <span className="ml-auto text-[11px] font-medium opacity-90">{retest.toDisplay(lg.reason)}</span> : null}
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {state.feedback.length > 0 ? (
                        <ul className="space-y-1 text-sm">
                          {state.feedback.map((f, i) => (
                            <li key={i}>
                              <InlineMediaText
                                course={course}
                                content={retest.toDisplay(f)}
                                inlineMedia={i === 0 ? state.inline_media : undefined}
                                onOpenImage={(src, alt, meta) => setLightbox({ src, alt, meta })}
                                lang={lang}
                              />
                            </li>
                          ))}
                        </ul>
                      ) : null}

                      {scoringPoints.length >= 2 ? (
                        <div
                          data-testid="scoring-checklist-card"
                          className="rounded-xl border border-[var(--accent)]/35 bg-[var(--card)] p-3.5 space-y-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-[var(--ink)] inline-flex items-center gap-1.5">
                              <ShieldCheck className="size-3.5 text-[var(--accent)]" />
                              <span>{lang === 'zh' ? '防假会 · 采分点勾选自检' : 'Self-Check Scoring Points'}</span>
                            </span>
                            <span
                              data-testid="scoring-checklist-badge"
                              className={cn(
                                'rounded-full px-2 py-0.5 font-mono text-[10px] font-bold cc-tabular',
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
                                    'flex items-start gap-2 rounded-lg border px-2.5 py-1.5 cursor-pointer transition-colors',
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
                                    <span className="cc-tier-t0 shrink-0 rounded-full px-1.5 py-0.2 text-[9px] font-semibold">
                                      {lang === 'zh' ? '核心必答' : 'Core'}
                                    </span>
                                  ) : null}
                                </label>
                              );
                            })}
                          </div>
                          {checklistResult.redCard ? (
                            <p className="text-[11px] text-[var(--danger)]">
                              {lang === 'zh'
                                ? '漏掉核心采分点，建议标为不确定/回炉再练一次。'
                                : 'Core scoring point missed — consider marking for retest.'}
                            </p>
                          ) : null}
                        </div>
                      ) : null}

                      <TraceCapsule
                        trace={state.trace}
                        onJumpToConcept={onJumpToConcept}
                        lang={lang}
                      />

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
                            ? lang === 'zh' ? '已标记：不确定/蒙对' : 'Marked Uncertain'
                            : lang === 'zh' ? '标记为蒙对/不确定' : 'Mark Uncertain'}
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

                  {step === 6 && state.exam_sentence ? (
                    <div className="rounded-2xl border border-[var(--good)]/40 bg-[var(--good-tint)]/60 p-4 text-sm text-[var(--ink)]">
                      <div className="mb-1 text-xs font-semibold text-[var(--good)]">
                        {lang === 'zh' ? '考场规范表述' : 'Exam Wording'}
                      </div>
                      <StreamMarkdown content={state.exam_sentence} lang={lang} />
                    </div>
                  ) : null}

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
                            ? lang === 'zh' ? '下一题' : 'Next Question'
                            : lang === 'zh' ? `下一步 (${step + 1}/6)` : `Next Step (${step + 1}/6)`}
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
      ) : subTab === 'cloze' ? (
        /* Sub-Tab 3: 48h Cloze Speed Recall */
        <section
          data-testid="cloze-view"
          className="mx-auto max-w-3xl surface-card rounded-2xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Zap className="size-4 text-[var(--warn)]" />
              <h2 className="text-base font-bold text-[var(--ink)]">
                {lang === 'zh' ? '48h 挖空速背模式' : '48h Cloze Speed Recall'}
              </h2>
              {clozeDeck.length > 0 ? (
                <span className="cc-tier-t0 rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold cc-tabular">
                  {(clozeIdx % clozeDeck.length) + 1} / {clozeDeck.length}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {currentCloze ? (
                <button
                  type="button"
                  onClick={() => {
                    const patch: Record<string, boolean> = {};
                    currentCloze.answers.forEach((_, idx) => {
                      patch[`${currentCloze.cardId}:${idx}`] = true;
                    });
                    setClozeRevealed((prev) => ({ ...prev, ...patch }));
                    playSound('flip');
                  }}
                  className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  {lang === 'zh' ? '一键全揭晓' : 'Reveal All'}
                </button>
              ) : null}
              <button
                type="button"
                disabled={generatingCards}
                onClick={handleGenerateFlashcards}
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--accent)] cursor-pointer"
              >
                <Sparkles className="size-3.5" />
                <span>{lang === 'zh' ? '补充闪卡' : 'Generate'}</span>
              </button>
            </div>
          </div>

          {loadingFsrs ? (
            <div className="flex items-center justify-center py-14 text-[var(--mute)]">
              <Loader2 className="size-5 animate-spin mr-2" />
              <span className="text-sm">{lang === 'zh' ? '生成挖空卡片中...' : 'Building cloze deck...'}</span>
            </div>
          ) : !currentCloze ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--line)] py-10 px-6 text-center space-y-3">
              <EmptyIllustration src={EMPTY_ASSETS.desk} />
              <div className="text-sm font-semibold text-[var(--ink)]">
                {lang === 'zh' ? '暂无待挖空的闪卡，先一键生成本课闪卡吧' : 'No cards available for cloze recall yet'}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/75 p-5 space-y-4">
              <div className="cc-reading-column text-sm font-semibold text-[var(--ink)] leading-relaxed">
                <StreamMarkdown content={currentCloze.prompt} lang={lang} />
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-4 text-sm leading-loose cc-reading-column">
                {currentCloze.fragments.map((frag, fi) => {
                  if (frag.kind === 'text') return <span key={fi}>{frag.text}</span>;
                  const key = `${currentCloze.cardId}:${frag.index}`;
                  const revealed = Boolean(clozeRevealed[key]);
                  const answer = currentCloze.answers[frag.index] ?? '';
                  return (
                    <button
                      key={fi}
                      type="button"
                      data-testid={`cloze-blank-${frag.index}`}
                      data-revealed={revealed ? 'true' : 'false'}
                      onClick={() => {
                        setClozeRevealed((prev) => ({ ...prev, [key]: !prev[key] }));
                        playSound('flip');
                      }}
                      className="cc-cloze-capsule"
                    >
                      {revealed ? answer : lang === 'zh' ? `点开采分点 ${frag.index + 1}` : `Reveal ${frag.index + 1}`}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--line)]/60">
                <button
                  type="button"
                  onClick={() => setClozeIdx((i) => i + 1)}
                  className="rounded-xl border border-[var(--line)] px-3.5 py-2 text-xs font-medium text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                >
                  {lang === 'zh' ? '跳过下一张 →' : 'Skip →'}
                </button>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      [1, '再来', 'Again', 'cc-badge-danger'],
                      [3, '不确定', 'Hard', 'cc-badge-warn'],
                      [4, '秒记住', 'Good', 'cc-badge-good'],
                    ] as const
                  ).map(([level, zh, en, cls]) => (
                    <button
                      key={level}
                      type="button"
                      disabled={submittingReview}
                      onClick={async () => {
                        setSubmittingReview(true);
                        try {
                          await apiPost('review', {
                            course,
                            card_id: currentCloze.cardId,
                            mastery_level: level,
                            closed_book: true,
                            timezone: getLocalTimezone(),
                          });
                          playSound(level >= 4 ? 'checkPass' : 'checkMiss');
                          setClozeIdx((i) => i + 1);
                          await loadFsrsAndRadar();
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : String(err));
                        } finally {
                          setSubmittingReview(false);
                        }
                      }}
                      className={cn('rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50', cls)}
                    >
                      {lang === 'zh' ? zh : en}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>
      ) : (
        /* Sub-Tab 2: FSRS Review Queue & Mistake Radar */
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.95fr)] items-start">
          <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Layers className="size-4 text-[var(--accent)]" />
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '今日 FSRS 复习队列' : 'Due FSRS Queue'}
                </h2>
                <span className="rounded-full bg-[var(--tint)] px-2.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent)] cc-tabular">
                  <NumberFlow value={cards.length} />
                </span>
                <button
                  type="button"
                  onClick={() => {
                    study.filters.set((prev) => ({ ...prev, only_mistakes: !prev.only_mistakes }));
                    void loadFsrsAndRadar();
                  }}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-[10px] font-semibold cursor-pointer',
                    drillFilters.only_mistakes
                      ? 'cc-badge-danger border-transparent'
                      : 'border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)]',
                  )}
                >
                  {lang === 'zh' ? '仅红牌' : 'Red Only'}
                </button>
              </div>
              <button
                type="button"
                data-testid="fsrs-generate-btn"
                disabled={generatingCards}
                onClick={handleGenerateFlashcards}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
              >
                {generatingCards ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5 text-[var(--accent)]" />}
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
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--line)] py-10 px-6 text-center space-y-3">
                <EmptyIllustration src={EMPTY_ASSETS.redcardClear} />
                <div className="text-sm font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '今日到期卡已全部清空！' : 'No FSRS cards currently due'}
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
                className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/75 p-5 space-y-4 cc-reading-prose"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--mute)]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        'rounded-full px-2.5 py-0.5 font-medium',
                        isVisionCard
                          ? 'bg-[var(--warn-tint)] text-[var(--warn)]'
                          : 'bg-[var(--tint)] text-[var(--accent)]',
                      )}
                    >
                      {currentCard.card_type}
                    </span>
                    {currentCard.tier ? (
                      <span className={cn(
                        'rounded-full px-2 py-0.5 text-[10px] font-semibold',
                        currentCard.tier === 'T0' ? 'cc-tier-t0' : currentCard.tier === 'T1' ? 'cc-tier-t1' : 'cc-tier-t2',
                      )}>
                        {currentCard.tier}
                        {typeof currentCard.desired_retention === 'number' ? ` · ${Math.round(currentCard.desired_retention * 100)}%` : ''}
                      </span>
                    ) : null}
                    {currentCard.dispute_priority ? (
                      <span className="cc-badge-danger rounded-full px-2 py-0.5 text-[10px] font-semibold">
                        {lang === 'zh' ? '争议置顶' : 'Dispute Priority'}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={evergreenBusy}
                      onClick={() => handleToggleCardEvergreen(currentCard)}
                      title={lang === 'zh' ? '常青星标（长期 0.80 保留率）' : 'Evergreen star'}
                      className={cn(
                        'inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold cursor-pointer',
                        currentCard.evergreen
                          ? 'cc-tier-t0'
                          : 'border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)]',
                      )}
                    >
                      <Star className={cn('size-2.5', currentCard.evergreen && 'fill-current')} />
                      <span>{lang === 'zh' ? '常青' : 'Evergreen'}</span>
                    </button>
                    <span className="font-mono cc-tabular">
                      #{currentCard.id} · reps {currentCard.reps}
                    </span>
                  </div>
                </div>

                {/* Vision card question image on front */}
                {frontMedia.length > 0 ? (
                  <div className="grid gap-2">
                    {frontMedia.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setLightbox({
                            src: getMediaUrl(course, m.id),
                            alt: `Card #${currentCard.id} image #${m.id}`,
                            meta: `${m.width} × ${m.height} · ${m.mime}`,
                          })
                        }
                        className="overflow-hidden rounded-xl border border-[var(--line)] bg-black/[0.03] cursor-zoom-in"
                      >
                        <img
                          decoding="async"
                          loading="lazy"
                          src={getMediaUrl(course, m.id)}
                          alt="Flashcard question"
                          className="max-h-60 w-full object-contain"
                        />
                      </button>
                    ))}
                  </div>
                ) : null}

                <div data-testid="fsrs-card-front" className="min-h-[84px]">
                  <StreamMarkdown content={currentCard.front} lang={lang} />
                </div>

                {!flipped ? (
                  <div className="pt-2">
                    <button
                      type="button"
                      data-testid="fsrs-flip-btn"
                      onClick={() => {
                        playSound('flip');
                        setFlipped(true);
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--solid)] py-2.5 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 transition-all cursor-pointer"
                    >
                      <RotateCw className="size-4" />
                      <span>{lang === 'zh' ? '翻面核对答案与出处' : 'Flip to Reveal Back & Source'}</span>
                    </button>
                  </div>
                ) : (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 30 }}
                    data-testid="fsrs-card-back"
                    className="space-y-4 border-t border-[var(--line)] pt-4"
                  >
                    <div className="rounded-xl bg-[var(--card)] p-4 border border-[var(--line)]/80 space-y-3">
                      <StreamMarkdown content={currentCard.back} lang={lang} />
                      {backMedia.length > 0 ? (
                        <div className="grid grid-cols-2 gap-2 pt-1">
                          {backMedia.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() =>
                                setLightbox({
                                  src: getMediaUrl(course, m.id),
                                  alt: `Card #${currentCard.id} media #${m.id}`,
                                  meta: `${m.width} × ${m.height} · ${m.mime}`,
                                })
                              }
                              className="overflow-hidden rounded-xl border border-[var(--line)] bg-black/[0.03] cursor-zoom-in"
                            >
                              <img
                                decoding="async"
                                loading="lazy"
                                src={getMediaUrl(course, m.id)}
                                alt="Flashcard reference"
                                className="max-h-40 w-full object-contain"
                              />
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {currentCard.source_ref ? (
                        <div className="inline-flex items-center gap-1 rounded-full bg-[var(--tint)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent)]">
                          <FileText className="size-3" />
                          <span>{currentCard.source_ref}</span>
                        </div>
                      ) : null}
                    </div>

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
                      <DraftSlot store={reviewNoteDraft}>{(reviewNote) => (
                        <input
                          type="text"
                          value={reviewNote}
                          onChange={(e) => setReviewNote(e.target.value)}
                          placeholder={lang === 'zh' ? '记一条复习备注（可选）' : 'Optional review note'}
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      )}</DraftSlot>
                    </div>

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

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mute)]">
                <Tag className="size-3.5" />
                <span>{lang === 'zh' ? '错因分布' : 'By Mistake Tag'}</span>
              </div>
              {Object.keys(radar?.by_tag ?? {}).length === 0 ? (
                <p className="text-xs text-[var(--mute)]">
                  {lang === 'zh' ? '暂无错因记录，完成刷题、截图收藏或 FSRS 评分后自动聚合。' : 'No mistake records yet.'}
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
                        <PrismProgressBar value={count} max={maxTagCount} tone="warn" />
                      </div>
                    ))}
                </div>
              )}
            </div>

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
                      <PrismProgressBar value={count} max={maxChapterCount} tone="danger" thin />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {(radar?.weak_points?.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mute)]">
                  <AlertTriangle className="size-3.5 text-[var(--danger)]" />
                  <span>{lang === 'zh' ? '优先补漏考点档案' : 'Priority Weak Points'}</span>
                </div>
                <DataTable
                  data={radar!.weak_points}
                  columns={weakColumns}
                  searchPlaceholder={lang === 'zh' ? '搜索薄弱考点...' : 'Filter weak points...'}
                  emptyText={lang === 'zh' ? '暂无薄弱考点' : 'None'}
                  showSearch={radar!.weak_points.length > 4}
                />
              </div>
            ) : null}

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

      <VaulDrawerShell
        open={mobileSourceOpen}
        onClose={() => setMobileSourceOpen(false)}
        overlayId="practice-mobile-source"
        side="bottom"
        containerClassName="lg:hidden"
        panelClassName="p-2"
      >
        <SourcePane
          course={course}
          pageId={state?.page_id ?? null}
          highlightCite={state?.cite || null}
          onClose={() => setMobileSourceOpen(false)}
          onRunAsyncJob={onRunAsyncJob}
          onOpenSettings={onOpenSettings}
          lang={lang}
          mode="drawer"
        />
      </VaulDrawerShell>

      <PrismImageLightbox
        src={lightbox?.src ?? null}
        alt={lightbox?.alt}
        meta={lightbox?.meta}
        onClose={() => setLightbox(null)}
        lang={lang}
      />
    </div>
  );
}
