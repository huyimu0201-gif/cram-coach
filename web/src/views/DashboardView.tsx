import { prefetchRouteData } from '@/lib/queryCache';
import { warmOverlay } from '@/lib/overlayModules';
import { useEffect, useMemo, useState } from 'react';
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
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowRight,
  Award,
  BookOpen,
  CalendarClock,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Flame,
  GripVertical,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Target,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { apiPost } from '@/lib/api';
import { BADGE_ASSETS, EMPTY_ASSETS, MASCOT_ASSETS } from '@/lib/assets';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { mistakeTagLabel } from '@/lib/i18n';
import { readSubmittedExams } from '@/lib/v5Helpers';
import type {
  CourseInfo,
  DashboardResponse,
  Lang,
  OverviewResponse,
} from '@/lib/types';
import { cn, formatClock, getCourseCover } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { NumberFlow } from '@/components/ui/NumberFlow';
import { EmptyIllustration, OpticalBadge } from '@/components/ui/OpticalBadge';
import { PrismProgressBar } from '@/components/ui/PrismPrimitives';
import {
  AnimatedCircularProgressBar,
  BorderBeamButton,
  ConfettiCanvas,
  Magnetic,
} from '@/components/ui/MagicPrimitives';
import { ExamDatePicker } from '@/components/ui/ExamDatePicker';
import { toast } from '@/components/ui/sonner';

const STREAK_KEY = 'cc_study_days_v5';
const UNLOCKED_BADGES_KEY = 'cc_unlocked_badges_v5';

function computeLocalStreak(): number {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const raw = localStorage.getItem(STREAK_KEY);
    const days: string[] = raw ? JSON.parse(raw) : [];
    const set = new Set(Array.isArray(days) ? days.filter((d) => typeof d === 'string') : []);
    set.add(today);
    const next = Array.from(set).sort().slice(-30);
    localStorage.setItem(STREAK_KEY, JSON.stringify(next));
    let streak = 0;
    const cursor = new Date(today + 'T00:00:00Z');
    while (set.has(cursor.toISOString().slice(0, 10))) {
      streak++;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return streak;
  } catch {
    return 1;
  }
}

interface SprintTask {
  id: string;
  kind: 'resume' | 'weak' | 'due';
  title: string;
  subtitle: string;
  actionLabel: string;
  conceptId?: number | null;
  onAction: () => void;
  onLens?: () => void;
}

function SortableSprintRow({ task, lang }: { task: SprintTask; lang: Lang }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'flex items-center gap-2.5 rounded-2xl border border-[var(--line)] bg-[var(--card)] px-3 py-2.5 transition-shadow',
        isDragging && 'cc-sortable-dragging',
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={lang === 'zh' ? '拖拽排序' : 'Drag to reorder'}
        className="touch-none rounded-lg p-1 text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--ink)] cursor-grab active:cursor-grabbing"
      >
        <GripVertical className="size-3.5" />
      </button>
      <span
        className={cn(
          'size-2 shrink-0 rounded-full',
          task.kind === 'resume'
            ? 'bg-[var(--accent)]'
            : task.kind === 'weak'
              ? 'bg-[var(--danger)]'
              : 'bg-[var(--warn)]',
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-semibold text-[var(--ink)]">{task.title}</div>
        <div className="truncate text-[11px] text-[var(--mute)]">{task.subtitle}</div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {task.onLens ? (
          <button
            type="button"
            onMouseEnter={() => warmOverlay('lens')}
            onClick={task.onLens}
            className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-[10px] font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
          >
            <Sparkles className="size-3 text-[var(--accent)]" />
            <span>{lang === 'zh' ? '透镜' : 'Lens'}</span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={task.onAction}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--tint)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:brightness-95 cursor-pointer"
        >
          <span>{task.actionLabel}</span>
          <ArrowRight className="size-3" />
        </button>
      </div>
    </div>
  );
}

export interface DashboardViewProps {
  course: string;
  courses: CourseInfo[];
  overview: OverviewResponse | null;
  dashboard: DashboardResponse | null;
  loading: boolean;
  onRefresh: (minutes?: number) => Promise<void>;
  onSelectCourse: (name: string) => Promise<void>;
  onLaunchAtlasDemo: () => Promise<void>;
  onLaunchSentinel: () => Promise<void>;
  onSelectConcept: (id: number) => void;
  onResumeStudy: (kind: 'practice' | 'tutor' | 'review', targetId: number, step?: number) => void;
  onResumeExam: (examId: number) => void;
  onRunLens: (lensId: string, opts?: { conceptId?: number | null; topic?: string }) => void;
  onJumpToFsrs: () => void;
  onJumpToTutor: () => void;
  onOpenMock: () => void;
  onCoursesChanged?: () => Promise<void>;
  isDemo?: boolean;
  onClearDemo?: () => Promise<void>;
  lang: Lang;
}

export function DashboardView({
  course,
  courses,
  overview,
  dashboard,
  loading,
  onRefresh,
  onSelectCourse,
  onLaunchAtlasDemo,
  onLaunchSentinel,
  onSelectConcept,
  onResumeStudy,
  onResumeExam,
  onRunLens,
  onJumpToFsrs,
  onJumpToTutor,
  onOpenMock,
  onCoursesChanged,
  isDemo = false,
  onClearDemo,
  lang,
}: DashboardViewProps) {
  const { study } = useWorkspace();
  const cram24h = useStore(study.cram24h);
  const [minutesInput, setMinutesInput] = useState<string>(String(overview?.minutes ?? 120));
  const [atlasBusy, setAtlasBusy] = useState(false);
  const [clearingDemo, setClearingDemo] = useState(false);
  const [dateEditingCourse, setDateEditingCourse] = useState<string | null>(null);
  const [taskOrder, setTaskOrder] = useState<string[]>([]);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [statusBusyCourse, setStatusBusyCourse] = useState<string | null>(null);
  const [previewBadgeId, setPreviewBadgeId] = useState<string | null>(null);
  const [confettiKey, setConfettiKey] = useState(0);
  const recentSubmitted = useMemo(() => readSubmittedExams(course), [course, dashboard?.locked]);
  const studyStreak = useMemo(() => computeLocalStreak(), []);

  const courseMetaMap = useMemo(() => new Map(courses.map((c) => [c.name, c])), [courses]);
  const activeOverviewCourses = useMemo(
    () => (overview?.courses ?? []).filter((c) => courseMetaMap.get(c.course)?.status !== 'archived'),
    [overview, courseMetaMap],
  );
  const archivedCourses = useMemo(
    () => courses.filter((c) => c.status === 'archived'),
    [courses],
  );
  const t0 = dashboard?.t0_mastery ?? null;
  const t0Pct = t0 && t0.total > 0 ? Math.round(t0.pass_rate * 100) : 0;
  const urgentRedCount = Math.max(t0?.red_card ?? 0, dashboard?.red_count ?? 0);

  const achievements = useMemo(() => {
    const hasMockAce = recentSubmitted.some(
      (e) => e.total_points > 0 && (e.score ?? 0) / e.total_points >= 0.85,
    );
    const hasCybersec = courses.some((c) => c.template === 'cybersec_ops');
    return [
      {
        id: 't0_100',
        img: BADGE_ASSETS.t0_100,
        title: lang === 'zh' ? 'T0 满贯通关' : 'T0 100%',
        desc: lang === 'zh' ? 'T0 期末原题全部绿灯且无待清红牌' : 'Pass all T0 questions with 0 red cards',
        unlocked: Boolean(t0 && t0.total > 0 && t0.green >= t0.total && urgentRedCount === 0),
      },
      {
        id: 'redcard_zero',
        img: BADGE_ASSETS.redcard_zero,
        title: lang === 'zh' ? '红牌清零' : 'Zero Red Cards',
        desc: lang === 'zh' ? '当前课程无高危红牌' : 'No red cards left',
        unlocked: Boolean(dashboard && !dashboard.locked && urgentRedCount === 0 && (t0?.total ?? 0) > 0),
      },
      {
        id: 'streak_7',
        img: BADGE_ASSETS.streak_7,
        title: lang === 'zh' ? '7 天连胜' : '7-Day Streak',
        desc: lang === 'zh' ? `当前连续学习 ${studyStreak} 天` : `Current streak: ${studyStreak}d`,
        unlocked: studyStreak >= 7,
      },
      {
        id: 'mock_ace',
        img: BADGE_ASSETS.mock_ace,
        title: lang === 'zh' ? '模考高分' : 'Mock Ace',
        desc: lang === 'zh' ? '模拟考得分率 ≥ 85%' : 'Mock score ≥ 85%',
        unlocked: hasMockAce,
      },
      {
        id: 'cybersec_guard',
        img: BADGE_ASSETS.cybersec_guard,
        title: lang === 'zh' ? '网安守护者' : 'Cybersec Guard',
        desc: lang === 'zh' ? '开启实务取证课程' : 'Complete a cybersec lab',
        unlocked: hasCybersec,
      },
    ];
  }, [courses, dashboard, lang, recentSubmitted, studyStreak, t0, urgentRedCount]);

  useEffect(() => {
    if (!previewBadgeId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewBadgeId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewBadgeId]);

  const previewBadge = previewBadgeId ? achievements.find((a) => a.id === previewBadgeId) ?? null : null;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(UNLOCKED_BADGES_KEY);
      const prev: string[] = raw ? JSON.parse(raw) : [];
      const prevSet = new Set(Array.isArray(prev) ? prev : []);
      const newlyUnlocked = achievements.filter((b) => b.unlocked && !prevSet.has(b.id));
      if (newlyUnlocked.length > 0) {
        localStorage.setItem(
          UNLOCKED_BADGES_KEY,
          JSON.stringify(Array.from(new Set([...prevSet, ...newlyUnlocked.map((b) => b.id)]))),
        );
        if (prev.length > 0) {
          setConfettiKey((k) => k + 1);
          toast.success(
            lang === 'zh'
              ? `解锁勋章：${newlyUnlocked[0].title}`
              : `Badge unlocked: ${newlyUnlocked[0].title}`,
          );
        }
      }
    } catch {
      // ignore storage errors
    }
  }, [achievements, lang]);

  const handleToggleCourseArchive = async (targetCourse: string, nextStatus: 'active' | 'archived') => {
    setStatusBusyCourse(targetCourse);
    try {
      const meta = courseMetaMap.get(targetCourse);
      await study.setCourseStatus(targetCourse, nextStatus, meta?.term || '');
      playSound('snap');
      toast.success(
        nextStatus === 'archived'
          ? lang === 'zh' ? `已归档「${targetCourse}」，随时可在下方恢复` : `Archived ${targetCourse}`
          : lang === 'zh' ? `已恢复「${targetCourse}」至活跃学期` : `Restored ${targetCourse}`,
      );
      if (onCoursesChanged) await onCoursesChanged();
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setStatusBusyCourse(null);
    }
  };

  const primaryCta = useMemo(() => {
    if (urgentRedCount > 0) {
      return {
        label: lang === 'zh' ? `先消灭 ${urgentRedCount} 道红牌原题` : `Clear ${urgentRedCount} red-card question(s)`,
        tone: 'danger' as const,
        onClick: () => {
          study.filters.set({ only_mistakes: true });
          onJumpToFsrs();
        },
      };
    }
    if (t0 && t0.remaining > 0) {
      return {
        label: lang === 'zh' ? `清空今日 T0 期末原题（余 ${t0.remaining} 道）` : `Finish ${t0.remaining} T0 question(s)`,
        tone: 'solid' as const,
        onClick: () => {
          study.filters.set({});
          onJumpToTutor();
        },
      };
    }
    if (t0 && t0.total > 0) {
      return {
        label: lang === 'zh' ? 'T0 已 100% 通关 · 开启闭卷模考' : 'T0 100% Clear · Start Mock Exam',
        tone: 'good' as const,
        onClick: onOpenMock,
      };
    }
    return {
      label: lang === 'zh' ? '进入今日精讲舞台' : 'Open Tutor Stage',
      tone: 'solid' as const,
      onClick: onJumpToTutor,
    };
  }, [lang, onJumpToFsrs, onJumpToTutor, onOpenMock, study.filters, t0, urgentRedCount]);

  useEffect(() => {
    if (overview?.minutes) {
      setMinutesInput(String(overview.minutes));
    }
  }, [overview?.minutes]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(`cc_sprint_order_${course}`);
      setTaskOrder(saved ? JSON.parse(saved) : []);
    } catch {
      setTaskOrder([]);
    }
  }, [course]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const hasAtlas = courses.some((c) => c.name === 'Atlas');

  const handleApplyMinutes = async () => {
    const val = Number(minutesInput);
    if (!Number.isInteger(val) || val < 1 || val > 1440) {
      toast.error(lang === 'zh' ? '每日总时长须为 1–1440 的整数分钟' : 'Minutes must be 1–1440');
      return;
    }
    await onRefresh(val);
    playSound('snap');
  };

  const handleUpdateExamDate = async (targetCourse: string, iso: string) => {
    try {
      await apiPost('setup', { course: targetCourse, exam_date: iso });
      setDateEditingCourse(null);
      await onRefresh();
      playSound('snap');
      toast.success(
        iso
          ? lang === 'zh' ? `已更新「${targetCourse}」考试日期：${iso}` : `Exam date updated: ${iso}`
          : lang === 'zh' ? `已清除「${targetCourse}」考试日期` : 'Exam date cleared',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLaunchAtlas = async () => {
    setAtlasBusy(true);
    try {
      await onLaunchAtlasDemo();
    } finally {
      setAtlasBusy(false);
    }
  };

  const baseTasks = useMemo<SprintTask[]>(() => {
    if (!dashboard || dashboard.locked) return [];
    const list: SprintTask[] = [];
    const root = dashboard.recommended;
    if (root) {
      list.push({
        id: 'root-' + root.concept_id,
        kind: 'weak',
        title: (lang === 'zh' ? '优先补习 · ' : 'Start here · ') + root.title,
        subtitle: root.titles.join(' → '),
        conceptId: root.concept_id,
        actionLabel: lang === 'zh' ? '补习' : 'Study',
        onAction: () => onSelectConcept(root.concept_id),
        onLens: () => onRunLens('explain_twice', { conceptId: root.concept_id, topic: root.title }),
      });
    }
    if (dashboard.resume) {
      const r = dashboard.resume;
      const labelMap = {
        tutor: lang === 'zh' ? '继续精讲会话' : 'Resume Tutor',
        practice: lang === 'zh' ? `继续刷题 (第 ${r.step ?? 1} 步)` : `Resume Practice (Step ${r.step ?? 1})`,
        review: lang === 'zh' ? '继续复习闪卡' : 'Resume Review',
      };
      list.push({
        id: `resume-${r.kind}-${r.target_id}`,
        kind: 'resume',
        title: labelMap[r.kind],
        subtitle: `${course} · #${r.target_id}`,
        actionLabel: lang === 'zh' ? '续学' : 'Resume',
        onAction: () => onResumeStudy(r.kind, r.target_id, r.step),
      });
    }
    if (dashboard.due_count > 0) {
      list.push({
        id: `due-queue-${course}`,
        kind: 'due',
        title: lang === 'zh' ? `清理到期复习卡 (${dashboard.due_count} 张)` : `Clear due cards (${dashboard.due_count})`,
        subtitle:
          dashboard.red_count > 0
            ? lang === 'zh'
              ? `含 ${dashboard.red_count} 张高危红卡（标疑/低掌握/争议置顶）`
              : `${dashboard.red_count} urgent red cards`
            : lang === 'zh'
              ? '按 FSRS 优先级复习'
              : 'Sorted by FSRS urgency',
        actionLabel: lang === 'zh' ? '复习' : 'Review',
        onAction: onJumpToFsrs,
      });
    }
    for (const wp of dashboard.weak_points ?? []) {
      if (wp.concept_id === root?.concept_id) continue;
      const topTag = Object.entries(wp.by_tag ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0];
      list.push({
        id: `weak-${wp.concept_id ?? wp.chapter}`,
        kind: 'weak',
        title: wp.title || wp.chapter || (lang === 'zh' ? '未归类弱点' : 'Weak Point'),
        subtitle: `${wp.chapter} · ${lang === 'zh' ? `错 ${wp.count} 次` : `${wp.count} misses`}${
          topTag ? ` · ${mistakeTagLabel(topTag, lang)}` : ''
        }`,
        conceptId: wp.concept_id,
        actionLabel: lang === 'zh' ? '攻克' : 'Study',
        onAction: () =>
          wp.concept_id
            ? onSelectConcept(wp.concept_id)
            : onJumpToTutor(),
        onLens: () =>
          onRunLens('explain_twice', {
            conceptId: wp.concept_id,
            topic: wp.title || wp.chapter,
          }),
      });
    }
    return list;
  }, [dashboard, course, lang, onResumeStudy, onJumpToFsrs, onJumpToTutor, onSelectConcept, onRunLens]);

  const orderedTasks = useMemo(() => {
    if (taskOrder.length === 0) return baseTasks;
    const rank = new Map(taskOrder.map((id, i) => [id, i]));
    return [...baseTasks].sort((a, b) => {
      const ra = rank.get(a.id) ?? 999;
      const rb = rank.get(b.id) ?? 999;
      return ra - rb;
    });
  }, [baseTasks, taskOrder]);

  const handleDragEnd = (evt: DragEndEvent) => {
    const { active, over } = evt;
    if (!over || active.id === over.id) return;
    const oldIdx = orderedTasks.findIndex((t) => t.id === active.id);
    const newIdx = orderedTasks.findIndex((t) => t.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const next = arrayMove(orderedTasks, oldIdx, newIdx).map((t) => t.id);
    setTaskOrder(next);
    try {
      localStorage.setItem(`cc_sprint_order_${course}`, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
    playSound('pebble');
  };

  const handleClearDemo = async () => {
    if (!onClearDemo) return;
    setClearingDemo(true);
    try {
      await onClearDemo();
    } finally {
      setClearingDemo(false);
    }
  };

  const currentOverviewShare = useMemo(() => {
    const match = overview?.courses?.find((c) => c.course === course);
    return match?.share_percent ?? 0;
  }, [overview, course]);

  return (
    <div
      data-testid="dashboard-view"
      className="mx-auto w-full max-w-[1380px] overflow-x-clip px-3 pb-14 pt-20 max-xl:pt-32 sm:px-6 space-y-5"
    >
      {/* Top Sprint Hero Strip & T0 100% Progress Ring */}
        <div
          className="relative surface-card rounded-3xl px-4 py-4 sm:px-6 sm:py-5 space-y-4 overflow-hidden min-w-0"
        >
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 flex-1 flex items-center gap-4">
              <AnimatedCircularProgressBar
                value={t0 && t0.total > 0 ? t0Pct : currentOverviewShare}
                max={100}
                label={
                  t0 && t0.total > 0
                    ? cram24h
                      ? lang === 'zh' ? '24h首过' : '24h 1st'
                      : lang === 'zh' ? 'T0闭卷' : 'T0'
                    : lang === 'zh' ? '占比' : 'Share'
                }
                tone={
                  urgentRedCount > 0
                    ? 'danger'
                    : t0 && t0.total > 0 && t0.green >= t0.total
                      ? 'good'
                      : 'accent'
                }
                size="md"
              />
              <div className="min-w-0">
                <div className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-[var(--accent)]/25 bg-[var(--tint)]/75 px-2.5 py-0.5 text-[10px] font-semibold text-[var(--accent)] mb-1.5">
                  <span className="cc-tabular">{overview?.date ?? ''}</span>
                  <span>·</span>
                  <span>{course}</span>
                  {t0 && t0.total > 0 ? (
                    <span className="cc-tier-t0 rounded-full px-1.5 py-0.2 text-[9px] font-semibold cc-tabular">
                      {cram24h
                        ? lang === 'zh'
                          ? `24h 首次闭卷通过 ${t0.green}/${t0.total} · 严审 ${t0.mastered}`
                          : `24h 1st-pass ${t0.green}/${t0.total} · Strict ${t0.mastered}`
                        : lang === 'zh'
                          ? `T0 闭卷通关 ${t0.green}/${t0.total}`
                          : `T0 Closed ${t0.green}/${t0.total}`}
                    </span>
                  ) : null}
                  {urgentRedCount > 0 ? (
                    <span className="cc-badge-danger rounded-full px-1.5 py-0.2 text-[9px] font-semibold cc-tabular">
                      {lang === 'zh' ? `待清红牌 ${urgentRedCount}` : `${urgentRedCount} Red Pending`}
                    </span>
                  ) : null}
                  {isDemo ? (
                    <span className="rounded-full bg-[var(--warn-tint)] px-1.5 py-0.2 text-[9px] text-[var(--warn)]">
                      {lang === 'zh' ? '示例' : 'Demo'}
                    </span>
                  ) : null}
                </div>
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--ink)] break-words">
                  {lang === 'zh' ? '今日冲刺驾驶舱' : 'Today Sprint Cockpit'}
                </h1>
                <p className="mt-0.5 text-xs text-[var(--mute)] break-words">
                  {lang === 'zh'
                    ? '先清红牌，再把 T0 期末必会原题 100% 闭卷学会'
                    : 'Eliminate red cards first, then reach 100% closed-book T0 mastery'}
                </p>
              </div>
            </div>

            <div className="relative z-10 flex flex-wrap items-center gap-2 max-w-full">
              {!dashboard?.locked ? (
                <Magnetic>
                  <BorderBeamButton
                    type="button"
                    data-testid="dashboard-primary-cta"
                    onClick={() => {
                      playSound('uplink');
                      primaryCta.onClick();
                    }}
                    className={cn(
                      'px-4 py-2.5 text-xs sm:text-sm font-semibold shadow-sm hover:brightness-110 transition-all cursor-pointer',
                      primaryCta.tone === 'danger'
                        ? 'cc-badge-danger'
                        : primaryCta.tone === 'good'
                          ? 'cc-badge-good'
                          : 'bg-[var(--solid)] text-[var(--solid-ink)]',
                    )}
                  >
                    <Target className="size-4" />
                    <span>{primaryCta.label}</span>
                    <ArrowRight className="size-3.5" />
                  </BorderBeamButton>
                </Magnetic>
              ) : null}

              <button
                type="button"
                data-testid="cram-24h-toggle"
                aria-pressed={cram24h}
                onClick={() => {
                  playSound('snap');
                  study.setCram24h(!cram24h);
                }}
                className={cn(
                  'inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold cursor-pointer transition-colors',
                  cram24h
                    ? 'cc-tier-t0'
                    : 'border-[var(--line)] bg-[var(--paper)] text-[var(--mute)] hover:text-[var(--ink)]',
                )}
              >
                <Zap className="size-3.5" />
                <span>{lang === 'zh' ? '24h 极速' : '24h Cram'}</span>
              </button>

              <button
                type="button"
                data-testid="dashboard-atlas-btn"
                disabled={atlasBusy}
                onClick={() => {
                  playSound('uplink');
                  handleLaunchAtlas();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="size-3.5 text-[var(--accent)]" />
                <span>{hasAtlas ? 'Atlas' : lang === 'zh' ? 'Atlas 示例' : 'Atlas Demo'}</span>
              </button>

              <button
                type="button"
                data-testid="dashboard-sentinel-btn"
                disabled={atlasBusy}
                onClick={async () => {
                  setAtlasBusy(true);
                  try { await onLaunchSentinel(); } finally { setAtlasBusy(false); }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="size-3.5 text-[var(--good)]" />
                <span>Sentinel</span>
              </button>

              {isDemo && onClearDemo ? (
                <button
                  type="button"
                  data-testid={course === 'Atlas' ? 'dashboard-clear-atlas-btn' : 'dashboard-clear-demo-btn'}
                  disabled={clearingDemo}
                  onClick={handleClearDemo}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-tint)]/70 px-3 py-2 text-xs font-semibold text-[var(--danger)] hover:brightness-95 cursor-pointer disabled:opacity-60"
                >
                  <Trash2 className="size-3.5" />
                  <span>{lang === 'zh' ? '清理示例课' : 'Clean Demo'}</span>
                </button>
              ) : null}

              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  playSound('pebble');
                  onRefresh();
                }}
                aria-label={lang === 'zh' ? '刷新驾驶舱' : 'Refresh'}
                className="cc-press inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2.5 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] transition-colors cursor-pointer"
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </button>
            </div>
          </div>

          {/* Multi-Course Exam Timeline Capsules */}
          {activeOverviewCourses.length > 0 ? (
            <div className="relative z-10 flex items-center gap-2 overflow-x-auto pb-0.5 pt-1 border-t border-[var(--line)]/60">
              <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-[var(--mute)]">
                {lang === 'zh' ? '考试时间线' : 'Timeline'}
              </span>
              {activeOverviewCourses.map((item) => {
                const active = item.course === course;
                const pct = item.t0_mastery?.total > 0 ? Math.round(item.t0_mastery.pass_rate * 100) : null;
                return (
                  <button
                    key={`tl-${item.course}`}
                    type="button"
                    onMouseEnter={() => { if (!item.locked) void prefetchRouteData('outline', item.course); }}
                    onClick={() => onSelectCourse(item.course)}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium cc-tabular cursor-pointer transition-colors',
                      active
                        ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                        : 'border-[var(--line)] bg-[var(--paper)]/75 text-[var(--ink)] hover:border-[var(--accent)]/60',
                    )}
                  >
                    <span className="truncate max-w-[110px]">{item.course}</span>
                    {item.days !== null ? (
                      <span className={cn('font-mono text-[10px]', item.days <= 3 ? 'text-[var(--danger)] font-bold' : 'text-[var(--mute)]')}>
                        {item.days < 0 ? `${Math.abs(item.days)}d+` : `${item.days}d`}
                      </span>
                    ) : null}
                    {pct !== null ? (
                      <span className="cc-tier-t0 rounded-full px-1.5 py-0.2 font-mono text-[9px] font-semibold">
                        {pct}%
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

      {/* Closed Exam Lock Banner */}
      {dashboard?.locked && dashboard.active_exam ? (
        <section
          data-testid="dashboard-locked-banner"
          className="rounded-3xl border-2 border-[var(--danger)]/50 bg-[var(--danger-tint)]/75 p-6 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert className="size-6 text-[var(--danger)] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h2 className="text-base font-bold text-[var(--ink)]">
                {lang === 'zh' ? `「${course}」闭卷考试锁定中` : `${course} Closed Exam Locked`}
              </h2>
              <p className="text-xs text-[var(--mute)]">
                {lang === 'zh'
                  ? '闭卷期间已隐藏提示、复习卡、薄弱点与回放缓存。请先返回考场交卷解锁。'
                  : 'Hints, due cards, weak points, and replays are hidden during the closed exam.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onResumeExam(dashboard.active_exam!.exam_id)}
            className="cc-badge-danger inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold cursor-pointer"
          >
            <Lock className="size-3.5" />
            <span>
              {lang === 'zh'
                ? `返回考场 #${dashboard.active_exam.exam_id}`
                : `Return to Exam #${dashboard.active_exam.exam_id}`}
            </span>
          </button>
        </section>
      ) : null}

      {/* Current Course Metrics + Quick Lens Triggers */}
      {dashboard && !dashboard.locked ? (
        <div className="grid gap-4 lg:grid-cols-12 min-w-0">
          {/* Left: Current Course Cockpit */}
          <div className="lg:col-span-7 min-w-0 space-y-4">
            {/* Active open exam resume */}
            {dashboard.active_exam ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent)]/45 bg-[var(--tint)]/55 px-4 py-3">
                <div className="flex items-center gap-2.5 text-xs min-w-0">
                  <Clock className="size-4 text-[var(--accent)] shrink-0" />
                  <div className="min-w-0">
                    <div className="font-bold text-[var(--ink)] truncate">
                      {lang === 'zh'
                        ? `有进行中的${dashboard.active_exam.mode === 'closed' ? '闭卷' : '开卷'}模拟考 #${dashboard.active_exam.exam_id}`
                        : `Active ${dashboard.active_exam.mode} mock exam #${dashboard.active_exam.exam_id}`}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--mute)]">
                      {formatClock(dashboard.active_exam.remaining_seconds)} remaining
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onResumeExam(dashboard.active_exam!.exam_id)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-1.5 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer shrink-0"
                >
                  <Play className="size-3.5 fill-current" />
                  <span>{lang === 'zh' ? '继续作答' : 'Continue'}</span>
                </button>
              </div>
            ) : recentSubmitted.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)]/85 px-4 py-2.5 text-xs">
                <span className="text-[var(--mute)] truncate">
                  {lang === 'zh'
                    ? `最近已交卷：${recentSubmitted[0].title}（${recentSubmitted[0].score ?? '—'}/${recentSubmitted[0].total_points} 分）`
                    : `Last report: ${recentSubmitted[0].title} (${recentSubmitted[0].score ?? '—'}/${recentSubmitted[0].total_points})`}
                </span>
                <button
                  type="button"
                  onClick={() => onResumeExam(recentSubmitted[0].exam_id)}
                  className="font-semibold text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                >
                  {lang === 'zh' ? '重看报告 →' : 'View report →'}
                </button>
              </div>
            ) : null}

            {/* 4 Key KPI Tiles with NumberFlow */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 min-w-0">
              <div className="surface-card rounded-2xl p-3.5 sm:p-4 min-w-0 overflow-hidden">
                <div className="text-[11px] text-[var(--mute)] truncate">
                  {lang === 'zh' ? '距考试' : 'Exam In'}
                </div>
                <div className="mt-1 text-2xl font-bold text-[var(--accent)]">
                  {dashboard.days !== null ? (
                    <NumberFlow value={dashboard.days} suffix="d" />
                  ) : (
                    <span>—</span>
                  )}
                </div>
              </div>

              <div className="surface-card rounded-2xl p-3.5 sm:p-4 min-w-0 overflow-hidden">
                <div className="text-[11px] text-[var(--mute)] truncate">
                  {lang === 'zh' ? '到期复习' : 'Due Cards'}
                </div>
                <div className="mt-1 text-2xl font-bold text-[var(--ink)]">
                  <NumberFlow value={dashboard.due_count} />
                </div>
              </div>

              <div className="surface-card rounded-2xl p-3.5 sm:p-4 min-w-0 overflow-hidden">
                <div className="text-[11px] text-[var(--mute)] truncate">
                  {lang === 'zh' ? '高危红卡' : 'Red Cards'}
                </div>
                <div className="mt-1 text-2xl font-bold text-[var(--danger)]">
                  <NumberFlow value={dashboard.red_count} />
                </div>
              </div>

              <div className="surface-card rounded-2xl p-3.5 sm:p-4 min-w-0 overflow-hidden">
                <div className="text-[11px] text-[var(--mute)] truncate">
                  {lang === 'zh' ? '活跃薄弱点' : 'Weak Points'}
                </div>
                <div className="mt-1 text-2xl font-bold text-[var(--warn)]">
                  <NumberFlow value={dashboard.weak_points?.length ?? 0} />
                </div>
              </div>
            </div>

            {/* One-Click Dashboard Lenses (Never auto-invoked on load) */}
            <div className="grid gap-3 sm:grid-cols-2 min-w-0">
              <div className="surface-card rounded-2xl overflow-hidden min-w-0">
                <div className="rounded-2xl">
                  <button
                    type="button"
                    data-testid="dashboard-premortem-btn"
                    onMouseEnter={() => warmOverlay('lens')}
                    onClick={() => {
                      playSound('glint');
                      onRunLens('premortem');
                    }}
                    className="relative z-10 group flex w-full items-start gap-3 p-4 text-left hover:bg-[var(--danger-tint)]/18 transition-colors cursor-pointer min-w-0"
                  >
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--danger-tint)] text-[var(--danger)]">
                      <AlertTriangle className="size-5" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-[var(--ink)] truncate">
                          {lang === 'zh' ? '考前尸检 (Premortem)' : 'Exam Premortem'}
                        </span>
                        <ArrowRight className="size-3.5 shrink-0 text-[var(--mute)] group-hover:translate-x-0.5 transition-transform" />
                      </div>
                      <p className="text-[11px] text-[var(--mute)] leading-relaxed break-words">
                        {lang === 'zh'
                          ? '结合 L2 活跃弱点与错因雷达，倒推最可能丢分的信号与考前止损清单。'
                          : 'Infer likely failure signals from L2 weaknesses and build a mitigation checklist.'}
                      </p>
                    </div>
                  </button>
                </div>
              </div>

              <div className="surface-card rounded-2xl overflow-hidden min-w-0">
                <div className="rounded-2xl">
                  <button
                    type="button"
                    data-testid="dashboard-zpd-btn"
                    onMouseEnter={() => warmOverlay('lens')}
                    onClick={() => {
                      playSound('glint');
                      onRunLens('zpd_daily');
                    }}
                    className="relative z-10 group flex w-full items-start gap-3 p-4 text-left hover:bg-[var(--tint)]/28 transition-colors cursor-pointer min-w-0"
                  >
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--tint)] text-[var(--accent)]">
                      <Flame className="size-5" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-[var(--ink)] truncate">
                          {lang === 'zh' ? '今日盲区微课 (ZPD)' : 'Daily ZPD Micro-Lesson'}
                        </span>
                        <ArrowRight className="size-3.5 shrink-0 text-[var(--mute)] group-hover:translate-x-0.5 transition-transform" />
                      </div>
                      <p className="text-[11px] text-[var(--mute)] leading-relaxed break-words">
                        {lang === 'zh'
                          ? '按最近发展区挑选 7 天未练盲区考点，给出切入案例、关联与即时自测。'
                          : 'Pick an unvisited blind-spot concept from the last 7 days with an instant check.'}
                      </p>
                    </div>
                  </button>
                </div>
              </div>
            </div>

            {/* Drag-and-Drop Sprint Task Queue */}
            <section className="surface-card rounded-2xl p-4 space-y-3 min-w-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Target className="size-4 shrink-0 text-[var(--accent)]" />
                  <h2 className="text-sm font-bold text-[var(--ink)] truncate">
                    {lang === 'zh' ? '今日冲刺任务流（可拖拽重排）' : 'Sprint Queue (Drag to reorder)'}
                  </h2>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] shrink-0">
                  <button
                    type="button"
                    onMouseEnter={() => void prefetchRouteData('tutor', course)}
                    onClick={onJumpToTutor}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2 py-1 text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    <BookOpen className="size-3" />
                    <span>{lang === 'zh' ? '去精讲' : 'Tutor'}</span>
                  </button>
                  <button
                    type="button"
                    onMouseEnter={() => void prefetchRouteData('mock', course)}
                    onClick={onOpenMock}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2 py-1 text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    <ClipboardCheck className="size-3" />
                    <span>{lang === 'zh' ? '去模考' : 'Mock'}</span>
                  </button>
                </div>
              </div>

              {orderedTasks.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--line)] py-6 px-4 text-center space-y-3">
                  <EmptyIllustration
                    src={dashboard.red_count === 0 && (t0?.total ?? 0) > 0 ? EMPTY_ASSETS.redcardClear : EMPTY_ASSETS.desk}
                  />
                  <div className="text-xs font-medium text-[var(--mute)] max-w-[44ch]">
                    {dashboard.red_count === 0 && (t0?.total ?? 0) > 0
                      ? lang === 'zh'
                        ? '太棒了，当前没有待清红牌或急迫任务！可发起闭卷模考检验手感。'
                        : 'All clear! Start a closed mock exam to test retention.'
                      : lang === 'zh'
                        ? '当前课程暂无待办任务，前往「精讲」开启新考点或进行一次模拟考。'
                        : 'No urgent tasks queued. Open Tutor or start a Mock Exam.'}
                  </div>
                </div>
              ) : (
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={handleDragEnd}
                >
                  <SortableContext
                    items={orderedTasks.map((t) => t.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    <div className="space-y-2">
                      {orderedTasks.map((t) => (
                        <SortableSprintRow key={t.id} task={t} lang={lang} />
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
              )}
            </section>
          </div>

          {/* Right: Multi-Course Time Allocation Overview */}
          <div className="lg:col-span-5 min-w-0 space-y-4">
            <section className="surface-card rounded-2xl p-4 space-y-4 min-w-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarClock className="size-4 text-[var(--accent)]" />
                  <h2 className="text-sm font-bold text-[var(--ink)]">
                    {lang === 'zh' ? '多课时间分配 (overview)' : 'Multi-Course Allocation'}
                  </h2>
                </div>
                <div className="flex items-center gap-1.5 text-xs">
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    aria-label={lang === 'zh' ? '今日可用总分钟' : 'Daily minutes budget'}
                    value={minutesInput}
                    onChange={(e) => setMinutesInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleApplyMinutes();
                    }}
                    className="w-16 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-right font-mono text-xs text-[var(--ink)]"
                  />
                  <span className="text-[var(--mute)]">{lang === 'zh' ? '分钟' : 'min'}</span>
                  <button
                    type="button"
                    onClick={handleApplyMinutes}
                    className="rounded-lg bg-[var(--tint)] px-2 py-1 text-[11px] font-semibold text-[var(--accent)] cursor-pointer"
                  >
                    {lang === 'zh' ? '分配' : 'Set'}
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                {activeOverviewCourses.map((item) => {
                  const isCurrent = item.course === course;
                  const editing = dateEditingCourse === item.course;
                  const meta = courseMetaMap.get(item.course);
                  const isSprint = cram24h || (item.days !== null && item.days <= 3);
                  const cover = getCourseCover(
                    meta ?? { name: item.course, template: 'stem_formula' },
                    false,
                  );
                  return (
                    <div
                      key={item.course}
                      className={cn(
                        'overflow-hidden rounded-2xl border transition-colors',
                        isCurrent
                          ? 'border-[var(--accent)] bg-[var(--tint)]/25'
                          : 'border-[var(--line)] bg-[var(--paper)]/70 hover:border-[var(--line-strong)]',
                      )}
                    >
                      <div className="flex items-center gap-3 p-3 pb-2">
                        <button
                          type="button"
                          onMouseEnter={() => { if (!item.locked) void prefetchRouteData('outline', item.course); }}
                          onClick={() => onSelectCourse(item.course)}
                          aria-label={item.course}
                          className="relative w-24 sm:w-32 aspect-[16/10] shrink-0 overflow-hidden rounded-xl border border-[var(--line)] bg-[#0c0f16] cursor-pointer"
                        >
                          <img
                            src={cover}
                            alt={item.course}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-contain"
                          />
                        </button>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onMouseEnter={() => { if (!item.locked) void prefetchRouteData('outline', item.course); }}
                              onFocus={() => { if (!item.locked) void prefetchRouteData('outline', item.course); }}
                              onClick={() => onSelectCourse(item.course)}
                              className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <span className="text-sm font-bold text-[var(--ink)] truncate max-w-[160px]">
                                {item.course}
                              </span>
                              {meta?.term ? (
                                <span className="rounded-full bg-[var(--card)]/90 border border-[var(--line)] px-1.5 py-0.2 text-[9.5px] text-[var(--mute)]">
                                  {meta.term}
                                </span>
                              ) : null}
                              {isSprint ? (
                                <span className="cc-tier-t0 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.2 text-[9.5px] font-semibold shrink-0">
                                  <Zap className="size-2.5" />
                                  <span>24h</span>
                                </span>
                              ) : null}
                              {item.locked ? (
                                <span className="cc-badge-danger inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold shrink-0">
                                  <Lock className="size-2.5" />
                                  <span>{lang === 'zh' ? '闭卷锁' : 'Locked'}</span>
                                </span>
                              ) : null}
                            </button>
                            <div className="flex items-center gap-1 shrink-0 text-xs font-mono font-bold text-[var(--accent)] cc-tabular">
                              <NumberFlow value={item.suggested_minutes} suffix="m" />
                              <span className="text-[10px] text-[var(--mute)]">
                                (<NumberFlow value={item.share_percent} suffix="%" />)
                              </span>
                            </div>
                          </div>
                          {item.recommended && !item.locked ? (
                            <div className="truncate text-xs text-[var(--accent)]" title={item.recommended.titles.join(' → ')}>
                              {lang === 'zh' ? '先补习 · ' : 'Review first · '}{item.recommended.title}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="px-3 pb-3 space-y-2">
                        <PrismProgressBar
                          value={item.share_percent}
                          max={100}
                          tone={item.locked ? 'danger' : item.red_count > 0 ? 'warn' : 'accent'}
                          thin
                        />

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--mute)] cc-tabular">
                          <div className="flex flex-wrap items-center gap-2">
                            {item.t0_mastery?.total > 0 ? (
                              <span className="cc-tier-t0 rounded-full px-1.5 py-0.2 text-[10px] font-semibold">
                                T0 {item.t0_mastery.green}/{item.t0_mastery.total}
                              </span>
                            ) : null}
                            <span>
                              {lang === 'zh' ? '到期' : 'Due'} <strong>{item.due_count}</strong>
                            </span>
                            <span className={item.red_count > 0 ? 'text-[var(--danger)] font-semibold' : ''}>
                              {lang === 'zh' ? '红卡' : 'Red'} <strong>{item.red_count}</strong>
                            </span>
                            <span>
                              {item.days !== null
                                ? item.days < 0
                                  ? lang === 'zh' ? `已过 ${Math.abs(item.days)} 天` : `${Math.abs(item.days)}d ago`
                                  : lang === 'zh' ? `剩 ${item.days} 天` : `${item.days}d left`
                                : lang === 'zh' ? '未定考期' : 'No date'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setDateEditingCourse(editing ? null : item.course)}
                              className="text-[10px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              {editing
                                ? lang === 'zh' ? '收起' : 'Close'
                                : item.exam
                                  ? item.exam
                                  : lang === 'zh' ? '设考期' : 'Set date'}
                            </button>
                            <button
                              type="button"
                              disabled={statusBusyCourse === item.course || item.locked}
                              onClick={() => handleToggleCourseArchive(item.course, 'archived')}
                              title={lang === 'zh' ? '归档本学期课程' : 'Archive course'}
                              className="inline-flex items-center gap-0.5 text-[10px] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer disabled:opacity-40"
                            >
                              <Archive className="size-3" />
                              <span>{lang === 'zh' ? '归档' : 'Archive'}</span>
                            </button>
                          </div>
                        </div>

                        {editing ? (
                          <div className="pt-1">
                            <ExamDatePicker
                              inline
                              value={item.exam ?? ''}
                              onChange={(iso) => handleUpdateExamDate(item.course, iso)}
                              lang={lang}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Collapsed Archived Semesters Drawer */}
              <div className="border-t border-[var(--line)]/70 pt-3" data-testid="archived-courses-drawer">
                <button
                  type="button"
                  onClick={() => setArchivedOpen((v) => !v)}
                  className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-xs font-semibold text-[var(--mute)] hover:bg-[var(--side)]/60 hover:text-[var(--ink)] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Archive className="size-3.5" />
                    <span>{lang === 'zh' ? `已归档学期 (${archivedCourses.length})` : `Archived Semesters (${archivedCourses.length})`}</span>
                  </span>
                  <ChevronDown className={cn('size-3.5 transition-transform', archivedOpen && 'rotate-180')} />
                </button>
                {archivedOpen ? (
                  <div className="mt-2 space-y-2">
                    {archivedCourses.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--line)] px-3 py-3 text-center text-[11px] text-[var(--mute)]">
                        {lang === 'zh' ? '考完点击课程右上「归档」即可长期沉淀至此，支持跨学期检索。' : 'No archived courses yet.'}
                      </div>
                    ) : (
                      archivedCourses.map((ac) => (
                        <div
                          key={ac.name}
                          className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)]/60 px-3 py-2 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectCourse(ac.name)}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="truncate font-semibold text-[var(--ink)]">{ac.name}</div>
                            {ac.term ? <div className="text-[10px] text-[var(--mute)]">{ac.term}</div> : null}
                          </button>
                          <button
                            type="button"
                            disabled={statusBusyCourse === ac.name}
                            onClick={() => handleToggleCourseArchive(ac.name, 'active')}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--tint)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent)] cursor-pointer disabled:opacity-50"
                          >
                            <ArchiveRestore className="size-3" />
                            <span>{lang === 'zh' ? '恢复' : 'Restore'}</span>
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                ) : null}
              </div>
            </section>

            {/* 5-Badge 3D Achievement Showcase */}
            <section className="surface-card rounded-2xl p-4 space-y-3" data-testid="achievements-strip">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Award className="size-4 text-[var(--warn)]" />
                  <h2 className="text-sm font-bold text-[var(--ink)]">
                    {lang === 'zh' ? '里程碑 3D 勋章' : 'Milestone Badges'}
                  </h2>
                </div>
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--mute)] cc-tabular">
                  <img src={MASCOT_ASSETS.cheer} alt="" loading="lazy" decoding="async" className="size-5 rounded-full object-contain" />
                  <span>{achievements.filter((a) => a.unlocked).length}/{achievements.length}</span>
                </span>
              </div>
              <div className="grid grid-cols-2 min-[360px]:grid-cols-3 sm:grid-cols-5 gap-2">
                {achievements.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    data-testid={`badge-tile-${b.id}`}
                    title={`${b.title} · ${b.desc}`}
                    onClick={() => {
                      playSound('pebble');
                      setPreviewBadgeId(b.id);
                    }}
                    className={cn(
                      'flex flex-col items-center gap-1.5 rounded-xl border px-1.5 py-2 text-center transition-colors cursor-pointer',
                      b.unlocked
                        ? 'border-[var(--warn)]/45 bg-[var(--warn-tint)]/20 hover:border-[var(--warn)]'
                        : 'border-[var(--line)] bg-[var(--paper)]/70 hover:border-[var(--line-strong)]',
                    )}
                  >
                    <OpticalBadge
                      variant="badge"
                      assetId={b.id}
                      src={b.img}
                      alt={b.title}
                      size="md"
                      locked={!b.unlocked}
                    />
                    <span
                      className={cn(
                        'w-full text-[10.5px] font-semibold leading-tight text-balance',
                        b.unlocked ? 'text-[var(--ink)]' : 'text-[var(--mute)]',
                      )}
                    >
                      {b.title}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          </div>
        </div>
      ) : null}

      {previewBadge ? (
        <div
          data-testid="badge-preview-modal"
          role="dialog"
          aria-modal="true"
          aria-label={previewBadge.title}
          className="cc-z-modal fixed inset-0 flex items-center justify-center p-4"
        >
          <div className="fixed inset-0 bg-black/56" onClick={() => setPreviewBadgeId(null)} />
          <div className="glass-drawer relative z-10 w-full max-w-xs rounded-3xl p-6 text-center space-y-4">
            <button
              type="button"
              onClick={() => setPreviewBadgeId(null)}
              aria-label={lang === 'zh' ? '关闭' : 'Close'}
              className="absolute right-3.5 top-3.5 inline-flex size-8 items-center justify-center rounded-full text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="size-4" />
            </button>
            <div className="flex justify-center pt-1">
              <OpticalBadge
                variant="badge"
                assetId={previewBadge.id}
                src={previewBadge.img}
                alt={previewBadge.title}
                size="xl"
                locked={!previewBadge.unlocked}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-center gap-2">
                <h3 className="text-base font-bold text-[var(--ink)]">{previewBadge.title}</h3>
              </div>
              <span
                className={cn(
                  'inline-block rounded-full px-2.5 py-0.5 text-[10px] font-semibold',
                  previewBadge.unlocked ? 'cc-badge-good' : 'bg-[var(--side)] text-[var(--mute)]',
                )}
              >
                {previewBadge.unlocked ? (lang === 'zh' ? '已解锁' : 'Unlocked') : lang === 'zh' ? '未解锁' : 'Locked'}
              </span>
              <p className="pt-1 text-xs text-[var(--mute)] leading-relaxed">{previewBadge.desc}</p>
            </div>
          </div>
        </div>
      ) : null}
      <ConfettiCanvas fireKey={confettiKey} />
    </div>
  );
}
