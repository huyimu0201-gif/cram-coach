import { ExamSetup } from '@/components/ExamSetup';
import { bindShortcuts } from '@/lib/shortcuts';
import { useOverlayGuard } from '@/lib/overlayStack';
import { DraftSlot } from '@/components/ui/DraftSlot';
import { createStore, useStore, useWorkspace } from '@/lib/workspaceStore';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  FileText,
  Flag,
  HelpCircle,
  ImagePlus,
  Loader2,
  Lock,
  RotateCcw,
  Scale,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { apiPost, ApiError, getMediaUrl, MockSaveQueue, uploadMedia } from '@/lib/api';
import {
  canReadScans, destination, examSubmission, hasModel, type GradingTier,
} from '@/components/preferences/modelPrivacy';
import { MISTAKE_TAGS, QUESTION_KIND_META, mistakeTagLabel } from '@/lib/i18n';
import {
  readSubmittedExams,
  removeSubmittedExam,
  upsertSubmittedExam,
} from '@/lib/v5Helpers';
import type {
  CrossGradeInfo,
  DisputeItem,
  Lang,
  MistakeTag,
  MockDisputesResponse,
  MockExam,
  SettingsConfig,
  SubmittedExamSummary,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { DropzoneField } from '@/components/ui/DropzoneField';
import { DataTable } from '@/components/ui/DataTable';
import { PrismImageLightbox, PrismProgressBar } from '@/components/ui/PrismPrimitives';
import { NumberFlow } from '@/components/ui/NumberFlow';
import {
  AnimatedCircularProgressBar,
  BlurFade,
} from '@/components/ui/MagicPrimitives';
import { AICrossGradeDiff } from '@/components/ui/AIWorkbench';
import { registerLittleSourceText } from '@/lib/littleSource';
import { toast } from '@/components/ui/sonner';

export interface MockExamViewProps {
  course: string;
  pendingExamId?: number | null;
  onPendingExamConsumed?: () => void;
  settings: SettingsConfig | null;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onExamStateChanged: (exam: MockExam | null) => void;
  onOpenPage: (pageId: number, cite?: string) => void;
  onJumpToConcept: (conceptId: number) => void;
  onJumpToFsrs: () => void;
  onRunLens?: (lensId: string, opts?: { questionId?: number | null; conceptId?: number | null }) => void;
  lang: Lang;
}

const MAX_ANSWER_LEN = 12000;

function activeExamStorageKey(course: string) {
  return `cc_active_exam_${course}`;
}

function CrossGradeDiffCard(props: {
  cg: CrossGradeInfo;
  points: number;
  adjudicating: boolean;
  onAdjudicate: (decision: 'primary' | 'auxiliary' | 'review') => void;
  lang: Lang;
}) {
  return <AICrossGradeDiff {...props} />;
}

const ExamDeadline = memo(function ExamDeadline({ onTimeout }: { onTimeout: () => void }) {
  const remainingSec = useStore(useWorkspace().clock.remaining);
  useEffect(() => {
    if (remainingSec === 0) onTimeout();
  }, [remainingSec, onTimeout]);
  return null;
});

const TimeWarning = memo(function TimeWarning({ lang }: { lang: Lang }) {
  const remainingSec = useStore(useWorkspace().clock.remaining);
  if (remainingSec === null || remainingSec > 60) return null;
  return (
    <div className="flex items-center gap-1.5 text-sm text-[var(--danger)]">
      <AlertCircle className="size-3.5" />
      <span>{lang === 'zh' ? '不足 1 分钟，倒计时结束将自动交卷结算。' : 'Less than 1 min left — auto-submits at 0:00.'}</span>
    </div>
  );
});

function examDrafts(exam?: MockExam) {
  return {
    revision: createStore(exam?.revision ?? 0),
    pending: createStore(0),
    answers: new Map(exam?.items.map(it => [it.item_id, createStore(it.student_answer)])),
    filled: createStore(new Set(exam?.items.filter(it => it.student_answer.trim()).map(it => it.item_id))),
  };
}

export function MockExamView({
  course,
  pendingExamId = null,
  onPendingExamConsumed,
  settings,
  onRunAsyncJob,
  onExamStateChanged,
  onOpenPage,
  onJumpToConcept,
  onJumpToFsrs,
  onRunLens,
  lang,
}: MockExamViewProps) {
  const [subTab, setSubTab] = useState<'exam' | 'disputes'>('exam');

  const [dualGrade, setDualGrade] = useState(false);
  const [modelGradeTier, setModelGradeTier] = useState<GradingTier>('local');
  const [readPhotos, setReadPhotos] = useState(false);
  const [creating, setCreating] = useState(false);

  // Active or submitted exam
  const [exam, setExam] = useState<MockExam | null>(null);
  const [recentSubmitted, setRecentSubmitted] = useState<SubmittedExamSummary[]>(() =>
    readSubmittedExams(course),
  );
  const [restoring, setRestoring] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [drafts, setDrafts] = useState(() => examDrafts());
  const [failedItems, setFailedItems] = useState<Map<number, string>>(new Map());
  const [submitting, setSubmitting] = useState(false);
  const [textOnlyFallback, setTextOnlyFallback] = useState(false);
  const [uploadingPhotoId, setUploadingPhotoId] = useState<number | null>(null);
  const [adjudicatingKey, setAdjudicatingKey] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; meta?: string } | null>(null);

  // Dispute workbench
  const [disputes, setDisputes] = useState<DisputeItem[]>([]);
  const [disputeNextCursor, setDisputeNextCursor] = useState<number | null>(null);
  const [loadingDisputes, setLoadingDisputes] = useState(false);
  const [selectedDispute, setSelectedDispute] = useState<DisputeItem | null>(null);

  const hasOverlay = useOverlayGuard();
  const itemCount = exam?.items.length ?? 0;
  useEffect(() => {
    if (exam?.status !== 'active' || restoring || submitting || lightbox || !itemCount) return;
    const move = (delta: number) => {
      if (hasOverlay()) return false;
      setActiveIdx(index => Math.max(0, Math.min(itemCount - 1, index + delta)));
    };
    return bindShortcuts({ '[': () => move(-1), ']': () => move(1) });
  }, [exam?.status, itemCount, restoring, submitting, lightbox, hasOverlay]);

  const saveQueueRef = useRef<MockSaveQueue | null>(null);
  const autoSubmittedRef = useRef(false);
  const submitRef = useRef<(opts?: { textOnly?: boolean }) => Promise<void>>(async () => {});
  const reasoningEnabled = hasModel(settings, 'reasoning');
  const lightEnabled = hasModel(settings, 'light');
  const dualAvailable = (reasoningEnabled || lightEnabled) && hasModel(settings, 'auxiliary');
  const hasPhoto = !!exam?.items.some(item => item.media_id != null);
  const { tier, dual_grade: dual, text_only: textOnly } = examSubmission(
    settings, modelGradeTier, dualGrade, hasPhoto && readPhotos,
  );

  const consumed = useRef(false);
  const initExam = useCallback(
    (loaded: MockExam, keepActiveIdx = false, initialTier: GradingTier = 'local') => {
      if (loaded.error) {
        toast.error(loaded.error);
        return;
      }
      setExam(loaded);
      if (!keepActiveIdx) setActiveIdx(0);
      setDrafts(examDrafts(loaded));
      setFailedItems(new Map());
      setTextOnlyFallback(false);
      saveQueueRef.current = new MockSaveQueue(loaded.revision ?? 0);
      autoSubmittedRef.current = loaded.status === 'submitted';
      if (loaded.status === 'active') {
        // Only a new paper inherits the explicit setup choice. Restoring a
        // saved paper never reuses model or handwriting consent.
        setModelGradeTier(initialTier);
        setDualGrade(!!loaded.dual_grade && initialTier !== 'local');
        setReadPhotos(false);
        sessionStorage.setItem(activeExamStorageKey(loaded.course), String(loaded.exam_id));
      } else {
        sessionStorage.removeItem(activeExamStorageKey(loaded.course));
        // V5-05: Keep submitted exam summary so report & sprint_pack can always be reopened after switching courses.
        setRecentSubmitted(upsertSubmittedExam(loaded));
      }
      onExamStateChanged(loaded);
    },
    [onExamStateChanged],
  );

  // P0-03 & V5-05: Auto-restore active/pending exam and load recent submitted reports on course switch
  useEffect(() => {
    // Clearing the navigation request must not reset a just-restored report.
    if (consumed.current && pendingExamId == null) {
      consumed.current = false;
      return;
    }
    setExam(null);
    setRecentSubmitted(readSubmittedExams(course));
    setActiveIdx(0);
    setFailedItems(new Map());
    setTextOnlyFallback(false);
    saveQueueRef.current = null;
    autoSubmittedRef.current = false;

    if (!course) return;
    const savedRaw = sessionStorage.getItem(activeExamStorageKey(course));
    const targetId = pendingExamId ?? (savedRaw ? Number(savedRaw) : null);
    if (!targetId || !Number.isFinite(targetId)) return;

    let cancelled = false;
    setRestoring(true);
    apiPost<MockExam>('mock_get', { course, exam_id: targetId })
      .then((loaded) => {
        if (cancelled) return;
        initExam(loaded);
        setRestoring(false);
        consumed.current = pendingExamId != null;
        onPendingExamConsumed?.();
      })
      .catch((error) => {
        if (!cancelled) {
          consumed.current = pendingExamId != null;
          setRestoring(false);
          if (error instanceof ApiError && error.status === 404) {
            sessionStorage.removeItem(activeExamStorageKey(course));
            setRecentSubmitted(removeSubmittedExam(course, targetId));
          }
          toast.error(lang === 'zh' ? '无法恢复这份试卷，请稍后重试。' : 'Could not restore this exam. Try again later.');
          onPendingExamConsumed?.();
        }
      })
      .finally(() => {
        if (!cancelled) setRestoring(false);
      });

    return () => {
      cancelled = true;
    };
  }, [course, pendingExamId]);

  // Register submitted item text for Little Tutor verbatim selection
  useEffect(() => {
    if (exam && exam.status === 'submitted') {
      for (const it of exam.items) {
        const rubricText = (it.rubric ?? []).map((r) => r.feedback).join('\n');
        const combined = `${it.stem}\n${it.answer || ''}\n${it.analysis || ''}\n${rubricText}`;
        registerLittleSourceText('mock', it.item_id, combined);
      }
    }
  }, [exam]);

  const loadDisputes = useCallback(
    async (beforeItemId?: number | null) => {
      if (!course) return;
      setLoadingDisputes(true);
      try {
        const res = await apiPost<MockDisputesResponse>('mock_disputes', {
          course,
          limit: 50,
          ...(beforeItemId ? { before_item_id: beforeItemId } : {}),
        });
        setDisputes((prev) =>
          beforeItemId ? [...prev, ...(res.items ?? [])] : res.items ?? [],
        );
        setDisputeNextCursor(res.next_before_item_id ?? null);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingDisputes(false);
      }
    },
    [course],
  );

  useEffect(() => {
    if (subTab === 'disputes') {
      loadDisputes(null);
    }
  }, [subTab, loadDisputes]);

  const handleSubmitExam = useCallback(
    async (opts?: { textOnly?: boolean }) => {
      if (!exam || exam.status === 'submitted' || submitting) return;
      setSubmitting(true);
      try {
        // Flush before grading. Do not submit if any item failed to sync!
        const flushRes = saveQueueRef.current
          ? await saveQueueRef.current.flush()
          : { ok: true, failedItemIds: [] };
        if (!flushRes.ok) {
          toast.error(
            lang === 'zh'
              ? `存在 ${flushRes.failedItemIds.length} 题未成功保存，请修正或重试保存后再交卷！`
              : `${flushRes.failedItemIds.length} unsynced item(s) — fix and retry save before submitting`,
          );
          return;
        }

        const currentRev = saveQueueRef.current?.getRevision() ?? exam.revision;
        const params = {
          course, exam_id: exam.exam_id, revision: currentRev, tier, dual_grade: dual,
          text_only: textOnly || !!opts?.textOnly,
        };
        const res = tier === 'local' && params.text_only
          ? await apiPost<MockExam>('mock_submit', params)
          : await onRunAsyncJob<MockExam>(
              'mock_submit', params,
              lang === 'zh' ? '正在核对答卷…' : 'Checking answers…',
            );
        if (!res || res.error) {
          if (!params.text_only) setTextOnlyFallback(true);
          if (res?.error) toast.error(res.error);
          return;
        }
        initExam(res);
        playSound('crystal');
        if (res.warning) toast.warning(res.warning);
        toast.success(
          lang === 'zh'
            ? `已交卷 · 总分 ${res.score ?? '—'}/${res.total_points}`
            : `Submitted · Score ${res.score ?? '—'}/${res.total_points}`,
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
    },
    [exam, submitting, course, dual, tier, textOnly, initExam, lang, onRunAsyncJob],
  );

  submitRef.current = handleSubmitExam;

  const onTimeout = useCallback(() => {
    if (autoSubmittedRef.current) return;
    autoSubmittedRef.current = true;
    void submitRef.current();
  }, []);

  const handleCreateExam = async (payload: Record<string, unknown>, allowModelSupplement: boolean) => {
    if (creating) return;
    playSound(payload.mode === 'closed' ? 'lock' : 'uplink');
    const initialTier = payload.dual_grade && dualAvailable ? (reasoningEnabled ? 'core' : 'light') : 'local';
    if (allowModelSupplement && reasoningEnabled) {
      setCreating(true);
      try {
        const res = await onRunAsyncJob<MockExam>(
          'mock_create',
          payload,
          lang === 'zh' ? '正在按蓝图组卷并按需补题...' : 'Assembling mock exam...',
        );
        if (res) initExam(res, false, initialTier);
      } finally {
        setCreating(false);
      }
      return;
    }

    setCreating(true);
    try {
      const res = await apiPost<MockExam>('mock_create', payload);
      initExam(res, false, initialTier);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const enqueueSave = (
    itemId: number,
    patch: {
      student_answer?: string;
      flagged?: boolean;
      guessed?: boolean;
      mistake_tag?: string;
      media_id?: number | null;
    },
  ) => {
    if (!exam || exam.status !== 'active' || !saveQueueRef.current) return;
    if (patch.student_answer !== undefined) {
      drafts.answers.get(itemId)?.set(patch.student_answer);
      const filled = Boolean(patch.student_answer.trim());
      if (drafts.filled.get().has(itemId) !== filled) {
        const next = new Set(drafts.filled.get());
        if (filled) next.add(itemId);
        else next.delete(itemId);
        drafts.filled.set(next);
      }
    } else setExam((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((it) => (it.item_id === itemId ? { ...it, ...patch } : it)),
      };
    });

    drafts.pending.set(n => n + 1);
    const queue = saveQueueRef.current;
    queue
      .enqueue(
        { course, exam_id: exam.exam_id, item_id: itemId, ...patch },
        (rev) => {
          if (saveQueueRef.current !== queue) return;
          drafts.revision.set(rev);
          setFailedItems((prev) => {
            if (!prev.has(itemId)) return prev;
            const next = new Map(prev);
            next.delete(itemId);
            return next;
          });
        },
        (err, failedId) => {
          if (saveQueueRef.current !== queue) return;
          setFailedItems((prev) => {
            const next = new Map(prev);
            next.set(failedId, err.message);
            return next;
          });
          toast.error(err.message);
        },
      )
      .finally(() => drafts.pending.set(n => n - 1));
  };

  const handleRetryFailedSaves = async () => {
    if (!saveQueueRef.current) return;
    drafts.pending.set(n => n + 1);
    try {
      const res = await saveQueueRef.current.retryFailed(
        (rev) => drafts.revision.set(rev),
        (err) => toast.error(err.message),
      );
      if (res.ok) {
        setFailedItems(new Map());
        toast.success(lang === 'zh' ? '全部草稿已重新同步保存' : 'All items synced');
      }
    } finally {
      drafts.pending.set(n => n - 1);
    }
  };

  const handleUploadAnswerPhoto = async (itemId: number, file: Blob) => {
    setUploadingPhotoId(itemId);
    try {
      const media = await uploadMedia(course, file);
      enqueueSave(itemId, { media_id: media.id });
      playSound('glint');
      toast.success(lang === 'zh' ? `已附上手写答卷图 #${media.id}` : `Attached photo #${media.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingPhotoId(null);
    }
  };

  const handleAdjudicate = async (
    targetExamId: number,
    itemId: number,
    revision: number,
    decision: 'primary' | 'auxiliary' | 'review',
  ) => {
    const key = `${targetExamId}-${itemId}-${decision}`;
    setAdjudicatingKey(key);
    try {
      const updated = await apiPost<MockExam>('mock_adjudicate', {
        course,
        exam_id: targetExamId,
        item_id: itemId,
        revision,
        decision,
      });
      if (exam?.exam_id === targetExamId) {
        initExam(updated, true);
      }
      if (subTab === 'disputes') {
        await loadDisputes(null);
        const refreshedItem = updated.items.find((it) => it.item_id === itemId);
        if (selectedDispute?.item_id === itemId && refreshedItem?.cross_grade) {
          setSelectedDispute({
            ...selectedDispute,
            earned_points: refreshedItem.earned_points ?? selectedDispute.earned_points,
            cross_grade: refreshedItem.cross_grade,
          });
        }
      }
      playSound('snap');
      toast.success(
        decision === 'review'
          ? lang === 'zh' ? '已收入争议本并置顶到期卡' : 'Pinned to dispute review queue'
          : lang === 'zh' ? '已采纳并重算单题与总分' : 'Adjudicated & recalculated score',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setAdjudicatingKey(null);
    }
  };

  const disputeColumns = useMemo<ColumnDef<DisputeItem, unknown>[]>(
    () => [
      {
        accessorKey: 'title',
        header: lang === 'zh' ? '试卷' : 'Exam',
        cell: ({ row }) => (
          <div>
            <div className="font-semibold text-[var(--ink)]">{row.original.title}</div>
            <div className="font-mono text-xs text-[var(--mute)]">#{row.original.exam_id}</div>
          </div>
        ),
      },
      {
        accessorKey: 'chapter',
        header: lang === 'zh' ? '章节' : 'Chapter',
      },
      {
        accessorKey: 'stem',
        header: lang === 'zh' ? '题干摘要' : 'Stem',
        cell: (info) => <div className="max-w-[220px] truncate">{String(info.getValue())}</div>,
      },
      {
        id: 'gap',
        header: lang === 'zh' ? '双评分差' : 'Gap',
        cell: ({ row }) => {
          const cg = row.original.cross_grade;
          const pct = Math.round((cg.gap_ratio ?? 0) * 100);
          return (
            <span className={cn('rounded-full px-2 py-0.5 font-mono text-xs font-semibold', cg.disputed ? 'cc-badge-danger' : 'cc-badge-good')}>
              Δ{pct}%
            </span>
          );
        },
      },
      {
        id: 'score',
        header: lang === 'zh' ? '得分' : 'Score',
        cell: ({ row }) => (
          <span className="font-mono font-bold text-[var(--accent)]">
            {row.original.earned_points}/{row.original.points}
          </span>
        ),
      },
      {
        id: 'status',
        header: lang === 'zh' ? '状态' : 'Status',
        cell: ({ row }) =>
          row.original.cross_grade.adjudicated ? (
            <span className="cc-badge-accent rounded-full px-2 py-0.5 text-xs font-semibold">
              {lang === 'zh' ? '已仲裁' : 'Done'}
            </span>
          ) : (
            <span className="cc-badge-warn rounded-full px-2 py-0.5 text-xs font-semibold">
              {lang === 'zh' ? '待裁决' : 'Pending'}
            </span>
          ),
      },
    ],
    [lang],
  );

  // Sub-tab switcher header (hidden during active closed exam)
  const showDisputesTab = !exam || exam.status === 'submitted';

  if (subTab === 'disputes' && showDisputesTab) {
    return (
      <div className="nw-page nw-exam-room space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-2xl border border-[var(--line)] bg-[var(--side)]/70 p-1 text-sm">
            <button
              type="button"
              onClick={() => setSubTab('exam')}
              className="rounded-xl px-3.5 py-1.5 font-medium text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
            >
              {lang === 'zh' ? '模拟考场' : 'Mock Exam'}
            </button>
            <button
              type="button"
              data-testid="mock-tab-disputes"
              onClick={() => setSubTab('disputes')}
              className="rounded-xl bg-[var(--card)] px-3.5 py-1.5 font-semibold text-[var(--accent)] shadow-xs cursor-pointer"
            >
              {lang === 'zh' ? '复核争议题' : 'Disputes'}{' '}
              <span className="ml-1 inline-flex items-center rounded-full bg-[var(--danger-tint)] px-1.5 py-0.5 font-mono text-xs text-[var(--danger)]">
                <NumberFlow value={disputes.length} />
              </span>
            </button>
          </div>
          <button
            type="button"
            disabled={loadingDisputes}
            onClick={() => loadDisputes(null)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-sm cursor-pointer"
          >
            <RotateCcw className={cn('size-3.5', loadingDisputes && 'animate-spin')} />
            <span>{lang === 'zh' ? '刷新' : 'Refresh'}</span>
          </button>
        </div>

        <DataTable
          data={disputes}
          columns={disputeColumns}
          searchPlaceholder={lang === 'zh' ? '筛选争议题...' : 'Filter disputes...'}
          emptyText={lang === 'zh' ? '暂无双评争议题（开启双模型交叉核分后将自动汇入）' : 'No disputes recorded'}
          onRowClick={(row) => setSelectedDispute(row)}
          testId="mock-disputes-table"
        />

        {disputeNextCursor !== null ? (
          <div className="flex justify-center">
            <button
              type="button"
              disabled={loadingDisputes}
              onClick={() => loadDisputes(disputeNextCursor)}
              className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-2 text-sm font-medium cursor-pointer"
            >
              {lang === 'zh' ? '加载更多争议题' : 'Load More'}
            </button>
          </div>
        ) : null}

        {selectedDispute ? (
          <section className="surface-card rounded-2xl p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="text-sm font-bold text-[var(--ink)]">
                  {selectedDispute.title} · {selectedDispute.chapter}
                </div>
                <StreamMarkdown content={selectedDispute.stem} lang={lang} className="text-sm" />
              </div>
              <button
                type="button"
                onClick={() => setSelectedDispute(null)}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-sm whitespace-pre-wrap">
              <div className="mb-1 text-xs font-semibold text-[var(--mute)]">
                {lang === 'zh' ? '学生作答' : 'Student Answer'}
              </div>
              {selectedDispute.student_answer || '—'}
              {selectedDispute.transcript ? (
                <div className="mt-2 border-t border-[var(--line)]/60 pt-2 text-[13px] text-[var(--mute)]">
                  OCR: {selectedDispute.transcript}
                </div>
              ) : null}
            </div>
            <CrossGradeDiffCard
              cg={selectedDispute.cross_grade}
              points={selectedDispute.points}
              adjudicating={adjudicatingKey !== null}
              onAdjudicate={(decision) =>
                handleAdjudicate(
                  selectedDispute.exam_id,
                  selectedDispute.item_id,
                  exam?.exam_id === selectedDispute.exam_id ? exam.revision : 0,
                  decision,
                )
              }
              lang={lang}
            />
          </section>
        ) : null}
      </div>
    );
  }

  if (restoring) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center pt-20 text-sm text-[var(--mute)]">
        <Loader2 className="size-5 animate-spin mr-2" />
        <span>{lang === 'zh' ? '正在恢复未完成的模拟考卷...' : 'Restoring exam...'}</span>
      </div>
    );
  }

  const handleReopenSubmitted = async (examId: number) => {
    if (!course) return;
    setRestoring(true);
    try {
      const loaded = await apiPost<MockExam>('mock_get', { course, exam_id: examId });
      initExam(loaded);
      playSound('glint');
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setRecentSubmitted(removeSubmittedExam(course, examId));
      }
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoring(false);
    }
  };

  if (!exam) {
    return <ExamSetup course={course} lang={lang} creating={creating} modelAvailable={reasoningEnabled} dualAvailable={dualAvailable}
      recent={recentSubmitted} onOpen={handleReopenSubmitted} onDisputes={() => setSubTab('disputes')}
      onCreate={handleCreateExam} />;
  }

  // Submitted Report View + Sprint Pack + Cross-Grade Diff
  if (exam.status === 'submitted' && exam.report) {
    const report = exam.report;
    const ratio = (report.score ?? 0) / Math.max(1, report.total_points);
    const tone = ratio >= .8 ? 'good' : ratio >= .6 ? 'warn' : 'danger';
    const sprintPack = report.sprint_pack ?? [];
    return (
      <div
        data-testid="mock-report"
        className="nw-page nw-exam-room space-y-5 cc-reading-prose"
      >
        <BlurFade>
          <section className="surface-card rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <AnimatedCircularProgressBar
                value={report.score ?? 0}
                max={Math.max(1, report.total_points ?? 100)}
                size="lg"
                tone={tone}
              />
              <div>
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[var(--mute)]">
                  <span>{exam.title}</span>
                  {(report.cross_graded_items ?? 0) > 0 ? (
                    <span className="cc-badge-accent rounded-full px-2 py-0.5 text-xs">
                      {lang === 'zh' ? `双评 ${report.cross_graded_items} 题` : `${report.cross_graded_items} cross-graded`}
                    </span>
                  ) : null}
                  {(report.dispute_count ?? 0) > 0 ? (
                    <span className="cc-badge-danger rounded-full px-2 py-0.5 text-xs">
                      {lang === 'zh' ? `争议 ${report.dispute_count} 题` : `${report.dispute_count} disputed`}
                    </span>
                  ) : null}
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span
                    data-testid="mock-final-score"
                    className="text-4xl font-extrabold tabular-nums text-[var(--ink)]"
                  >
                    {report.score != null ? <NumberFlow value={report.score} /> : '—'}
                  </span>
                  <span className="text-sm font-medium text-[var(--mute)]">/ {report.total_points}</span>
                </div>
              </div>
            </div>

          <div className="flex flex-wrap items-center gap-2">
            {report.review_count > 0 ? (
              <button
                type="button"
                onClick={onJumpToFsrs}
                data-testid="mock-fsrs-reflow"
                className="inline-flex items-center gap-2 rounded-2xl border border-[var(--warn)]/40 bg-[var(--warn-tint)] px-3.5 py-2 text-sm font-medium text-[var(--warn)] cursor-pointer hover:brightness-95"
              >
                <Sparkles className="size-4 shrink-0" />
                <span>
                  {lang === 'zh'
                    ? `已加入复习 ${report.review_count} 题 →`
                    : `${report.review_count} added to review →`}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setSubTab('disputes')}
              className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-2 text-sm font-medium text-[var(--ink)] cursor-pointer"
            >
              {lang === 'zh' ? '复核争议题' : 'Disputes'}
            </button>
            <button
              type="button"
              onClick={() => {
                sessionStorage.removeItem(activeExamStorageKey(course));
                setExam(null);
                onExamStateChanged(null);
              }}
              className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-2 text-sm font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
            >
              {lang === 'zh' ? '再考一场' : 'New Mock Exam'}
            </button>
          </div>
          </section>
        </BlurFade>

        {/* Chapter Rates & Mistake Distribution */}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="surface-card rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-[var(--ink)]">
              {lang === 'zh' ? '各章得分率' : 'Chapter Mastery'}
            </h3>
            {Object.entries(report.chapters).map(([ch, stat]) => {
              const pct = Math.round(stat.rate * 100);
              return (
                <div key={ch} className="space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="truncate text-[var(--ink)]">{ch}</span>
                    <span className="font-mono text-[var(--mute)]">
                      {stat.score}/{stat.total_points} ({pct}%)
                    </span>
                  </div>
                  <PrismProgressBar
                    value={pct}
                    max={100}
                    tone={pct >= 80 ? 'good' : pct >= 60 ? 'accent' : 'danger'}
                  />
                </div>
              );
            })}
          </div>

          <div className="surface-card rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-[var(--ink)]">
              {lang === 'zh' ? '本次错因分布' : 'Mistake Breakdown'}
            </h3>
            {Object.keys(report.mistake_counts).length === 0 ? (
              <p className="text-sm text-[var(--good)]">
                {lang === 'zh' ? '本次未触发错因记录，继续保持！' : 'No mistakes tagged in this session.'}
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {Object.entries(report.mistake_counts).map(([tag, cnt]) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--warn)]/40 bg-[var(--warn-tint)] px-3 py-1 text-sm font-medium text-[var(--warn)]"
                  >
                    <span>{mistakeTagLabel(tag, lang)}</span>
                    <span className="font-mono font-bold">×{cnt}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Sprint Pack */}
        {sprintPack.length > 0 ? (
          <section data-testid="mock-sprint-pack" className="space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-[var(--warn)]" />
              <h3 className="text-base font-bold text-[var(--ink)]">
                {lang === 'zh'
                  ? `考后冲刺包 · 失分题对照证据 (${sprintPack.length})`
                  : `Post-Exam Sprint Pack (${sprintPack.length})`}
              </h3>
            </div>
            {sprintPack.map((sp) => (
              <div
                key={sp.item_id}
                className="surface-card rounded-2xl border-l-4 border-l-[var(--danger)] p-5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-[var(--danger-tint)] px-2.5 py-0.5 font-mono font-bold text-[var(--danger)]">
                      −{sp.lost_points} {lang === 'zh' ? '分' : 'pts'}
                    </span>
                    {sp.mistake_tag ? (
                      <span className="rounded-full bg-[var(--warn-tint)] px-2.5 py-0.5 font-semibold text-[var(--warn)]">
                        {mistakeTagLabel(sp.mistake_tag, lang)}
                      </span>
                    ) : null}
                    {sp.card_id ? (
                      <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 font-mono text-xs text-[var(--accent)]">
                        FSRS #{sp.card_id}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {sp.concept_id !== null ? (
                      <button
                        type="button"
                        onClick={() => onJumpToConcept(sp.concept_id!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2.5 py-1 text-[13px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        <BookOpen className="size-3" />
                        <span>{lang === 'zh' ? '回精讲补漏' : 'Review Concept'}</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {sp.missed.length > 0 ? (
                  <div className="space-y-1 text-sm text-[var(--danger)]">
                    {sp.missed.map((m, mi) => (
                      <div key={mi}>{m}</div>
                    ))}
                  </div>
                ) : null}

                {sp.comparison.length > 0 ? (
                  <div className="overflow-x-auto rounded-xl border border-[var(--line)]">
                    <table className="w-full min-w-[440px] border-collapse text-sm">
                      <thead>
                        <tr className="bg-[var(--side)]/70">
                          <th className="border-b border-[var(--line)] px-3 py-2 text-left font-semibold text-[var(--ink)]">
                            {lang === 'zh' ? '对照锚点 / 作答' : 'Label'}
                          </th>
                          <th className="border-b border-[var(--line)] px-3 py-2 text-left font-semibold text-[var(--ink)]">
                            {lang === 'zh' ? '证据内容' : 'Evidence'}
                          </th>
                          <th className="border-b border-[var(--line)] px-3 py-2 text-left font-semibold text-[var(--ink)]">
                            {lang === 'zh' ? '出处' : 'Source'}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {sp.comparison.map((row, ri) => (
                          <tr key={ri} className="border-b last:border-b-0 border-[var(--line)]/60">
                            <td className="px-3 py-2 font-mono font-semibold text-[var(--ink)] align-top">
                              {row.label}
                            </td>
                            <td className="px-3 py-2 text-[var(--ink)] align-top">{row.evidence}</td>
                            <td className="px-3 py-2 align-top">
                              {row.page_id !== null && row.cite ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenPage(row.page_id!, row.cite)}
                                  className="inline-flex items-center gap-1 rounded-full bg-[var(--tint)] px-2 py-0.5 font-mono text-xs text-[var(--accent)] hover:brightness-95 cursor-pointer whitespace-nowrap"
                                >
                                  <FileText className="size-2.5" />
                                  <span>{row.cite}</span>
                                </button>
                              ) : (
                                <span className="text-xs text-[var(--mute)]">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {sp.retry ? (
                  <div className="rounded-xl bg-[var(--good-tint)]/55 border border-[var(--good)]/30 px-3 py-2 text-sm text-[var(--good)]">
                    <span className="font-semibold mr-1">{lang === 'zh' ? '重练建议：' : 'Retry tip:'}</span>
                    {sp.retry}
                  </div>
                ) : null}
              </div>
            ))}
          </section>
        ) : null}

        {/* Per-Question Breakdown */}
        <section className="space-y-3">
          <h3 className="text-sm font-bold text-[var(--ink)]">
            {lang === 'zh' ? '逐题采分点与双评明细（划选文本可唤起小助教）' : 'Question Rubric & Cross-Grade Breakdown'}
          </h3>
          {exam.items.map((item) => (
            <div
              key={item.item_id}
              data-little-source="mock"
              data-little-id={item.item_id}
              className="surface-card rounded-2xl p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded-lg bg-[var(--side)] px-2 py-0.5 font-mono font-bold text-[var(--ink)]">
                    #{item.position}
                  </span>
                  {item.type ? (
                    <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]">
                      {lang === 'zh' ? QUESTION_KIND_META[item.type].zh : QUESTION_KIND_META[item.type].en}
                    </span>
                  ) : null}
                  <span className="text-[var(--mute)]">{item.chapter}</span>
                  {item.flagged ? (
                    <span className="rounded-full bg-[var(--warn-tint)] px-2 py-0.5 text-[var(--warn)]">
                      {lang === 'zh' ? '标疑' : 'Flagged'}
                    </span>
                  ) : null}
                  {item.guessed ? (
                    <span className="rounded-full bg-[var(--danger-tint)] px-2 py-0.5 text-[var(--danger)]">
                      {lang === 'zh' ? '猜答' : 'Guessed'}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {onRunLens ? (
                    <button
                      type="button"
                      onClick={() =>
                        onRunLens('reverse_engineer', {
                          questionId: item.question_id,
                          conceptId: item.concept_id,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2 py-0.5 text-xs text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      <Sparkles className="size-2.5" />
                      <span>{lang === 'zh' ? '透镜逆拆' : 'Lens'}</span>
                    </button>
                  ) : null}
                  <span className="font-mono text-sm font-bold text-[var(--accent)]">
                    {item.earned_points ?? 0} / {item.points}
                  </span>
                </div>
              </div>

              <StreamMarkdown content={item.stem} lang={lang} />

              {item.media && item.media.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {item.media.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        setLightbox({
                          src: getMediaUrl(course, m.id),
                          alt: `Q${item.position} image #${m.id}`,
                          meta: `${m.width}×${m.height} · ${m.mime}`,
                        })
                      }
                      className="overflow-hidden rounded-xl border border-[var(--line)] cursor-zoom-in"
                    >
                      <img
                        decoding="async"
                        loading="lazy"
                        src={getMediaUrl(course, m.id)}
                        alt={`Q${item.position} #${m.id}`}
                        className="max-h-36 object-contain bg-white"
                      />
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="grid gap-2 sm:grid-cols-2 text-sm">
                <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 space-y-1">
                  <div className="font-semibold text-[var(--mute)]">
                    {lang === 'zh' ? '你的作答' : 'Your Answer'}
                  </div>
                  <div className="whitespace-pre-wrap text-[var(--ink)]">
                    {item.student_answer || (lang === 'zh' ? '（未作答）' : '(Blank)')}
                  </div>
                  {item.transcript ? (
                    <div className="border-t border-[var(--line)]/60 pt-1 text-[13px] text-[var(--mute)]">
                      OCR: {item.transcript}
                    </div>
                  ) : null}
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3">
                  <div className="mb-1 font-semibold text-[var(--good)]">
                    {lang === 'zh' ? '参考答案' : 'Reference Answer'}
                  </div>
                  <div className="whitespace-pre-wrap text-[var(--ink)]">{item.answer || '—'}</div>
                </div>
              </div>

              {item.cross_grade ? (
                <CrossGradeDiffCard
                  cg={item.cross_grade}
                  points={item.points}
                  adjudicating={adjudicatingKey !== null}
                  onAdjudicate={(decision) =>
                    handleAdjudicate(exam.exam_id, item.item_id, exam.revision, decision)
                  }
                  lang={lang}
                />
              ) : null}

              {item.rubric && item.rubric.length > 0 ? (
                <div className="space-y-1.5 pt-1">
                  {item.rubric.map((r, ri) => (
                    <div
                      key={ri}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-sm',
                        r.hit
                          ? 'bg-[var(--good-tint)]/60 text-[var(--good)]'
                          : 'bg-[var(--danger-tint)]/60 text-[var(--danger)]',
                      )}
                    >
                      <span className="flex items-center gap-1.5">
                        {r.hit ? <Check className="size-3.5" /> : <X className="size-3.5" />}
                        <span>{r.feedback}</span>
                      </span>
                      <span className="font-mono shrink-0">
                        {r.earned_points}/{r.points}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {item.analysis ? (
                <div className="rounded-xl bg-[var(--side)]/55 px-3.5 py-2.5 text-sm text-[var(--mute)]">
                  <StreamMarkdown content={item.analysis} lang={lang} />
                </div>
              ) : null}
            </div>
          ))}
        </section>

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

  // Active Exam Taking View
  const currentItem = exam.items[activeIdx] ?? exam.items[0];
  const currentFailedMsg = currentItem ? failedItems.get(currentItem.item_id) : undefined;
  const hasAnyUnsynced = failedItems.size > 0;

  return (
    <div
      data-testid="mock-active-exam"
      className="nw-page nw-exam-room space-y-4"
    >
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          {exam.mode === 'closed' ? (
            <span className="cc-badge-danger inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold">
              <Lock className="size-3" />
              <span>{lang === 'zh' ? '闭卷锁' : 'Closed'}</span>
            </span>
          ) : null}
          <ExamDeadline onTimeout={onTimeout} />
          <div className="text-sm text-[var(--mute)]">
            <span className="font-semibold text-[var(--ink)]"><DraftSlot store={drafts.filled}>{filled =>
              exam.items.filter(it => filled.has(it.item_id) || it.media_id).length
            }</DraftSlot></span>/{exam.items.length}{' '}
            {lang === 'zh' ? '已答' : 'answered'}
          </div>
          <DraftSlot store={drafts.pending}>{pending => (
            <span
              data-testid="mock-sync-rev"
              className={cn(
                'inline-flex items-center gap-1 text-[13px] font-mono',
                hasAnyUnsynced ? 'text-[var(--danger)] font-bold' : 'text-[var(--mute)]',
              )}
            >
              {pending > 0 ? (
                <Loader2 className="size-3 animate-spin" />
              ) : hasAnyUnsynced ? (
                <AlertTriangle className="size-3 text-[var(--danger)]" />
              ) : (
                <CheckCircle2 className="size-3 text-[var(--good)]" />
              )}
              <span>
                {hasAnyUnsynced
                  ? lang === 'zh' ? `${failedItems.size} 题未同步` : `${failedItems.size} unsynced`
                  : <DraftSlot store={drafts.revision}>{rev => <span title={'rev ' + rev}>{pending > 0 ? (lang === 'zh' ? '保存中…' : 'Saving…') : lang === 'zh' ? '已保存' : 'Saved'}</span>}</DraftSlot>}
              </span>
            </span>
          )}</DraftSlot>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasAnyUnsynced ? (
            <DraftSlot store={drafts.pending}>{pending => (
              <button
                type="button"
                disabled={pending > 0}
                onClick={handleRetryFailedSaves}
                className="cc-badge-warn rounded-xl px-3 py-1.5 text-[13px] font-semibold cursor-pointer"
              >
                {lang === 'zh' ? '重试保存' : 'Retry Save'}
              </button>
            )}</DraftSlot>
          ) : null}
          {reasoningEnabled || lightEnabled ? (
            <select
              aria-label={lang === 'zh' ? '批改方式' : 'Grading tier'}
              data-testid="mock-grading-tier"
              value={tier}
              disabled={submitting}
              onChange={e => {
                setModelGradeTier(e.target.value as GradingTier);
                if (e.target.value === 'local') setDualGrade(false);
              }}
              className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 py-1.5 text-[13px] text-[var(--ink)]"
            >
              <option value="local">{lang === 'zh' ? '本地批改' : 'Local'}</option>
              {lightEnabled && <option value="light">{lang === 'zh' ? '轻量模型' : 'Light'}</option>}
              {reasoningEnabled && <option value="core">{lang === 'zh' ? '推理模型' : 'Reasoning'}</option>}
            </select>
          ) : null}
          {dualAvailable && tier !== 'local' && (
            <label className="inline-flex items-center gap-1 text-[13px] text-[var(--mute)] cursor-pointer">
              <input type="checkbox" disabled={submitting} checked={dual} onChange={e => setDualGrade(e.target.checked)} />
              <span>{lang === 'zh' ? '模型双评' : 'Dual grading'}</span>
            </label>
          )}
          {textOnlyFallback && !textOnly ? (
            <button
              type="button"
              disabled={submitting || hasAnyUnsynced}
              onClick={() => handleSubmitExam({ textOnly: true })}
              className="cc-badge-warn inline-flex items-center gap-1 rounded-xl px-3 py-2 text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              <span>{lang === 'zh' ? '仅按文字交卷' : 'Text-Only Submit'}</span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="mock-submit-btn"
            disabled={submitting || hasAnyUnsynced}
            onClick={() => handleSubmitExam()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-sm sm:text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer disabled:opacity-50"
          >
            <span>{hasPhoto && textOnly
              ? lang === 'zh' ? '仅按文字交卷' : 'Submit typed text only'
              : lang === 'zh' ? '立即交卷' : 'Submit Exam'}</span>
          </button>
        </div>
      </div>

      {(tier !== 'local' || hasPhoto) && (
        <div className="nw-notice space-y-2 break-words" data-testid="mock-sharing-options">
          {hasPhoto && settings && canReadScans(settings) && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" data-testid="mock-read-photos" disabled={submitting}
                checked={!textOnly} onChange={e => setReadPhotos(e.target.checked)} />
              <span>{lang === 'zh'
                ? `交卷时将本卷手写照片发给 ${destination(settings, 'vision', lang)} 转写`
                : `Transcribe this paper’s photos with ${destination(settings, 'vision', lang)} on submission`}</span>
            </label>
          )}
          {hasPhoto && textOnly && <p>{lang === 'zh'
            ? '手写照片只保存在本机，不参与本次核分。到时自动交卷也只核对输入的文字。'
            : 'Photos stay on this device. Only typed answers count, including on timed submission.'}</p>}
          {tier !== 'local' && settings && <p>{lang === 'zh'
            ? '交卷时将题目、评分依据和作答发送到 '
            : 'Submission sends questions, grading criteria and answers to '}
            {destination(settings, tier === 'core' ? 'reasoning' : 'light', lang)}
            {dual && ' + ' + destination(settings, 'auxiliary', lang)}
          </p>}
          {tier === 'local' && !textOnly && <p>{lang === 'zh'
            ? '转写后在本机核分，不调用评分模型。'
            : 'After transcription, grading runs locally without a model.'}</p>}
        </div>
      )}

      {/* Answer Sheet Strip */}
      <DraftSlot store={drafts.filled}>{filled => (
        <div className="surface-card flex flex-wrap items-center gap-1.5 rounded-2xl p-3">
          {exam.items.map((it, idx) => {
            const answered = filled.has(it.item_id) || Boolean(it.media_id);
            const active = idx === activeIdx;
            const failed = failedItems.has(it.item_id);
            return (
              <button
                key={it.item_id}
                type="button"
                data-testid={`mock-sheet-btn-${idx + 1}`}
                onClick={() => setActiveIdx(idx)}
                className={cn(
                  'relative flex size-9 items-center justify-center rounded-xl border font-mono text-sm font-semibold transition-all cursor-pointer',
                  failed
                    ? 'border-[var(--danger)] bg-[var(--danger-tint)] text-[var(--danger)]'
                    : active
                      ? 'border-[var(--accent)] bg-[var(--solid)] text-[var(--solid-ink)]'
                      : answered
                        ? 'border-[var(--good)]/50 bg-[var(--good-tint)]/70 text-[var(--good)]'
                        : 'border-[var(--line)] bg-[var(--paper)] text-[var(--mute)]',
                )}
              >
                {it.position}
                {it.flagged ? (
                  <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-[var(--warn)] ring-2 ring-[var(--card)]" />
                ) : null}
                {it.guessed ? (
                  <span className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-[var(--danger)] ring-2 ring-[var(--card)]" />
                ) : null}
              </button>
            );
          })}
        </div>
      )}</DraftSlot>

      {/* Active Question Card */}
      {currentItem ? (
        <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--mute)]">
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-[var(--side)] px-2.5 py-0.5 font-mono font-bold text-[var(--ink)]">
                Q{currentItem.position}
              </span>
              {currentItem.type ? (
                <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]">
                  {lang === 'zh' ? QUESTION_KIND_META[currentItem.type].zh : QUESTION_KIND_META[currentItem.type].en}
                </span>
              ) : null}
              <span>{currentItem.chapter}</span>
            </div>
            <span className="font-mono font-semibold text-[var(--accent)]">
              {currentItem.points} {lang === 'zh' ? '分' : 'pts'}
            </span>
          </div>

          <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-4 space-y-3">
            <StreamMarkdown content={currentItem.stem} lang={lang} />
            {currentItem.media && currentItem.media.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {currentItem.media.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() =>
                      setLightbox({
                        src: getMediaUrl(course, m.id),
                        alt: `Q${currentItem.position} image #${m.id}`,
                        meta: `${m.width}×${m.height} · ${m.mime}`,
                      })
                    }
                    className="overflow-hidden rounded-xl border border-[var(--line)] cursor-zoom-in"
                  >
                    <img
                      decoding="async"
                      loading="lazy"
                      src={getMediaUrl(course, m.id)}
                      alt={`Q${currentItem.position} #${m.id}`}
                      className="max-h-48 object-contain bg-white"
                    />
                  </button>
                ))}
              </div>
            ) : null}
            {currentItem.options ? (
              <div className="border-t border-[var(--line)]/60 pt-2.5 text-sm text-[var(--mute)] whitespace-pre-wrap">
                {currentItem.options}
              </div>
            ) : null}
          </div>

          <DraftSlot store={drafts.answers.get(currentItem.item_id)!}>{answer => (
            <div className="space-y-1.5">
              <textarea
                data-testid="mock-answer-input"
                rows={4}
                value={answer}
                onChange={(e) => enqueueSave(currentItem.item_id, { student_answer: e.target.value })}
            placeholder={lang === 'zh' ? '输入作答，自动保存…' : 'Type your answer (auto-saved)…'}
                className={cn(
                  'w-full rounded-xl border bg-[var(--paper)] p-3.5 text-sm text-[var(--ink)] focus:outline-none',
                  answer.length > MAX_ANSWER_LEN || currentFailedMsg
                    ? 'border-[var(--danger)] focus:border-[var(--danger)]'
                    : 'border-[var(--line)] focus:border-[var(--accent)]',
                )}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                {currentFailedMsg ? (
                  <span className="text-[var(--danger)] font-semibold">
                    {lang === 'zh' ? `未同步：${currentFailedMsg}` : `Unsynced: ${currentFailedMsg}`}
                  </span>
                ) : (
                  <span className="text-[var(--mute)]">
                {lang === 'zh' ? '上传照片只在本机保存。交卷前可单独授权识图。' : 'Photos stay local unless you enable transcription.'}
                  </span>
                )}
                <span
                  className={cn(
                    'font-mono',
                    answer.length > MAX_ANSWER_LEN ? 'font-bold text-[var(--danger)]' : 'text-[var(--mute)]',
                  )}
                >
                  {answer.length} / {MAX_ANSWER_LEN}
                </span>
              </div>
            </div>
          )}</DraftSlot>

          {/* Handwriting Photo Attachment */}
          <div className="flex flex-wrap items-center gap-3">
            <DropzoneField
              compact
              accept={{ 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'] }}
              maxSize={6 * 1024 * 1024}
              disabled={uploadingPhotoId === currentItem.item_id}
              onFiles={(files) => {
                if (files[0]) handleUploadAnswerPhoto(currentItem.item_id, files[0]);
              }}
              onReject={(msg) => toast.error(msg)}
              className="flex-1 min-w-[200px]"
            >
              <div className="flex items-center gap-2 text-sm text-[var(--mute)]">
                {uploadingPhotoId === currentItem.item_id ? (
                  <Loader2 className="size-4 animate-spin text-[var(--accent)]" />
                ) : (
                  <ImagePlus className="size-4 text-[var(--accent)]" />
                )}
                <span>
                  {currentItem.media_id
                    ? lang === 'zh' ? `已附手写答卷图 #${currentItem.media_id}（拖拽可替换）` : `Photo #${currentItem.media_id} attached`
                    : lang === 'zh' ? '拖拽或点击上传手写解题照片 (PNG/JPEG)' : 'Drop/click handwritten answer photo'}
                </span>
              </div>
            </DropzoneField>

            {currentItem.media_id ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setLightbox({
                      src: getMediaUrl(course, currentItem.media_id!),
                      alt: `Handwritten draft #${currentItem.media_id}`,
                    })
                  }
                  className="overflow-hidden rounded-lg border border-[var(--line)] cursor-zoom-in"
                >
                  <img
                    decoding="async"
                    loading="lazy"
                    src={getMediaUrl(course, currentItem.media_id)}
                    alt="Draft"
                    className="h-10 w-14 object-cover"
                  />
                </button>
                <button
                  type="button"
                  onClick={() => enqueueSave(currentItem.item_id, { media_id: null })}
                  className="rounded-lg border border-[var(--line)] px-2.5 py-1 text-[13px] text-[var(--danger)] hover:bg-[var(--danger-tint)] cursor-pointer"
                >
                  {lang === 'zh' ? '清除照片' : 'Clear'}
                </button>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="mock-flag-btn"
                onClick={() => enqueueSave(currentItem.item_id, { flagged: !currentItem.flagged })}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-sm font-medium cursor-pointer',
                  currentItem.flagged
                    ? 'border-[var(--warn)] bg-[var(--warn-tint)] text-[var(--warn)] font-semibold'
                    : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]',
                )}
              >
                <Flag className="size-3.5" />
                <span>{lang === 'zh' ? '标疑' : 'Flag'}</span>
              </button>
              <button
                type="button"
                data-testid="mock-guess-btn"
                onClick={() => enqueueSave(currentItem.item_id, { guessed: !currentItem.guessed })}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-sm font-medium cursor-pointer',
                  currentItem.guessed
                    ? 'border-[var(--danger)] bg-[var(--danger-tint)] text-[var(--danger)] font-semibold'
                    : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]',
                )}
              >
                <HelpCircle className="size-3.5" />
                <span>{lang === 'zh' ? '猜答' : 'Guessed'}</span>
              </button>
              <select
                value={currentItem.mistake_tag || ''}
                onChange={(e) =>
                  enqueueSave(currentItem.item_id, { mistake_tag: e.target.value as MistakeTag | '' })
                }
                className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-sm text-[var(--ink)]"
              >
                <option value="">{lang === 'zh' ? '预标错因（可选）' : 'Pre-tag mistake'}</option>
                {MISTAKE_TAGS.map((t) => (
                  <option key={t.tag} value={t.tag}>
                    {lang === 'zh' ? t.zh : t.en}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={activeIdx <= 0}
                onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-sm text-[var(--ink)] cursor-pointer disabled:opacity-40"
              >
                {lang === 'zh' ? '上一题' : 'Prev'}
              </button>
              <button
                type="button"
                disabled={activeIdx >= exam.items.length - 1}
                onClick={() => setActiveIdx((i) => Math.min(exam.items.length - 1, i + 1))}
                className="rounded-xl bg-[var(--solid)] px-3.5 py-1.5 text-sm font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-40"
              >
                {lang === 'zh' ? '下一题' : 'Next'}
              </button>
            </div>
          </div>

          <TimeWarning lang={lang} />
        </section>
      ) : null}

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
