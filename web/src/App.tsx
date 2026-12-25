import { memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Home } from 'lucide-react';
import {
  apiPost, studyApi,
  downloadAnkiPackage,
  downloadObsidianPackage,
  downloadSnapshot,
  setExamLockedHandler,
  startDoctorJob,
} from '@/lib/api';
import { initPrismMotion } from '@/lib/prismMotion';
import { initPrismOptics } from '@/lib/prismOptics';
import { initPrismSound, playSound } from '@/lib/prismSound';
import { initSmoothScroll } from '@/lib/smoothScroll';
import { Slot, useStore, useWorkspace, WorkspaceProvider } from '@/lib/workspaceStore';
import { useJobController } from '@/lib/useJobController';
import { OverlayStackProvider, useOverlayGuard, useOverlayLayer } from '@/lib/overlayStack';
import {
  markOnboardingDone,
  shouldAutoOpenOnboarding,
} from '@/lib/v5Helpers';
import type {
  CoachMode,
  CourseInfo,
  DashboardResponse,
  DoctorResult,
  ExamLockInfo,
  Lang,
  LensMeta,
  MainView,
  MockExam,
  OutlineResponse,
  OverviewResponse,
  SettingsConfig,
  SrsCard,
  ThemeName,
} from '@/lib/types';
import { cn, isDarkTheme } from '@/lib/utils';
import { Toaster, toast } from '@/components/ui/sonner';
import { DynamicIsland } from '@/components/DynamicIsland';
import { TopUtilities } from '@/components/TopUtilities';
import { WelcomeView } from '@/components/WelcomeView';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { DashboardView as DashboardViewComponent } from '@/views/DashboardView';
import { TutorView, PracticeView, VisionSolverView, GraphView, MockExamView, MobilePocketShell, warmView } from '@/lib/viewModules';
import {
  MemoryDrawer,
  SettingsDrawer,
  LittleTutorOverlay, warmOverlay,
  OnboardingModal,
  LensRunnerModal,
  LensStudioDrawer,
  CheatsheetDrawer,
  CommandPalette,
  ImportDrawer,
  OfflineBridgeModal,
  NodeDigestDrawer,
  LanPairingDrawer,
} from '@/lib/overlayModules';
import { AMBIENT_AURORA } from '@/lib/assets';
import { friendlyError } from '@/lib/friendlyErrors';
import { bindShortcuts } from '@/lib/shortcuts';
import { sourceTextRegistry } from '@/lib/littleSource';
import { SourcePane } from '@/components/SourcePane';

const DashboardView = memo(DashboardViewComponent);

const VALID_THEMES: ReadonlySet<string> = new Set(['alabaster', 'obsidian', 'crystal', 'warm']);

function readInitialTheme(): ThemeName {
  const saved = localStorage.getItem('cc_theme') || localStorage.getItem('theme') || 'obsidian';
  if (VALID_THEMES.has(saved)) return saved as ThemeName;
  return saved === 'light' ? 'alabaster' : 'obsidian';
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(max-width: 767.98px)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 767.98px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
}

function readInitialLang(): Lang {
  const saved = localStorage.getItem('cc_lang') || localStorage.getItem('lang');
  if (saved === 'en' || saved === 'zh') return saved;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}


// Mount on first open, then keep the original exit transitions and local drafts.
function DeferredSlot<T>({ store, children }: Parameters<typeof Slot<T>>[0]) {
  const value = useStore(store);
  const [mounted, setMounted] = useState(false);
  if (!mounted && !value) return null;
  if (!mounted) setMounted(true);
  return <Suspense fallback={null}>{children(value)}</Suspense>;
}

function SelectionOverlay({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (active) return;
    const check = () => {
      const selection = window.getSelection();
      if (!selection?.isCollapsed && selection?.anchorNode?.parentElement?.closest('[data-little-source]')) {
        setActive(true);
      }
    };
    document.addEventListener('selectionchange', check);
    check();
    return () => document.removeEventListener('selectionchange', check);
  }, [active]);
  return active ? <Suspense fallback={null}>{children}</Suspense> : null;
}

function QuickSourcePageModal({
  course,
  pageId,
  cite,
  onClose,
  onRunAsyncJob,
  onOpenSettings,
  lang,
}: {
  course: string;
  pageId: number;
  cite: string;
  onClose: () => void;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onOpenSettings: () => void;
  lang: Lang;
}) {
  const { zClass } = useOverlayLayer('quick-source-page', 'source-page', true, onClose);
  return (
    <div className={cn('fixed inset-0 flex items-center justify-center p-4', zClass)}>
      <div className="fixed inset-0 bg-black/52" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl">
        <SourcePane
          course={course}
          pageId={pageId}
          highlightCite={cite || null}
          onClose={onClose}
          onRunAsyncJob={onRunAsyncJob}
          onOpenSettings={onOpenSettings}
          lang={lang}
          mode="drawer"
        />
      </div>
    </div>
  );
}

function AppShell() {
  const [theme, setTheme] = useState<ThemeName>(readInitialTheme);
  const [lang, setLang] = useState<Lang>(readInitialLang);
  const [courses, setCourses] = useState<CourseInfo[]>([]);
  const [course, setCourse] = useState<string>(() => localStorage.getItem('cc_course') || 'Orbit');
  const [showWelcome, setShowWelcome] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get('welcome') === '1',
  );
  const [booting, setBooting] = useState(true);
  const [loadingDemo, setLoadingDemo] = useState(false);

  const [settings, setSettings] = useState<SettingsConfig | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [overviewMinutes, setOverviewMinutes] = useState<number | undefined>(undefined);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [loadingDash, setLoadingDash] = useState(false);
  const [lenses, setLenses] = useState<LensMeta[]>([]);
  const ui = useWorkspace();
  const hasOverlay = useOverlayGuard();
  const isMobile = useIsMobileViewport();
  const mobileDesktopOverride = useStore(ui.mobileDesktopOverride);
  const doctor = useStore(ui.study.doctor);
  const setDoctor = ui.study.doctor.set;
  const [doctorRunning, setDoctorRunning] = useState(false);
  const [outline, setOutline] = useState<OutlineResponse | null>(null);
  const [view, setView] = useState<MainView>('dashboard');
  const [selectedConceptId, setSelectedConceptId] = useState<number | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<number | null>(null);
  const [pendingExamId, setPendingExamId] = useState<number | null>(null);
  const [practiceSubTab, setPracticeSubTab] = useState<'drill' | 'fsrs'>('drill');

  // Monotonic data version triggers open GraphView / Tree auto-refresh (P1-04)
  const [dataVersion, setDataVersion] = useState(0);
  // Monotonic course request guard prevents stale cross-course responses (P1-03)
  const courseReqRef = useRef(0);

  // Live hub counters & closed-exam locks
  const [dueCount, setDueCount] = useState(0);
  const [lockedExamMap, setLockedExamMap] = useState<Record<string, ExamLockInfo>>({});

  const demoCourses = courses.filter(c => c.is_demo).map(c => c.name);
  const activeCourse = useRef(course);
  const onboardingCheckedRef = useRef(false);

  const activeLockedExam = lockedExamMap[course] ?? null;
  const courseLocked = Boolean(activeLockedExam) || Boolean(dashboard?.locked);

  // Initialize motion, optics, smooth scroll & sound subsystems
  useEffect(() => {
    const cleanMotion = initPrismMotion();
    const cleanOptics = initPrismOptics();
    const cleanScroll = initSmoothScroll();
    const cleanSound = initPrismSound();
    return () => {
      cleanScroll();
      cleanOptics();
      cleanMotion();
      cleanSound();
    };
  }, []);

  // First-time onboarding auto-open: strictly on true first run
  // (no persisted done/skip flag AND no user-created courses)
  useEffect(() => {
    if (booting || onboardingCheckedRef.current) return;
    onboardingCheckedRef.current = true;
    const skipParam = new URLSearchParams(window.location.search).get('no_onboarding') === '1';
    if (shouldAutoOpenOnboarding(courses, skipParam)) {
      ui.onboarding.set(true);
    }
  }, [booting, courses]);

  // Warm only code, one module per idle turn. Lens images wait for intent.
  useEffect(() => {
    if (booting || showWelcome || !courses.length || isMobile) return;
    const queue = [() => warmView('practice'), () => warmView('tutor'), () => warmOverlay('settings')];
    let timer: number;
    let idle: number | undefined;
    const next = () => {
      queue.shift()?.();
      if (queue.length) schedule();
    };
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (window.requestIdleCallback) idle = window.requestIdleCallback(next);
        else next();
      }, 250);
    };
    schedule();
    return () => {
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
  }, [booting, showWelcome, courses.length, isMobile]);

  useEffect(() => {
    const root = document.documentElement;
    const dark = isDarkTheme(theme);
    root.dataset.theme = theme;
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
    localStorage.setItem('cc_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    localStorage.setItem('cc_lang', lang);
  }, [lang]);

  // Global 423 exam_locked handler: immediately lock course, close hint drawers & jump to exam
  const concealCourse = useCallback((targetCourse: string, exam: ExamLockInfo) => {
    setLockedExamMap(prev => ({ ...prev, [targetCourse]: exam }));
    setOverview(prev => prev && ({
      ...prev,
      courses: prev.courses.map(c => c.course === targetCourse ? { ...c, locked: true, recommended: null } : c),
    }));
    if (activeCourse.current !== targetCourse) return;
    courseReqRef.current++;
    setLoadingDash(false);
    ui.study.clearCourse();
    sourceTextRegistry.clear();
    setDashboard(prev => prev && prev.course === targetCourse ? {
      ...prev, locked: true, due_cards: [], weak_points: [], weak_chains: [],
      recommended: null, resume: null, active_exam: exam,
    } : null);
    setOutline(null);
    ui.command.set(false);
    ui.bridge.set(null);
    ui.memory.set(false);
    ui.cheatsheet.set(false);
    ui.lens.set(null);
    ui.source.set(null);
    setDueCount(0);
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith('cc_tutor_sid_' + targetCourse + '_')) sessionStorage.removeItem(key);
      }
    } catch {
      // Storage can be unavailable in a private window.
    }
  }, [ui]);

  const applyExamLock = useCallback(
    (targetCourse: string, exam: ExamLockInfo) => {
      concealCourse(targetCourse, exam);
      if (activeCourse.current !== targetCourse) return;
      ui.clock.sync(exam);
      setPendingExamId(exam.exam_id);
      setView('mock');
      playSound('lock', true);
      toast.warning(
        lang === 'zh'
          ? `「${targetCourse}」处于闭卷考试锁定中，已跳转考场 #${exam.exam_id}`
          : `${targetCourse} is locked in closed exam #${exam.exam_id}`,
      );
    },
    [lang, concealCourse, ui],
  );

  useEffect(() => {
    setExamLockedHandler(applyExamLock);
    return () => setExamLockedHandler(null);
  }, [applyExamLock]);

  useEffect(() => {
    if (!courses.length || showWelcome) return;
    const navigate = (next: MainView) => {
      if (hasOverlay()) return false;
      if (courseLocked && next !== 'mock' && next !== 'dashboard') return false;
      setView(next);
    };
    return bindShortcuts({
      'Mod+K': () => ui.command.set(v => !v),
      'Mod+/': () => ui.command.set(true),
      'Alt+1': () => navigate('dashboard'),
      'Alt+2': () => navigate('tutor'),
      'Alt+3': () => navigate('practice'),
      'Alt+4': () => navigate('vision'),
      'Alt+5': () => navigate('graph'),
      'Alt+6': () => navigate('mock'),
    });
  }, [courses.length, showWelcome, courseLocked, ui, hasOverlay]);

  const loadLenses = useCallback(async () => {
    try {
      const res = await apiPost<{ lenses: LensMeta[] }>('lens_list');
      setLenses(res.lenses ?? []);
    } catch {
      // non-fatal
    }
  }, []);

  const loadOverview = useCallback(
    async (minutes?: number) => {
      const useMin = minutes ?? overviewMinutes;
      if (minutes !== undefined) setOverviewMinutes(minutes);
      try {
        const res = await ui.study.refreshHome(useMin || undefined);
        if (res !== ui.study.home.get()) return;
        setOverview(res);
      } catch {
        // non-fatal
      }
    },
    [overviewMinutes],
  );

  const loadCourseContext = useCallback(
    async (targetCourse: string, minutesOverride?: number, haveOverview = false) => {
      const reqId = ++courseReqRef.current;
      setLoadingDash(true);
      try {
        const [dashRes] = await Promise.all([
          studyApi.dashboard(targetCourse, { cram_24h_mode: ui.study.cram24h.get() }),
          haveOverview ? undefined : loadOverview(minutesOverride),
        ]);
        if (reqId !== courseReqRef.current) return;
        setDashboard(dashRes);
        ui.clock.sync(dashRes.active_exam);
        setDueCount(dashRes.due_count ?? 0);

        if (dashRes.locked && dashRes.active_exam) {
          setOutline(null);
          applyExamLock(targetCourse, dashRes.active_exam);
          return;
        }

        // Clear any stale lock flag once backend reports unlocked
        setLockedExamMap((prev) => {
          if (!(targetCourse in prev)) return prev;
          const next = { ...prev };
          delete next[targetCourse];
          return next;
        });

        const [outlineRes, queueRes] = await Promise.all([
          apiPost<OutlineResponse>('outline', { course: targetCourse }, fresh => {
            if (reqId === courseReqRef.current) setOutline(fresh);
          }),
          apiPost<{ cards: SrsCard[] }>('review_queue', { course: targetCourse, limit: 100, ...ui.study.drillOptions() }).catch(
            () => ({ cards: [] }),
          ),
        ]);
        if (reqId !== courseReqRef.current) return;
        setOutline(outlineRes);
        setDueCount(queueRes.cards?.length ?? dashRes.due_count ?? 0);
        setSelectedConceptId((prev) => {
          if (prev !== null && outlineRes.concepts.some((c) => c.id === prev)) return prev;
          return outlineRes.concepts[0]?.id ?? null;
        });
      } catch (err) {
        if (reqId !== courseReqRef.current) return;
        toast.error(friendlyError(err).message);
      } finally {
        if (reqId === courseReqRef.current) setLoadingDash(false);
      }
    },
    [applyExamLock, loadOverview],
  );

  useEffect(() => ui.study.cram24h.subscribe(() => {
    if (course && !showWelcome) void loadCourseContext(course);
  }), [ui, course, showWelcome, loadCourseContext]);

  const loadOutlineOnly = useCallback(async (targetCourse: string) => {
    const reqId = courseReqRef.current;
    try {
      const [res, queueRes, dashRes] = await Promise.all([
        apiPost<OutlineResponse>('outline', { course: targetCourse }, fresh => {
            if (reqId === courseReqRef.current) setOutline(fresh);
          }),
        apiPost<{ cards: SrsCard[] }>('review_queue', { course: targetCourse, limit: 100, ...ui.study.drillOptions() }).catch(
          () => ({ cards: [] }),
        ),
        studyApi.dashboard(targetCourse, { cram_24h_mode: ui.study.cram24h.get() }),
      ]);
      if (reqId !== courseReqRef.current) return;
      setOutline(res);
      setDashboard(dashRes);
      setDueCount(queueRes.cards?.length ?? dashRes.due_count ?? 0);
      setSelectedConceptId((prev) => {
        if (prev !== null && res.concepts.some((c) => c.id === prev)) return prev;
        return res.concepts[0]?.id ?? null;
      });
    } catch (err) {
      if (reqId === courseReqRef.current) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    }
  }, []);

  // v5 Startup sequence: parallel settings / courses / overview / lens_list -> dashboard
  const bootstrap = useCallback(
    async (preferredCourse?: string) => {
      try {
        const syncModes = ui.coachModes.snapshot();
        const [settingsRes, courseRes, overviewRes, lensRes] = await Promise.all([
          apiPost<SettingsConfig>('settings'),
          apiPost<{ courses: CourseInfo[] }>('courses'),
          ui.study.refreshHome().catch(() => null),
          apiPost<{ lenses: LensMeta[] }>('lens_list').catch(() => ({ lenses: [] })),
        ]);
        const list = courseRes.courses ?? [];
        setSettings(settingsRes);
        syncModes(list);
        setCourses(list);
        if (overviewRes && overviewRes === ui.study.home.get()) setOverview(overviewRes);
        setLenses(lensRes.lenses ?? []);

        if (list.length === 0) {
          setShowWelcome(true);
          setOutline(null);
          setDashboard(null);
          setDueCount(0);
          return;
        }

        const picked =
          (preferredCourse && list.some((c) => c.name === preferredCourse) && preferredCourse) ||
          (list.some((c) => c.name === course) && course) ||
          list[0].name;

        activeCourse.current = picked;
        setCourse(picked);
        localStorage.setItem('cc_course', picked);
        await loadCourseContext(picked, undefined, Boolean(overviewRes) && !overviewMinutes);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBooting(false);
      }
    },
    [course, loadCourseContext],
  );

  useEffect(() => {
    bootstrap();
  }, []);


  // V5-06: Atomic reset of all course-scoped identifiers before switching, returning home, or importing
  const resetCourseScopedState = useCallback(() => {
    courseReqRef.current++;
    ui.study.clearCourse(true);
    sourceTextRegistry.clear();
    setSelectedConceptId(null);
    setPendingSessionId(null);
    setPendingExamId(null);
    ui.source.set(null);
    ui.lens.set(null);
    setOutline(null);
    setDashboard(null);
    ui.clock.sync(null);
  }, []);

  // P1-03 & V5-06: Atomically reset course-scoped IDs before loading the next course
  const handleSelectCourse = useCallback(async (nextCourse: string) => {
    resetCourseScopedState();
    activeCourse.current = nextCourse;
    setCourse(nextCourse);
    localStorage.setItem('cc_course', nextCourse);
    setShowWelcome(false);
    await loadCourseContext(nextCourse);
  }, [resetCourseScopedState, loadCourseContext]);

  const handleGoHome = () => {
    resetCourseScopedState();
    setShowWelcome(true);
  };

  const handleChangeCoachMode = useCallback((next: CoachMode) => {
    void ui.coachModes.change(course, next).catch((err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    });
  }, [course, ui]);

  const startDemo = useCallback(async (name: 'Atlas' | 'Sentinel') => {
    warmView('tutor');
    setLoadingDemo(true);
    try {
      const result = await apiPost<Record<string, {
        existing?: boolean;
        sample?: { concept_id: number; page_id: number; question_id: number };
      }>>('demo', { course: name });
      resetCourseScopedState();
      ui.onboarding.set(false);
      markOnboardingDone();
      setShowWelcome(false);
      await bootstrap(name);
      if (activeCourse.current !== name) return;
      const sample = result[name]?.sample;
      if (sample) setSelectedConceptId(sample.concept_id);
      setView('tutor');
      playSound('crystal');
      toast.success(result[name]?.existing
        ? lang === 'zh' ? `${name} 已存在，保留原课程` : `Opened existing course ${name}`
        : lang === 'zh' ? `${name} 示例课已就绪` : `${name} demo ready`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDemo(false);
    }
  }, [resetCourseScopedState, ui, bootstrap, lang]);

  const handleStartAtlasDemo = useCallback(() => startDemo('Atlas'), [startDemo]);
  const handleStartSentinelDemo = useCallback(() => startDemo('Sentinel'), [startDemo]);

  const clearDemo = useCallback(async (targetName = 'Atlas') => {
    try {
      await apiPost('demo_clear', { course: targetName });
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith('cc_tutor_sid_' + targetName + '_') || key === 'cc_active_exam_' + targetName) {
          sessionStorage.removeItem(key);
        }
      }
      for (const prefix of ['cc_submitted_exams_', 'cc_tree_order_', 'cc_sprint_order_']) {
        localStorage.removeItem(prefix + targetName);
      }
      setView('dashboard');
      resetCourseScopedState();
      await bootstrap();
      playSound('pebble');
      toast.success(
        lang === 'zh'
          ? `已无痕清理示例课「${targetName}」`
          : `Cleaned demo course "${targetName}"`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [resetCourseScopedState, bootstrap, lang]);

  const handleRunDoctor = useCallback(async () => {
    setDoctorRunning(true);
    try {
      await startDoctorJob<DoctorResult>({
        onDone: (res) => {
          setDoctor(res);
          setDoctorRunning(false);
          playSound('glint');
        },
        onCancelled: () => setDoctorRunning(false),
        onError: (err) => {
          toast.error(err.message);
          setDoctorRunning(false);
        },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setDoctorRunning(false);
    }
  }, []);

  const { handlePauseJob, handleResumeJob, handleCancelJob, handleOfflineBridgeFromIsland,
    runAsyncJob, runIndexJob } = useJobController(lang);

  const handleStartPracticeForConcept = useCallback(async (conceptId: number) => {
    try {
      await studyApi.practice(course, conceptId, { lang, ...ui.study.drillOptions() });
      setPracticeSubTab('drill');
      setView('practice');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [course, lang, ui]);

  const handleJumpToConcept = useCallback((conceptId: number) => {
    setSelectedConceptId(conceptId);
    setPendingSessionId(null);
    setView('tutor');
    setShowWelcome(false);
  }, []);

  const handleResumeStudy = useCallback((kind: 'practice' | 'tutor' | 'review', targetId: number) => {
    if (kind === 'tutor') {
      setPendingSessionId(targetId);
      setView('tutor');
    } else if (kind === 'practice') {
      setPracticeSubTab('drill');
      setView('practice');
    } else {
      setPracticeSubTab('fsrs');
      setView('practice');
    }
    setShowWelcome(false);
  }, []);

  const handleExamStateChanged = useCallback(
    (exam: MockExam | null) => {
      if (!exam || exam.course !== activeCourse.current) return;
      ui.clock.sync(exam.status === 'active' ? exam : null);
      if (exam.status === 'active' && exam.mode === 'closed') {
        concealCourse(exam.course, {
          exam_id: exam.exam_id,
          mode: 'closed',
          deadline: exam.deadline,
          remaining_seconds: exam.remaining_seconds,
        });
      } else if (exam.status === 'submitted') {
        setLockedExamMap((prev) => {
          if (!(exam.course in prev)) return prev;
          const next = { ...prev };
          delete next[exam.course];
          return next;
        });
        // Refresh dashboard, overview, and review queue after exam submission
        loadCourseContext(exam.course);
      }
    },
    [loadCourseContext, concealCourse, ui],
  );

  const handleSnapshotRestored = useCallback(async () => {
    // Clear all frontend ID & session caches after snapshot restore
    try {
      const keys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('cc_')) keys.push(k);
      }
      keys.forEach((k) => sessionStorage.removeItem(k));
    } catch {
      // ignore
    }
    setSelectedConceptId(null);
    setPendingSessionId(null);
    setPendingExamId(null);
    setLockedExamMap({});
    ui.clock.sync(null);
    ui.jobs.set({});
    setDataVersion((v) => v + 1);
    await bootstrap();
  }, [bootstrap]);

  const handleExportAnki = async () => {
    try {
      const st = await downloadAnkiPackage(course);
      if (st === 'no_cards') {
        toast.info(lang === 'zh' ? '尚无闪卡，请前往速查表一键生成并导出' : 'No cards yet');
        ui.cheatsheet.set(true);
      } else {
        toast.success(lang === 'zh' ? '已开始下载 Anki (.apkg)' : 'Anki export started');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportObsidian = async () => {
    try {
      await downloadObsidianPackage(course);
      toast.success(lang === 'zh' ? '已导出 Obsidian 双链库 (.zip)' : 'Obsidian vault exported');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportSnapshot = async () => {
    try {
      await downloadSnapshot(course);
      toast.success(lang === 'zh' ? `已导出「${course}」快照 (.zip)` : 'Snapshot exported');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const loadCoursesOnly = useCallback(async () => {
    try {
      const syncModes = ui.coachModes.snapshot();
      const courseRes = await apiPost<{ courses: CourseInfo[] }>('courses');
      syncModes(courseRes.courses ?? []);
      setCourses(courseRes.courses ?? []);
    } catch (err) {
      toast.error(friendlyError(err).message);
    }
  }, []);

  // Keep memoized routes independent of shell updates (theme, jobs, due count).
  const refreshDashboard = useCallback((minutes?: number) => loadCourseContext(course, minutes), [course, loadCourseContext]);
  const clearCurrentDemo = useCallback(() => clearDemo(course), [course, clearDemo]);
  const resumeExam = useCallback((id: number) => {
    setPendingExamId(id);
    setView('mock');
  }, []);
  const openLens = useCallback((lensId: string, opts?: {
    conceptId?: number | null; questionId?: number | null; topic?: string;
  }) => ui.lens.set({ lensId, conceptId: opts?.conceptId ?? null, questionId: opts?.questionId ?? null, topic: opts?.topic }), [ui]);
  const openReview = useCallback(() => {
    setPracticeSubTab('fsrs');
    setView('practice');
  }, []);
  const openTutor = useCallback(() => setView('tutor'), []);
  const openMock = useCallback(() => setView('mock'), []);
  const consumeSession = useCallback(() => setPendingSessionId(null), []);
  const refreshOutline = useCallback(() => loadOutlineOnly(course), [course, loadOutlineOnly]);
  const dataChanged = useCallback(() => setDataVersion(v => v + 1), []);
  const openMemory = useCallback(() => ui.memory.set(true), [ui]);
  const openBridge = useCallback((prompt: string, title: string) => ui.bridge.set({ prompt, title }), [ui]);
  const openSettings = useCallback(() => ui.settings.set(true), [ui]);

  const inWorkspace = !showWelcome && courses.length > 0;
  const isLanClient =
    typeof window !== 'undefined' &&
    window.location.hostname !== '127.0.0.1' &&
    window.location.hostname !== 'localhost';
  const useMobilePocket =
    isMobile && !mobileDesktopOverride && !courseLocked && (inWorkspace || isLanClient);

  return (
    <div className="relative min-h-screen bg-[var(--side)]">
      {/* Scrolling canvas — NEVER nest fixed drawers/island/toasts inside */}
      <div
        data-drawer-canvas
        className="relative min-h-screen overflow-x-clip bg-[var(--paper)] text-[var(--ink)]"
      >
        <img
          src={AMBIENT_AURORA}
          alt=""
          aria-hidden="true"
          data-testid="ambient-aurora"
          loading="lazy"
          decoding="async"
          className="cc-l0-aurora no-print"
        />

      {/* Main Content with ErrorBoundary */}
      <main
        className="relative z-10"
        onMouseOver={event => {
          if ((event.target as Element).closest('[data-little-source]')) warmOverlay('little');
        }}
      >
        <ErrorBoundary
          fallbackTitle={lang === 'zh' ? '视图渲染异常，已拦截白屏' : 'View render error intercepted'}
          onReset={() => {
            resetCourseScopedState();
            setView('dashboard');
          }}
        >
        {useMobilePocket ? (
          <Suspense fallback={<div className="grid min-h-screen place-items-center text-sm text-[var(--mute)]" role="status">
            {lang === 'zh' ? '正在载入口袋复习模式…' : 'Loading Pocket Mode…'}
          </div>}>
            <MobilePocketShell
              courses={courses}
              course={course}
              onSelectCourse={handleSelectCourse}
              onExitPocketMode={() => ui.mobileDesktopOverride.set(true)}
              lang={lang}
            />
          </Suspense>
        ) : (
        <div key={booting ? 'boot' : showWelcome || !courses.length ? 'welcome' : `${course}:${view}`}>
        <Suspense fallback={<div className="grid min-h-screen place-items-center text-sm text-[var(--mute)]" role="status">
          {lang === 'zh' ? '正在加载…' : 'Loading…'}
        </div>}>
        {booting ? (
          <div className="flex min-h-screen items-center justify-center text-sm text-[var(--mute)]">
            {lang === 'zh' ? '正在载入 Cram Coach 5.0 工作台...' : 'Loading Cram Coach 5.0...'}
          </div>
        ) : showWelcome || courses.length === 0 ? (
          <WelcomeView
            theme={theme}
            lang={lang}
            loadingDemo={loadingDemo}
            hasAtlasDemo={demoCourses.includes('Atlas') && courses.some((c) => c.name === 'Atlas')}
            onStartDemo={handleStartAtlasDemo}
            onStartSentinel={handleStartSentinelDemo}
            onClearSentinel={demoCourses.includes('Sentinel') ? () => clearDemo('Sentinel') : undefined}
            onClearAtlasDemo={() => clearDemo('Atlas')}
            onOpenImport={() => {
              ui.importer.set('import');
            }}
            onReplayOnboarding={() => ui.onboarding.set(true)}
          />
        ) : view === 'dashboard' ? (
          <DashboardView
            course={course}
            courses={courses}
            overview={overview}
            dashboard={dashboard}
            loading={loadingDash}
            onRefresh={refreshDashboard}
            onSelectCourse={handleSelectCourse}
            onLaunchAtlasDemo={handleStartAtlasDemo}
            onLaunchSentinel={handleStartSentinelDemo}
            onSelectConcept={handleJumpToConcept}
            isDemo={demoCourses.includes(course)}
            onClearDemo={clearCurrentDemo}
            onResumeStudy={handleResumeStudy}
            onResumeExam={resumeExam}
            onRunLens={openLens}
            onJumpToFsrs={openReview}
            onJumpToTutor={openTutor}
            onOpenMock={openMock}
            onCoursesChanged={loadCoursesOnly}
            lang={lang}
          />
        ) : view === 'tutor' ? (
          <TutorView
            course={course}
            outline={outline}
            lenses={lenses}
            dataVersion={dataVersion}
            onChangeCoachMode={handleChangeCoachMode}
            selectedConceptId={selectedConceptId}
            pendingSessionId={pendingSessionId}
            onPendingSessionConsumed={consumeSession}
            onSelectConcept={setSelectedConceptId}
            onRefreshOutline={refreshOutline}
            onDataChanged={dataChanged}
            onStartPracticeForConcept={handleStartPracticeForConcept}
            onJumpToFsrs={openReview}
            onOpenMemory={openMemory}
            onRunLens={openLens}
            onDueCountChange={setDueCount}
            onRunAsyncJob={runAsyncJob}
            onRunIndexJob={runIndexJob}
            onOpenBridge={openBridge}
            onOpenSettings={openSettings}
            settings={settings}
            lang={lang}
          />
        ) : view === 'practice' ? (
          <PracticeView
            course={course}
            initialSubTab={practiceSubTab}
            onDueCountChange={setDueCount}
            onJumpToConcept={handleJumpToConcept}
            onRunLens={openLens}
            onRunAsyncJob={runAsyncJob}
            onOpenSettings={openSettings}
            lang={lang}
          />
        ) : view === 'vision' ? (
          <VisionSolverView
            course={course}
            outline={outline}
            settings={settings}
            onRunAsyncJob={runAsyncJob}
            onOpenPage={(pageId, cite) => ui.source.set({ pageId, cite: cite || '' })}
            onOpenSettings={() => ui.settings.set(true)}
            onJumpToFsrs={() => {
              setPracticeSubTab('fsrs');
              setView('practice');
            }}
            lang={lang}
          />
        ) : view === 'graph' ? (
          <GraphView
            course={course}
            dataVersion={dataVersion}
            onSelectConceptForTutor={handleJumpToConcept}
            lang={lang}
          />
        ) : (
          <MockExamView
            course={course}
            pendingExamId={pendingExamId}
            onPendingExamConsumed={() => setPendingExamId(null)}
            settings={settings}
            onRunAsyncJob={runAsyncJob}
            onExamStateChanged={handleExamStateChanged}
            onOpenPage={(pageId, cite) => ui.source.set({ pageId, cite: cite || '' })}
            onJumpToConcept={handleJumpToConcept}
            onJumpToFsrs={() => {
              setPracticeSubTab('fsrs');
              setView('practice');
            }}
            onRunLens={(lensId, opts) =>
              ui.lens.set({
                lensId,
                questionId: opts?.questionId ?? null,
                conceptId: opts?.conceptId ?? null,
              })
            }
            lang={lang}
          />
        )}
        </Suspense>
        </div>
        )}
        </ErrorBoundary>
      </main>
      </div>

      {/* Outer Sibling Layer (DynamicIsland, Utilities, Drawers, Modals, Toasts) */}
      {!useMobilePocket ? (
        <DynamicIsland
          courses={courses}
          course={course}
          onSelectCourse={handleSelectCourse}
          view={view}
          onSelectView={(v) => {
            if (courseLocked && v !== 'mock' && v !== 'dashboard') return;
            setView(v);
            setShowWelcome(false);
          }}
          daysLeft={dashboard?.days ?? outline?.days ?? null}
          dueCount={dueCount}
          courseLocked={courseLocked}
          onJumpToFsrs={() => {
            if (courseLocked) return;
            setPracticeSubTab('fsrs');
            setView('practice');
            setShowWelcome(false);
          }}
          onChangeCoachMode={handleChangeCoachMode}
          settings={settings}
          doctor={doctor}
          doctorRunning={doctorRunning}
          onRunDoctor={handleRunDoctor}
          onPauseJob={handlePauseJob}
          onResumeJob={handleResumeJob}
          onCancelJob={handleCancelJob}
          onOfflineBridge={handleOfflineBridgeFromIsland}
          onOpenMemory={() => ui.memory.set(true)}
          onOpenLensStudio={() => ui.studio.set(true)}
          onOpenFolders={() => ui.importer.set('folders')}
          onOpenSettings={() => ui.settings.set(true)}
          onOpenCommand={() => ui.command.set(true)}
          onOpenCheatsheet={() => ui.cheatsheet.set(true)}
          onOpenLanPairing={() => ui.lanPairing.set(true)}
          t0Mastery={dashboard?.t0_mastery ?? null}
          compactJobOnly={!inWorkspace}
          demoCourses={demoCourses}
          onClearDemoCourse={clearDemo}
          lang={lang}
        />
      ) : null}

      {inWorkspace && !useMobilePocket ? (
        <button
          type="button"
          data-testid="util-home"
          onClick={handleGoHome}
          title={lang === 'zh' ? '返回欢迎首页' : 'Welcome Home'}
          aria-label={lang === 'zh' ? '返回首页' : 'Home'}
          className="cc-home-btn no-print fixed left-3 top-3.5 z-[60] hidden xl:inline-flex size-8 items-center justify-center rounded-full border border-[var(--line)]/80 bg-[var(--card)]/88 text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          <Home className="size-3.5" />
        </button>
      ) : null}

      {!useMobilePocket ? (
        <TopUtilities
          theme={theme}
          onChangeTheme={setTheme}
          lang={lang}
          onToggleLang={() => setLang((l) => (l === 'zh' ? 'en' : 'zh'))}
          onOpenSearch={() => ui.command.set(true)}
          onOpenLensStudio={() => ui.studio.set(true)}
          onOpenMemory={() => ui.memory.set(true)}
          onOpenImport={() => ui.importer.set('import')}
          onOpenCheatsheet={() => ui.cheatsheet.set(true)}
          onOpenSettings={() => ui.settings.set(true)}
          onReplayOnboarding={() => ui.onboarding.set(true)}
          settings={settings}
          showCourseTools={inWorkspace}
          courseLocked={courseLocked}
        />
      ) : null}

      {/* Global Little Tutor Overlay (hidden during closed exam lock & pocket mode) */}
      {inWorkspace && !useMobilePocket ? (
        <SelectionOverlay>
        <LittleTutorOverlay
          course={course}
          lenses={lenses}
          concepts={outline?.concepts ?? []}
          courseLocked={courseLocked}
          settings={settings}
          onRunAsyncJob={runAsyncJob}
          onOpenPage={(pageId, cite) => ui.source.set({ pageId, cite: cite || '' })}
          onJumpToConcept={handleJumpToConcept}
          onOpenMemory={() => ui.memory.set(true)}
          lang={lang}
        />
        </SelectionOverlay>
      ) : null}

      {/* Centralized Drawers & Modals */}
      <DeferredSlot store={ui.memory}>
        {(memoryOpen) => (
          <MemoryDrawer
            open={memoryOpen}
            onClose={() => ui.memory.set(false)}
            course={course}
            outline={outline}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.studio}>
        {(lensStudioOpen) => (
          <LensStudioDrawer
            open={lensStudioOpen}
            onClose={() => ui.studio.set(false)}
            lenses={lenses}
            onRefreshLenses={loadLenses}
            onRunLens={(lensId) => ui.lens.set({ lensId })}
            courseLocked={courseLocked}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.lens}>
        {(lensRunnerTarget) => (
          <LensRunnerModal
            open={Boolean(lensRunnerTarget)}
            course={course}
            lenses={lenses}
            concepts={outline?.concepts ?? []}
            target={lensRunnerTarget}
            settings={settings}
            onClose={() => ui.lens.set(null)}
            onRunAsyncJob={runAsyncJob}
            onCancelJob={handleCancelJob}
            onOpenPage={(pageId, cite) => ui.source.set({ pageId, cite: cite || '' })}
            onJumpToConcept={handleJumpToConcept}
            onOpenMemory={() => ui.memory.set(true)}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.cheatsheet}>
        {(cheatsheetOpen) => (
          <CheatsheetDrawer
            open={cheatsheetOpen}
            onClose={() => ui.cheatsheet.set(false)}
            course={course}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.settings}>
        {(settingsOpen) => (
          <SettingsDrawer
            open={settingsOpen}
            onClose={() => ui.settings.set(false)}
            settings={settings}
            doctor={doctor}
            onDoctorUpdate={setDoctor}
            onSettingsUpdated={(s) => {
              setSettings(s);
              if (inWorkspace) loadOutlineOnly(course);
            }}
            onRunAsyncJob={runAsyncJob}
            onReplayOnboarding={() => ui.onboarding.set(true)}
            onOpenLanPairing={() => ui.lanPairing.set(true)}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.onboarding}>
        {(onboardingOpen) => (
          <OnboardingModal
            open={onboardingOpen}
            onSkip={() => {
              markOnboardingDone();
              ui.onboarding.set(false);
            }}
            onComplete={() => {
              markOnboardingDone();
              ui.onboarding.set(false);
            }}
            onOpenSettings={() => ui.settings.set(true)}
            onStartAtlasDemo={handleStartAtlasDemo}
            onClearAtlasDemo={() => clearDemo('Atlas')}
            onOpenImport={() => {
              ui.importer.set('import');
            }}
            hasAtlasDemo={demoCourses.includes('Atlas') && courses.some((c) => c.name === 'Atlas')}
            loadingDemo={loadingDemo}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.command}>
        {(commandOpen) => (
          <CommandPalette
            open={commandOpen}
            onClose={() => ui.command.set(false)}
            courses={courses}
            course={course}
            courseLocked={courseLocked}
            outline={outline}
            lenses={lenses}
            onSelectCourse={handleSelectCourse}
            onSelectView={(v) => setView(v)}
            onSelectConcept={handleJumpToConcept}
            onRunLens={(lensId) => ui.lens.set({ lensId })}
            onJumpToPage={(pageId, cite) => ui.source.set({ pageId, cite })}
            onOpenCheatsheet={() => ui.cheatsheet.set(true)}
            onOpenMemory={() => ui.memory.set(true)}
            onOpenImport={() => {
              ui.importer.set('import');
            }}
            onOpenLensStudio={() => ui.studio.set(true)}
            onOpenSettings={() => ui.settings.set(true)}
            onExportAnki={handleExportAnki}
            onExportObsidian={handleExportObsidian}
            onExportSnapshot={handleExportSnapshot}
            onOpenLanPairing={() => ui.lanPairing.set(true)}
            onToggleZen={() => ui.zenMode.set((v) => !v)}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.importer}>
        {(importInitialTab) => (
          <ImportDrawer
            open={importInitialTab !== null}
            onClose={() => ui.importer.set(null)}
            course={course}
            hasCourses={courses.length > 0}
            courseNames={courses.map(c => c.name)}
            initialTab={importInitialTab ?? 'import'}
            onImported={async (name, stats) => {
              // V5-06: Clear stale concept_id and old course scope BEFORE loading and leaving WelcomeView
              resetCourseScopedState();
              setDataVersion((v) => v + 1);
              await bootstrap(name);
              setShowWelcome(false);
              if (stats?.paper_candidates?.length) {
                ui.importer.set('papers');
              }
            }}
            onSnapshotRestored={handleSnapshotRestored}
            onRunIndexJob={runIndexJob}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.bridge}>
        {(bridgeModal) => (
          <OfflineBridgeModal
            open={Boolean(bridgeModal)}
            title={bridgeModal?.title ?? ''}
            prompt={bridgeModal?.prompt ?? ''}
            onClose={() => ui.bridge.set(null)}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.nodeDigestTarget}>
        {(digestTarget) => (
          <NodeDigestDrawer
            open={Boolean(digestTarget)}
            course={digestTarget?.course ?? course}
            conceptId={digestTarget?.conceptId ?? null}
            onClose={() => ui.nodeDigestTarget.set(null)}
            onJumpToTutor={handleJumpToConcept}
            lang={lang}
          />
        )}
      </DeferredSlot>

      <DeferredSlot store={ui.lanPairing}>
        {(lanOpen) => (
          <LanPairingDrawer
            open={lanOpen}
            onClose={() => ui.lanPairing.set(false)}
            lang={lang}
          />
        )}
      </DeferredSlot>

      {/* Quick Source Page Modal — z-78 sits cleanly ABOVE Little Tutor z-65 (fixes P1-16!) */}
      <Slot store={ui.source}>
        {(quickPageModal) => (
          quickPageModal ? (
            <QuickSourcePageModal
              course={course}
              pageId={quickPageModal.pageId}
              cite={quickPageModal.cite}
              onClose={() => ui.source.set(null)}
              onRunAsyncJob={runAsyncJob}
              onOpenSettings={() => ui.settings.set(true)}
              lang={lang}
            />
          ) : null
        )}
      </Slot>

      <Toaster
        position="bottom-left"
        theme={isDarkTheme(theme) ? 'dark' : 'light'}
        richColors
        closeButton
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary fallbackTitle="应用遇到意外错误，已安全拦截">
      <OverlayStackProvider>
        <WorkspaceProvider>
          <AppShell />
        </WorkspaceProvider>
      </OverlayStackProvider>
    </ErrorBoundary>
  );
}
