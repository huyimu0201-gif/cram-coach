import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Copy,
  Download,
  FileSearch,
  Folder,
  FolderPlus,
  FolderSync,
  Loader2,
  Plus,
  RefreshCw,
  Scissors,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, ApiError, downloadSnapshot, restoreSnapshot } from '@/lib/api';
import { PAPER_ROLE_META } from '@/lib/i18n';
import { useOverlayLayer } from '@/lib/overlayStack';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import type {
  CoachMode,
  CourseInfo,
  CourseIssueItem,
  FolderInfo,
  IngestStats,
  Lang,
  MaterialTier,
  PaperSourceItem,
  PaperSplitItem,
  PaperSplitResult,
  TierPrediction,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { ExamDatePicker } from '@/components/ui/ExamDatePicker';
import { DropzoneField } from '@/components/ui/DropzoneField';
import { DataTable } from '@/components/ui/DataTable';
import { TraceCapsule } from '@/components/ui/TraceCapsule';
import { toast } from '@/components/ui/sonner';

export type ImportDrawerTab = 'import' | 'folders' | 'papers' | 'snapshot';

const ROLE_NAMES = {
  lecture: ['讲义', 'Lectures'], question_bank: ['题库', 'Question bank'],
  review: ['复习资料', 'Revision'], lab: ['实训案例', 'Labs'], other: ['其他', 'Other'],
};

const TIER_META: Record<MaterialTier, { zh: string; en: string; cls: string }> = {
  T0: { zh: 'T0 期末必会', en: 'T0 Final', cls: 'cc-tier-t0' },
  T1: { zh: 'T1 平时强化', en: 'T1 Practice', cls: 'cc-tier-t1' },
  T2: { zh: 'T2 基础参考', en: 'T2 Reference', cls: 'cc-tier-t2' },
};

interface SemesterPreview {
  documents: number;
  skipped_noise: number;
  oversize: number;
  courses: {
    course: string;
    selected: boolean;
    documents: number;
    skipped_noise: number;
    files?: TierPrediction[];
    roles: { name: string; role: keyof typeof ROLE_NAMES; documents: number }[];
  }[];
}

export function ImportDrawer({
  open,
  onClose,
  course,
  hasCourses,
  courseNames,
  initialTab = 'import',
  onImported,
  onSnapshotRestored,
  onRunIndexJob,
  lang,
}: {
  open: boolean;
  onClose: () => void;
  course: string;
  hasCourses: boolean;
  courseNames: string[];
  initialTab?: ImportDrawerTab;
  onImported: (courseName: string, stats?: IngestStats) => Promise<void>;
  onSnapshotRestored: () => Promise<void>;
  onRunIndexJob: (
    task: 'ingest' | 'sync' | 'index' | 'paper_split',
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: IngestStats & PaperSplitResult) => void,
  ) => Promise<(IngestStats & PaperSplitResult) | null>;
  lang: Lang;
}) {
  const { study } = useWorkspace();
  const fileTiers = useStore(study.fileTiers);
  const [tierBusyId, setTierBusyId] = useState<number | null>(null);
  const [tab, setTab] = useState<ImportDrawerTab>(initialTab);

  // Import form state — cleanly reset whenever drawer opens (fixes P1-01)
  const [name, setName] = useState('');
  const [folderPaths, setFolderPaths] = useState<string[]>(['']);
  const [indexMode, setIndexMode] = useState<'auto' | 'directory' | 'ai'>('auto');
  const [editCourseConfig, setEditCourseConfig] = useState(false);
  const [template, setTemplate] = useState<CourseInfo['template']>('stem_formula');
  const [mode, setMode] = useState<'closed' | 'open'>('closed');
  const [coachMode, setCoachMode] = useState<CoachMode>('strict');
  const [examDate, setExamDate] = useState('');
  const [dailyHours, setDailyHours] = useState(2);
  const [safeMode, setSafeMode] = useState(false);
  const [paperSource, setPaperSource] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [preview, setPreview] = useState<SemesterPreview | null>(null);
  const [scanning, setScanning] = useState(false);
  const scanId = useRef(0);
  useEffect(() => {
    scanId.current++;
    setPreview(null);
    setScanning(false);
  }, [open, folderPaths, safeMode]);

  // Bound folders & sync state
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [selectedFolderIds, setSelectedFolderIds] = useState<number[]>([]);
  const [verifyHash, setVerifyHash] = useState(false);
  const [issues, setIssues] = useState<CourseIssueItem[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [lastStats, setLastStats] = useState<IngestStats | null>(null);

  // Paper split state
  const [paperSources, setPaperSources] = useState<PaperSourceItem[]>([]);
  const [paperCandidates, setPaperCandidates] = useState<PaperSourceItem[]>([]);
  const [answerMap, setAnswerMap] = useState<Record<number, number | ''>>({});
  const [splitItems, setSplitItems] = useState<PaperSplitItem[]>([]);
  const [loadingPapers, setLoadingPapers] = useState(false);
  const [splitting, setSplitting] = useState(false);

  // Snapshot restore state
  const [snapScope, setSnapScope] = useState<'course' | 'all'>('course');
  const [snapReplace, setSnapReplace] = useState(false);
  const [snapFile, setSnapFile] = useState<File | null>(null);
  const [snapBusy, setSnapBusy] = useState(false);

  const isExistingCourse = !preview && courseNames.includes(name.trim());

  // P1-02: Clear folder selections whenever course changes
  useEffect(() => {
    setSelectedFolderIds([]);
    setPaperSources([]);
    setPaperCandidates([]);
    setSplitItems([]);
    setLastStats(null);
  }, [course]);

  const loadFolderMeta = useCallback(async () => {
    if (!course || !hasCourses) return;
    setLoadingFolders(true);
    try {
      const [fRes, iRes] = await Promise.all([
        apiPost<{ folders: FolderInfo[] }>('folders', { course }),
        apiPost<{ issues: CourseIssueItem[] }>('issues', { course }),
        study.refreshTiers(course).catch(() => []),
      ]);
      const list = fRes.folders ?? [];
      setFolders(list);
      // P1-02: Prune any stale folder IDs not belonging to current course
      const validIds = new Set(list.map((f) => f.id));
      setSelectedFolderIds((prev) => prev.filter((id) => validIds.has(id)));
      setIssues(iRes.issues ?? []);
    } catch {
      setFolders([]);
      setSelectedFolderIds([]);
      setIssues([]);
    } finally {
      setLoadingFolders(false);
    }
  }, [course, hasCourses]);

  const loadPaperMeta = useCallback(async () => {
    if (!course || !hasCourses) return;
    setLoadingPapers(true);
    try {
      const res = await apiPost<{
        sources: PaperSourceItem[];
        paper_candidates: PaperSourceItem[];
      }>('paper_sources', { course });
      setPaperSources(res.sources ?? []);
      setPaperCandidates(res.paper_candidates ?? []);
      const defaults: Record<number, number | ''> = {};
      for (const s of res.sources ?? []) {
        if (s.answer_file_id) defaults[s.file_id] = s.answer_file_id;
      }
      setAnswerMap((prev) => ({ ...defaults, ...prev }));
    } catch {
      setPaperSources([]);
      setPaperCandidates([]);
    } finally {
      setLoadingPapers(false);
    }
  }, [course, hasCourses]);

  // P1-01: Reset import form cleanly whenever drawer opens
  useEffect(() => {
    if (!open) return;
    setName('');
    setFolderPaths(['']);
    setIndexMode('auto');
    setEditCourseConfig(false);
    setSafeMode(false);
    setPaperSource(false);
    setSnapFile(null);
    setSnapReplace(false);
    setTab(hasCourses ? initialTab : 'import');
    if (hasCourses && course) {
      loadFolderMeta();
      loadPaperMeta();
    }
  }, [open, hasCourses, course, initialTab, loadFolderMeta, loadPaperMeta]);

  const parsePaths = () =>
    Array.from(
      new Set(
        folderPaths
          .flatMap((p) => p.split(/\r?\n/))
          .map((p) => p.trim())
          .filter(Boolean),
      ),
    );

  const scanSemester = async () => {
    const run = ++scanId.current;
    setScanning(true);
    try {
      const result = await apiPost<SemesterPreview>('ingest_preview', { path: parsePaths()[0], safe: safeMode });
      if (run !== scanId.current) return;
      setPaperSource(false);
      setPreview({
        ...result,
        courses: result.courses.map(c => ({ ...c, selected: c.selected && !courseNames.includes(c.course) })),
      });
    } catch (err) {
      if (run === scanId.current) toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      if (run === scanId.current) setScanning(false);
    }
  };

  const showSkipped = (stats: IngestStats) => {
    if (stats.missing_adapter) {
      toast.warning(lang === 'zh'
        ? `${stats.missing_adapter} 份文档缺少本机转换器。旧版 Word / PowerPoint 可先转为 DOCX / PPTX。`
        : `${stats.missing_adapter} document(s) need a local reader. Try DOCX or PPTX.`);
    }
    if (stats.skipped_noise) toast.info(lang === 'zh'
      ? `已跳过 ${stats.skipped_noise} 项噪音` : `Skipped ${stats.skipped_noise} noise entries`);
  };

  const selected = preview?.courses.filter(c => c.selected && !courseNames.includes(c.course)) ?? [];
  const importSemester = async () => {
    if (!selected.length || submitting) return;
    const [root] = parsePaths();
    setSubmitting(true);
    onClose();
    const successes: string[] = [];
    let candidates = 0;
    try {
      for (const { course: candidate } of selected) {
        const result = await onRunIndexJob('ingest', {
          course: candidate, path: root + '/' + candidate, new_only: true,
          template, safe: safeMode, index_mode: indexMode, mode, coach_mode: coachMode,
          daily_hours: dailyHours, ...(examDate ? { exam_date: examDate } : {}),
        }, (lang === 'zh' ? '批量导入 · ' : 'Import · ') + candidate);
        if (!result) break;
        if (result.error) {
          toast.error(candidate + ' · ' + result.error);
          continue;
        }
        showSkipped(result);
        if (result.warning) toast.warning(result.warning);
        candidates += result.paper_candidates?.length ?? 0;
        successes.push(candidate);
      }
      const summary = successes.length + ' / ' + selected.length;
      toast.info(lang === 'zh' ? '已导入课程 ' + summary : 'Courses imported ' + summary);
      if (candidates) toast.warning(lang === 'zh'
        ? `请在各课的真题拆卷页确认 ${candidates} 份候选卷` : `Review ${candidates} candidate papers by course`);
      if (successes.length) await onImported(successes[0]);
    } finally {
      setSubmitting(false);
    }
  };

  const handleImport = async () => {
    if (preview) return importSemester();
    const targetName = name.trim();
    if (!targetName) {
      toast.error(lang === 'zh' ? '请填写课程名称' : 'Enter a course name');
      return;
    }
    const paths = parsePaths();
    const appendingExisting = courseNames.includes(targetName);

    // P1-01: Only send course configuration fields when creating a new course
    // or when the user explicitly checks "editCourseConfig".
    const setupFields: Record<string, unknown> =
      !appendingExisting || editCourseConfig
        ? {
            template,
            mode,
            coach_mode: coachMode,
            daily_hours: dailyHours,
            ...(examDate ? { exam_date: examDate } : {}),
          }
        : {};

    if (paths.length === 0) {
      setSubmitting(true);
      try {
        await apiPost('setup', { course: targetName, ...setupFields });
        toast.success(lang === 'zh' ? '课程配置已保存' : 'Course saved');
        await onImported(targetName);
        onClose();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const ingestPayload: Record<string, unknown> = {
      course: targetName,
      ...setupFields,
      index_mode: indexMode,
      safe: safeMode,
      paper_source: !safeMode && paperSource,
      ...(paths.length === 1 ? { path: paths[0] } : { paths }),
    };

    if (indexMode === 'directory' && !(paperSource && !safeMode)) {
      setSubmitting(true);
      try {
        const stats = await apiPost<IngestStats>('ingest', ingestPayload);
        setLastStats(stats);
        showSkipped(stats);
        playSound('crystal');
        if (stats.paper_candidates?.length) {
          toast.warning(
            lang === 'zh'
              ? `目录建树完成，检测到 ${stats.paper_candidates.length} 份疑似真题，请前往「真题拆卷」确认`
              : `Indexed; found ${stats.paper_candidates.length} candidate paper(s)`,
          );
        } else {
          toast.success(
            lang === 'zh'
              ? `目录极速建树完成 · ${stats.pages} 页 · ${stats.questions} 题`
              : `Directory indexed · ${stats.pages} pages · ${stats.questions} questions`,
          );
        }
        await onImported(targetName, stats);
        onClose();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    playSound('uplink');
    onClose();
    await onRunIndexJob(
      'ingest',
      ingestPayload,
      lang === 'zh' ? `导入并分章 (${indexMode}) · ${targetName}` : `Ingesting (${indexMode}) · ${targetName}`,
      async (res) => {
        if (res?.error) {
          toast.error(res.error);
          return;
        }
        setLastStats(res);
        showSkipped(res);
        playSound('crystal', true);
        if (res.warning) toast.warning(res.warning);
        if (res.paper_candidates?.length) {
          toast.warning(
            lang === 'zh'
              ? `检测到 ${res.paper_candidates.length} 份疑似真题，请在「来源与真题拆卷」中确认拆分`
              : `${res.paper_candidates.length} candidate paper(s) awaiting confirmation`,
          );
        } else {
          toast.success(
            lang === 'zh'
              ? `导入完成 · ${res.pages ?? 0} 页 · ${res.questions ?? 0} 题`
              : `Ingest complete · ${res.pages ?? 0} pages · ${res.questions ?? 0} questions`,
          );
        }
        await onImported(targetName, res);
      },
    );
  };

  const handleSync = async () => {
    if (!course) return;
    // P1-02: Filter folder_ids strictly against current course bound folders
    const validIds = new Set(folders.map((f) => f.id));
    const safeSelected = selectedFolderIds.filter((id) => validIds.has(id));
    const payload: Record<string, unknown> = {
      course,
      verify_hash: verifyHash,
      index_mode: indexMode,
      ...(safeSelected.length > 0 ? { folder_ids: safeSelected } : {}),
    };
    playSound('uplink');
    onClose();
    await onRunIndexJob(
      'sync',
      payload,
      lang === 'zh' ? `增量同步 · ${course}` : `Syncing · ${course}`,
      async (res) => {
        if (res?.error) {
          toast.error(res.error);
          return;
        }
        setLastStats(res);
        playSound('crystal', true);
        // P1-08: Explicitly surface offline/missing folders warning
        if ((res.missing_folders ?? 0) > 0) {
          toast.warning(
            lang === 'zh'
              ? `部分来源目录不可用 (${res.missing_folders} 个缺失)，已保留最后有效内容`
              : `${res.missing_folders} folder(s) offline — retained last valid content`,
          );
        } else if (res.warning) {
          toast.warning(res.warning);
        } else {
          toast.success(
            lang === 'zh'
              ? `同步完成 · 更新 ${res.updated ?? 0} · 未变 ${res.unchanged ?? 0}`
              : `Synced · ${res.updated ?? 0} updated · ${res.unchanged ?? 0} unchanged`,
          );
        }
        if (res.new_t0_detected) {
          void study.refreshTiers(course).catch(() => {});
          void study.refreshMastery(course).catch(() => {});
          toast.info(
            lang === 'zh'
              ? '检出新增 T0 期末必会资料，已自动刷新优先复习列表'
              : 'New T0 final-review material detected — priority list refreshed',
          );
        }
        if (res.paper_candidates?.length) {
          toast.info(
            lang === 'zh'
              ? `发现 ${res.paper_candidates.length} 份疑似真题，可在「真题拆卷」中确认`
              : `${res.paper_candidates.length} candidate paper(s) detected`,
          );
        }
        await onImported(course, res);
      },
    );
  };

  const handleReindex = async () => {
    if (!course) return;
    playSound('uplink');
    onClose();
    await onRunIndexJob(
      'index',
      { course, index_mode: indexMode },
      lang === 'zh' ? `重新分章 (${indexMode}) · ${course}` : `Re-indexing (${indexMode}) · ${course}`,
      async (res) => {
        if (res?.error) {
          toast.error(res.error);
          return;
        }
        playSound('crystal', true);
        if (res.warning || res.index?.warning) {
          toast.warning(res.warning || res.index?.warning || '');
        }
        toast.success(
          lang === 'zh'
            ? `分章完成 · 生成 ${res.index?.concepts ?? 0} 个考点`
            : `Indexed ${res.index?.concepts ?? 0} concepts`,
        );
        await onImported(course, res);
      },
    );
  };

  const handleSplitPaper = async (fileId?: number) => {
    if (!course || splitting) return;
    setSplitting(true);
    const answerFileId = fileId ? answerMap[fileId] : undefined;
    const payload: Record<string, unknown> = {
      course,
      index_mode: indexMode,
      ...(fileId ? { file_id: fileId } : {}),
      ...(answerFileId ? { answer_file_id: answerFileId } : {}),
    };
    try {
      const res = await onRunIndexJob(
        'paper_split',
        payload,
        fileId
          ? lang === 'zh' ? `真题拆卷 #${fileId} · ${course}` : `Splitting paper #${fileId}`
          : lang === 'zh' ? `批量拆卷 · ${course}` : `Splitting all papers`,
      );
      if (!res) return;
      if (res.error) {
        toast.error(res.error);
        return;
      }
      if (res.warning) toast.warning(res.warning);
      setSplitItems(res.items ?? res.paper_split?.items ?? []);
      setLastStats(res);
      playSound('crystal', true);
      toast.success(
        lang === 'zh'
          ? `拆卷完成 · 新增 ${res.new_questions ?? 0} 题（答案已严格隔离）`
          : `Split complete · ${res.new_questions ?? 0} new question(s)`,
      );
      await loadPaperMeta();
      await onImported(course, res);
    } finally {
      setSplitting(false);
    }
  };

  const handleExportSnapshot = async (scope: 'course' | 'all') => {
    setSnapBusy(true);
    try {
      await downloadSnapshot(scope === 'course' ? course : undefined);
      toast.success(
        scope === 'course'
          ? lang === 'zh' ? `已导出「${course}」单课快照` : 'Course snapshot exported'
          : lang === 'zh' ? '已导出整库快照' : 'Full library snapshot exported',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapBusy(false);
    }
  };

  const handleRestoreSnapshot = async () => {
    if (!snapFile) {
      toast.error(lang === 'zh' ? '请先拖入或选择快照 ZIP 文件' : 'Select a snapshot ZIP file');
      return;
    }
    setSnapBusy(true);
    try {
      const res = await restoreSnapshot(snapFile, {
        course: snapScope === 'course' ? course : undefined,
        replace: snapReplace,
      });
      playSound('crystal');
      toast.success(
        lang === 'zh'
          ? `快照恢复成功（媒体 ${res.media} 项${res.remapped ? '，已重映射冲突 ID' : ''}）`
          : `Snapshot restored (${res.media} media${res.remapped ? ', remapped IDs' : ''})`,
      );
      setSnapFile(null);
      await onSnapshotRestored();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast.error(
          lang === 'zh'
            ? '当前仍有运行中的后台任务 (409 jobs_active)，请等待结束或取消后再恢复'
            : 'Background jobs active (409) — wait or cancel before restoring',
        );
      } else {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSnapBusy(false);
    }
  };

  const toggleFolderId = (id: number) => {
    setSelectedFolderIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const splitColumns = useMemo<ColumnDef<PaperSplitItem, unknown>[]>(
    () => [
      {
        accessorKey: 'number',
        header: lang === 'zh' ? '题号' : 'No.',
        cell: (info) => <span className="font-mono font-bold">{String(info.getValue())}</span>,
      },
      {
        accessorKey: 'points',
        header: lang === 'zh' ? '分值' : 'Pts',
        cell: (info) => {
          const v = info.getValue() as number | null;
          return <span className="font-mono">{v !== null ? v : '—'}</span>;
        },
      },
      {
        accessorKey: 'has_answer',
        header: lang === 'zh' ? '答案隔离' : 'Answer',
        cell: (info) =>
          info.getValue() ? (
            <span className="cc-badge-good rounded-full px-2 py-0.5 text-[10px] font-semibold">
              {lang === 'zh' ? '已配对隔离' : 'Paired'}
            </span>
          ) : (
            <span className="rounded-full bg-[var(--side)] px-2 py-0.5 text-[10px] text-[var(--mute)]">
              {lang === 'zh' ? '无答案' : 'None'}
            </span>
          ),
      },
      {
        accessorKey: 'page_id',
        header: lang === 'zh' ? '页 ID' : 'Page ID',
        cell: (info) => <span className="font-mono text-[var(--mute)]">#{String(info.getValue())}</span>,
      },
    ],
    [lang],
  );

  const answerOptions = paperSources.filter((s) => s.role === 'answer' || s.role === 'candidate' || s.role === 'document');

  return (
    <VaulDrawerShell
      open={open}
      onClose={onClose}
      overlayId="import-drawer"
      testId="import-drawer"
      maxWidthClass="max-w-2xl"
      panelClassName="pt-20 sm:pt-24"
    >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <FolderPlus className="size-4 text-[var(--accent)]" />
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '资料导入、真题拆卷与快照迁移' : 'Import, Papers & Snapshots'}
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            {hasCourses ? (
              <div className="flex flex-wrap items-center gap-1 border-b border-[var(--line)] bg-[var(--side)]/40 px-5 py-2">
                {(
                  [
                    ['import', lang === 'zh' ? '新建/追加' : 'Import'],
                    ['folders', lang === 'zh' ? `来源 (${folders.length})` : `Sources (${folders.length})`],
                    [
                      'papers',
                      lang === 'zh'
                        ? `真题拆卷${paperCandidates.length > 0 ? ` (${paperCandidates.length})` : ''}`
                        : `Papers${paperCandidates.length > 0 ? ` (${paperCandidates.length})` : ''}`,
                    ],
                    ['snapshot', lang === 'zh' ? '快照迁移' : 'Snapshots'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    data-testid={`import-tab-${key}`}
                    onClick={() => {
                      setTab(key);
                      if (key === 'folders') loadFolderMeta();
                      if (key === 'papers') loadPaperMeta();
                    }}
                    className={cn(
                      'rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                      tab === key
                        ? 'bg-[var(--card)] text-[var(--accent)] shadow-xs'
                        : 'text-[var(--mute)] hover:text-[var(--ink)]',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}

            {tab === 'import' ? (
              <>
                <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                  <div className="space-y-1" hidden={Boolean(preview)}>
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '课程名称' : 'Course Name'}
                      </span>
                      {hasCourses && course ? (
                        <button
                          type="button"
                          onClick={() => {
                            setName(course);
                            setEditCourseConfig(false);
                          }}
                          className="text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {lang === 'zh' ? `追加至当前课程 (${course})` : `Append to ${course}`}
                        </button>
                      ) : null}
                    </div>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Linear Algebra"
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>

                  {/* Multi-folder paths */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--ink)]">
                        {lang === 'zh'
                          ? '本地文件夹路径（支持多个，留空仅建课）'
                          : 'Local Folder Paths (supports multiple)'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setFolderPaths((prev) => [...prev, ''])}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        <Plus className="size-3" />
                        <span>{lang === 'zh' ? '添加目录' : 'Add'}</span>
                      </button>
                    </div>
                    <div className="space-y-2">
                      {folderPaths.map((p, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={p}
                            onChange={(e) =>
                              setFolderPaths((prev) =>
                                prev.map((item, i) => (i === idx ? e.target.value : item)),
                              )
                            }
                            placeholder={idx === 0 ? 'lectures' : 'papers'}
                            className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                          />
                          {folderPaths.length > 1 ? (
                            <button
                              type="button"
                              onClick={() =>
                                setFolderPaths((prev) => prev.filter((_, i) => i !== idx))
                              }
                              title={lang === 'zh' ? '移除' : 'Remove'}
                              className="shrink-0 rounded-lg p-2 text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--danger)] cursor-pointer"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>

                  <button type="button" data-testid="semester-preview"
                    disabled={scanning || submitting || parsePaths().length !== 1}
                    onClick={() => preview ? setPreview(null) : scanSemester()}
                    className="inline-flex items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--tint)] px-3 py-2 font-semibold text-[var(--accent)] disabled:opacity-50 cursor-pointer">
                    {scanning ? <Loader2 className="size-4 animate-spin" /> : <FileSearch className="size-4" />}
                    {preview ? lang === 'zh' ? '返回单课导入' : 'Back to single course'
                      : lang === 'zh' ? '预览学期目录并批量建课' : 'Preview semester folder'}
                  </button>
                  {preview && (
                    <section data-testid="semester-courses" className="space-y-2 rounded-xl border border-[var(--line)] p-3">
                      <strong>{lang === 'zh'
                        ? `${preview.courses.length} 门候选课 · ${preview.documents} 份文档 · 跳过 ${preview.skipped_noise} 项噪音 · 超限 ${preview.oversize}`
                        : `${preview.courses.length} courses · ${preview.documents} files · ${preview.skipped_noise} skipped · ${preview.oversize} oversize`}</strong>
                      <div className="max-h-64 divide-y divide-[var(--line)] overflow-y-auto">
                        {preview.courses.map((item, idx) => {
                          const existing = courseNames.includes(item.course);
                          return (
                            <label key={item.course} className="flex cursor-pointer items-start gap-2 py-2">
                              <input type="checkbox" checked={!existing && item.selected}
                                disabled={existing || !item.documents}
                                onChange={() => setPreview({ ...preview, courses: preview.courses.map((v, i) =>
                                  idx === i ? { ...v, selected: !v.selected } : v) })} />
                              <div className="min-w-0 break-words">
                                <strong>{item.course}</strong>
                                <span className="ml-2 text-[var(--mute)]">{existing ? lang === 'zh' ? '已有同名课程' : 'Already exists'
                                  : lang === 'zh' ? `${item.documents} 份文档 · 跳过 ${item.skipped_noise}` : `${item.documents} files · ${item.skipped_noise} skipped`}</span>
                                {item.roles.map(r => <p key={r.name} className="mt-1 text-[11px] text-[var(--mute)]">
                                  {ROLE_NAMES[r.role][lang === 'zh' ? 0 : 1]} · {r.name} ({r.documents})
                                </p>)}
                                {item.files?.length ? (
                                  <div className="mt-1.5 flex flex-wrap gap-1">
                                    {item.files.slice(0, 5).map((f) => {
                                      const tm = TIER_META[f.tier] ?? TIER_META.T2;
                                      return (
                                        <span
                                          key={f.path}
                                          title={`${f.path} (${f.reason})`}
                                          className={cn('inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold', tm.cls)}
                                        >
                                          <span>{f.tier}</span>
                                          <span className="max-w-[110px] truncate opacity-85">{f.path.split(/[\\/]/).pop()}</span>
                                        </span>
                                      );
                                    })}
                                    {item.files.length > 5 ? (
                                      <span className="text-[9px] text-[var(--mute)] self-center">+{item.files.length - 5}</span>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {/* Index Mode: auto | directory | ai */}
                  <div className="space-y-1.5">
                    <span className="font-semibold text-[var(--ink)]">
                      {lang === 'zh' ? '分章索引模式 (index_mode)' : 'Index Mode'}
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          ['auto', '自动分章', '本地规则 Map/Reduce', 'Auto', 'Local rules'],
                          ['directory', '目录建树', '零模型即时建树', 'Directory', 'Instant tree'],
                          ['ai', 'AI 分章', '调用索引角色模型', 'AI Index', 'Uses index model'],
                        ] as const
                      ).map(([val, zh, zhSub, en, enSub]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setIndexMode(val)}
                          className={cn(
                            'rounded-xl border p-2.5 text-left transition-all cursor-pointer',
                            indexMode === val
                              ? 'border-[var(--accent)] bg-[var(--tint)]/70'
                              : 'border-[var(--line)] bg-[var(--paper)] hover:border-[var(--line-strong)]',
                          )}
                        >
                          <div className="font-semibold text-[var(--ink)]">{lang === 'zh' ? zh : en}</div>
                          <div className="mt-0.5 text-[10px] text-[var(--mute)]">{lang === 'zh' ? zhSub : enSub}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-4">
                    <label className="flex items-center gap-2 text-[var(--mute)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={safeMode}
                        onChange={(e) => {
                          setSafeMode(e.target.checked);
                          if (e.target.checked) setPaperSource(false);
                        }}
                      />
                      <span>{lang === 'zh' ? '安全纯文本 (safe · md/txt)' : 'Safe text-only (md/txt)'}</span>
                    </label>

                    <label
                      className={cn(
                        'flex items-center gap-2 cursor-pointer',
                        safeMode ? 'opacity-40 cursor-not-allowed text-[var(--mute)]' : 'text-[var(--ink)]',
                      )}
                    >
                      <input
                        type="checkbox"
                        disabled={safeMode || Boolean(preview)}
                        checked={!safeMode && paperSource}
                        onChange={(e) => setPaperSource(e.target.checked)}
                      />
                      <span>{lang === 'zh' ? '标记为真题目录 (paper_source)' : 'Mark as past-paper folder'}</span>
                    </label>
                  </div>

                  {/* P1-01: Only show course setup overrides when creating new or explicitly opted in */}
                  {isExistingCourse ? (
                    <label className="flex items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)]/60 p-2.5 text-[11px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editCourseConfig}
                        onChange={(e) => setEditCourseConfig(e.target.checked)}
                      />
                      <span>
                        {lang === 'zh'
                          ? `同时修改「${name.trim()}」既有课程配置（不勾选将完整保留原设定）`
                          : `Also update existing settings for ${name.trim()}`}
                      </span>
                    </label>
                  ) : null}

                  {!isExistingCourse || editCourseConfig ? (
                    <div className="grid grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-[var(--mute)]">{lang === 'zh' ? '学科模板' : 'Template'}</span>
                        <select
                          value={template}
                          onChange={(e) => setTemplate(e.target.value as CourseInfo['template'])}
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                        >
                          <option value="stem_formula">{lang === 'zh' ? '理工公式' : 'STEM Formula'}</option>
                          <option value="domain_anchor">{lang === 'zh' ? '人文规则' : 'Domain Anchor'}</option>
                          <option value="cybersec_ops">{lang === 'zh' ? '网安 / CS 实务' : 'Cybersecurity / CS'}</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="text-[var(--mute)]">{lang === 'zh' ? '考试形式' : 'Exam Mode'}</span>
                        <select
                          value={mode}
                          onChange={(e) => setMode(e.target.value as 'closed' | 'open')}
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                        >
                          <option value="closed">{lang === 'zh' ? '闭卷' : 'Closed'}</option>
                          <option value="open">{lang === 'zh' ? '开卷' : 'Open'}</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="text-[var(--mute)]">{lang === 'zh' ? '私教模式' : 'Coach Mode'}</span>
                        <select
                          value={coachMode}
                          onChange={(e) => setCoachMode(e.target.value as CoachMode)}
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                        >
                          <option value="strict">{lang === 'zh' ? '严师闯关 (strict)' : 'Strict'}</option>
                          <option value="free">{lang === 'zh' ? '自由探索 (free)' : 'Free'}</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="text-[var(--mute)]">{lang === 'zh' ? '每日小时数' : 'Daily Hours'}</span>
                        <input
                          type="number"
                          min={0.5}
                          max={24}
                          step={0.5}
                          value={dailyHours}
                          onChange={(e) => setDailyHours(Number(e.target.value) || 2)}
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                        />
                      </label>

                      <div className="col-span-2 space-y-1">
                        <span className="text-[var(--mute)]">{lang === 'zh' ? '考试日期（可选）' : 'Exam Date (optional)'}</span>
                        <ExamDatePicker value={examDate} onChange={setExamDate} lang={lang} />
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="flex justify-end gap-2 border-t border-[var(--line)] px-5 py-3.5">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
                  >
                    {lang === 'zh' ? '取消' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    data-testid="import-submit-btn"
                    disabled={submitting || scanning || (Boolean(preview) && !selected.length)}
                    onClick={handleImport}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
                  >
                    {submitting ? <Loader2 className="size-3.5 animate-spin" /> : null}
                    <span>
                      {preview ? lang === 'zh' ? `导入选中的 ${selected.length} 门课` : `Import ${selected.length} selected`
                        : parsePaths().length > 0 && (indexMode !== 'directory' || (paperSource && !safeMode))
                        ? lang === 'zh'
                          ? '启动后台导入'
                          : 'Start Background Ingest'
                        : lang === 'zh'
                          ? '确认导入'
                          : 'Confirm'}
                    </span>
                  </button>
                </div>
              </>
            ) : tab === 'folders' ? (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? `当前课程「${course}」已绑定目录` : `Bound Folders for ${course}`}
                  </span>
                  <button
                    type="button"
                    onClick={loadFolderMeta}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    <RefreshCw className="size-3" />
                    <span>{lang === 'zh' ? '刷新' : 'Refresh'}</span>
                  </button>
                </div>

                {loadingFolders ? (
                  <div className="flex items-center justify-center py-8 text-[var(--mute)]">
                    <Loader2 className="size-4 animate-spin mr-2" />
                    <span>{lang === 'zh' ? '加载来源列表...' : 'Loading folders...'}</span>
                  </div>
                ) : folders.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--line)] p-6 text-center text-[var(--mute)]">
                    {lang === 'zh'
                      ? '当前课程暂无已绑定目录（如示例课程）。可切换至「新建/追加」添加目录。'
                      : 'No bound folders yet for this course.'}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {folders.map((f) => {
                      const checked = selectedFolderIds.includes(f.id);
                      return (
                        <label
                          key={f.id}
                          className={cn(
                            'flex items-center justify-between gap-2 rounded-xl border p-3 cursor-pointer transition-colors',
                            checked
                              ? 'border-[var(--accent)] bg-[var(--tint)]/45'
                              : 'border-[var(--line)] bg-[var(--paper)]/75 hover:border-[var(--line-strong)]',
                          )}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleFolderId(f.id)}
                            />
                            <Folder className="size-4 shrink-0 text-[var(--accent)]" />
                            <div className="min-w-0">
                              <div className="truncate font-semibold text-[var(--ink)]">{f.name}</div>
                              <div className="text-[11px] text-[var(--mute)]">
                                {lang === 'zh' ? `${f.files} 个文件` : `${f.files} files`}
                              </div>
                            </div>
                          </div>
                          {f.safe ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--good-tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--good)] shrink-0">
                              <Shield className="size-3" />
                              safe
                            </span>
                          ) : null}
                        </label>
                      );
                    })}
                    <p className="text-[11px] text-[var(--mute)]">
                      {selectedFolderIds.length > 0
                        ? lang === 'zh'
                          ? `将仅同步选中的 ${selectedFolderIds.length} 个目录`
                          : `Will sync ${selectedFolderIds.length} selected folder(s)`
                        : lang === 'zh'
                          ? '未勾选时默认同步本课全部来源目录'
                          : 'Syncs all bound folders when none selected'}
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--line)] bg-[var(--paper)]/60 p-3">
                  <label className="flex items-center gap-2 text-[var(--ink)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={verifyHash}
                      onChange={(e) => setVerifyHash(e.target.checked)}
                    />
                    <span>{lang === 'zh' ? '强制核对 SHA-256 (verify_hash)' : 'Verify SHA-256 hashes'}</span>
                  </label>
                  <select
                    aria-label="sync index mode"
                    value={indexMode}
                    onChange={(e) => setIndexMode(e.target.value as 'auto' | 'directory' | 'ai')}
                    className="ml-auto rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px]"
                  >
                    <option value="auto">index: auto</option>
                    <option value="directory">index: directory</option>
                    <option value="ai">index: ai</option>
                  </select>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="sync-start-btn"
                    disabled={folders.length === 0}
                    onClick={handleSync}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2.5 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                  >
                    <FolderSync className="size-3.5" />
                    <span>{lang === 'zh' ? '后台增量同步' : 'Incremental Sync'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="reindex-start-btn"
                    onClick={handleReindex}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-2.5 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    <RefreshCw className="size-3.5 text-[var(--accent)]" />
                    <span>{lang === 'zh' ? '重试分章' : 'Re-index'}</span>
                  </button>
                </div>

                {lastStats ? (
                  <div
                    className={cn(
                      'rounded-2xl border p-3 space-y-1.5',
                      (lastStats.missing_folders ?? 0) > 0
                        ? 'border-[var(--warn)]/45 bg-[var(--warn-tint)]/55'
                        : 'border-[var(--good)]/35 bg-[var(--good-tint)]/45',
                    )}
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                      {(lastStats.missing_folders ?? 0) > 0 ? (
                        <AlertTriangle className="size-3.5 text-[var(--warn)]" />
                      ) : (
                        <CheckCircle2 className="size-3.5 text-[var(--good)]" />
                      )}
                      <span>
                        {(lastStats.missing_folders ?? 0) > 0
                          ? lang === 'zh'
                            ? `部分来源离线 (${lastStats.missing_folders} 个缺失)`
                            : `Partial sync (${lastStats.missing_folders} offline)`
                          : lang === 'zh'
                            ? '最近一次任务统计'
                            : 'Last Task Stats'}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 font-mono text-[11px] text-[var(--ink)]">
                      <span>files: {lastStats.files}</span>
                      <span>pages: {lastStats.pages}</span>
                      <span>q: {lastStats.questions}</span>
                      <span>upd: {lastStats.updated}</span>
                      <span>same: {lastStats.unchanged}</span>
                      <span>ocr: {lastStats.ocr}</span>
                      <span>{lang === 'zh' ? '跳过噪音' : 'Skipped'} {lastStats.skipped_noise ?? 0}</span>
                      <span>{lang === 'zh' ? '缺少转换器' : 'Missing reader'} {lastStats.missing_adapter ?? 0}</span>
                      {(lastStats.missing_folders ?? 0) > 0 ? (
                        <span className="font-bold text-[var(--warn)]">
                          missing: {lastStats.missing_folders}
                        </span>
                      ) : null}
                    </div>
                    <TraceCapsule trace={lastStats.trace} lang={lang} />
                  </div>
                ) : null}

                {fileTiers.length > 0 ? (
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3 space-y-2" data-testid="file-tiers-panel">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '资料三档优先级（一键置顶 / 降档）' : 'Material Tiers (T0 / T1 / T2)'}
                      </span>
                      <span className="text-[10px] text-[var(--mute)]">{fileTiers.length} files</span>
                    </div>
                    <div className="max-h-56 overflow-y-auto space-y-1.5">
                      {fileTiers.map((ft) => (
                        <div
                          key={ft.file_id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)]/80 bg-[var(--card)] px-2.5 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-[11px] text-[var(--ink)]" title={ft.path}>
                              {ft.path}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--mute)]">
                              <span className={cn('rounded-full px-1.5 py-0.2 font-semibold', TIER_META[ft.tier].cls)}>
                                {lang === 'zh' ? TIER_META[ft.tier].zh : TIER_META[ft.tier].en}
                              </span>
                              <span>
                                {ft.source === 'manual'
                                  ? lang === 'zh' ? '手动锁定' : 'Manual'
                                  : ft.source === 'ai'
                                    ? 'AI'
                                    : lang === 'zh' ? '规则' : 'Rule'}
                              </span>
                            </div>
                          </div>
                          <div className="inline-flex shrink-0 rounded-lg border border-[var(--line)] bg-[var(--side)] p-0.5 text-[10px]">
                            {(['T0', 'T1', 'T2'] as const).map((tier) => {
                              const active = ft.tier === tier;
                              return (
                                <button
                                  key={tier}
                                  type="button"
                                  disabled={tierBusyId === ft.file_id}
                                  onClick={async () => {
                                    if (active) return;
                                    setTierBusyId(ft.file_id);
                                    try {
                                      await study.setFileTier(course, ft.file_id, tier);
                                      playSound('snap');
                                      toast.success(
                                        lang === 'zh'
                                          ? `已设为 ${TIER_META[tier].zh}`
                                          : `Updated to ${tier}`,
                                      );
                                    } catch (err) {
                                      toast.error(err instanceof Error ? err.message : String(err));
                                    } finally {
                                      setTierBusyId(null);
                                    }
                                  }}
                                  className={cn(
                                    'rounded-md px-2 py-0.5 font-semibold cursor-pointer transition-colors disabled:opacity-50',
                                    active
                                      ? TIER_META[tier].cls
                                      : 'text-[var(--mute)] hover:text-[var(--ink)]',
                                  )}
                                >
                                  {tier}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {issues.length > 0 ? (
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3 space-y-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--warn)]">
                      <AlertTriangle className="size-3.5" />
                      <span>
                        {lang === 'zh' ? `导入异常台账 (${issues.length})` : `Import Issues (${issues.length})`}
                      </span>
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {issues.map((it, idx) => (
                        <div key={idx} className="flex justify-between gap-2 text-[11px]">
                          <span className="truncate font-mono text-[var(--ink)]">{it.path}</span>
                          <span className="shrink-0 text-[var(--mute)]">{it.reason}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : tab === 'papers' ? (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-[var(--ink)] flex items-center gap-1.5">
                      <FileSearch className="size-4 text-[var(--accent)]" />
                      <span>{lang === 'zh' ? '真题源识别与隔离拆卷' : 'Past-Paper Detection & Split'}</span>
                    </div>
                    <p className="text-[11px] text-[var(--mute)] mt-0.5">
                      {lang === 'zh'
                        ? '疑似真题默认隔离，避免答案页提前泄露。确认后可配对答案卷并执行 paper_split。'
                        : 'Candidate papers stay sealed until confirmed for isolated splitting.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={loadPaperMeta}
                      className="rounded-lg border border-[var(--line)] px-2.5 py-1 text-[11px] cursor-pointer"
                    >
                      <RefreshCw className="size-3" />
                    </button>
                    <button
                      type="button"
                      disabled={splitting || paperSources.filter((s) => s.role === 'paper').length === 0}
                      onClick={() => handleSplitPaper()}
                      className="inline-flex items-center gap-1 rounded-xl bg-[var(--solid)] px-3 py-1.5 text-[11px] font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                    >
                      {splitting ? <Loader2 className="size-3 animate-spin" /> : <Scissors className="size-3" />}
                      <span>{lang === 'zh' ? '拆全部已标记卷' : 'Split All'}</span>
                    </button>
                  </div>
                </div>

                {loadingPapers ? (
                  <div className="flex items-center justify-center py-8 text-[var(--mute)]">
                    <Loader2 className="size-4 animate-spin mr-2" />
                  </div>
                ) : paperSources.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--line)] p-6 text-center text-[var(--mute)]">
                    {lang === 'zh' ? '当前课程暂无 PDF/文件来源。' : 'No source files yet.'}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {paperSources.map((src) => {
                      const roleMeta = PAPER_ROLE_META[src.role] ?? { zh: src.role, en: src.role };
                      const canSplit = src.role === 'candidate' || src.role === 'paper' || src.role === 'document';
                      return (
                        <div
                          key={src.file_id}
                          className={cn(
                            'rounded-2xl border p-3 space-y-2',
                            src.role === 'candidate'
                              ? 'border-[var(--warn)]/45 bg-[var(--warn-tint)]/35'
                              : 'border-[var(--line)] bg-[var(--paper)]/70',
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate font-semibold text-[var(--ink)]">{src.filename}</div>
                              <div className="text-[10px] text-[var(--mute)] font-mono">
                                file #{src.file_id} · {src.pages}p · {src.questions}q · done {src.completed_pages}p
                              </div>
                            </div>
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0',
                                src.role === 'candidate'
                                  ? 'cc-badge-warn'
                                  : src.role === 'paper'
                                    ? 'cc-badge-accent'
                                    : src.role === 'answer'
                                      ? 'cc-badge-danger'
                                      : 'bg-[var(--side)] text-[var(--mute)]',
                              )}
                            >
                              {lang === 'zh' ? roleMeta.zh : roleMeta.en}
                            </span>
                          </div>

                          {canSplit && src.role !== 'answer' ? (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <select
                                aria-label={lang === 'zh' ? '选择配对答案卷' : 'Select answer key'}
                                value={answerMap[src.file_id] ?? ''}
                                onChange={(e) =>
                                  setAnswerMap((prev) => ({
                                    ...prev,
                                    [src.file_id]: e.target.value ? Number(e.target.value) : '',
                                  }))
                                }
                                className="flex-1 min-w-[160px] rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px]"
                              >
                                <option value="">
                                  {lang === 'zh' ? '自动匹配同目录/卷尾答案' : 'Auto-match answer key'}
                                </option>
                                {answerOptions
                                  .filter((a) => a.file_id !== src.file_id)
                                  .map((a) => (
                                    <option key={a.file_id} value={a.file_id}>
                                      #{a.file_id} {a.filename}
                                    </option>
                                  ))}
                              </select>
                              <button
                                type="button"
                                disabled={splitting}
                                onClick={() => handleSplitPaper(src.file_id)}
                                className="inline-flex items-center gap-1 rounded-lg bg-[var(--tint)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] cursor-pointer disabled:opacity-50"
                              >
                                <Scissors className="size-3" />
                                <span>{lang === 'zh' ? '确认拆卷' : 'Split Paper'}</span>
                              </button>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}

                {splitItems.length > 0 ? (
                  <div className="space-y-2 pt-2">
                    <div className="font-semibold text-[var(--ink)]">
                      {lang === 'zh' ? `最新拆卷明细 (${splitItems.length} 题)` : `Split Items (${splitItems.length})`}
                    </div>
                    <DataTable
                      data={splitItems}
                      columns={splitColumns}
                      showSearch={false}
                      emptyText={lang === 'zh' ? '无拆卷条目' : 'No split items'}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              /* Snapshot Export & Restore Tab */
              <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
                <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-[var(--ink)]">
                    <Archive className="size-4 text-[var(--accent)]" />
                    <span>{lang === 'zh' ? '导出快照备份 (.zip)' : 'Export Snapshot (.zip)'}</span>
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {lang === 'zh'
                      ? '单课快照包含本课数据、图片与追问，不含 L3 偏好与密钥；整库快照含全部课程与 L3 偏好（仍不含 API Key）。'
                      : 'Course snapshots exclude L3 & keys; full library snapshots include all courses and L3 (no API keys).'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={snapBusy || !course}
                      onClick={() => handleExportSnapshot('course')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                    >
                      <Download className="size-3.5" />
                      <span>{lang === 'zh' ? `导出「${course}」快照` : 'Export Course ZIP'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={snapBusy}
                      onClick={() => handleExportSnapshot('all')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2 font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                    >
                      <Download className="size-3.5" />
                      <span>{lang === 'zh' ? '导出整库快照' : 'Export Full Library ZIP'}</span>
                    </button>
                  </div>
                </section>

                <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-[var(--ink)]">
                    <Upload className="size-4 text-[var(--accent)]" />
                    <span>{lang === 'zh' ? '从快照恢复 (restore/snapshot)' : 'Restore from Snapshot'}</span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setSnapScope('course')}
                      className={cn(
                        'rounded-xl border px-3 py-1.5 font-semibold cursor-pointer',
                        snapScope === 'course'
                          ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                          : 'border-[var(--line)] text-[var(--mute)]',
                      )}
                    >
                      {lang === 'zh' ? `单课范围 (${course})` : `Course (${course})`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSnapScope('all')}
                      className={cn(
                        'rounded-xl border px-3 py-1.5 font-semibold cursor-pointer',
                        snapScope === 'all'
                          ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                          : 'border-[var(--line)] text-[var(--mute)]',
                      )}
                    >
                      {lang === 'zh' ? '整库范围 (替换全部课程)' : 'Full Library'}
                    </button>
                  </div>

                  <DropzoneField
                    accept={{ 'application/zip': ['.zip'] }}
                    maxSize={1024 * 1024 * 1024}
                    onFiles={(files) => setSnapFile(files[0] ?? null)}
                    onReject={(msg) => toast.error(msg)}
                    title={
                      snapFile
                        ? `${snapFile.name} (${(snapFile.size / 1024).toFixed(1)} KB)`
                        : lang === 'zh' ? '拖拽或点击选择 v5 快照 .zip 文件' : 'Drop or pick v5 snapshot .zip'
                    }
                    hint={lang === 'zh' ? '仅从可信来源恢复；大小上限 1 GiB' : 'Trusted sources only; max 1 GiB'}
                  />

                  <label className="flex items-start gap-2 rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-tint)]/45 p-3 text-[11px] text-[var(--danger)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={snapReplace}
                      onChange={(e) => setSnapReplace(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      {lang === 'zh'
                        ? '允许覆盖已有数据 (?replace=1)。整库覆盖会替换全部课程，请谨慎勾选。'
                        : 'Allow overwriting existing data (?replace=1).'}
                    </span>
                  </label>

                  <button
                    type="button"
                    disabled={snapBusy || !snapFile}
                    onClick={handleRestoreSnapshot}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                  >
                    {snapBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
                    <span>{lang === 'zh' ? '执行恢复并刷新缓存' : 'Restore Snapshot'}</span>
                  </button>
                </section>
              </div>
            )}
    </VaulDrawerShell>
  );
}

export function OfflineBridgeModal({
  open,
  title,
  prompt,
  onClose,
  lang,
}: {
  open: boolean;
  title: string;
  prompt: string;
  onClose: () => void;
  lang: Lang;
}) {
  const { zClass } = useOverlayLayer('offline-bridge-modal', 'modal', open, onClose);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success(lang === 'zh' ? '已复制离线提示词' : 'Prompt copied');
    } catch {
      toast.error(lang === 'zh' ? '请手动全选复制' : 'Select and copy manually');
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <div className={cn('fixed inset-0 flex items-center justify-center p-4', zClass)}>
          <div className="fixed inset-0 bg-black/52" onClick={onClose} />
          <motion.div
            data-testid="offline-bridge-modal"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            className="glass-panel relative z-10 flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl p-5"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-[var(--ink)]">{title}</h2>
              <button
                type="button"
                onClick={onClose}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mb-2 text-xs text-[var(--mute)]">
              {lang === 'zh'
                ? '已生成含引用规则与资料围栏的离线提示词，可复制到任意外部对话窗口继续分析。'
                : 'Fenced prompt with citation rules ready to copy into any chat window.'}
            </p>
            <textarea
              readOnly
              value={prompt}
              rows={14}
              className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 font-mono text-xs text-[var(--ink)]"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
              >
                {lang === 'zh' ? '关闭' : 'Close'}
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer"
              >
                <Copy className="size-3.5" />
                <span>{lang === 'zh' ? '一键复制提示词' : 'Copy Prompt'}</span>
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
