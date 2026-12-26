import { bindShortcuts } from '@/lib/shortcuts';
import { useOverlayGuard } from '@/lib/overlayStack';
import { createStore, useStore, useWorkspace } from '@/lib/workspaceStore';
import { optimisticUpdate } from '@/lib/queryCache';
import { useAttemptDraft } from '@/lib/useAttemptDraft';
import { prepareRetest } from '@/lib/antiFakeMastery';
import { buildClozeDeck, reviewPresentation } from '@/lib/clozeEngine';
import { ConfidencePicker, useRecallClock } from '@/components/RecallControls';
import { ClozeRecall } from '@/components/ClozeRecall';
import { EMPTY_ASSETS } from '@/lib/assets';
import { DraftSlot, useDraft } from '@/components/ui/DraftSlot';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, ArrowRightLeft, BookOpenCheck, Brain, CheckCircle2, ChevronDown,
  Clock3, Eye, FileText, Layers, Loader2, RefreshCw, Sparkles, Star, Tag, Zap,
} from 'lucide-react';
import { apiPost, getMediaUrl } from '@/lib/api';
import { MASTERY_LEVELS, PRACTICE_STEPS } from '@/lib/i18n';
import type {
  Lang,
  MasteryLevel,
  MediaItem,

  MistakeTag,
  PracticeState,
  SrsCard,
} from '@/lib/types';
import { formatDueRelative, getLocalTimezone } from '@/lib/utils';
import { planCheckpoint, submitKey, type PracticeFocusPlan } from '@/lib/studyFlow';
import { HandwritingInput, StudyComparison, StudySteps } from '@/components/StudyPrimitives';
import { PracticeChoices, ReviewNotes, Timing } from '@/components/PracticeControls';
import { PracticeGrade } from '@/components/PracticeGrade';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { SourcePane } from '@/components/SourcePane';

import { NumberFlow } from '@/components/ui/NumberFlow';
import { EmptyIllustration } from '@/components/ui/OpticalBadge';

import { InlineMediaText } from '@/components/ui/InlineMediaText';
import { PrismImageLightbox } from '@/components/ui/PrismPrimitives';
import { toast } from '@/components/ui/sonner';
import '@/styles/study.css';

const tabs = [
  { id: 'drill', zh: '分步练习', en: 'Practice', Icon: BookOpenCheck },
  { id: 'fsrs', zh: '到期闪卡', en: 'Due cards', Icon: Layers },
  { id: 'cloze', zh: '挖空回忆', en: 'Cloze', Icon: Brain },
] as const;
type PracticeTab = typeof tabs[number]['id'];

const PracticeRadar = lazy(() => import('@/components/PracticeRadar'));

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
  focusPlan?: PracticeFocusPlan | null;
  cardPlan?: { id: number; firstStepOnly: boolean; minutes: number; remaining: number };
  onPlanNext?: () => void;
  planBusy?: boolean;
  closedBook?: boolean;
  onProgress?: () => void;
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
  focusPlan,
  cardPlan,
  onPlanNext,
  planBusy = false,
  closedBook = true,
  onProgress,
}: PracticeViewProps) {
  const zh = lang === 'zh';
  const { study } = useWorkspace();
  const drillFilters = useStore(study.filters);
  const [subTab, setSubTab] = useState<PracticeTab>(initialSubTab);
  const inputRef = useRef<HTMLInputElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const gradeRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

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
  const [selectedTag, setSelectedTag] = useState<MistakeTag | ''>('');
  const [gradeNoteDraft, setGradeNote] = useDraft('');
  const [gradePhoto, setGradePhoto] = useState<MediaItem | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [confidence, setConfidence] = useState<number | null>(null);
  const [usedSource, setUsedSource] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [mobileSourceOpen, setMobileSourceOpen] = useState(false);
  const step = state?.step ?? 0;
  const solving = step >= 1 && step <= 4;
  const drillClock = useRecallClock(subTab === 'drill' && solving && !busyPractice && !loadingPractice);
  const checkpoint = planCheckpoint(focusPlan, state);
  const busy = busyPractice || uploadingPhoto || loadingPractice || planBusy;
  const sourceKey = `cc_practice_hint_${course}`;
  const openSource = () => {
    if (busy || !state?.page_id) return;
    if (solving) {
      setUsedSource(true);
      try { sessionStorage.setItem(sourceKey, String(state.id)); } catch { /* In-memory evidence remains. */ }
    }
    if (window.innerWidth < 1024) setMobileSourceOpen(true);
    else setSourceOpen(true);
  };

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    function closePane() {
      setMobileSourceOpen(false);
      setSourceOpen(false);
    }
    mq.addEventListener('change', closePane);
    return () => mq.removeEventListener('change', closePane);
  }, []);

  // FSRS queue. The mistake report loads separately, only on demand.
  const cardStore = useMemo(() => createStore<SrsCard[]>([]), [course]);
  const cards = useStore(cardStore);
  const planId = subTab === 'fsrs' ? cardPlan?.id : undefined;
  const [reviewedPlanCard, setReviewedPlanCard] = useState(false);
  const [queueFailed, setQueueFailed] = useState(false);
  const queueVersion = useRef(0);
  const courseVersion = useRef(0);
  useEffect(() => () => {
    queueVersion.current++;
    courseVersion.current++;
  }, [course]);
  const [showRadar, setShowRadar] = useState(false);
  const [radarRevision, setRadarRevision] = useState(0);
  const [loadingFsrs, setLoadingFsrs] = useState(false);
  const [generatingCards, setGeneratingCards] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [reviewTag, setReviewTag] = useState<MistakeTag | ''>('');
  const [reviewNoteDraft, setReviewNote] = useDraft('');
  const [reviewConfidence, setReviewConfidence] = useState<number | null>(null);
  const [reviewAnswer, setReviewAnswer] = useDraft('');
  const [peeked, setPeeked] = useState(false);
  const [lastReviewedInfo, setLastReviewedInfo] = useState<{
    due_at: string; metrics?: { duration_ms?: number; confidence?: number | null; calibration_gap?: number | null };
  } | null>(null);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; meta?: string } | null>(null);
  const cardBusy = loadingFsrs || generatingCards || submittingReview || evergreenBusy || planBusy;
  const cardClock = useRecallClock(subTab === 'fsrs' && !!cards.length && !flipped && !cardBusy);
  const statusVersion = useRef(0);
  const clearDraft = useCallback(() => {
    setIntuitionText('');
    setAnswerText('');
    setSelectedTag('');
    setGradeNote('');
    setGradePhoto(null);
    setConfidence(null);
    setUploadingPhoto(false);
  }, [setIntuitionText, setAnswerText, setGradeNote]);

  // Use the current question's server projection. No second request or
  // dependence on the first page of recommendations, even for large courses.
  const [retest, setRetest] = useState(() => prepareRetest(''));
  useAttemptDraft({
    type: 'practice', course, clock: drillClock, mapping: retest,
    store: step === 3 ? intuitionTextDraft : answerTextDraft,
    attempt: !state ? undefined : state.id && (step === 3 || step === 4)
      ? [state.id, state.page_id, step].join('/') : null,
  });
  const currentQuestion = useRef<{ course: string; id: number | null; options: string } | null>(null);
  const enterQuestion = useCallback((res: PracticeState, resume = false) => {
    const previous = currentQuestion.current;
    if (resume && previous?.course === course && previous.id === res.id && previous.options === res.options) {
      // A status refresh (e.g. after changing language) is still the same
      // attempt. Keep its option order, source-use flag and solving clock.
      setState(res);
      return;
    }
    currentQuestion.current = { course, id: res.id, options: res.options };
    setRetest(prepareRetest(res.options || '', res.retest?.qid === res.id ? res.retest : null));
    clearDraft();
    let assisted = false;
    try {
      assisted = resume && res.step > 0 && res.step < 5 && sessionStorage.getItem(sourceKey) === String(res.id);
      if (!assisted) sessionStorage.removeItem(sourceKey);
    } catch { /* Storage is optional. */ }
    setUsedSource(assisted);
    setSourceOpen(false);
    setMobileSourceOpen(false);
    drillClock.reset();
    setState(res);
  }, [drillClock, course, sourceKey, clearDraft]);

  const loadPracticeStatus = useCallback(async () => {
    const version = ++statusVersion.current;
    setLoadingPractice(true);
    try {
      const res = await apiPost<PracticeState>('status', { course, lang });
      if (version === statusVersion.current) enterQuestion(res, true);
    } catch (err) {
      if (version === statusVersion.current) toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      if (version === statusVersion.current) setLoadingPractice(false);
    }
  }, [course, lang, enterQuestion]);

  const resetReview = useCallback(() => {
    cardClock.reset();
    setFlipped(false);
    setPeeked(false);
    setReviewConfidence(null);
    setReviewTag('');
    setReviewNote('');
    setReviewAnswer('');
  }, [cardClock, setReviewNote, setReviewAnswer]);

  const loadFsrs = useCallback(async () => {
    const version = ++queueVersion.current;
    const current = () => version === queueVersion.current;
    setQueueFailed(false);
    if (planId && reviewedPlanCard) {
      cardStore.set([]);
      setLoadingFsrs(false);
      return;
    }
    const receiveCards = ({ cards: list = [] }: { cards: SrsCard[] }) => {
      if (!current()) return;
      if (planId && (list.length !== 1 || list[0]?.id !== planId)) throw new Error('Missing study-plan card');
      if (cardStore.get()[0]?.id !== list[0]?.id) resetReview();
      cardStore.set(list.map(card => reviewPresentation(card)));
      const filters = study.filters.get();
      if (!planId && !filters.only_mistakes && !filters.min_stars && list.length < 100) onDueCountChange(list.length);
    };
    setLoadingFsrs(true);
    try {
      receiveCards(await apiPost<{ cards: SrsCard[] }>(
        'review_queue', planId ? { course, focus_card_id: planId } : { course, limit: 100, ...study.drillOptions() }, receiveCards,
      ));
    } catch {
      if (current()) {
        cardStore.set([]);
        setQueueFailed(true);
      }
    } finally {
      if (current()) setLoadingFsrs(false);
    }
  }, [course, cardStore, onDueCountChange, study, resetReview, planId, reviewedPlanCard]);

  useEffect(() => {
    void loadPracticeStatus();
    return () => { statusVersion.current++; };
  }, [loadPracticeStatus]);

  useEffect(() => {
    if (subTab === 'drill') setShowRadar(false);
    else void loadFsrs();
  }, [subTab, loadFsrs]);


  useEffect(() => {
    if (subTab !== 'drill' || !state?.id || document.activeElement?.getAttribute('role') === 'tab') return;
    if (step === 3) inputRef.current?.focus({ preventScroll: true });
    if (step === 4) answerRef.current?.focus({ preventScroll: true });
    const anchor = step === 5 ? gradeRef.current : step === 3 ? inputRef.current
      : step === 4 ? answerRef.current : sheetRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.top < 64 || rect.top > window.innerHeight - 125) {
      anchor.scrollIntoView({ block: step === 3 || step === 4 ? 'center' : 'start' });
    }
  }, [step, state?.id, subTab]);

  const writing = useRef(false);
  const notifyProgress = () => {
    setRadarRevision(n => n + 1);
    onProgress?.();
  };
  const callPractice = async (action: string, params: Record<string, unknown> = {}) => {
    if (writing.current || busy) return;
    writing.current = true;
    const version = courseVersion.current;
    setBusyPractice(true);
    try {
      const filters = action === 'next' ? study.drillOptions() : {};
      const payload = { course, lang, timezone: getLocalTimezone(), ...filters, ...params };
      const res = action === 'grade' && gradePhoto
        ? await onRunAsyncJob<PracticeState & { error?: string; code?: string }>(
          'grade',
          { ...payload, media_id: gradePhoto.id },
          zh ? '正在转写手写作答并批改…' : 'Reading handwriting and grading…',
        )
        : await apiPost<PracticeState>(action, payload);
      if (version !== courseVersion.current || !res) return;
      if (typeof res.step !== 'number') {
        const error = 'error' in res && typeof res.error === 'string' ? res.error : '';
        toast.error(error || (zh ? '未完成批改，作答已保留。' : 'Could not grade. Your draft is still here.'));
        return;
      }
      if ((action === 'next' && res.step === 1) || action === 'variant' ||
          state?.id !== res.id || state?.options !== res.options) {
        enterQuestion(res);
      } else {
        setState(res);
      }
      if (action === 'grade' || action === 'practice_reveal') {
        clearDraft();
        setUsedSource(false);
        try { sessionStorage.removeItem(sourceKey); } catch { /* Storage is optional. */ }
      }
      if (['grade', 'practice_reveal', 'confidence', 'tag'].includes(action)) notifyProgress();
      if (action === 'grade' && res.graded_score != null) {
        playSound(res.graded_score === 100 ? 'checkPass' : 'checkMiss');
      } else {
        playSound('pebble');
      }
    } catch (err) {
      if (version === courseVersion.current) toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      writing.current = false;
      if (version === courseVersion.current) setBusyPractice(false);
    }
  };

  const handleSubmitIntuition = () => {
    const intuition = intuitionTextDraft.get().trim();
    if (intuition) void callPractice('submit-intuition', { intuition: retest.toOriginal(intuition) });
  };

  const isShuffledRetest = retest.displayToOriginal.some((v, i) => v !== i);
  const handleGrade = () => {
    const answer = answerTextDraft.get().trim();
    if (!answer && (!gradePhoto || isShuffledRetest)) return;
    const payload: Record<string, unknown> = {
      answer: retest.toOriginal(answer),
      duration_ms: drillClock.milliseconds(),
      used_hint: usedSource,
      closed_book: closedBook,
    };
    if (confidence !== null) payload.confidence = confidence;
    if (selectedTag) payload.mistake_tag = selectedTag;
    if (gradeNoteDraft.get().trim()) payload.note = gradeNoteDraft.get().trim();
    void callPractice('grade', payload);
  };

  const handleGenerateFlashcards = async () => {
    if (cardBusy) return;
    const version = courseVersion.current;
    setGeneratingCards(true);
    try {
      const res = await apiPost<{ cards: SrsCard[] }>('flashcards', { course });
      if (version !== courseVersion.current) return;
      notifyProgress();
      playSound('crystal');
      toast.success(
        lang === 'zh'
          ? `已生成 ${res.cards.length} 张推理/迁移闪卡`
          : `Generated ${res.cards.length} flashcards`,
      );
      await loadFsrs();
    } catch (err) {
      if (version === courseVersion.current) toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingCards(false);
    }
  };

  const currentCard = cards[0] ?? null;
  const cardMedia = currentCard?.media ?? [];
  const isVisionCard = currentCard?.card_type === 'vision';
  const manualEvergreen = Boolean(currentCard?.manual_evergreen ?? currentCard?.evergreen);

  function flipCard(reveal = false) {
    if (cardBusy || flipped) return;
    setPeeked(reveal);
    setFlipped(true);
    playSound('flip');
  }

  const handleReviewCard = async (level: MasteryLevel) => {
    if (!currentCard || !flipped || cardBusy || writing.current || ((peeked || !closedBook) && level > 1)) return;
    const version = ++queueVersion.current;
    writing.current = true;
    setSubmittingReview(true);
    setFlipped(false);
    try {
      const payload: Record<string, unknown> = {
        course,
        card_id: currentCard.id,
        mastery_level: level,
        closed_book: closedBook && !peeked,
        uncertain: level === 3,
        peeked_answer: peeked,
        timezone: getLocalTimezone(),
        duration_ms: cardClock.milliseconds(),
      };
      if (reviewConfidence !== null && !peeked) payload.confidence = reviewConfidence;
      if (reviewTag) payload.mistake_tag = reviewTag;
      if (reviewNoteDraft.get().trim()) payload.note = reviewNoteDraft.get().trim();
      type ReviewResult = { card: SrsCard; metrics?: { duration_ms?: number; confidence?: number | null; calibration_gap?: number | null } };
      const res = await optimisticUpdate<SrsCard[], ReviewResult>(
        'fsrs', cardStore, list => list.filter(card => card.id !== currentCard.id),
        () => apiPost<ReviewResult>('review', payload),
      );
      if (version !== queueVersion.current) return;
      notifyProgress();
      resetReview();
      setLastReviewedInfo({ due_at: res.card.due_at, metrics: res.metrics });
      playSound(level >= 4 && reviewTag !== 'guessed' ? 'checkPass' : 'checkMiss');
      if (planId) setReviewedPlanCard(true);
      else await loadFsrs();
    } catch (err) {
      if (version !== queueVersion.current) return;
      setFlipped(true);
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      writing.current = false;
      setSubmittingReview(false);
    }
  };

  const hasOverlay = useOverlayGuard();
  useEffect(() => {
    if (lightbox || busy || cardBusy) return;
    if (subTab === 'drill') {
      if (step === 3 || step === 4 || !state || (!step && state.total_count <= 0)) return;
      return bindShortcuts({
        Space: () => {
          if (hasOverlay()) return false;
          if (checkpoint?.ready && onPlanNext) onPlanNext();
          else void callPractice('next');
        },
      });
    }
    if (planId && reviewedPlanCard && onPlanNext) {
      return bindShortcuts({ Space: () => hasOverlay() ? false : onPlanNext() });
    }
    if (subTab !== 'fsrs' || !currentCard) return;
    const rate = (level: MasteryLevel) => {
      if (hasOverlay() || !flipped) return false;
      void handleReviewCard(level);
    };
    return bindShortcuts({
      Space: () => {
        if (hasOverlay() || flipped) return false;
        flipCard();
      },
      '0': () => rate(0), '1': () => rate(1), '2': () => rate(2), '3': () => rate(3), '4': () => rate(4), '5': () => rate(5),
    });
  }, [subTab, currentCard, busy, cardBusy, lightbox, flipped, hasOverlay, handleReviewCard, step, state, checkpoint, onPlanNext, callPractice, planId, reviewedPlanCard]);


  const clozeDeck = useMemo(() => subTab === 'cloze' ? buildClozeDeck(cards, '', 40) : [], [cards, subTab]);
  const currentCloze = clozeDeck[clozeIdx % Math.max(1, clozeDeck.length)] ?? null;

  const handleToggleCardEvergreen = async (card: SrsCard) => {
    if (cardBusy) return;
    setEvergreenBusy(true);
    try {
      const next = !manualEvergreen;
      await study.setEvergreen(course, { card_id: card.id }, next);
      cardStore.set(cardStore.get().map(c => c.id === card.id
        ? { ...c, manual_evergreen: next, evergreen: c.post_exam || next } : c));
      playSound('snap');
      await loadFsrs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setEvergreenBusy(false);
    }
  };

  const split = subTab === 'drill' && sourceOpen && Boolean(state?.page_id);
  const questionMedia = state?.inline_media?.filter(m => m.kind === 'question') ?? [];

  const canNext = step === 1 || step === 2 || step === 5 || step === 6;

  const cardTitle = currentCard?.card_type === 'reasoning' ? zh ? '推理' : 'Reasoning'
    : currentCard?.card_type === 'transfer' ? zh ? '迁移' : 'Transfer'
    : currentCard?.card_type === 'question' ? zh ? '习题' : 'Question'
    : currentCard?.card_type === 'check' ? zh ? '自检' : 'Check'
    : isVisionCard ? zh ? '识图' : 'Image' : currentCard?.card_type;

  const planButton = checkpoint?.ready && onPlanNext ? (
    <button type="button" className="study-primary" data-testid="practice-plan-next" aria-keyshortcuts="Space" onClick={onPlanNext} disabled={busy}>
      {planBusy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
      {checkpoint.remaining > 0 ? zh ? '继续包内下一题' : 'Next in plan'
        : zh ? '完成计划，回首页' : 'Finish and return home'}
      <ArrowRight size={16} />
    </button>
  ) : null;

  function renderDrill() {
    if (!state && loadingPractice) {
      return <div className="study-loading" role="status">{zh ? '正在读取进度…' : 'Loading progress…'}</div>;
    }
    if (!state) {
      return (
        <div className="study-empty">
          <h2>{zh ? '暂时无法读取进度' : 'Could not load your progress'}</h2>
          <button type="button" className="study-secondary" onClick={() => void loadPracticeStatus()}>
            <RefreshCw size={15} />{zh ? '重试' : 'Try again'}
          </button>
        </div>
      );
    }
    if (step === 0) {
      const hasQuestions = state.total_count > 0;
      return (
        <article className="study-stack study-start">
          <div className="study-row study-eyebrow">
            <BookOpenCheck size={18} />
            {zh ? `${state.total_count} 道原题` : `${state.total_count} questions`}
          </div>
          <h2>{hasQuestions ? zh ? '先读题，再一步步写出答案。' : 'Read, reason, then check your answer.'
            : zh ? '这门课还没有练习题' : 'No practice questions yet'}</h2>
          <p>
            {hasQuestions ? zh ? '按复习优先级选题。先写思路，再对照标答逐行检查。'
              : 'Start with a priority question. Write your approach before comparing your work line by line.'
              : zh ? '导入题目后可在这里练习，也可以先试试到期闪卡。'
                : 'Import questions to practice here, or review your cards.'}
          </p>
          {hasQuestions ? (
            <>
              <StudySteps labels={PRACTICE_STEPS} current={0} lang={lang} />
              <div className="study-between">
                <button type="button" data-testid="practice-start-btn" aria-keyshortcuts="Space" className="study-primary" disabled={busy} onClick={() => void callPractice('next')}>
                  {zh ? '开始第一题' : 'Start practice'}<ArrowRight size={17} />
                </button>
                <span className="study-caption study-desktop-tip">{zh ? '按空格开始或继续' : 'Space to start or continue'}</span>
              </div>
            </>
          ) : (
            <div className="study-row">
              <button type="button" className="study-secondary" onClick={() => setSubTab('fsrs')}>
                <Layers size={16} />{zh ? '复习闪卡' : 'Review cards'}
              </button>
            </div>
          )}
        </article>
      );
    }
    return (
      <div className="study-stack">
        <StudySteps labels={PRACTICE_STEPS} current={step} lang={lang} />
        <article className="study-problem" data-testid="practice-stem">
          <div className="study-between">
            <div className="study-row">
              <span className="study-eyebrow">{state.chapter}</span>
              {state.label && <span className="study-caption">{state.label}</span>}
              {isShuffledRetest && (
                <span data-testid="retest-shuffled-badge" className="study-verified">
                  <ArrowRightLeft size={14} />{zh ? '复测已重排选项' : 'Retest shuffled'}
                </span>
              )}
            </div>
            {state.cite && state.page_id && (
              <button type="button" data-testid="practice-open-source" onClick={openSource} className="study-quiet" disabled={busy} title={state.cite}>
                <FileText size={15} aria-hidden /><span className="study-citation">{state.cite.replace(/^\(|\)$/g, '')}</span>
                {solving && !usedSource && closedBook && (zh ? '查看会记为参阅' : 'Assisted if opened')}
              </button>
            )}
          </div>
          <div className="study-question-layout" data-media={Boolean(questionMedia.length)}>
            <StreamMarkdown content={state.stem} className="study-question" lang={lang} />
            {!!questionMedia.length && (
              <div className="study-illustration">
                <InlineMediaText
                  content="" course={course} lang={lang} inlineMedia={questionMedia}
                  onOpenImage={(src, alt, meta) => setLightbox({ src, alt, meta })}
                />
              </div>
            )}
          </div>
          {state.options && (
            <DraftSlot store={answerTextDraft}>
              {value => (
                <PracticeChoices
                  options={retest.options} interactive={step === 4 && !busy}
                  answer={value} onChange={setAnswerText} lang={lang}
                  gradedKey={step >= 5 ? retest.toDisplay(state.answer) : undefined}
                />
              )}
            </DraftSlot>
          )}
          {step >= 2 && step <= 3 && state.keywords.length > 0 && (
            <div className="study-keywords">
              {state.keywords.map((kw, index) => <span key={index}>{kw}</span>)}
            </div>
          )}
        </article>
        {solving && (!closedBook || usedSource) && (
          <span className="study-assistance" role="status">
            <Eye size={15} />
            {usedSource ? zh ? '已看原页，本题记为参阅' : 'Source viewed · assisted'
              : zh ? '开卷练习，不计独立通过' : 'Open book · assisted'}
          </span>
        )}
        {step === 3 && (
          <div className="study-composer">
            <label className="study-prompt" htmlFor="study-intuition">{zh ? '你会从哪里入手？' : 'Where would you start?'}</label>
            <DraftSlot store={intuitionTextDraft}>
              {value => (
                <div className="study-row study-intuition">
                  <input
                    ref={inputRef}
                    id="study-intuition"
                    data-testid="practice-intuition-input"
                    type="text"
                    autoComplete="off"
                    readOnly={busy}
                    value={value}
                    onChange={e => setIntuitionText(e.target.value)}
                    onKeyDown={e => {
                      if (submitKey(e, false)) {
                        e.preventDefault();
                        handleSubmitIntuition();
                      }
                    }}
                    placeholder={zh ? '用一句话或原页起始公式预判' : 'One sentence or the original formula'}
                  />
                  <button type="button" className="study-primary" data-testid="practice-intuition-submit" disabled={busy || !value.trim()} onClick={handleSubmitIntuition}>
                    {zh ? '进入推导' : 'Solve'} <kbd>↵</kbd>
                  </button>
                </div>
              )}
            </DraftSlot>
          </div>
        )}
        {step === 4 && (
          <div className="study-composer">
            <label className="study-prompt" htmlFor="study-answer">
              {state.derivation[0]?.replace(state.cite, '').trim() || (zh ? '写下推导与结论' : 'Show your work')}
            </label>
            <DraftSlot store={answerTextDraft}>
              {value => (
                <div className="study-answer-box">
                  <textarea
                    ref={answerRef}
                    id="study-answer"
                    data-testid="practice-answer-input"
                    rows={3}
                    spellCheck={false}
                    value={value}
                    readOnly={busyPractice || planBusy}
                    onChange={e => setAnswerText(e.target.value)}
                    placeholder={state.options
                      ? zh ? '点选上方选项，或逐行写下依据，末行填答案字母' : 'Choose above or write your reasoning. Put the letters on the last line.'
                      : zh ? '每行一步，把最终答案放在最后一行' : 'One step per line, with your answer at the end'}
                    onKeyDown={e => {
                      if (submitKey(e)) {
                        e.preventDefault();
                        handleGrade();
                      }
                    }}
                  />
                  <div className="study-between study-answer-footer">
                    <HandwritingInput
                      course={course} photo={gradePhoto} onPhoto={setGradePhoto}
                      busy={uploadingPhoto} onBusy={setUploadingPhoto} disabled={busyPractice || planBusy}
                      shuffled={isShuffledRetest} lang={lang}
                    />
                    <button
                      type="button"
                      className="study-primary"
                      data-testid="practice-grade-btn"
                      aria-keyshortcuts="Control+Enter Meta+Enter"
                      disabled={busy || (!value.trim() && (!gradePhoto || isShuffledRetest))}
                      onClick={handleGrade}
                    >
                      {busyPractice && <Loader2 className="animate-spin" size={16} />}
                      {zh ? '提交批改' : 'Check answer'}
                      <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'} ↵</kbd>
                    </button>
                  </div>
                </div>
              )}
            </DraftSlot>
            <div className="study-between study-options-row">
              <ConfidencePicker lang={lang} value={confidence} onChange={setConfidence} />
              <ReviewNotes lang={lang} tag={selectedTag} note={gradeNoteDraft} setTag={setSelectedTag} setNote={setGradeNote} />
            </div>
          </div>
        )}
        {step >= 5 && (
          <section data-testid="practice-grade-result" className="study-stack study-grade" ref={gradeRef}>
            <PracticeGrade
              key={state.id}
              state={state}
              course={course}
              lang={lang}
              retest={retest}
              busy={busyPractice || planBusy}
              onGradeChange={callPractice}
              onJumpToConcept={onJumpToConcept}
              onImage={(src, alt, meta) => setLightbox({ src, alt, meta })}
            />
          </section>
        )}
        <div className="study-between study-flow-actions">
          <div className="study-row">
            {step === 1 && (
              <p className="study-caption">{zh ? '先找出已知条件与问题。' : 'Identify the givens and the goal.'}</p>
            )}
            {step === 2 && !checkpoint?.ready && (
              <p className="study-caption">{zh ? '这些信息对应哪些知识点？' : 'What do the keywords suggest?'}</p>
            )}
            {state.speedrun_available && solving && (
              <button
                type="button"
                className="study-quiet"
                data-testid="practice-reveal-btn"
                disabled={busy}
                onClick={() => void callPractice('practice_reveal', { id: state.id, duration_ms: drillClock.milliseconds() })}
              >
                <Zap size={15} />{zh ? '考前速通 · 看答案，记为参阅' : 'Speedrun · reveal (assisted)'}
              </button>
            )}
            {step >= 5 && !state.label.includes('AI-adapted') && (
              <button type="button" className="study-quiet" disabled={busy} onClick={() => void callPractice('variant')}>
                <ArrowRightLeft size={15} />{zh ? '练一道变式' : 'Try a variation'}
              </button>
            )}
          </div>
          <div className="study-row">
            {canNext && (
              <button
                type="button"
                data-testid="practice-next-btn"
                aria-keyshortcuts={!planButton ? 'Space' : undefined}
                className={planButton ? 'study-secondary' : 'study-primary'}
                onClick={() => void callPractice('next')}
                disabled={busy}
              >
                {step === 1 && checkpoint?.firstStepOnly ? zh ? '确认已知条件 (2/6)' : 'Confirm givens (2/6)'
                  : step === 6 ? zh ? '下一题' : 'Next question'
                  : zh ? `${PRACTICE_STEPS[step].zh} (${step + 1}/6)` : `${PRACTICE_STEPS[step].en} (${step + 1}/6)`}
                <ArrowRight size={16} />
              </button>
            )}
            {planButton}
          </div>
        </div>
      </div>
    );
  }

  function renderMedia(media: MediaItem[], front: boolean) {
    if (!media.length) return null;
    const alt = front ? zh ? '闪卡题图' : 'Card image' : zh ? '参考图片' : 'Reference image';
    return (
      <div className="study-card-media">
        {media.map(item => (
          <button
            type="button"
            key={item.id}
            onClick={() => setLightbox({
              src: getMediaUrl(course, item.id), alt, meta: `${item.width} × ${item.height} · ${item.mime}`,
            })}
          >
            <img loading="lazy" decoding="async" src={getMediaUrl(course, item.id)} alt={alt} />
          </button>
        ))}
      </div>
    );
  }

  function renderCards() {
    const count = subTab === 'cloze' ? clozeDeck.length : cards.length;
    return (
      <section className="study-stack" data-testid={subTab === 'cloze' ? 'cloze-view' : undefined}>
        <header className="study-between study-cards-header">
          <div className="study-row">
            <span className="study-eyebrow">
              {planId ? zh ? '计划闪卡' : 'Scheduled task' : <><NumberFlow value={count} /> {zh ? '张待复习' : 'due'}</>}
            </span>
            {lastReviewedInfo && (
              <div data-testid="fsrs-last-due" role="status" className="study-caption study-row">
                <CheckCircle2 size={14} className="text-[var(--good)]" />
                {zh ? '上一张' : 'Previous card'} · {formatDueRelative(lastReviewedInfo.due_at, lang)}
                <Timing data={lastReviewedInfo.metrics} lang={lang} />
              </div>
            )}
          </div>
          {!planId && <div className="study-row">
            <button
              type="button"
              className="study-quiet"
              disabled={cardBusy}
              aria-pressed={Boolean(drillFilters.only_mistakes)}
              onClick={() => {
                study.filters.set(prev => ({ ...prev, only_mistakes: !prev.only_mistakes }));
                void loadFsrs();
              }}
            >
              <Tag size={15} />{zh ? '只看错题' : 'Missed only'}
            </button>
            <button
              type="button"
              data-testid="fsrs-generate-btn"
              className="study-secondary"
              disabled={cardBusy}
              onClick={handleGenerateFlashcards}
            >
              {generatingCards ? <Loader2 className="animate-spin" size={15} /> : <Sparkles size={15} />}
              {zh ? '生成闪卡' : 'Make cards'}
            </button>
          </div>}
        </header>
        {planId && reviewedPlanCard ? (
          <div className="study-empty" role="status">
            <CheckCircle2 size={34} className="text-[var(--good)]" />
            <h2>{zh ? '已记录本次回忆' : 'Review saved'}</h2>
            <button type="button" className="study-primary" data-testid="card-plan-next" disabled={cardBusy} onClick={onPlanNext}>
              {cardPlan?.remaining ? zh ? '继续下一项' : 'Next task' : zh ? '结束本组' : 'Finish set'}<ArrowRight size={16} />
            </button>
          </div>
        ) : queueFailed ? (
          <div className="study-empty" role="alert">
            <h2>{zh ? '无法读取复习卡片' : 'Could not load cards'}</h2>
            <button className="study-secondary" type="button" onClick={() => void loadFsrs()}>{zh ? '重试' : 'Retry'}</button>
          </div>
        ) : cardBusy && !count ? (
          <div className="study-loading" role="status">
            <Loader2 size={16} className="animate-spin" />{zh ? '正在更新队列…' : 'Updating queue…'}
          </div>
        ) : !currentCard || (subTab === 'cloze' && !currentCloze) ? (
          <div className="study-empty" role="status">
            <EmptyIllustration src={EMPTY_ASSETS.redcardClear} />
            <h2>
              {subTab === 'cloze' ? zh ? '暂无适合挖空的到期卡片' : 'No due cards available for cloze'
                : drillFilters.only_mistakes || drillFilters.min_stars
                  ? zh ? '当前筛选下没有到期卡片' : 'No due cards match these filters'
                  : zh ? '到期卡片已清空' : 'All caught up'}
            </h2>
            <p className="study-caption">
              {zh ? '可以生成新卡，或回到分步练习。' : 'Generate new cards or return to practice.'}
            </p>
            <button type="button" className="study-secondary" onClick={() => setSubTab('drill')}>
              {zh ? '回到练习' : 'Practice'} <ArrowRight size={16} />
            </button>
          </div>
        ) : subTab === 'cloze' && currentCloze ? (
          <ClozeRecall
            key={course + '/' + currentCloze.cardId + '/' + clozeIdx}
            item={currentCloze}
            lang={lang}
            busy={cardBusy}
            closedBook={closedBook}
            onSkip={() => setClozeIdx(i => i + 1)}
            onReview={async input => {
              if (cardBusy || writing.current) return;
              const version = courseVersion.current;
              setSubmittingReview(true);
              writing.current = true;
              try {
                const res = await apiPost<{ card: SrsCard }>('review', { course, ...input });
                if (version !== courseVersion.current) return;
                cardStore.set(cardStore.get().filter(card => card.id !== input.card_id));
                resetReview();
                setLastReviewedInfo({ due_at: res.card.due_at });
                setClozeIdx(0);
                notifyProgress();
                playSound(input.mastery_level >= 4 ? 'checkPass' : 'checkMiss');
                await loadFsrs();
              } catch (err) {
                if (version === courseVersion.current) toast.error(err instanceof Error ? err.message : String(err));
              } finally {
                writing.current = false;
                setSubmittingReview(false);
              }
            }}
          />
        ) : (
          <article data-testid="fsrs-card" className="study-stack" key={currentCard.id}>
            <div className="study-between">
              <div className="study-row study-caption">
                <span>{cardTitle}</span>
                {currentCard.tier && <span>{currentCard.tier}</span>}
                <span>· {zh ? `已复习 ${currentCard.reps} 次` : `${currentCard.reps} reviews`}</span>
                {currentCard.post_exam && <span>{zh ? '考后常青' : 'After exam'}</span>}
                {typeof currentCard.desired_retention === 'number' && (
                  <span>· {zh ? '目标留存' : 'Target'} {Math.round(currentCard.desired_retention * 100)}%</span>
                )}
                {currentCard.dispute_priority && <span className="study-assistance">{zh ? '争议优先' : 'Dispute priority'}</span>}
              </div>
              <button
                type="button"
                aria-pressed={manualEvergreen}
                disabled={cardBusy}
                className="study-quiet"
                onClick={() => void handleToggleCardEvergreen(currentCard)}
              >
                <Star size={15} fill={manualEvergreen ? 'currentColor' : 'none'} />
                {zh ? '常青星标' : 'Evergreen'}
              </button>
            </div>
            {isVisionCard && renderMedia(cardMedia.slice(0, 1), true)}
            <div data-testid="fsrs-card-front">
              <StreamMarkdown content={currentCard.front} lang={lang} className="study-question" />
            </div>
            {!flipped ? (
              <div className="study-composer">
                <div className="study-answer-box">
                  <DraftSlot store={reviewAnswer}>
                    {value => (
                      <textarea
                        rows={2}
                        value={value}
                        placeholder={zh ? '先回忆。可写下答案作对照，评分后清空。' : 'Recall first. Type an optional answer to compare. It clears after rating.'}
                        aria-label={zh ? '我的作答（可选）' : 'My answer (optional)'}
                        readOnly={cardBusy}
                        spellCheck={false}
                        onChange={event => setReviewAnswer(event.target.value)}
                        onKeyDown={event => {
                          if (submitKey(event)) {
                            event.preventDefault();
                            flipCard();
                          }
                        }}
                      />
                    )}
                  </DraftSlot>
                  <div className="study-between study-answer-footer">
                    <button type="button" className="study-quiet" disabled={cardBusy} onClick={() => flipCard(true)}>
                      <Eye size={15} />{zh ? '忘记了，直接看答案' : 'Forgot · reveal'}
                    </button>
                    <button
                      type="button"
                      data-testid="fsrs-flip-btn"
                      aria-keyshortcuts="Space"
                      className="study-primary"
                      disabled={cardBusy}
                      onClick={() => flipCard()}
                    >
                      {zh ? '已作答，核对' : 'Check my answer'}<kbd>{zh ? '空格' : 'Space'}</kbd>
                    </button>
                  </div>
                </div>
                <ConfidencePicker lang={lang} value={reviewConfidence} onChange={setReviewConfidence} />
                {!closedBook && <p className="study-assistance">{zh ? '开卷复习按辅助回忆记录。' : 'Open-book review counts as assisted.'}</p>}
              </div>
            ) : (
              <div className="study-stack" data-testid="fsrs-card-back">
                <DraftSlot store={reviewAnswer}>
                  {value => value.trim() ? (
                    <StudyComparison response={value} reference={currentCard.back} lang={lang} />
                  ) : (
                    <div className="study-prose study-wording">
                      <h2 className="study-eyebrow">{zh ? '参考答案' : 'Reference answer'}</h2>
                      <StreamMarkdown content={currentCard.back} lang={lang} />
                    </div>
                  )}
                </DraftSlot>
                {renderMedia(isVisionCard ? cardMedia.slice(1) : cardMedia, false)}
                <div className="study-between study-options-row">
                  {currentCard.source_ref && (
                    <span className="study-row study-caption">
                      <FileText size={15} />{currentCard.source_ref}
                    </span>
                  )}
                  <ReviewNotes lang={lang} tag={reviewTag} note={reviewNoteDraft} setTag={setReviewTag} setNote={setReviewNote} />
                </div>
                {(peeked || !closedBook) && (
                  <span className="study-assistance" role="status">
                    {zh ? '本次按参阅记录，选择「不会」或「做错」。' : 'Assisted recall. Choose None or Wrong.'}
                  </span>
                )}
                <div className="study-ratings" role="group" aria-label={zh ? '自评掌握度' : 'Rate your recall'}>
                  {MASTERY_LEVELS.map(row => (
                    <button
                      type="button"
                      key={row.level}
                      data-testid={`fsrs-rate-${row.level}`}
                      data-tone={row.tone}
                      aria-keyshortcuts={String(row.level)}
                      onClick={() => void handleReviewCard(row.level)}
                      disabled={cardBusy || ((peeked || !closedBook) && row.level > 1)}
                    >
                      <kbd>{row.level}</kbd>
                      <span>{zh ? row.shortZh : row.shortEn}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </article>
        )}
      </section>
    );
  }

  return (
    <div className="study-space study-practice" data-split={split}>
      {split && (
        <div className="study-source">
          <SourcePane
            course={course} pageId={state?.page_id ?? null} highlightCite={state?.cite || null}
            onClose={() => setSourceOpen(false)} onRunAsyncJob={onRunAsyncJob} onOpenSettings={onOpenSettings}
            lang={lang} className="h-full"
          />
        </div>
      )}
      <section className="study-practice-main">
        <header className="study-between study-practice-header">
          <div role="tablist" aria-label={zh ? '练习方式' : 'Practice mode'} className="study-tabs">
            {tabs.map(({ id, Icon, ...tab }, index) => (
              <button
                type="button"
                key={id}
                id={`practice-tab-${id}`}
                ref={element => { tabRefs.current[index] = element; }}
                data-testid={`practice-tab-${id}`}
                role="tab"
                aria-selected={subTab === id}
                aria-controls="practice-content"
                disabled={busyPractice || planBusy || submittingReview || uploadingPhoto}
                tabIndex={subTab === id ? 0 : -1}
                onClick={() => setSubTab(id)}
                onKeyDown={event => {
                  if (event.isDefaultPrevented() || event.altKey || event.ctrlKey || event.metaKey) return;
                  const next = event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
                    : event.key === 'ArrowRight' ? (index + 1) % tabs.length
                    : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
                  if (next < 0) return;
                  event.preventDefault();
                  tabRefs.current[next]?.focus();
                  setSubTab(tabs[next].id);
                }}
              >
                <Icon size={16} aria-hidden />{id === 'fsrs' && cardPlan ? zh ? '计划闪卡' : 'Plan card' : tab[lang]}
              </button>
            ))}
          </div>
          {subTab === 'drill' && step > 0 && (
            <span className="study-caption">
              {state?.practice_remaining ? zh ? `队列余 ${state.practice_remaining} 题 · ` : `${state.practice_remaining} left · ` : ''}
              {closedBook ? zh ? '闭卷练习' : 'Closed book' : zh ? '开卷练习' : 'Open book'}
            </span>
          )}
        </header>
        {planId && cardPlan && !reviewedPlanCard && (
          <aside className="study-plan study-between" data-testid="card-plan">
            <div className="study-row"><Clock3 size={16} /><strong>{cardPlan.minutes} min</strong>
              {cardPlan.firstStepOnly ? zh ? '先看卡面，回想要点' : 'Read the front and recall key points'
                : zh ? '按计划复习，可能早于到期日' : 'Planned review, possibly ahead of schedule'}
            </div>
            {cardPlan.firstStepOnly && !flipped
              ? <button className="study-secondary" type="button" disabled={cardBusy} onClick={onPlanNext}>
                  {zh ? '结束本组，不评分' : 'Finish without rating'}
                </button>
              : <span>{zh ? '剩余 ' + cardPlan.remaining + ' 项' : cardPlan.remaining + ' more'}</span>}
          </aside>
        )}
        {subTab === 'drill' && checkpoint && (
          <aside className="study-plan study-between" data-testid="practice-plan" aria-live="polite">
            <div className="study-row">
              {checkpoint.ready ? <CheckCircle2 size={16} /> : <Clock3 size={16} />}
              <strong>
                {zh ? `预计 ${checkpoint.minutes} 分钟` : `~${checkpoint.minutes} min`}
              </strong>
              {checkpoint.firstStepOnly ? zh ? '只需读题，确认已知条件' : 'Read and identify the givens'
                : zh ? '完成批改后继续' : 'Grade this question to continue'}
            </div>
            {checkpoint.remaining ? zh ? `本题后还剩 ${checkpoint.remaining} 题` : `${checkpoint.remaining} more`
              : zh ? '最后一题' : 'Last question'}
          </aside>
        )}
        <div
          id="practice-content"
          role="tabpanel"
          ref={sheetRef}
          tabIndex={0}
          aria-labelledby={`practice-tab-${subTab}`}
          className="study-sheet"
          aria-busy={subTab === 'drill' ? busy : cardBusy}
        >
          {subTab === 'drill' ? renderDrill() : renderCards()}
        </div>
        {subTab !== 'drill' && (
          <details
            className="study-details study-radar"
            data-testid="mistake-radar"
            onToggle={event => setShowRadar(event.currentTarget.open)}
          >
            <summary><ChevronDown size={16} />{zh ? '错因、薄弱点与近期笔记' : 'Mistakes, weak topics and recent notes'}</summary>
            {showRadar && (
              <Suspense fallback={<span className="study-caption">{zh ? '正在读取…' : 'Loading…'}</span>}>
                <PracticeRadar
                  course={course} lang={lang} revision={radarRevision}
                  onJumpToConcept={onJumpToConcept} onRunLens={onRunLens}
                />
              </Suspense>
            )}
          </details>
        )}
      </section>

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
