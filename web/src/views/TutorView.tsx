import { focusAndScroll } from '@/lib/smoothScroll';
import { DraftSlot, useDraft } from '@/components/ui/DraftSlot';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { EMPTY_ASSETS } from '@/lib/assets';
import { EmptyIllustration } from '@/components/ui/OpticalBadge';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { CodeSnippetCard } from '@/components/ui/CodeSnippetCard';
import { EvidenceHopsBar, EvidenceThinkingBar } from '@/components/ui/EvidenceThinkingBar';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  FileText,
  GripVertical,
  ImagePlus,
  Layers,
  Lightbulb,
  ListTree,
  Loader2,
  Lock,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  Send,
  Sparkles,
  Star,
  Wand2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, ApiError, getMediaUrl, uploadMedia } from '@/lib/api';
import { MASTERY_LEVELS, MISTAKE_TAGS, RUBRIC_DIM_META, TUTOR_STEPS, mistakeTagLabel } from '@/lib/i18n';
import {
  detectSectionTone,
  isConceptValidForCourse,
  resolveTutorCompletionOutcome,
  shouldPreserveTutorDraft,
} from '@/lib/v5Helpers';
import type {
  CoachMode,
  ConceptCard,
  ConceptDetail,
  ConceptSummary,
  IngestStats,
  Lang,
  LensMeta,
  LensSection,
  LittleSourceRef,
  MasteryLevel,
  MediaItem,
  MistakeTag,
  OutlineResponse,
  PageRecord,
  RubricItem,
  SettingsConfig,
  TreeResponse,
  TutorResponse,
  TutorTurn,
} from '@/lib/types';
import { cn, getLocalTimezone } from '@/lib/utils';
import { gateControls, gatePlaceholder, problemStages } from '@/lib/stepwise';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { SourcePill } from '@/components/ui/PromptKit';
import { SourcePane } from '@/components/SourcePane';
import { Suspense } from 'react';
import { ConceptEditModal, warmOverlay } from '@/lib/overlayModules';
import { TeachingBlockView, TutorVisualBar } from '@/components/TutorBlocks';
import { registerLittleSourceText } from '@/lib/littleSource';
import { InlineMediaText } from '@/components/ui/InlineMediaText';
import { TraceCapsule } from '@/components/ui/TraceCapsule';
import { DropzoneField } from '@/components/ui/DropzoneField';
import { PrismImageLightbox } from '@/components/ui/PrismPrimitives';
import { ProgressiveBlur } from '@/components/ui/MotionPrimitives';
import { PulsingBorderGlow } from '@/components/ui/ShaderEffects';
import { ConfettiCanvas, TextShimmerWave } from '@/components/ui/MagicPrimitives';
import { NumberFlow } from '@/components/ui/NumberFlow';
import { LensSelector } from '@/components/LensSelector';
import { toast } from '@/components/ui/sonner';

export interface TutorViewProps {
  course: string;
  outline: OutlineResponse | null;
  lenses?: LensMeta[];
  dataVersion?: number;
  onChangeCoachMode: (mode: CoachMode) => void;
  selectedConceptId: number | null;
  pendingSessionId?: number | null;
  onPendingSessionConsumed?: () => void;
  onSelectConcept: (id: number) => void;
  onRefreshOutline: () => Promise<void>;
  onDataChanged?: () => void;
  onStartPracticeForConcept: (conceptId: number) => void;
  onJumpToFsrs: () => void;
  onOpenMemory?: () => void;
  onRunLens?: (lensId: string, opts?: { conceptId?: number | null; questionId?: number | null; topic?: string }) => void;
  onDueCountChange: (count: number) => void;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
    onOfflineBridge?: () => void,
  ) => Promise<T | null>;
  onRunIndexJob: (
    task: 'ingest' | 'sync' | 'index',
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: IngestStats) => void,
  ) => Promise<IngestStats | null>;
  onOpenBridge: (prompt: string, title: string) => void;
  onOpenSettings: () => void;
  settings: SettingsConfig | null;
  lang: Lang;
}

function getMasteryDotColor(c: ConceptSummary | undefined): string {
  if (!c) return 'bg-[var(--line-strong)]';
  const lv = c.mastery_level;
  if (lv !== null && lv !== undefined) {
    if (lv >= 4) return 'bg-[var(--good)]';
    if (lv <= 2) return 'bg-[var(--danger)]';
    return 'bg-[var(--warn)]';
  }
  if (c.mastery >= 3) return 'bg-[var(--good)]';
  if (c.mastery >= 1) return 'bg-[var(--warn)]';
  return 'bg-[var(--line-strong)]';
}

function dedupeTurns(turns: TutorTurn[]): TutorTurn[] {
  const seen = new Set<number>();
  const out: TutorTurn[] = [];
  for (const t of turns) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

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
          <div key={r.id} className={cn('rounded-xl border p-2.5 text-[11px] space-y-1', toneCls)}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--ink)]">
                {lang === 'zh' ? meta.zh : meta.en} · {meta.weight}pt
              </span>
              <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-semibold', badgeCls)}>
                {statusLabel}
              </span>
            </div>
            {r.reference ? (
              <div className="text-[var(--mute)]">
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

export function TutorView({
  course,
  outline,
  lenses = [],
  dataVersion = 0,
  onChangeCoachMode,
  selectedConceptId,
  pendingSessionId = null,
  onPendingSessionConsumed,
  onSelectConcept,
  onRefreshOutline,
  onDataChanged,
  onStartPracticeForConcept,
  onJumpToFsrs,
  onOpenMemory,
  onRunLens,
  onDueCountChange,
  onRunAsyncJob,
  onRunIndexJob,
  onOpenBridge,
  onOpenSettings,
  settings,
  lang,
}: TutorViewProps) {
  const ui = useWorkspace();
  const zenMode = useStore(ui.zenMode);
  const [treePaneOpen, setTreePaneOpen] = useState(true);
  const [evergreenBusy, setEvergreenBusy] = useState(false);
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [tutor, setTutor] = useState<TutorResponse | null>(null);
  // Avoid decoding the empty-state illustration while the initial lesson is loading.
  const [loadingTutor, setLoadingTutor] = useState(() =>
    Boolean(course && selectedConceptId !== null && (pendingSessionId || isConceptValidForCourse(course, selectedConceptId, outline))),
  );
  const [submitting, setSubmitting] = useState(false);
  const [replyTextDraft, setReplyText] = useDraft('');

  // Trigger restrained confetti cleanly via effect when a completed session passes (never during render)
  useEffect(() => {
    if (!tutor) return;
    const outcome = resolveTutorCompletionOutcome(tutor);
    if (outcome.status === 'passed' && lastPassedSidRef.current !== tutor.session.id) {
      lastPassedSidRef.current = tutor.session.id;
      setConfettiKey((k) => k + 1);
    }
  }, [tutor]);
  const [followupOpen, setFollowupOpen] = useState(false);
  const [followupTextDraft, setFollowupText] = useDraft('');
  const [followupLensId, setFollowupLensId] = useState<string | null>(null);
  const [followupCompareTargetDraft, setFollowupCompareTarget] = useDraft('');
  const [variantPhoto, setVariantPhoto] = useState<MediaItem | null>(null);
  const [variantSubmitError, setVariantSubmitError] = useState<{
    code?: string;
    message: string;
    hasPhoto: boolean;
  } | null>(null);
  const [confettiKey, setConfettiKey] = useState(0);
  const lastPassedSidRef = useRef<number | null>(null);
  const loadedConceptKeyRef = useRef<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; meta?: string } | null>(null);
  const [step2Mastery, setStep2Mastery] = useState<MasteryLevel | null>(null);
  const [step2Tag, setStep2Tag] = useState<MistakeTag | ''>('');
  const [selectedPrereqId, setSelectedPrereqId] = useState<number | ''>('');
  const [stepStartedAt, setStepStartedAt] = useState(() => Date.now());
  const stepTimerKey = useRef('');
  const [confidence, setConfidence] = useState<number | ''>('');
  const [sourceSessionId, setSourceSessionId] = useState<number | null>(null);

  // Layout panels
  const [outlineMobileOpen, setOutlineMobileOpen] = useState(false);
  const [collapsedChapters, setCollapsedChapters] = useState<Record<string, boolean>>({});
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [sourcePaneOpen, setSourcePaneOpen] = useState(true);
  const [activePageId, setActivePageId] = useState<number | null>(null);
  const [highlightCite, setHighlightCite] = useState<string | null>(null);
  const [mobileSourceOpen, setMobileSourceOpen] = useState(false);

  // Concept edit modal
  const [editMounted, setEditMounted] = useState(false);
  const [editingConcept, setEditingConcept] = useState<ConceptSummary | null>(null);
  const [conceptOrderMap, setConceptOrderMap] = useState<Record<string, number[]>>({});
  const treeSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  useEffect(() => {
    try {
      const raw = localStorage.getItem(`cc_tree_order_${course}`);
      setConceptOrderMap(raw ? JSON.parse(raw) : {});
    } catch {
      setConceptOrderMap({});
    }
  }, [course]);

  // Overflow menu & sub-drawers
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteStore, setNoteDraft] = useDraft('');
  const [savingNote, setSavingNote] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archivedConcepts, setArchivedConcepts] = useState<ConceptSummary[]>([]);
  const [quickChecksState, setQuickChecksState] = useState<Record<number, { hint: boolean; answer: boolean }>>({});

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const isOnlineModel = Boolean(settings && settings.core !== 'offline');

  const conceptMap = useMemo(() => {
    const map = new Map<number, ConceptSummary>();
    for (const c of outline?.concepts ?? []) {
      map.set(c.id, c);
    }
    return map;
  }, [outline]);

  const treeVersion = useRef(0);
  const loadTree = useCallback(async () => {
    const version = ++treeVersion.current;
    if (!course) return;
    try {
      const receive = (tree: TreeResponse) => {
        if (version === treeVersion.current) setTree(tree);
      };
      receive(await apiPost<TreeResponse>('tree', { course }, receive));
    } catch {
      if (version === treeVersion.current) setTree(null);
    }
  }, [course]);

  useEffect(() => {
    loadTree();
  }, [loadTree, outline, dataVersion]);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const applyTutorResponse = useCallback(
    (res: TutorResponse) => {
      if (res.error) {
        toast.error(res.error);
        return;
      }
      if (res.warning) {
        toast.warning(res.warning);
      }
      const turns = dedupeTurns(res.turns ?? []);
      // Register assistant turn raw text for Little Tutor verbatim matching
      for (const t of turns) {
        if (t.role === 'assistant') {
          registerLittleSourceText('tutor', t.id, t.content);
        }
      }
      if (typeof res.due_count === 'number') {
        onDueCountChange(res.due_count);
      }
      setTutor({ ...res, turns });
      if (selectedConceptId !== null && res.session?.id) {
        sessionStorage.setItem(
          `cc_tutor_sid_${course}_${selectedConceptId}`,
          String(res.session.id),
        );
      }
      // Hints, formula and setup are part of one solve, not fresh attempts.
      const key = `${course}:${res.session.id}:${res.session.current_step}`;
      if (stepTimerKey.current !== key) {
        stepTimerKey.current = key;
        setStepStartedAt(Date.now());
        setConfidence('');
      }
      if (res.pages?.length && activePageId === null) {
        setActivePageId(res.pages[0]);
      }
      setTimeout(() => {
        scrollBoxRef.current?.scrollTo({
          top: scrollBoxRef.current.scrollHeight,
          behavior: 'smooth',
        });
      }, 60);
    },
    [activePageId, course, selectedConceptId, onDueCountChange],
  );

  // V5-02: Auto-close mobile source sheet when crossing back to desktop viewport
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => {
      if (mq.matches) setMobileSourceOpen(false);
    };
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Load concept detail & restore latest interactive session (or start new)
  useEffect(() => {
    if (!course || selectedConceptId === null) {
      loadedConceptKeyRef.current = null;
      setLoadingTutor(false);
      setDetail(null);
      setTutor(null);
      setVariantSubmitError(null);
      return;
    }

    // V5-06: Never request a concept ID that does not belong to the active course's loaded outline
    if (!pendingSessionId && !isConceptValidForCourse(course, selectedConceptId, outline)) {
      return;
    }

    const loadKey = `${course}:${selectedConceptId}:${pendingSessionId ?? ''}`;
    if (loadedConceptKeyRef.current === loadKey) {
      return;
    }
    loadedConceptKeyRef.current = loadKey;

    let cancelled = false;
    setLoadingTutor(true);
    setSourceSessionId(null);
    setMobileSourceOpen(false);
    setConfidence('');
    setReplyText('');
    setVariantPhoto(null);
    setVariantSubmitError(null);
    setFollowupText('');
    setFollowupOpen(false);
    setStep2Mastery(null);
    setStep2Tag('');
    setSelectedPrereqId('');
    setHighlightCite(null);
    setQuickChecksState({});

    (async () => {
      try {
        // Explicit pendingSessionId from dashboard.resume restores directly via tutor_state
        if (pendingSessionId) {
          try {
            const resumed = await apiPost<TutorResponse>('tutor_state', {
              course,
              session_id: pendingSessionId,
            });
            if (!cancelled) {
              const cid = resumed.session.concept_id;
              if (cid !== selectedConceptId) onSelectConcept(cid);
              const conceptData = await apiPost<ConceptDetail>('concept', { course, id: cid });
              if (!cancelled) {
                setDetail(conceptData);
                setNoteDraft(conceptData.note ?? '');
                setActivePageId(conceptData.pages.length > 0 ? conceptData.pages[0].id : null);
                applyTutorResponse(resumed);
              }
            }
            onPendingSessionConsumed?.();
            return;
          } catch {
            onPendingSessionConsumed?.();
          }
        }

        const conceptData = await apiPost<ConceptDetail>('concept', {
          course,
          id: selectedConceptId,
        });
        if (cancelled) return;
        setDetail(conceptData);
        setNoteDraft(conceptData.note ?? '');
        setActivePageId(conceptData.pages.length > 0 ? conceptData.pages[0].id : null);

        // Try restoring saved session_id first (v5 refresh replay)
        const savedSidRaw = sessionStorage.getItem(`cc_tutor_sid_${course}_${selectedConceptId}`);
        if (savedSidRaw) {
          const savedSid = Number(savedSidRaw);
          if (Number.isFinite(savedSid)) {
            try {
              const restored = await apiPost<TutorResponse>('tutor_state', {
                course,
                session_id: savedSid,
              });
              if (!cancelled) applyTutorResponse(restored);
              return;
            } catch {
              sessionStorage.removeItem(`cc_tutor_sid_${course}_${selectedConceptId}`);
            }
          }
        }

        let hasExistingSession = false;
        try {
          const g = await apiPost<{ nodes: Array<{ id: number; tutor_step: number; tutor_completed: boolean }> }>(
            'graph',
            { course },
          );
          const node = g.nodes?.find((n) => n.id === selectedConceptId);
          hasExistingSession = Boolean(node && (node.tutor_step > 0 || node.tutor_completed));
        } catch {
          hasExistingSession = false;
        }

        if (hasExistingSession) {
          try {
            const restored = await apiPost<TutorResponse>('tutor_state', {
              course,
              id: selectedConceptId,
            });
            if (!cancelled) applyTutorResponse(restored);
            return;
          } catch (err) {
            if (!(err instanceof ApiError && err.status === 404)) throw err;
          }
        }

        // v5 Unified entry: call lesson_start (auto-selects problem_first or falls back to concept flow)
        const started = await apiPost<TutorResponse>('lesson_start', {
          course,
          id: selectedConceptId,
        });
        if (!cancelled) applyTutorResponse(started);
      } catch (err) {
        if (!cancelled) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoadingTutor(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [course, selectedConceptId, pendingSessionId, outline]);

  const lastTurnId = tutor?.turns.length ? tutor.turns[tutor.turns.length - 1].id : undefined;
  const detours = tutor?.detours ?? [];
  const inDetour = detours.length > 0;
  const topDetour = inDetour ? detours[detours.length - 1] : null;
  const activeCoachMode = useStore(ui.coachModes.forCourse(course));
  const isProblemFirst = tutor?.flow === 'problem_first';
  const problemPhase = tutor?.phase ?? tutor?.step_name;
  const problemStageIndex = Math.max(0, problemStages.findIndex((stage) => stage.id === problemPhase));
  const gate = gateControls(tutor);
  const sourceAvailable = !loadingTutor && Boolean(tutor) && (!gate.waiting || sourceSessionId === tutor?.session.id);
  const sourceVisible = sourceAvailable && sourcePaneOpen;

  const handleOpenCitation = async (pageId: number, cite?: string) => {
    if (submitting || loadingTutor || !tutor) return;
    if (gate.waiting && !sourceAvailable) {
      if (!await runTutorWrite('tutor_hint', { peeked_answer: true })) return;
      setSourceSessionId(tutor.session.id);
    }
    setActivePageId(pageId);
    setHighlightCite(cite ?? null);
    setSourcePaneOpen(true);
    if (window.innerWidth < 1024) {
      setMobileSourceOpen(true);
    }
  };

  const runTutorWrite = async (
    action: string,
    extra: Record<string, unknown>,
    opts: { useAsyncIfOnline?: boolean; forceAsync?: boolean } = {},
  ): Promise<boolean> => {
    if (!tutor) return false;
    const payload = {
      course,
      timezone: getLocalTimezone(),
      session_id: tutor.session.id,
      ...(lastTurnId !== undefined ? { last_turn_id: lastTurnId } : {}),
      ...extra,
    };
    const hasPhoto = extra.media_id !== undefined && extra.media_id !== null;

    if (opts.forceAsync || (opts.useAsyncIfOnline && isOnlineModel)) {
      setSubmitting(true);
      try {
        const res = await onRunAsyncJob<TutorResponse>(
          action,
          payload,
          hasPhoto
            ? lang === 'zh' ? '正在识别手写步骤并核分...' : 'Transcribing handwriting & grading...'
            : lang === 'zh' ? '私教正在分析并回应...' : 'Tutor is analyzing...',
          undefined,
          hasPhoto
            ? undefined
            : async () => {
                const offlineRes = await apiPost<TutorResponse>(action, { ...payload, offline: true });
                if (offlineRes.prompt) {
                  onOpenBridge(
                    offlineRes.prompt,
                    lang === 'zh' ? '互动私教离线桥接' : 'Tutor Offline Bridge',
                  );
                }
                applyTutorResponse(offlineRes);
              },
        );
        // V5-01: Preserve draft text & photo when async job fails, cancels, or returns vision/image error
        if (shouldPreserveTutorDraft(res)) {
          const msg =
            res?.message ||
            res?.warning ||
            res?.error ||
            (hasPhoto
              ? lang === 'zh'
                ? '手写识别当前不可用，已保留你的文字步骤与照片。可重试或移除照片后以纯文字提交。'
                : 'Handwriting vision is unavailable. Your draft and photo are preserved.'
              : lang === 'zh'
                ? '提交未完成，已保留输入内容，请重试。'
                : 'Submission did not complete. Your draft is preserved.');
          if (hasPhoto || res?.code || res?.error) {
            setVariantSubmitError({ code: res?.code, message: msg, hasPhoto });
            toast.warning(msg);
          }
          return false;
        }
        setVariantSubmitError(null);
        applyTutorResponse(res!);
        if (!gate.waiting || problemPhase === 'solve') onRefreshOutline().catch(() => {});
        return true;
      } finally {
        setSubmitting(false);
      }
    }

    setSubmitting(true);
    try {
      const res = await apiPost<TutorResponse>(action, payload);
      if (shouldPreserveTutorDraft(res)) {
        const msg =
          res.message ||
          res.warning ||
          res.error ||
          (lang === 'zh' ? '提交未完成，已保留输入内容。' : 'Submission failed; draft kept.');
        setVariantSubmitError({ code: res.code, message: msg, hasPhoto });
        toast.warning(msg);
        return false;
      }
      setVariantSubmitError(null);
      const prevDetours = tutor.detours?.length ?? 0;
      const nextDetours = res.detours?.length ?? 0;
      if (nextDetours > prevDetours) {
        playSound('snap');
      } else if (nextDetours < prevDetours) {
        playSound('crystal');
      } else if (res.grading && typeof res.grading.score === 'number') {
        playSound(res.grading.score >= 100 ? 'checkPass' : 'checkMiss');
      } else {
        const lastTurn = res.turns?.[res.turns.length - 1];
        if (lastTurn?.kind === 'feynman_eval') {
          playSound(lastTurn.meta?.passed ? 'checkPass' : 'checkMiss');
        } else {
          playSound('pebble');
        }
      }
      applyTutorResponse(res);
      if (action === 'tutor_reply' && (tutor.session.current_step === 5 || problemPhase === 'solve' || problemPhase === 'variant') && !inDetour) {
        await onRefreshOutline();
      }
      return true;
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err);
      let errCode: string | undefined;
      if (err instanceof ApiError && err.payload && typeof err.payload === 'object') {
        const p = err.payload as { message?: unknown; code?: unknown; warning?: unknown };
        if (typeof p.message === 'string' && p.message.trim()) msg = p.message;
        else if (typeof p.warning === 'string' && p.warning.trim()) msg = p.warning;
        if (typeof p.code === 'string') errCode = p.code;
      }
      setVariantSubmitError({ code: errCode, message: msg, hasPhoto });
      toast.error(msg);
      return false;
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitReply = async (opts?: { textOnly?: boolean }) => {
    const msg = replyTextDraft.get().trim();
    const forceTextOnly = Boolean(opts?.textOnly);
    const hasPhoto = Boolean(
      !forceTextOnly && isProblemFirst && problemPhase === 'variant' && variantPhoto,
    );
    if ((!msg && !hasPhoto) || !tutor) return;
    const extra: Record<string, unknown> = { message: msg };
    if (selectedPrereqId !== '' && !inDetour) {
      extra.prerequisite_id = selectedPrereqId;
    }
    if (hasPhoto && variantPhoto) {
      extra.media_id = variantPhoto.id;
    }
    if ((tutor.session.current_step === 2 || (gate.waiting && problemPhase === 'solve')) && !inDetour) {
      extra.duration_ms = Math.max(0, Date.now() - stepStartedAt);
      if (confidence !== '') extra.confidence = confidence;
      if (step2Mastery !== null) extra.mastery_level = step2Mastery;
      if (step2Tag) extra.mistake_tag = step2Tag;
    }

    // V5-01: Do NOT clear draft text or attached photo until server confirms success.
    // Handwritten variant replies ALWAYS route through async start(task="tutor_reply").
    const ok = await runTutorWrite('tutor_reply', extra, {
      useAsyncIfOnline: isOnlineModel && (!gate.waiting || problemPhase === 'solve'),
      forceAsync: hasPhoto,
    });
    if (!ok) return;

    setReplyText('');
    setConfidence('');
    setStep2Mastery(null);
    setStep2Tag('');
    setSelectedPrereqId('');
    if (hasPhoto || forceTextOnly) setVariantPhoto(null);
  };

  const handleRetryConceptLesson = async () => {
    if (selectedConceptId === null) return;
    loadedConceptKeyRef.current = null;
    setLoadingTutor(true);
    setVariantSubmitError(null);
    try {
      const restarted = await apiPost<TutorResponse>('lesson_start', {
        course,
        id: selectedConceptId,
      });
      applyTutorResponse(restarted);
      loadedConceptKeyRef.current = `${course}:${selectedConceptId}:`;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingTutor(false);
    }
  };

  const handleHint = () => runTutorWrite('tutor_hint', {});
  const handleReveal = () => runTutorWrite('tutor_reveal', {});
  const handleNextStep = () =>
    runTutorWrite('tutor_next', {}, { useAsyncIfOnline: isOnlineModel });

  const handleFollowup = async () => {
    const msg = followupTextDraft.get().trim();
    if (!msg) return;
    const extra: Record<string, unknown> = { message: msg };
    if (followupLensId) {
      extra.lens_id = followupLensId;
      if (followupLensId === 'steelman_compare' && followupCompareTargetDraft.get().trim()) {
        extra.compare_target = followupCompareTargetDraft.get().trim();
      }
    }
    const ok = await runTutorWrite('tutor_followup', extra, {
      useAsyncIfOnline: isOnlineModel,
    });
    if (ok) setFollowupText('');
  };

  const handleSwitchMode = async (mode: 'interactive' | 'quick_card') => {
    if (selectedConceptId === null) return;
    setMenuOpen(false);
    setLoadingTutor(true);
    try {
      const res = await apiPost<TutorResponse>('tutor_start', {
        course,
        id: selectedConceptId,
        mode,
      });
      applyTutorResponse(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingTutor(false);
    }
  };

  const handleRegenerateWithAI = async () => {
    if (selectedConceptId === null) return;
    setMenuOpen(false);
    if (!isOnlineModel) {
      toast.info(
        lang === 'zh'
          ? '当前为离线模式，请在模型设置中接入模型或使用「复制离线提示词」'
          : 'Currently offline. Configure a model or copy the offline prompt.',
      );
      return;
    }
    await onRunAsyncJob<TutorResponse>(
      'tutor_start',
      { course, id: selectedConceptId, mode: 'interactive' },
      lang === 'zh' ? '正在用核心模型重新生成互动精讲...' : 'Regenerating interactive lesson...',
      (res) => {
        applyTutorResponse(res);
        toast.success(lang === 'zh' ? '已刷新互动讲解' : 'Interactive lesson updated');
      },
      async () => {
        const offlineRes = await apiPost<TutorResponse>('tutor_start', {
          course,
          id: selectedConceptId,
          mode: 'interactive',
          offline: true,
        });
        if (offlineRes.prompt) {
          onOpenBridge(offlineRes.prompt, lang === 'zh' ? '精讲离线提示词' : 'Tutor Offline Prompt');
        }
      },
    );
  };

  const handleCopyOfflinePrompt = async () => {
    if (selectedConceptId === null) return;
    setMenuOpen(false);
    // P1-17: Reuse existing tutor prompt if present; never reset active session!
    if (tutor?.prompt) {
      onOpenBridge(tutor.prompt, lang === 'zh' ? '互动私教离线提示词' : 'Offline Tutor Prompt');
      return;
    }
    try {
      const res = await apiPost<TutorResponse>('tutor_start', {
        course,
        id: selectedConceptId,
        mode: 'interactive',
        offline: true,
      });
      if (res.prompt) {
        onOpenBridge(res.prompt, lang === 'zh' ? '互动私教离线提示词' : 'Offline Tutor Prompt');
      } else {
        toast.info(lang === 'zh' ? '当前为本地模板，无外发提示词' : 'Local template prompt unavailable');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMergeOutline = async () => {
    if (!isOnlineModel) {
      toast.info(
        lang === 'zh'
          ? 'AI 归并需要接入核心模型（可使用「重新分章」进行本地零成本分章）'
          : 'AI merge requires a configured model. Use Re-index for local indexing.',
      );
      return;
    }
    await onRunAsyncJob<{ provider?: string; error?: string }>(
      'merge',
      { course },
      lang === 'zh' ? 'AI 正在按先修关系归并考点大纲...' : 'Merging course concepts...',
      async (res) => {
        if (res.error) {
          toast.error(res.error);
          return;
        }
        await onRefreshOutline();
        await loadTree();
        toast.success(lang === 'zh' ? '考点大纲已归并更新' : 'Outline merged');
      },
    );
  };

  const handleReindexLocal = async () => {
    await onRunIndexJob(
      'index',
      { course },
      lang === 'zh' ? `重新自动分章 · ${course}` : `Re-indexing · ${course}`,
      async (res) => {
        if (res?.error) {
          toast.error(res.error);
          return;
        }
        playSound('crystal');
        await onRefreshOutline();
        await loadTree();
        toast.success(
          lang === 'zh'
            ? `分章完成 · ${res.index?.concepts ?? 0} 个考点（手调节点已锁定保留）`
            : `Re-indexed ${res.index?.concepts ?? 0} concepts`,
        );
      },
    );
  };

  const handleSaveNote = async () => {
    if (selectedConceptId === null) return;
    setSavingNote(true);
    try {
      const updated = await apiPost<ConceptDetail>('note', {
        course,
        id: selectedConceptId,
        note: noteStore.get(),
      });
      setDetail(updated);
      setNoteOpen(false);
      toast.success(lang === 'zh' ? '笔记已保存至本地' : 'Note saved locally');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingNote(false);
    }
  };

  const handleOpenArchive = async () => {
    setMenuOpen(false);
    setArchiveOpen(true);
    try {
      const res = await apiPost<{ concepts: ConceptSummary[] }>('archive', { course });
      setArchivedConcepts(res.concepts ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const currentStep = tutor?.session.current_step ?? 1;
  const isQuickCard = tutor?.session.mode === 'quick_card';
  const isCompleted = tutor?.session.status === 'completed';
  const quickCard: ConceptCard | null = useMemo(() => {
    if (!tutor) return null;
    for (const turn of tutor.turns) {
      if (turn.kind === 'teach' && turn.meta?.card) {
        return turn.meta.card;
      }
    }
    return detail?.card ?? null;
  }, [tutor, detail]);

  const pagesForMd: PageRecord[] = detail?.pages ?? [];
  const currentConceptPrereqs = useMemo(() => {
    const ids = detail?.concept.prereqs ?? [];
    return ids.map((id) => conceptMap.get(id)).filter((x): x is ConceptSummary => Boolean(x));
  }, [detail, conceptMap]);

  const renderPrimaryAction = () => {
    if (!selectedConceptId) return null;
    if (inDetour) {
      return (
        <button
          type="button"
          onClick={() => {
            const el = document.querySelector<HTMLTextAreaElement>('[data-testid="tutor-reply-input"]');
            el?.focus();
          }}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--warn)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white shadow-sm hover:brightness-95 cursor-pointer"
        >
          <Layers className="size-3.5" />
          <span>{lang === 'zh' ? `补先修 L${detours.length}` : `Detour L${detours.length}`}</span>
        </button>
      );
    }
    // P1-06: In strict mode, practice unlocks ONLY when `practice_unlocked` is true
    // (never simply because `isQuickCard` is toggled on).
    if (tutor?.practice_unlocked || activeCoachMode === 'free') {
      return (
        <button
          type="button"
          data-testid="tutor-primary-practice"
          onClick={() => onStartPracticeForConcept(selectedConceptId)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer"
        >
          <Sparkles className="size-3.5" />
          <span>{lang === 'zh' ? '练本节配套题' : 'Practice Section'}</span>
        </button>
      );
    }
    if (currentStep === 4 && !isCompleted) {
      return (
        <button
          type="button"
          data-testid="tutor-primary-next"
          disabled={submitting}
          onClick={handleNextStep}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer disabled:opacity-60"
        >
          <CheckCircle2 className="size-3.5" />
          <span>{lang === 'zh' ? '进入费曼复述' : 'Go to Feynman Gate'}</span>
        </button>
      );
    }
    return (
      <button
        type="button"
        data-testid="tutor-primary-focus"
        onClick={() => {
          const el = document.querySelector<HTMLTextAreaElement>('[data-testid="tutor-reply-input"]');
          if (el) focusAndScroll(el);
        }}
        className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer"
      >
        <BookOpen className="size-3.5" />
        <span>
          {lang === 'zh' ? `继续第 ${currentStep} 步` : `Continue Step ${currentStep}`}
        </span>
      </button>
    );
  };

  // Fallback tree constructed from outline if tree endpoint is unavailable
  const treeChapters = useMemo(() => {
    if (tree && tree.chapters.length > 0) return tree.chapters;
    const grouped = new Map<string, Map<string, ConceptSummary[]>>();
    for (const c of outline?.concepts ?? []) {
      const chMap = grouped.get(c.chapter) ?? new Map<string, ConceptSummary[]>();
      const secKey = c.section || c.chapter;
      const arr = chMap.get(secKey) ?? [];
      arr.push(c);
      chMap.set(secKey, arr);
      grouped.set(c.chapter, chMap);
    }
    return Array.from(grouped.entries()).map(([chTitle, secMap]) => ({
      title: chTitle,
      sections: Array.from(secMap.entries()).map(([secTitle, items]) => ({
        title: secTitle,
        concepts: items.map((c) => ({
          id: c.id,
          title: c.title,
          stars: c.stars,
          prereqs: c.prereqs,
          pages: [],
          locked: c.locked,
        })),
      })),
    }));
  }, [tree, outline]);

  const sortConcepts = (secKey: string, items: Array<{ id: number; title: string; stars: number; locked?: number }>) => {
    const order = conceptOrderMap[secKey];
    if (!order || order.length === 0) return items;
    const rank = new Map(order.map((id, i) => [id, i]));
    return [...items].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  };

  const handleTreeDragEnd = (
    secKey: string,
    items: Array<{ id: number; title: string; stars: number; locked?: number }>,
    evt: DragEndEvent,
  ) => {
    const { active, over } = evt;
    if (!over || active.id === over.id) return;
    const oldIdx = items.findIndex((i) => i.id === Number(active.id));
    const newIdx = items.findIndex((i) => i.id === Number(over.id));
    if (oldIdx < 0 || newIdx < 0) return;
    const nextIds = arrayMove(items, oldIdx, newIdx).map((i) => i.id);
    setConceptOrderMap((prev) => {
      const updated = { ...prev, [secKey]: nextIds };
      try {
        localStorage.setItem(`cc_tree_order_${course}`, JSON.stringify(updated));
      } catch {
        // ignore quota errors
      }
      return updated;
    });
    playSound('pebble');
  };

  function SortableConceptRow({
    item,
  }: {
    item: { id: number; title: string; stars: number; locked?: number };
  }) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
      id: item.id,
    });
    const style = { transform: CSS.Transform.toString(transform), transition };
    const summary = conceptMap.get(item.id);
    const active = item.id === selectedConceptId;
    const locked = Boolean(item.locked ?? summary?.locked);
    return (
      <div
        ref={setNodeRef}
        style={style}
        className={cn(
          'group flex items-center gap-0.5 rounded-xl px-1.5 py-1.5 text-xs transition-colors',
          active
            ? 'bg-[var(--tint)] text-[var(--accent)] font-semibold'
            : 'text-[var(--ink)] hover:bg-[var(--side)]/75',
          isDragging && 'cc-sortable-dragging',
        )}
      >
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={lang === 'zh' ? '拖拽排序考点' : 'Drag to reorder concept'}
          className="touch-none opacity-35 group-hover:opacity-100 rounded p-0.5 text-[var(--mute)] cursor-grab active:cursor-grabbing"
        >
          <GripVertical className="size-3" />
        </button>
        <button
          type="button"
          data-testid={`outline-concept-${item.id}`}
          onClick={() => {
            playSound('pebble');
            onSelectConcept(item.id);
            setOutlineMobileOpen(false);
          }}
          className="flex flex-1 min-w-0 items-center justify-between gap-1.5 text-left cursor-pointer"
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <span
              className={cn('size-2 shrink-0 rounded-full', getMasteryDotColor(summary))}
              aria-hidden="true"
            />
            <span className="truncate">{item.title}</span>
            {locked ? (
              <span title={lang === 'zh' ? '已手调锁定' : 'Locked'}>
                <Lock className="size-2.5 shrink-0 text-[var(--accent)]/80" />
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-[10px] tracking-tight text-[var(--warn)]">
            {'★'.repeat(Math.max(1, Math.min(3, item.stars)))}
          </span>
        </button>
        {summary ? (
          <button
            type="button"
            onMouseEnter={() => warmOverlay('concept')}
            data-testid={`edit-concept-${item.id}`}
            aria-label={lang === 'zh' ? '手调考点' : 'Edit concept'}
            title={lang === 'zh' ? '手调章节/标题/星级/先修' : 'Edit & lock concept'}
            onClick={(e) => {
              e.stopPropagation();
              // P1-15: Close mobile outline drawer before opening ConceptEditModal above all drawers
              setOutlineMobileOpen(false);
              setEditMounted(true);
              setEditingConcept(summary);
            }}
            className="opacity-0 group-hover:opacity-100 focus:opacity-100 rounded-md p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--accent)] transition-opacity cursor-pointer"
          >
            <Pencil className="size-3" />
          </button>
        ) : null}
      </div>
    );
  }

  const renderSortableSection = (
    secKey: string,
    rawItems: Array<{ id: number; title: string; stars: number; locked?: number }>,
  ) => {
    const ordered = sortConcepts(secKey, rawItems);
    return (
      <DndContext
        sensors={treeSensors}
        collisionDetection={closestCenter}
        onDragEnd={(evt) => handleTreeDragEnd(secKey, ordered, evt)}
      >
        <SortableContext items={ordered.map((i) => i.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-0.5">
            {ordered.map((item) => (
              <SortableConceptRow key={item.id} item={item} />
            ))}
          </div>
        </SortableContext>
      </DndContext>
    );
  };

  const renderOutlineContent = () => (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5">
        <span className="text-xs font-semibold text-[var(--ink)]">
          {lang === 'zh' ? '课程目录树' : 'Concept Tree'}
        </span>
        <span className="text-[11px] tabular-nums text-[var(--mute)]">
          {outline?.concepts.length ?? 0}
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {treeChapters.map((ch) => {
          const chCollapsed = Boolean(collapsedChapters[ch.title]);
          const singleDefaultSection = ch.sections.length === 1 && ch.sections[0].title === ch.title;
          return (
            <div key={ch.title}>
              <button
                type="button"
                onClick={() =>
                  setCollapsedChapters((prev) => ({ ...prev, [ch.title]: !prev[ch.title] }))
                }
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] font-bold text-[var(--ink)]/85 hover:bg-[var(--side)]/50 cursor-pointer"
              >
                {chCollapsed ? (
                  <ChevronRight className="size-3.5 shrink-0 text-[var(--mute)]" />
                ) : (
                  <ChevronDown className="size-3.5 shrink-0 text-[var(--accent)]" />
                )}
                <span className="truncate">{ch.title}</span>
              </button>
              {!chCollapsed ? (
                <div className="mt-0.5 space-y-1 pl-2">
                  {singleDefaultSection
                    ? renderSortableSection(`${ch.title}::default`, ch.sections[0].concepts)
                    : ch.sections.map((sec) => {
                        const secKey = `${ch.title}::${sec.title}`;
                        const secCollapsed = Boolean(collapsedSections[secKey]);
                        return (
                          <div key={secKey}>
                            <button
                              type="button"
                              onClick={() =>
                                setCollapsedSections((prev) => ({
                                  ...prev,
                                  [secKey]: !prev[secKey],
                                }))
                              }
                              className="flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-[10.5px] font-semibold text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              {secCollapsed ? (
                                <ChevronRight className="size-3 shrink-0" />
                              ) : (
                                <ChevronDown className="size-3 shrink-0" />
                              )}
                              <span className="truncate">{sec.title}</span>
                            </button>
                            {!secCollapsed ? (
                              <div className="pl-2 space-y-0.5">
                                {renderSortableSection(secKey, sec.concepts)}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="border-t border-[var(--line)] p-2 grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={handleReindexLocal}
          className="flex items-center justify-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-2 py-1.5 text-[11px] font-medium text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          <RefreshCw className="size-3" />
          <span>{lang === 'zh' ? '重新分章' : 'Re-index'}</span>
        </button>
        <button
          type="button"
          onClick={handleMergeOutline}
          className="flex items-center justify-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-2 py-1.5 text-[11px] font-medium text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          <Wand2 className="size-3" />
          <span>{lang === 'zh' ? 'AI 归并' : 'AI Merge'}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className={cn('mx-auto flex gap-4 px-3 pb-10 pt-20 max-xl:pt-28 sm:px-5', zenMode ? 'max-w-3xl' : 'max-w-[1520px]')}>
      {/* Desktop 3-Level Teaching Tree Sidebar (collapsible + hidden in Zen) */}
      {!zenMode && treePaneOpen ? (
        <aside className="hidden xl:block w-64 shrink-0">
          <div className="surface-card sticky top-20 h-[calc(100vh-96px)] overflow-hidden rounded-2xl">
            {renderOutlineContent()}
          </div>
        </aside>
      ) : null}

      {/* Main Dual-Pane Workspace */}
      <div className="flex-1 min-w-0">
        {/* Mobile/Tablet Quick Bar */}
        {!zenMode ? (
          <div className="mb-3 flex items-center gap-2 xl:hidden">
            <button
              type="button"
              onClick={() => setOutlineMobileOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] cursor-pointer"
            >
              <ListTree className="size-3.5 text-[var(--accent)]" />
              <span>{lang === 'zh' ? '课程目录树' : 'Tree'}</span>
            </button>
            <button
              type="button"
              onClick={() => activePageId !== null && handleOpenCitation(activePageId)}
              className="lg:hidden inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] cursor-pointer"
            >
              <FileText className="size-3.5 text-[var(--accent)]" />
              <span>{gate.waiting
                ? lang === 'zh' ? '查看原页（记为参阅）' : 'Open source (assisted)'
                : lang === 'zh' ? '查看原页' : 'Source Page'}</span>
            </button>
          </div>
        ) : null}

        <div
          className={cn(
            'grid gap-4 items-start',
            !zenMode && sourceVisible ? 'lg:grid-cols-[minmax(300px,0.88fr)_minmax(0,1.38fr)]' : 'grid-cols-1',
          )}
        >
          {/* Desktop Left Column: Original Page Source Preview */}
          {!zenMode && sourceVisible ? (
            <div className="hidden lg:block sticky top-20 h-[calc(100vh-96px)]">
              <SourcePane
                course={course}
                pageId={activePageId}
                highlightCite={highlightCite}
                onClose={() => setSourcePaneOpen(false)}
                onRunAsyncJob={onRunAsyncJob}
                onOpenSettings={onOpenSettings}
                lang={lang}
                className="h-full"
              />
            </div>
          ) : null}

          {/* Right Column: Interactive Tutor Stream */}
          <section className="relative surface-card flex flex-col overflow-hidden rounded-2xl lg:h-[calc(100vh-96px)]">
            <PulsingBorderGlow active={submitting} tone="accent" roundness={0.28} className="opacity-55" />
            {/* Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 sm:px-6">
              <div className="flex items-center gap-2.5 min-w-0">
                {!zenMode ? (
                  <button
                    type="button"
                    onClick={() => setTreePaneOpen((v) => !v)}
                    title={treePaneOpen ? (lang === 'zh' ? '折叠课程目录' : 'Hide tree') : lang === 'zh' ? '展开课程目录' : 'Show tree'}
                    className="hidden xl:inline-flex size-8 items-center justify-center rounded-xl border border-[var(--line)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    {treePaneOpen ? <PanelLeftClose className="size-4" /> : <ListTree className="size-4" />}
                  </button>
                ) : null}
                {!zenMode && !sourceVisible && sourceAvailable ? (
                  <button
                    type="button"
                    onClick={() => setSourcePaneOpen(true)}
                    title={lang === 'zh' ? '展开左栏原页' : 'Show source pane'}
                    className="hidden lg:inline-flex size-8 items-center justify-center rounded-xl border border-[var(--line)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <PanelLeftOpen className="size-4" />
                  </button>
                ) : null}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="truncate text-base sm:text-lg font-bold tracking-tight text-[var(--ink)]">
                      {detail?.concept.title || (lang === 'zh' ? '请选择考点' : 'Select a concept')}
                    </h1>
                    {detail?.concept.locked ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                        <Lock className="size-2.5" />
                        {lang === 'zh' ? '已锁定' : 'Locked'}
                      </span>
                    ) : null}
                    {detail?.concept.stars ? (
                      <span className="inline-flex items-center gap-0.5 text-xs text-[var(--warn)]">
                        <Star className="size-3.5 fill-current" />
                        {detail.concept.stars}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onChangeCoachMode(activeCoachMode === 'strict' ? 'free' : 'strict')}
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[10px] font-semibold cursor-pointer transition-colors',
                        activeCoachMode === 'strict'
                          ? 'border-[var(--warn)]/45 bg-[var(--warn-tint)] text-[var(--warn)]'
                          : 'border-[var(--good)]/45 bg-[var(--good-tint)] text-[var(--good)]',
                      )}
                      title={lang === 'zh' ? '一键切换严师/自由模式' : 'Toggle coach mode'}
                    >
                      {activeCoachMode === 'strict'
                        ? lang === 'zh' ? '严师闯关' : 'Strict'
                        : lang === 'zh' ? '自由探索' : 'Free'}
                    </button>
                  </div>
                  {pagesForMd.length > 0 ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {pagesForMd.map((p) => (
                        <SourcePill
                          key={p.id}
                          active={activePageId === p.id}
                          label={`${p.filename} p.${p.num}`}
                          onClick={() => handleOpenCitation(p.id, `(${p.filename} p.${p.num})`)}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {selectedConceptId ? (
                  <button
                    type="button"
                    disabled={evergreenBusy}
                    title={lang === 'zh' ? '切换考点常青星标（长期 0.80 保留率）' : 'Toggle evergreen star'}
                    onClick={async () => {
                      setEvergreenBusy(true);
                      try {
                        const cur = Boolean(detail?.concept.evergreen ?? conceptMap.get(selectedConceptId)?.evergreen);
                        const next = !cur;
                        await ui.study.setEvergreen(course, { concept_id: selectedConceptId }, next);
                        setDetail((d) => d ? { ...d, concept: { ...d.concept, evergreen: next } } : d);
                        playSound('snap');
                        toast.success(next ? (lang === 'zh' ? '已加常青星标' : 'Marked evergreen') : lang === 'zh' ? '已取消常青' : 'Unmarked evergreen');
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : String(err));
                      } finally {
                        setEvergreenBusy(false);
                      }
                    }}
                    className={cn(
                      'inline-flex size-9 items-center justify-center rounded-xl border cursor-pointer transition-colors disabled:opacity-50',
                      detail?.concept.evergreen || (selectedConceptId && conceptMap.get(selectedConceptId)?.evergreen)
                        ? 'cc-tier-t0 border-transparent'
                        : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--warn)]',
                    )}
                  >
                    <Star className={cn('size-4', (detail?.concept.evergreen || (selectedConceptId && conceptMap.get(selectedConceptId)?.evergreen)) && 'fill-current')} />
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="tutor-zen-toggle"
                  aria-pressed={zenMode}
                  title={zenMode ? (lang === 'zh' ? '退出 Zen 专注模式' : 'Exit Zen') : lang === 'zh' ? '一键 Zen 专注模式' : 'Zen focus mode'}
                  onClick={() => {
                    playSound('glint');
                    ui.zenMode.set((v) => !v);
                  }}
                  className={cn(
                    'inline-flex size-9 items-center justify-center rounded-xl border cursor-pointer transition-colors',
                    zenMode
                      ? 'border-[var(--good)]/50 bg-[var(--good-tint)] text-[var(--good)]'
                      : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)]',
                  )}
                >
                  {zenMode ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                </button>
                {renderPrimaryAction()}

                {/* Overflow Menu */}
                <div ref={menuRef} className="relative">
                  <button
                    type="button"
                    data-testid="tutor-overflow-btn"
                    onClick={() => setMenuOpen((v) => !v)}
                    aria-label={lang === 'zh' ? '更多操作' : 'More actions'}
                    className="inline-flex size-9 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)] transition-colors cursor-pointer"
                  >
                    <MoreHorizontal className="size-4" />
                  </button>

                  <AnimatePresence>
                    {menuOpen ? (
                      <motion.div
                        initial={{ opacity: 0, y: 6, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 6, scale: 0.96 }}
                        transition={{ duration: 0.14 }}
                        className="glass-panel absolute right-0 top-full z-40 mt-2 w-56 rounded-2xl p-1.5 text-xs"
                      >
                        <button
                          type="button"
                          data-testid="tutor-toggle-mode"
                          onClick={() => handleSwitchMode(isQuickCard ? 'interactive' : 'quick_card')}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Eye className="size-3.5 text-[var(--accent)]" />
                          <span>
                            {isQuickCard
                              ? lang === 'zh' ? '切换回 5 步互动私教' : 'Switch to Interactive Tutor'
                              : lang === 'zh' ? '切换为速览全卡' : 'Switch to Quick Card'}
                          </span>
                        </button>
                        {selectedConceptId && conceptMap.get(selectedConceptId) ? (
                          <button
                            type="button"
                            onMouseEnter={() => warmOverlay('concept')}
                            onClick={() => {
                              setMenuOpen(false);
                              setEditMounted(true);
                              setEditingConcept(conceptMap.get(selectedConceptId)!);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                          >
                            <Pencil className="size-3.5 text-[var(--accent)]" />
                            <span>{lang === 'zh' ? '手调章节 / 先修并锁定' : 'Edit & Lock Concept'}</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={handleRegenerateWithAI}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <RefreshCw className="size-3.5 text-[var(--accent)]" />
                          <span>{lang === 'zh' ? '重新生成讲解 (AI)' : 'Regenerate (AI)'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleCopyOfflinePrompt}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Copy className="size-3.5 text-[var(--mute)]" />
                          <span>{lang === 'zh' ? '复制离线提示词' : 'Copy Offline Prompt'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setNoteOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Edit3 className="size-3.5 text-[var(--mute)]" />
                          <span>{lang === 'zh' ? '个人笔记（本地）' : 'Local Note'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenArchive}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Archive className="size-3.5 text-[var(--mute)]" />
                          <span>{lang === 'zh' ? '查看归档考点' : 'View Archived'}</span>
                        </button>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>
              </div>
            </div>

            {/* Strict Mode Due Review Reminder Banner */}
            {tutor?.reminder ? (
              <div
                data-testid="tutor-due-reminder"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--warn)]/40 bg-[var(--warn-tint)]/80 px-4 py-2 text-xs text-[var(--warn)] sm:px-6"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="size-4 shrink-0" />
                  <span className="font-medium">{tutor.reminder}</span>
                </div>
                <button
                  type="button"
                  onClick={onJumpToFsrs}
                  className="cc-badge-warn shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold hover:brightness-95 cursor-pointer"
                >
                  {lang === 'zh'
                    ? `去复习 (${tutor.due_count ?? 0})`
                    : `Review (${tutor.due_count ?? 0})`}
                </button>
              </div>
            ) : null}

            {/* 5-Step Progress Strip (or Problem-First Phase Strip) */}
            {!isQuickCard && tutor ? (
              <div
                data-testid="tutor-step-strip"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--side)]/40 px-4 py-2 sm:px-6"
              >
                <div className="flex items-center gap-1 overflow-x-auto">
                  {isProblemFirst
                    ? problemStages.map((p, idx) => {
                        const active = idx === problemStageIndex;
                        const done = idx < problemStageIndex || problemPhase === 'graded';
                        return (
                          <div key={p.id} className="flex items-center gap-1 shrink-0">
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium',
                                active
                                  ? 'cc-badge-accent font-semibold'
                                  : done
                                    ? 'bg-[var(--good-tint)] text-[var(--good)]'
                                    : 'text-[var(--mute)]',
                              )}
                            >
                              {lang === 'zh' ? p.zh : p.en}
                            </span>
                            {idx < problemStages.length - 1 ? <ChevronRight className="size-3.5 text-[var(--line-strong)]" /> : null}
                          </div>
                        );
                      })
                    : TUTOR_STEPS.map((s, idx) => {
                        const done = isCompleted || currentStep > s.step;
                        const active = !isCompleted && currentStep === s.step;
                        return (
                          <div key={s.step} className="flex items-center gap-1 shrink-0">
                            <span
                              data-step={s.step}
                              data-active={active ? 'true' : 'false'}
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                                active
                                  ? 'cc-badge-accent font-semibold'
                                  : done
                                    ? 'bg-[var(--good-tint)] text-[var(--good)]'
                                    : 'text-[var(--mute)]',
                              )}
                            >
                              <span className="font-mono text-[11px]">{s.step}</span>
                              <span>{lang === 'zh' ? s.zh : s.en}</span>
                            </span>
                            {idx < TUTOR_STEPS.length - 1 ? (
                              <ChevronRight className="size-3.5 text-[var(--line-strong)]" />
                            ) : null}
                          </div>
                        );
                      })}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {tutor.truncated ? (
                    <span className="rounded-full bg-[var(--warn-tint)] px-2 py-0.5 text-[10px] text-[var(--warn)]">
                      {lang === 'zh' ? '窗口已截断' : 'Truncated'}
                    </span>
                  ) : null}
                  {onRunLens && selectedConceptId ? (
                    <button
                      type="button"
                      onClick={() =>
                        onRunLens('explain_twice', {
                          conceptId: selectedConceptId,
                          questionId: tutor.problem?.question_id ?? null,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      <Sparkles className="size-2.5" />
                      <span>{lang === 'zh' ? '透镜剖析' : 'Lens'}</span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Body Content */}
            <div ref={scrollBoxRef} className="relative flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 cc-reading-prose">
              {loadingTutor ? (
                <div className="flex items-center justify-center py-16 text-[var(--mute)]">
                  <Loader2 className="size-5 animate-spin mr-2" />
                  <span className="text-sm">{lang === 'zh' ? '正在载入私教进度...' : 'Loading tutor session...'}</span>
                </div>
              ) : isQuickCard && quickCard ? (
                <div data-testid="quick-card-view" className="space-y-4">
                  {[
                    { title: lang === 'zh' ? '直觉引入' : 'Intuition', text: quickCard.intuition },
                    { title: lang === 'zh' ? '定义与原页依据' : 'Definition & Source', text: quickCard.definition },
                    { title: lang === 'zh' ? '核心推导' : 'Reasoning', text: quickCard.reasoning },
                    { title: lang === 'zh' ? '典型例题' : 'Worked Example', text: quickCard.example },
                    { title: lang === 'zh' ? '高频坑点' : 'Common Pitfalls', text: quickCard.mistakes },
                  ].map((sec) => (
                    <div
                      key={sec.title}
                      className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/60 p-4"
                    >
                      <div className="mb-1.5 text-xs font-semibold text-[var(--accent)]">
                        {sec.title}
                      </div>
                      <StreamMarkdown
                        content={sec.text}
                        pages={pagesForMd}
                        onOpenPage={handleOpenCitation}
                        lang={lang}
                      />
                    </div>
                  ))}
                  {quickCard.checks?.length ? (
                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '快速自检' : 'Quick Recall Checks'}
                      </div>
                      {quickCard.checks.map((chk, i) => {
                        const st = quickChecksState[i] ?? { hint: false, answer: false };
                        return (
                          <div
                            key={i}
                            className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-2"
                          >
                            <StreamMarkdown
                              content={chk.question}
                              pages={pagesForMd}
                              onOpenPage={handleOpenCitation}
                              lang={lang}
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setQuickChecksState((prev) => ({
                                    ...prev,
                                    [i]: { ...st, hint: !st.hint },
                                  }))
                                }
                                className="rounded-lg border border-[var(--line)] px-2.5 py-1 text-xs text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                              >
                                {lang === 'zh' ? '提示' : 'Hint'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setQuickChecksState((prev) => ({
                                    ...prev,
                                    [i]: { ...st, answer: !st.answer },
                                  }))
                                }
                                className="rounded-lg border border-[var(--accent)]/40 bg-[var(--tint)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] cursor-pointer"
                              >
                                {lang === 'zh' ? '查看参考答案' : 'Reveal Answer'}
                              </button>
                            </div>
                            {st.hint ? (
                              <div className="rounded-xl bg-[var(--warn-tint)] p-2.5 text-xs text-[var(--warn)]">
                                {chk.hint}
                              </div>
                            ) : null}
                            {st.answer ? (
                              <div className="rounded-xl bg-[var(--good-tint)] p-2.5 text-xs text-[var(--good)]">
                                <StreamMarkdown
                                  content={chk.answer}
                                  pages={pagesForMd}
                                  onOpenPage={handleOpenCitation}
                                  lang={lang}
                                />
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : tutor ? (
                <div className="space-y-3.5" data-testid="tutor-stream">
                  {/* Problem-First Problem Meta Header */}
                  {isProblemFirst && tutor.problem ? (
                    <div
                      data-testid="problem-first-card"
                      className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--tint)]/30 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="cc-badge-accent rounded-full px-2 py-0.5 text-[10px] font-semibold">
                          {tutor.problem.source === 'paper'
                            ? lang === 'zh' ? '真题驱动' : 'Past Paper'
                            : tutor.problem.source === 'generated'
                              ? lang === 'zh' ? '⚠️ 自编题' : 'Generated'
                              : lang === 'zh' ? '例题驱动' : 'Example'}
                        </span>
                        {tutor.problem.number ? (
                          <span className="font-mono font-bold text-[var(--ink)]">
                            #{tutor.problem.number}
                          </span>
                        ) : null}
                        {tutor.problem.points !== null ? (
                          <span className="font-mono text-[var(--mute)]">
                            {tutor.problem.points} pts
                          </span>
                        ) : null}
                        <span className="text-[11px] text-[var(--mute)]">{tutor.problem.cite}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleOpenCitation(tutor.problem!.page_id, tutor.problem!.cite)}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--accent)] cursor-pointer"
                      >
                        <FileText className="size-2.5" />
                        <span>{gate.waiting
                          ? lang === 'zh' ? '定位原页（记为参阅）' : 'Open page (assisted)'
                          : lang === 'zh' ? '定位原页' : 'Open Page'}</span>
                      </button>
                    </div>
                  ) : null}

                  {/* Problem-First Cybersec Code / HTTP / Log Evidence Card */}
                  {isProblemFirst && tutor.problem?.snippet ? (
                    <CodeSnippetCard
                      language={tutor.problem.snippet.language}
                      source={tutor.problem.snippet.text}
                      cite={tutor.problem.snippet.cite}
                      onOpenPage={() => handleOpenCitation(tutor.problem!.snippet!.page_id, tutor.problem!.snippet!.cite)}
                      lang={lang}
                    />
                  ) : null}

                  {/* Live SSE 2-Hop Evidence Thinking Bar */}
                  <EvidenceThinkingBar
                    course={course}
                    tasks={['tutor_start', 'tutor_reply', 'tutor_next', 'tutor_followup']}
                    onOpenPage={handleOpenCitation}
                    lang={lang}
                  />

                  {tutor.turns.map((turn) => {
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

                    return (
                      <div
                        key={turn.id}
                        data-testid={`tutor-turn-${turn.kind}`}
                        className={cn('flex', isUser ? 'justify-end' : 'justify-start')}
                      >
                        <div
                          data-little-source={!isUser ? 'tutor' : undefined}
                          data-little-id={!isUser ? turn.id : undefined}
                          className={cn(
                            'max-w-[92%] sm:max-w-[86%] rounded-2xl px-4 py-3',
                            isUser
                              ? 'bg-[var(--solid)] text-[var(--solid-ink)] rounded-br-md'
                              : isHint
                                ? 'border border-[var(--warn)]/40 bg-[var(--warn-tint)]/75 text-[var(--ink)] rounded-bl-md'
                                : isEval
                                  ? evalPassed
                                    ? 'border border-[var(--good)]/50 bg-[var(--good-tint)]/65 text-[var(--ink)] rounded-bl-md w-full'
                                    : 'border border-[var(--danger)]/40 bg-[var(--danger-tint)]/55 text-[var(--ink)] rounded-bl-md w-full'
                                  : 'border border-[var(--line)] bg-[var(--paper)]/80 text-[var(--ink)] rounded-bl-md',
                          )}
                        >
                          {!isUser ? (
                            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-[var(--mute)]">
                              <span className="flex flex-wrap items-center gap-1.5">
                                {isHint ? (
                                  <>
                                    <Lightbulb className="size-3.5 text-[var(--warn)]" />
                                    <span className="text-[var(--warn)]">
                                      {lang === 'zh'
                                        ? `梯度提示 · Tier ${turn.meta?.tier ?? 1}`
                                        : `Hint · Tier ${turn.meta?.tier ?? 1}`}
                                    </span>
                                  </>
                                ) : isEval ? (
                                  <>
                                    <CheckCircle2
                                      className={cn(
                                        'size-3.5',
                                        evalPassed ? 'text-[var(--good)]' : 'text-[var(--danger)]',
                                      )}
                                    />
                                    <span>
                                      {lang === 'zh' ? '费曼复述评估' : 'Feynman Evaluation'}
                                    </span>
                                  </>
                                ) : turn.kind === 'check_prompt' ? (
                                  <span className="text-[var(--accent)]">
                                    {isProblemFirst && turn.meta?.phase === 'variant'
                                      ? lang === 'zh' ? '单条件变式练习' : 'Single-Condition Variant'
                                      : lang === 'zh' ? `第 ${turn.step} 步 · 互动检验` : `Step ${turn.step} · Check`}
                                  </span>
                                ) : turn.kind === 'reveal' ? (
                                  <span className="text-[var(--warn)]">
                                    {turn.meta?.phase === 'grading'
                                      ? lang === 'zh' ? '逐行核分结果' : 'Line-by-Line Grading'
                                      : lang === 'zh' ? '参考答案揭晓' : 'Answer Revealed'}
                                  </span>
                                ) : turn.kind === 'followup' ? (
                                  <span className="inline-flex items-center gap-1 text-[var(--accent)]">
                                    <span>{lang === 'zh' ? '本步追问解答' : 'Follow-up Answer'}</span>
                                    {turnLensTitle ? (
                                      <span className="rounded-full bg-[var(--tint)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--accent)]">
                                        {turnLensTitle}
                                      </span>
                                    ) : null}
                                  </span>
                                ) : (
                                  <span>
                                    {turn.meta?.phase === 'formula'
                                      ? lang === 'zh' ? '起始公式' : 'Formula'
                                      : turn.meta?.phase === 'derivation'
                                        ? lang === 'zh' ? '原页证据推导' : 'Derivation'
                                        : lang === 'zh' ? `第 ${turn.step} 步 · 私教精讲` : `Step ${turn.step} · Tutor`}
                                  </span>
                                )}
                                {detourTag ? (
                                  <span
                                    className={cn(
                                      'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                                      detourTag === 'pop'
                                        ? 'bg-[var(--good-tint)] text-[var(--good)]'
                                        : 'bg-[var(--warn-tint)] text-[var(--warn)]',
                                    )}
                                  >
                                    {detourTag === 'push'
                                      ? lang === 'zh' ? '补课压栈' : 'Detour Push'
                                      : detourTag === 'pop'
                                        ? lang === 'zh' ? '弹栈回主线' : 'Detour Pop'
                                        : lang === 'zh' ? '补课提示' : 'Detour Hint'}
                                  </span>
                                ) : null}
                              </span>
                              {evalScore !== null ? (
                                <span
                                  data-testid="feynman-score-badge"
                                  className={cn(
                                    'rounded-full px-2 py-0.5 font-mono text-xs font-bold',
                                    evalPassed || turn.meta?.phase === 'grading'
                                      ? evalScore >= 60 || (isEval && evalPassed)
                                        ? 'cc-badge-good'
                                        : 'cc-badge-danger'
                                      : 'cc-badge-danger',
                                  )}
                                >
                                  {isEval ? `${evalScore}/10` : `${evalScore}%`}
                                </span>
                              ) : null}
                            </div>
                          ) : null}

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
                                      <span className="text-[11px] font-bold text-[var(--ink)]">{sec.title}</span>
                                      {tone === 'inferred' ? (
                                        <span className="cc-badge-danger rounded-full px-1.5 py-0.5 text-[9px] font-semibold">
                                          {lang === 'zh' ? '⚠️ 推断/自编内容' : '⚠️ Inferred'}
                                        </span>
                                      ) : tone === 'extra' ? (
                                        <span className="cc-badge-warn rounded-full px-1.5 py-0.5 text-[9px] font-semibold">
                                          {lang === 'zh' ? '🟡 资料外类比' : '🟡 Analogy'}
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
                                  className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)] cursor-pointer"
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

                          {!isUser ? (
                            <TraceCapsule
                              trace={turn.trace}
                              onOpenPage={handleOpenCitation}
                              onJumpToConcept={onSelectConcept}
                              onOpenMemory={onOpenMemory}
                              onOpenMedia={(mid) =>
                                setLightbox({ src: getMediaUrl(course, mid), alt: `Media #${mid}` })
                              }
                              lang={lang}
                            />
                          ) : null}
                        </div>
                      </div>
                    );
                  })}

                  {/* Problem-First Variant Card */}
                  {isProblemFirst && tutor.variant && problemPhase === 'variant' ? (
                    <div
                      data-testid="problem-first-variant"
                      className={cn(
                        'rounded-2xl border-2 p-4 space-y-2.5 text-xs',
                        tutor.variant.verified === false
                          ? 'border-[var(--danger)]/55 bg-[var(--danger-tint)]/30'
                          : 'border-[var(--accent)]/40 bg-[var(--tint)]/30',
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-[var(--ink)]">
                          {lang === 'zh' ? '单条件变式练习' : 'Single-Condition Variant'}
                        </span>
                        {tutor.variant.verified === false ? (
                          <span className="cc-badge-danger inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold">
                            <AlertTriangle className="size-3" />
                            <span>
                              {lang === 'zh' ? '⚠️ 未通过独立验算，请核对' : '⚠️ Unverified variant'}
                            </span>
                          </span>
                        ) : (
                          <span className="cc-badge-good rounded-full px-2 py-0.5 text-[10px] font-semibold">
                            {lang === 'zh' ? '已独立验算' : 'Verified'}
                          </span>
                        )}
                      </div>
                      {tutor.variant.change?.after ? (
                        <div className="rounded-lg bg-[var(--card)]/80 px-2.5 py-1.5 text-[11px] text-[var(--mute)]">
                          {tutor.variant.change.before ? (
                            <>
                              <span className="line-through mr-1.5">{tutor.variant.change.before}</span>
                              <span className="mr-1.5">→</span>
                            </>
                          ) : null}
                          <span className="font-semibold text-[var(--accent)]">
                            {tutor.variant.change.after}
                          </span>
                        </div>
                      ) : null}
                      <StreamMarkdown
                        content={tutor.variant.stem}
                        pages={pagesForMd}
                        onOpenPage={handleOpenCitation}
                        lang={lang}
                      />
                    </div>
                  ) : null}

                  {/* Problem-First Line-by-Line Grading Card */}
                  {isProblemFirst && tutor.grading && problemPhase === 'graded' ? (
                    <div
                      data-testid="problem-first-grading"
                      className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--card)] p-4 space-y-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-[var(--ink)]">
                            {lang === 'zh' ? '变式逐行核分' : 'Line-by-Line Grading'}
                          </span>
                          {tutor.grading.mistake_tag ? (
                            <span className="cc-badge-warn rounded-full px-2 py-0.5 text-[10px] font-semibold">
                              {mistakeTagLabel(tutor.grading.mistake_tag, lang)}
                            </span>
                          ) : null}
                        </div>
                        <span
                          className={cn(
                            'rounded-full px-2.5 py-0.5 font-mono text-xs font-bold',
                            tutor.grading.score === null
                              ? 'bg-[var(--side)] text-[var(--mute)]'
                              : tutor.grading.score >= 60
                                ? 'cc-badge-good'
                                : 'cc-badge-danger',
                          )}
                        >
                          {tutor.grading.score === null ? (
                            <span>{lang === 'zh' ? '无参考答案' : 'No key'}</span>
                          ) : (
                            <NumberFlow value={tutor.grading.score} suffix="%" />
                          )}
                        </span>
                      </div>

                      {tutor.transcript ? (
                        <div className="rounded-lg bg-[var(--paper)] px-3 py-1.5 text-[11px] text-[var(--mute)]">
                          OCR: {tutor.transcript}
                        </div>
                      ) : null}

                      {tutor.grading.lines?.length > 0 ? (
                        <div className="space-y-1.5">
                          {tutor.grading.lines.map((lg) => (
                            <div
                              key={lg.number}
                              className={cn(
                                'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-l-[3px] px-3 py-2',
                                lg.mark === '✓'
                                  ? 'border-[var(--good)]/25 border-l-[var(--good)] bg-[var(--good-tint)]/55 text-[var(--good)]'
                                  : 'border-[var(--danger)]/25 border-l-[var(--danger)] bg-[var(--danger-tint)]/55 text-[var(--danger)]',
                              )}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={cn(
                                    'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-bold shrink-0',
                                    lg.mark === '✓' ? 'cc-badge-good' : 'cc-badge-danger',
                                  )}
                                >
                                  <span>{lg.mark}</span>
                                  <span>#{String(lg.number).padStart(2, '0')}</span>
                                </span>
                                <span className="text-[var(--ink)]">{lg.text}</span>
                              </div>
                              <span className="text-[11px] font-medium">{lg.reason}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {tutor.grading.answer ? (
                        <div className="rounded-xl border border-[var(--good)]/35 bg-[var(--good-tint)]/45 px-3 py-2 text-[var(--good)]">
                          <span className="font-semibold mr-1">
                            {lang === 'zh' ? '变式参考答案：' : 'Variant Answer: '}
                          </span>
                          {tutor.grading.answer}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Top-level Tutor Trace & 2-Hop Evidence Pills */}
                  {tutor.evidence_hops?.length ? (
                    <EvidenceHopsBar
                      hops={tutor.evidence_hops}
                      onOpenPage={handleOpenCitation}
                      lang={lang}
                    />
                  ) : null}
                  <TraceCapsule
                    trace={tutor.trace}
                    onOpenPage={handleOpenCitation}
                    onJumpToConcept={onSelectConcept}
                    onOpenMemory={onOpenMemory}
                    onOpenMedia={(mid) =>
                      setLightbox({ src: getMediaUrl(course, mid), alt: `Media #${mid}` })
                    }
                    lang={lang}
                  />

                  {/* Automatic Blocks emitted with current turn */}
                  {(tutor.blocks ?? []).length > 0 ? (
                    <div className="space-y-3 pt-1">
                      {tutor.blocks!.map((blk, bi) => (
                        <TeachingBlockView
                          key={`${blk.type}-${bi}`}
                          block={blk}
                          pages={pagesForMd}
                          onOpenPage={handleOpenCitation}
                          onSelectConcept={onSelectConcept}
                          lang={lang}
                        />
                      ))}
                    </div>
                  ) : null}

                  {/* On-Demand Visual Blocks Bar (step >= 2 and not in detour) */}
                  {!inDetour && currentStep >= 2 && selectedConceptId !== null ? (
                    <div className="rounded-2xl border border-[var(--line)]/80 bg-[var(--paper)]/55 p-3">
                      <TutorVisualBar
                        course={course}
                        sessionId={tutor.session.id}
                        currentConceptId={selectedConceptId}
                        allConcepts={outline?.concepts ?? []}
                        pages={pagesForMd}
                        onOpenPage={handleOpenCitation}
                        onSelectConcept={onSelectConcept}
                        lang={lang}
                      />
                    </div>
                  ) : null}

                  {/* Layered Prerequisite Detour Stack UI */}
                  {inDetour && topDetour ? (
                    <motion.div
                      data-testid="tutor-detour-stack"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="cc-detour-card rounded-2xl border-2 border-[var(--warn)]/60 bg-[var(--warn-tint)]/75 p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-bold text-[var(--warn)]">
                          <Layers className="size-4" />
                          <span>
                            {lang === 'zh'
                              ? `先修补课栈 · 深度 ${detours.length}/8`
                              : `Prerequisite Detour Stack · L${detours.length}/8`}
                          </span>
                        </span>
                        <span className="text-[11px] text-[var(--ink)]/75">
                          {lang === 'zh' ? '主线进度已挂起保护，答对即弹栈回主线' : 'Main step paused — answer to pop stack'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[11px]">
                        {detours.map((d, i) => (
                          <span key={`${d.concept_id}-${i}`} className="inline-flex items-center gap-1">
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 font-semibold',
                                i === detours.length - 1
                                  ? 'cc-badge-warn'
                                  : 'bg-[var(--card)]/70 text-[var(--ink)]',
                              )}
                            >
                              L{i + 1} {d.title}
                            </span>
                            {i < detours.length - 1 ? <ChevronRight className="size-3 text-[var(--warn)]" /> : null}
                          </span>
                        ))}
                      </div>
                      <div className="rounded-xl border border-[var(--line)] bg-[var(--card)]/90 p-3 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--ink)]">{topDetour.title}</span>
                          <button
                            type="button"
                            onClick={() => handleOpenCitation(topDetour.page_id, topDetour.cite)}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--tint)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent)] cursor-pointer"
                          >
                            <FileText className="size-2.5" />
                            <span>{topDetour.cite}</span>
                          </button>
                        </div>
                        {topDetour.quote ? (
                          <blockquote className="border-l-2 border-[var(--warn)] pl-2 text-[11px] italic text-[var(--mute)]">
                            {topDetour.quote}
                          </blockquote>
                        ) : null}
                        <div className="font-semibold text-[var(--accent)] pt-0.5">
                          {topDetour.question}
                        </div>
                      </div>
                    </motion.div>
                  ) : null}

                  {/* Step-Specific Interactive Controls */}
                  {!isCompleted || inDetour ? (
                    <div className="mt-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3">
                      {!inDetour && currentStep === 4 ? (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="text-xs font-medium text-[var(--mute)]">
                            {lang === 'zh'
                              ? '确认易错点对比后，进入第 5 步费曼过关（四维逐点核验）。'
                              : 'Review the pitfalls, then advance to the 4-dimension Feynman Gate.'}
                          </span>
                          <button
                            type="button"
                            data-testid="tutor-step4-next"
                            disabled={submitting}
                            onClick={handleNextStep}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 transition-all cursor-pointer disabled:opacity-60"
                          >
                            {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
                            <span>{lang === 'zh' ? '进入费曼复述' : 'Enter Feynman Gate'}</span>
                          </button>
                        </div>
                      ) : (
                        <>
                          {/* Controls row for Step 2 or Detour */}
                          {inDetour || currentStep === 2 || gate.waiting ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  data-testid="tutor-hint-btn"
                                  disabled={submitting || (isProblemFirst && !inDetour && !gate.canHint)}
                                  onClick={handleHint}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--warn)]/40 bg-[var(--warn-tint)] px-3 py-1.5 text-xs font-semibold text-[var(--warn)] hover:brightness-95 transition-all cursor-pointer disabled:opacity-50"
                                >
                                  <Lightbulb className="size-3.5" />
                                  <span>
                                    {inDetour
                                      ? lang === 'zh' ? '补课提示' : 'Detour Hint'
                                      : lang === 'zh'
                                        ? `要提示 (${Math.min(2, (tutor.session.hint_tier ?? 0) + 1)}/2)`
                                        : `Hint (${Math.min(2, (tutor.session.hint_tier ?? 0) + 1)}/2)`}
                                  </span>
                                </button>
                                {!inDetour && gate.canReveal ? (
                                  <button
                                    type="button"
                                    data-testid="tutor-reveal-btn"
                                    disabled={submitting}
                                    onClick={handleReveal}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--side)] px-3 py-1.5 text-xs font-medium text-[var(--mute)] hover:text-[var(--ink)] transition-colors cursor-pointer disabled:opacity-60"
                                  >
                                    <Eye className="size-3.5" />
                                    <span>{gate.waiting && problemPhase !== 'solve'
                                      ? lang === 'zh' ? '只跳过这一步' : 'Skip this step'
                                      : lang === 'zh' ? '直接看答案' : 'Reveal Answer'}</span>
                                  </button>
                                ) : null}
                                {!inDetour && gate.canSpeedrun ? (
                                  <button
                                    type="button"
                                    data-testid="tutor-speedrun-btn"
                                    disabled={submitting}
                                    onClick={() => runTutorWrite('tutor_next', { tutor_mode: 'speedrun' })}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--tint)] px-3 py-1.5 text-xs font-semibold text-[var(--accent)] cursor-pointer disabled:opacity-60"
                                  >
                                    <Eye className="size-3.5" />
                                    <span>{lang === 'zh' ? '考前速通（记为看过）' : 'Exam speedrun (assisted)'}</span>
                                  </button>
                                ) : null}
                              </div>

                              {!inDetour && (!gate.waiting || problemPhase === 'solve') ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <select
                                    aria-label={lang === 'zh' ? '答对的把握' : 'Confidence'}
                                    value={confidence}
                                    onChange={(e) => setConfidence(e.target.value === '' ? '' : Number(e.target.value))}
                                    className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-xs text-[var(--ink)]"
                                  >
                                    <option value="">{lang === 'zh' ? '答对的把握（可选）' : 'Confidence (optional)'}</option>
                                    {[0, 25, 50, 75, 100].map((n) => (
                                      <option key={n} value={n / 100}>{n}%</option>
                                    ))}
                                  </select>
                                  {!gate.waiting ? (
                                    <select
                                      aria-label={lang === 'zh' ? '自评掌握度' : 'Mastery level'}
                                      value={step2Mastery === null ? '' : String(step2Mastery)}
                                      onChange={(e) =>
                                        setStep2Mastery(
                                          e.target.value === ''
                                            ? null
                                            : (Number(e.target.value) as MasteryLevel),
                                        )
                                      }
                                      className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-xs text-[var(--ink)]"
                                    >
                                      <option value="">{lang === 'zh' ? '掌握度（自动）' : 'Mastery (Auto)'}</option>
                                      {MASTERY_LEVELS.map((m) => (
                                        <option key={m.level} value={m.level}>
                                          {lang === 'zh' ? m.zh : m.en}
                                        </option>
                                      ))}
                                    </select>
                                  ) : null}
                                  <select
                                    aria-label={lang === 'zh' ? '错因标签' : 'Mistake tag'}
                                    value={step2Tag}
                                    onChange={(e) => setStep2Tag(e.target.value as MistakeTag | '')}
                                    className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-xs text-[var(--ink)]"
                                  >
                                    <option value="">{lang === 'zh' ? '错因标签（可选）' : 'Mistake tag'}</option>
                                    {MISTAKE_TAGS.map((t) => (
                                      <option key={t.tag} value={t.tag}>
                                        {lang === 'zh' ? t.zh : t.en}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {/* Optional prerequisite detour trigger when concept has prereqs */}
                          {!inDetour &&
                          activeCoachMode === 'strict' &&
                          currentConceptPrereqs.length > 0 &&
                          [2, 3, 5].includes(currentStep) ? (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--mute)]">
                              <Layers className="size-3 text-[var(--warn)]" />
                              <span>{lang === 'zh' ? '卡在先修？先插播微课：' : 'Need a prereq detour?'}</span>
                              <select
                                value={selectedPrereqId === '' ? '' : String(selectedPrereqId)}
                                onChange={(e) =>
                                  setSelectedPrereqId(e.target.value === '' ? '' : Number(e.target.value))
                                }
                                className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-0.5 text-[11px] text-[var(--ink)]"
                              >
                                <option value="">{lang === 'zh' ? '不压栈（正常作答）' : 'No detour'}</option>
                                {currentConceptPrereqs.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.title}
                                  </option>
                                ))}
                              </select>
                            </div>
                          ) : null}

                          {/* Problem-First variant handwriting upload */}
                          {isProblemFirst && problemPhase === 'variant' ? (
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
                                    setVariantPhoto(media);
                                    playSound('glint');
                                    toast.success(lang === 'zh' ? `已上传手写草稿 #${media.id}` : `Uploaded #${media.id}`);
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
                                    {variantPhoto
                                      ? lang === 'zh' ? `已附变式手写稿 #${variantPhoto.id}` : `Draft #${variantPhoto.id} attached`
                                      : lang === 'zh' ? '可选：拖拽/点击上传变式手写照片' : 'Optional: variant handwriting photo'}
                                  </span>
                                </div>
                              </DropzoneField>
                              {variantPhoto ? (
                                <button
                                  type="button"
                                  onClick={() => setVariantPhoto(null)}
                                  className="rounded-lg border border-[var(--line)] px-2 py-1 text-[11px] text-[var(--danger)] cursor-pointer"
                                >
                                  {lang === 'zh' ? '移除' : 'Clear'}
                                </button>
                              ) : null}
                            </div>
                          ) : null}

                          <DraftSlot store={replyTextDraft}>{(replyText) => (
                            <>
                              {/* V5-01: Inline failure banner preserving user draft & photo */}
                              {variantSubmitError ? (
                                <div
                                  data-testid="tutor-draft-error"
                                  className="rounded-xl border border-[var(--danger)]/45 bg-[var(--danger-tint)]/55 p-3 text-xs space-y-2"
                                >
                                  <div className="flex items-start gap-2 text-[var(--danger)]">
                                    <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                                    <p className="leading-relaxed text-[var(--ink)]">
                                      {variantSubmitError.message}
                                    </p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      data-testid="tutor-retry-submit-btn"
                                      disabled={submitting}
                                      onClick={() => handleSubmitReply()}
                                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--solid)] px-2.5 py-1 text-[11px] font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                                    >
                                      <RefreshCw className="size-3" />
                                      <span>{lang === 'zh' ? '重试提交' : 'Retry'}</span>
                                    </button>
                                    {variantSubmitError.hasPhoto && replyText.trim() ? (
                                      <button
                                        type="button"
                                        data-testid="tutor-submit-text-only-btn"
                                        disabled={submitting}
                                        onClick={() => handleSubmitReply({ textOnly: true })}
                                        className="rounded-lg border border-[var(--accent)]/45 bg-[var(--tint)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] cursor-pointer disabled:opacity-50"
                                      >
                                        {lang === 'zh' ? '移除图片，仅交文字' : 'Submit Text Only'}
                                      </button>
                                    ) : null}
                                    {variantSubmitError.code === 'vision_unavailable' ? (
                                      <button
                                        type="button"
                                        onClick={onOpenSettings}
                                        className="font-semibold text-[var(--accent)] hover:underline cursor-pointer text-[11px]"
                                      >
                                        {lang === 'zh' ? '去设置开启视觉识图 →' : 'Open Vision Settings →'}
                                      </button>
                                    ) : null}
                                  </div>
                                </div>
                              ) : null}

                              <div className="flex flex-col sm:flex-row gap-2">
                                <textarea
                                  data-testid="tutor-reply-input"
                                  rows={isProblemFirst && problemPhase === 'variant' ? 3 : currentStep === 5 && !inDetour ? 3 : 2}
                                  value={replyText}
                                  onChange={(e) => setReplyText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                      e.preventDefault();
                                      handleSubmitReply();
                                    }
                                  }}
                                  placeholder={
                                    inDetour
                                      ? lang === 'zh'
                                        ? `回答先修补课问题（答对即弹栈回主线）...`
                                        : 'Answer the detour question to pop back...'
                                      : gate.waiting
                                        ? gatePlaceholder(problemPhase, lang === 'zh')
                                      : isProblemFirst && problemPhase === 'variant'
                                        ? lang === 'zh'
                                          ? '逐行写出变式解法（也可上传手写照片）...'
                                          : 'Write your step-by-step variant solution...'
                                        : currentStep === 1
                                          ? lang === 'zh'
                                            ? '写下你的第一眼直觉猜想...'
                                            : 'Share your first intuition...'
                                          : currentStep === 2
                                            ? lang === 'zh'
                                              ? '输入微测作答...'
                                              : 'Type your micro-check answer...'
                                            : currentStep === 3
                                              ? lang === 'zh'
                                                ? '用文字写出你的第一眼思路...'
                                                : 'Describe your approach in words...'
                                              : lang === 'zh'
                                                ? '费曼复述：核心命题、因果论证、适用边界与一个迁移例子...'
                                                : 'Feynman teach-back: claim, reasoning, boundary, transfer example...'
                                  }
                                  className="flex-1 resize-none rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2.5 text-sm text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                <button
                                  type="button"
                                  data-testid="tutor-submit-btn"
                                  disabled={submitting || (!replyText.trim() && !(isProblemFirst && problemPhase === 'variant' && variantPhoto))}
                                  onClick={() => handleSubmitReply()}
                                  className="cc-press inline-flex items-center justify-center gap-1.5 self-end sm:self-stretch rounded-xl bg-[var(--solid)] px-4 py-2.5 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 transition-all cursor-pointer disabled:opacity-50"
                                >
                                  {submitting ? (
                                    <>
                                      <Loader2 className="size-4 animate-spin" />
                                      <TextShimmerWave className="text-[var(--solid-ink)]">
                                        {lang === 'zh' ? '核验中' : 'Grading'}
                                      </TextShimmerWave>
                                    </>
                                  ) : (
                                    <>
                                      <Send className="size-4" />
                                      <span>{lang === 'zh' ? '提交' : 'Send'}</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </>
                          )}</DraftSlot>
                        </>
                      )}

                      {/* Any active step: bottom inline follow-up */}
                      <div className="border-t border-[var(--line)]/70 pt-2.5">
                        {!followupOpen ? (
                          <button
                            type="button"
                            data-testid="tutor-followup-toggle"
                            onClick={() => setFollowupOpen(true)}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--mute)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            <MessageSquarePlus className="size-3.5" />
                            <span>
                              {lang === 'zh'
                                ? '本步追问（不推进步骤、不消耗提示）'
                                : 'Ask a follow-up on this step'}
                            </span>
                          </button>
                        ) : (
                          <div className="space-y-2">
                            <DraftSlot store={followupCompareTargetDraft}>{(followupCompareTarget) => (
                              <LensSelector
                                lenses={lenses}
                                context="tutor_followup"
                                selectedLensId={followupLensId}
                                compareTarget={followupCompareTarget}
                                concepts={outline?.concepts ?? []}
                                onSelect={setFollowupLensId}
                                onCompareTargetChange={setFollowupCompareTarget}
                                lang={lang}
                              />
                            )}</DraftSlot>
                            <DraftSlot store={followupTextDraft}>{(followupText) => (
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  data-testid="tutor-followup-input"
                                  value={followupText}
                                  onChange={(e) => setFollowupText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      handleFollowup();
                                    }
                                  }}
                                  placeholder={
                                    followupLensId
                                      ? lang === 'zh' ? '用所选认知透镜追问本步...' : 'Ask using selected lens...'
                                      : lang === 'zh' ? '针对本步内容追问一句...' : 'Ask about this step...'
                                  }
                                  className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                <button
                                  type="button"
                                  data-testid="tutor-followup-send"
                                  disabled={submitting || !followupText.trim()}
                                  onClick={handleFollowup}
                                  className="rounded-xl border border-[var(--accent)] bg-[var(--tint)] px-3 py-1.5 text-xs font-semibold text-[var(--accent)] cursor-pointer disabled:opacity-50"
                                >
                                  {lang === 'zh' ? '追问' : 'Ask'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFollowupOpen(false)}
                                  className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                                >
                                  <X className="size-3.5" />
                                </button>
                              </div>
                            )}</DraftSlot>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (() => {
                    // V5-07: Strictly check grading.passed / score — 0 score NEVER displays "Passed"
                    const outcome = resolveTutorCompletionOutcome(tutor);
                    const isPassed = outcome.status === 'passed';
                    return (
                      <div
                        data-testid="tutor-completed-banner"
                        data-passed={isPassed ? 'true' : 'false'}
                        className={cn(
                          'flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4',
                          isPassed
                            ? 'border-[var(--good)]/40 bg-[var(--good-tint)]/75'
                            : 'border-[var(--danger)]/45 bg-[var(--danger-tint)]/60',
                        )}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isPassed ? (
                            <CheckCircle2 className="size-5 shrink-0 text-[var(--good)]" />
                          ) : (
                            <AlertTriangle className="size-5 shrink-0 text-[var(--danger)]" />
                          )}
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-[var(--ink)]">
                              {isPassed
                                ? outcome.label === 'variant'
                                  ? lang === 'zh' ? '变式核分通过！已掌握' : 'Variant Passed!'
                                  : lang === 'zh' ? '费曼过关已完成！' : 'Feynman Gate Passed!'
                                : outcome.label === 'variant'
                                  ? lang === 'zh'
                                    ? `变式未过关（得分 ${outcome.score ?? 0}%）`
                                    : `Variant Not Passed (${outcome.score ?? 0}%)`
                                  : lang === 'zh'
                                    ? '本轮费曼复述未达标'
                                    : 'Feynman Gate Not Passed'}
                            </div>
                            <div className="text-xs text-[var(--mute)]">
                              {isPassed
                                ? lang === 'zh'
                                  ? '掌握度已写入，本节配套刷题已解锁。'
                                  : 'Mastery recorded. Section practice is unlocked.'
                                : lang === 'zh'
                                  ? '建议对照上方逐行错因复盘，再点击重练本考点。'
                                  : 'Review the line-by-line feedback above and retry this concept.'}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {!isPassed ? (
                            <button
                              type="button"
                              data-testid="tutor-retry-lesson-btn"
                              onClick={handleRetryConceptLesson}
                              className="cc-badge-danger inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs sm:text-sm font-semibold hover:brightness-105 cursor-pointer"
                            >
                              <RefreshCw className="size-4" />
                              <span>{lang === 'zh' ? '复盘重练' : 'Retry Lesson'}</span>
                            </button>
                          ) : null}
                          {selectedConceptId && tutor.practice_unlocked ? (
                            <button
                              type="button"
                              data-testid="tutor-unlock-practice-btn"
                              onClick={() => onStartPracticeForConcept(selectedConceptId)}
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs sm:text-sm font-semibold cursor-pointer',
                                isPassed
                                  ? 'cc-badge-good hover:brightness-110'
                                  : 'border border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--accent)]',
                              )}
                            >
                              <Sparkles className="size-4" />
                              <span>{lang === 'zh' ? '练本节配套题' : 'Practice Now'}</span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-12 text-center text-sm text-[var(--mute)] space-y-3">
                  <EmptyIllustration src={EMPTY_ASSETS.desk} />
                  <span>{lang === 'zh' ? '从左侧目录树选择一个考点开始学习' : 'Select a concept from the tree'}</span>
                </div>
              )}
              <ProgressiveBlur direction="bottom" className="sticky -bottom-6 -mx-6 h-8 pointer-events-none" />
            </div>
          </section>
        </div>
      </div>

      {/* Concept Edit Modal */}
      {editMounted && (
        <Suspense fallback={null}>
          <ConceptEditModal
            open={Boolean(editingConcept)}
            course={course}
            concept={editingConcept}
            allConcepts={outline?.concepts ?? []}
            onClose={() => setEditingConcept(null)}
            onSaved={async () => {
              // P1-19: Refresh current concept detail, tree, outline & dataVersion without resetting active tutor session
              await onRefreshOutline();
              await loadTree();
              if (selectedConceptId !== null) {
                try {
                  const updated = await apiPost<ConceptDetail>('concept', {
                    course,
                    id: selectedConceptId,
                  });
                  setDetail(updated);
                } catch {
                  // ignore if concept was archived
                }
              }
              onDataChanged?.();
            }}
            lang={lang}
          />
        </Suspense>
      )}

      {/* Mobile Outline Drawer (portaled outside [data-drawer-canvas]) */}
      <VaulDrawerShell
        open={outlineMobileOpen}
        onClose={() => setOutlineMobileOpen(false)}
        overlayId="tutor-mobile-outline"
        side="left"
        maxWidthClass="max-w-[82vw] w-72"
        containerClassName="xl:hidden"
      >
        {renderOutlineContent()}
      </VaulDrawerShell>

      {/* Mobile Source Bottom Drawer (portaled outside [data-drawer-canvas]) */}
      <VaulDrawerShell
        open={mobileSourceOpen && sourceAvailable}
        onClose={() => setMobileSourceOpen(false)}
        overlayId="tutor-mobile-source"
        side="bottom"
        containerClassName="lg:hidden"
        panelClassName="p-2"
      >
        <SourcePane
          course={course}
          pageId={activePageId}
          highlightCite={highlightCite}
          onClose={() => setMobileSourceOpen(false)}
          onRunAsyncJob={onRunAsyncJob}
          onOpenSettings={onOpenSettings}
          lang={lang}
          mode="drawer"
        />
      </VaulDrawerShell>

      {/* Local Note Drawer (portaled outside [data-drawer-canvas]) */}
      <VaulDrawerShell
        open={noteOpen}
        onClose={() => setNoteOpen(false)}
        overlayId="tutor-note-drawer"
        maxWidthClass="max-w-md"
        panelClassName="p-5 pt-20"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold text-[var(--ink)]">
            {lang === 'zh' ? '个人笔记（仅存本地）' : 'Personal Note (Local Only)'}
          </h2>
          <button
            type="button"
            onClick={() => setNoteOpen(false)}
            className="p-1.5 rounded-lg text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>
        <DraftSlot store={noteStore}>{(noteDraft) => (
          <textarea
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            rows={12}
            placeholder={lang === 'zh' ? '记录易混点、口诀或复习备注...' : 'Write local study notes...'}
            className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
          />
        )}</DraftSlot>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setNoteOpen(false)}
            className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
          >
            {lang === 'zh' ? '取消' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={savingNote}
            onClick={handleSaveNote}
            className="rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
          >
            {savingNote ? (lang === 'zh' ? '保存中...' : 'Saving...') : lang === 'zh' ? '保存笔记' : 'Save'}
          </button>
        </div>
      </VaulDrawerShell>

      {/* Archive Drawer (portaled outside [data-drawer-canvas]) */}
      <VaulDrawerShell
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        overlayId="tutor-archive-drawer"
        maxWidthClass="max-w-md"
        panelClassName="p-5 pt-20"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--ink)]">
            {lang === 'zh' ? '归档考点' : 'Archived Concepts'}
          </h2>
          <button
            type="button"
            onClick={() => setArchiveOpen(false)}
            className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>
        {archivedConcepts.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--mute)]">
            {lang === 'zh' ? '暂无已归档的历史考点' : 'No archived concepts yet'}
          </p>
        ) : (
          <div className="flex-1 overflow-y-auto space-y-2">
            {archivedConcepts.map((c) => (
              <div
                key={c.id}
                className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs"
              >
                <div className="font-semibold text-[var(--ink)]">{c.title}</div>
                <div className="text-[var(--mute)]">{c.chapter}</div>
              </div>
            ))}
          </div>
        )}
      </VaulDrawerShell>
      <PrismImageLightbox
        src={lightbox?.src ?? null}
        alt={lightbox?.alt}
        meta={lightbox?.meta}
        onClose={() => setLightbox(null)}
        lang={lang}
      />
      <ConfettiCanvas fireKey={confettiKey} />
    </div>
  );
}
