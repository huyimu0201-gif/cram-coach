import { memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { apiPost, studyApi, clearStudyCache, setExamLockedHandler } from '@/lib/api';
import { MotionConfig } from 'motion/react';
import { usePrismPrefs } from '@/lib/prismMotion';
import { playSound } from '@/lib/prismSound';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import type { useJobController } from '@/lib/useJobController';
import { useOverlayGuard } from '@/lib/overlayStack';
import { markOnboardingDone } from '@/lib/v5Helpers';
import { toast } from '@/components/ui/sonner';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { WelcomeView } from '@/components/WelcomeView';
import { WorkspacePanels } from '@/components/WorkspacePanels';
import { WorkspaceFrame } from '@/components/WorkspaceFrame';
import { DashboardView as DashboardViewComponent } from '@/views/DashboardView';
import { TutorView, PracticeView, VisionSolverView, GraphView, MockExamView, LibraryView, warmView } from '@/lib/viewModules';
import { warmOverlay } from '@/lib/overlayModules';
import { friendlyError } from '@/lib/friendlyErrors';
import { bindShortcuts } from '@/lib/shortcuts';
import { sourceTextRegistry } from '@/lib/littleSource';
import { affectedCourse, clearTutorSessions, onLibraryChange, reconcileLibrary, UNDO_SNAPSHOT_KEY, type LibraryChange } from '@/lib/libraryState';
import type {
  BackupHealth, CoachMode, CourseInfo, DashboardResponse, ExamLockInfo, Lang, LensMeta, MainView, MediaItem,
  MockExam, OutlineResponse, OverviewResponse, PriorityItem, SettingsConfig, ThemeName,
} from '@/lib/types';
import '@/styles/workspace.css';

const DashboardView = memo(DashboardViewComponent);
type WorkspaceProps = { jobs: ReturnType<typeof useJobController>; lang: Lang; theme: ThemeName; onTheme: (theme: ThemeName) => void; onToggleLang: () => void };

// Pocket uses CSS feedback only. Keep the motion runtime out of its entry bundle.
export default function DesktopWorkspace(props: WorkspaceProps) {
  const [prefs] = usePrismPrefs();
  return <MotionConfig reducedMotion={prefs.motion === 'off' ? 'always' : 'user'}>
    <DesktopContent {...props} />
  </MotionConfig>;
}

function DesktopContent({ jobs, lang, theme, onTheme, onToggleLang }: WorkspaceProps) {
  const ui = useWorkspace();
  const hasOverlay = useOverlayGuard();
  const { resetJobs } = jobs;
  const [health, setHealth] = useState<BackupHealth | null>(null);
  const [undoId, setUndoId] = useState(() => sessionStorage.getItem(UNDO_SNAPSHOT_KEY));
  const [libraryTab, setLibraryTab] = useState<'courses' | 'backups' | 'trash'>('courses');
  const [plan, setPlan] = useState<PriorityItem[]>([]);
  const [openingPlan, setOpeningPlan] = useState(false);
  const [initialMedia, setInitialMedia] = useState<MediaItem | null>(null);
  const [bootError, setBootError] = useState(false);
  const [libraryEpoch, setLibraryEpoch] = useState(0);
  const bootstrapEpoch = useRef(0);
  const planBusy = useRef(false);
  const zen = useStore(ui.zenMode);
  const isDesktopOnPhone = useStore(ui.mobileDesktopOverride);
  const zh = lang === 'zh';
  const [courses, setCourses] = useState<CourseInfo[]>([]);
  const [course, setCourse] = useState<string>(() => localStorage.getItem('cc_course') || '');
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


  const activeCourse = useRef(course);


  const activeLockedExam = lockedExamMap[course] ?? null;
  const courseLocked = Boolean(activeLockedExam) || Boolean(dashboard?.locked);

  const archived = courses.some(c => c.name === course && c.status === 'archived');
  const inWorkspace = !showWelcome && (courses.length > 0 || view === 'library');
  const loadHealth = useCallback(async () => {
    try { setHealth(await studyApi.backupHealth()); }
    catch { setHealth(null); }
  }, []);
  useEffect(() => {
    void loadHealth();
    const visible = () => { if (!document.hidden) void loadHealth(); };
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, [loadHealth]);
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
    ui.panel.set(null);
    ui.source.set(null);
    setPlan([]);
    setInitialMedia(null);
    setDueCount(0);
    try {
      clearTutorSessions(targetCourse, sessionStorage);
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

  const loadCourseContext = useCallback(async (target: string, minutes?: number, haveOverview = false) => {
    if (!target) return;
    const ticket = ++courseReqRef.current;
    setLoadingDash(true);
    try {
      const [dash] = await Promise.all([
        studyApi.dashboard(target, { cram_24h_mode: ui.study.cram24h.get() }),
        haveOverview ? undefined : loadOverview(minutes),
      ]);
      if (ticket !== courseReqRef.current || target !== activeCourse.current) return;
      setDashboard(dash);
      ui.clock.sync(dash.active_exam);
      setDueCount(dash.due_count);
      if (dash.locked && dash.active_exam) {
        applyExamLock(target, dash.active_exam);
        return;
      }
      setLockedExamMap(prev => {
        if (!(target in prev)) return prev;
        const next = { ...prev };
        delete next[target];
        return next;
      });
      const receive = (outline: OutlineResponse) => {
        if (ticket !== courseReqRef.current || target !== activeCourse.current) return;
        setOutline(outline);
        setSelectedConceptId(prev => prev && outline.concepts.some(c => c.id === prev) ? prev : outline.concepts[0]?.id ?? null);
      };
      receive(await apiPost<OutlineResponse>('outline', { course: target }, receive));
    } catch (err) {
      if (ticket === courseReqRef.current) toast.error(zh ? friendlyError(err).message : 'Could not load this course.');
    } finally {
      if (ticket === courseReqRef.current) setLoadingDash(false);
    }
  }, [applyExamLock, loadOverview, ui, zh]);

  useEffect(() => ui.study.cram24h.subscribe(() => {
    if (course && activeCourse.current === course && !showWelcome) void loadCourseContext(course);
  }), [ui, course, showWelcome, loadCourseContext]);

  const bootstrap = useCallback(async (preferred?: string) => {
    const ticket = ++bootstrapEpoch.current;
    setBootError(false);
    try {
      const syncModes = ui.coachModes.snapshot();
      const [settingsRes, courseRes, overviewRes, lensRes] = await Promise.all([
        apiPost<SettingsConfig>('settings'),
        apiPost<{ courses: CourseInfo[] }>('courses'),
        ui.study.refreshHome(overviewMinutes).catch(() => null),
        apiPost<{ lenses: LensMeta[] }>('lens_list').catch(() => ({ lenses: [] })),
      ]);
      if (bootstrapEpoch.current !== ticket) return;
      const list = courseRes.courses ?? [];
      setSettings(settingsRes);
      syncModes(list);
      setCourses(list);
      if (overviewRes === ui.study.home.get()) setOverview(overviewRes);
      setLenses(lensRes.lenses ?? []);
      const candidate = preferred ?? activeCourse.current;
      const picked = list.find(c => c.name === candidate)?.name
        ?? list.find(c => c.status !== 'archived')?.name ?? list[0]?.name ?? '';
      activeCourse.current = picked;
      setCourse(picked);
      if (!picked) {
        localStorage.removeItem('cc_course');
        setOutline(null);
        setDashboard(null);
        setDueCount(0);
        return;
      }
      localStorage.setItem('cc_course', picked);
      await loadCourseContext(picked, undefined, !!overviewRes);
    } catch {
      if (bootstrapEpoch.current === ticket) setBootError(true);
    } finally {
      if (bootstrapEpoch.current === ticket) setBooting(false);
    }
  }, [ui, overviewMinutes, loadCourseContext]);

  useEffect(() => {
    void bootstrap();
    return () => {
      bootstrapEpoch.current++;
      courseReqRef.current++;
      ui.panel.set(null);
      ui.source.set(null);
      ui.clock.sync(null);
      sourceTextRegistry.clear();
    };
  }, []);

  const resetCourseScopedState = useCallback((keepImporter = false) => {
    courseReqRef.current++;
    ui.study.clearCourse(true);
    sourceTextRegistry.clear();
    setSelectedConceptId(null);
    setPendingSessionId(null);
    setPendingExamId(null);
    setPlan([]);
    setInitialMedia(null);
    setPracticeSubTab('drill');
    if (!keepImporter || ui.panel.get()?.kind !== 'importer') ui.panel.set(null);
    ui.source.set(null);
    setOutline(null);
    setDashboard(null);
    setDueCount(0);
    setLoadingDash(false);
    ui.clock.sync(null);
  }, [ui]);

  const handleSelectCourse = useCallback(async (nextCourse: string) => {
    if (!courses.some(c => c.name === nextCourse)) return;
    bootstrapEpoch.current++;
    resetCourseScopedState();
    activeCourse.current = nextCourse;
    setCourse(nextCourse);
    localStorage.setItem('cc_course', nextCourse);
    setView('dashboard');
    setShowWelcome(false);
    await loadCourseContext(nextCourse);
  }, [resetCourseScopedState, loadCourseContext, courses]);

  const navigate = useCallback((next: MainView, tab: 'courses' | 'backups' | 'trash' = 'courses') => {
    if (courseLocked && next !== 'mock' && next !== 'dashboard') return;
    if (!course && next !== 'library') return;
    if (archived && !['dashboard', 'library', 'graph'].includes(next)) return;
    if (next === 'library') setLibraryTab(tab);
    if (next !== 'vision') setInitialMedia(null);
    if (next !== 'practice') { setPlan([]); setPracticeSubTab('drill'); }
    else if (view !== 'practice') setPlan([]);
    if (next === 'dashboard' && course) void loadCourseContext(course);
    setShowWelcome(false);
    setView(next);
  }, [course, courseLocked, archived, loadCourseContext, view]);

  useEffect(() => {
    const go = (next: MainView) => hasOverlay() ? false : navigate(next);
    const search = () => {
      if (!course || !inWorkspace || hasOverlay() || courseLocked) return false;
      ui.panel.set({ kind: 'command' });
    };
    return bindShortcuts({
      'Mod+K': search, 'Mod+/': search,
      Esc: () => {
        if (hasOverlay() || !ui.zenMode.get()) return false;
        ui.zenMode.set(false);
      },
      'Alt+1': () => go('dashboard'), 'Alt+2': () => go('tutor'), 'Alt+3': () => go('practice'),
      'Alt+4': () => go('vision'), 'Alt+5': () => go('graph'), 'Alt+6': () => go('mock'),
    });
  }, [course, inWorkspace, courseLocked, ui, hasOverlay, navigate]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [course, view, showWelcome]);

  const handleGoHome = () => {
    if (courseLocked) return;
    ui.zenMode.set(false);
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
      ui.panel.set(null);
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

  const loadCoursesOnly = useCallback(async () => {
    const epoch = bootstrapEpoch.current;
    try {
      const syncModes = ui.coachModes.snapshot();
      const courseRes = await apiPost<{ courses: CourseInfo[] }>('courses');
      if (epoch !== bootstrapEpoch.current) return;
      syncModes(courseRes.courses ?? []);
      setCourses(courseRes.courses ?? []);
    } catch (err) {
      toast.error(friendlyError(err).message);
    }
  }, [ui]);

  const changeLibrary = useCallback(async (change: LibraryChange, remote = false) => {
    const before = activeCourse.current;
    const full = change.kind === 'restore' && change.course === null;
    if (remote && !full && before && affectedCourse(change) !== before) {
      // A different tab edited a different course. Keep this tab's live answer,
      // selection, panel, exam clock and scroll position intact.
      await reconcileLibrary(change, true);
      await Promise.all([loadCoursesOnly(), loadOverview(), loadHealth()]);
      return;
    }
    const requested = change.kind === 'rename' && before === change.previous ? change.course
      : change.kind === 'delete' && before === change.course ? '' : full ? '' : before;
    bootstrapEpoch.current++;
    resetCourseScopedState();
    clearStudyCache();
    ui.study.clearCourse();
    setOverview(null);
    setLockedExamMap({});
    ui.completion.set(null);
    if (full) {
      activeCourse.current = '';
      ui.study.resetLibrary();
      ui.coachModes.reset();
      resetJobs();
      setUndoId(change.undoId ?? null);
      setOverviewMinutes(undefined);
      setLibraryTab('backups');
    } else if (change.kind === 'restore') setLibraryTab('courses');
    ui.zenMode.set(false);
    setLibraryEpoch(n => n + 1);
    setDataVersion(n => n + 1);
    setCourses([]);
    setShowWelcome(false);
    setView('library');
    setCourse(requested);
    activeCourse.current = requested;
    const { incomplete } = await reconcileLibrary(change, remote);
    if (incomplete) toast.warning(zh ? '学习库已更新，但本浏览器未能完全更新本地存储。请检查离线数据。'
      : 'Library updated. Browser storage was not fully updated. Check offline data.');
    await Promise.all([bootstrap(requested), loadHealth()]);
  }, [ui, zh, bootstrap, loadHealth, loadCoursesOnly, loadOverview, resetCourseScopedState, resetJobs]);

  useEffect(() => onLibraryChange(change => { void changeLibrary(change, true); }), [changeLibrary]);

  const clearDemo = useCallback(async (name: string) => {
    if (!courses.some(c => c.name === name && c.is_demo)) return;
    if (!window.confirm(zh ? '将示例课「' + name + '」移到回收站？7 天内可以恢复。'
      : 'Move demo “' + name + '” to trash? You can recover it for 7 days.')) return;
    try {
      await studyApi.deleteCourse(name, name);
      await changeLibrary({ kind: 'delete', course: name });
      setLibraryTab('trash');
    } catch (err) { toast.error(friendlyError(err).message); }
  }, [changeLibrary, courses, zh]);

  const handleStartPracticeForConcept = useCallback(async (conceptId: number) => {
    try {
      await studyApi.practice(course, conceptId, { lang, ...ui.study.drillOptions() });
      if (activeCourse.current !== course) return;
      setPlan([]);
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

  const refreshDashboard = useCallback(async (minutes?: number) => {
    setDataVersion(v => v + 1);
    await loadCourseContext(course, minutes);
  }, [course, loadCourseContext]);
  const resumeExam = useCallback((id: number) => {
    setPendingExamId(id);
    setView('mock');
  }, []);
  const openLens = useCallback((lensId: string, opts?: {
    conceptId?: number | null; questionId?: number | null; topic?: string;
  }) => ui.panel.set({ kind: 'lens', target: {
    lensId, conceptId: opts?.conceptId ?? null, questionId: opts?.questionId ?? null, topic: opts?.topic,
  } }), [ui]);
  const openReview = useCallback(() => {
    if (courseLocked || archived) return;
    setPlan([]);
    setPracticeSubTab('fsrs');
    setView('practice');
    setShowWelcome(false);
  }, [courseLocked, archived]);
  const openTutor = useCallback(() => setView('tutor'), []);
  const openMock = useCallback(() => setView('mock'), []);
  const consumeSession = useCallback(() => setPendingSessionId(null), []);
  const refreshOutline = useCallback(() => loadCourseContext(course), [course, loadCourseContext]);
  const dataChanged = useCallback(() => setDataVersion(v => v + 1), []);
  const openMemory = useCallback(() => ui.panel.set({ kind: 'memory' }), [ui]);
  const openBridge = useCallback((prompt: string, title: string) => ui.panel.set({ kind: 'bridge', prompt, title }), [ui]);
  const openSettings = useCallback(() => ui.panel.set({ kind: 'settings' }), [ui]);
  const showPage = useCallback((pageId: number, cite = '') => ui.source.set({ pageId, cite }), [ui]);
  const { runAsyncJob, runIndexJob, completeSet } = jobs;

  const openPlan = useCallback(async (queue: PriorityItem[]) => {
    if (planBusy.current || archived || courseLocked) return;
    const current = queue[0];
    if (!current) {
      setPlan([]);
      navigate('dashboard');
      completeSet();
      return;
    }
    if (current.question_id === null) {
      setPlan(queue);
      if (current.card_id) {
        setPracticeSubTab('fsrs');
        setView('practice');
      } else if (current.concept_id) handleJumpToConcept(current.concept_id);
      else showPage(current.page_id);
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    const epoch = courseReqRef.current;
    setOpeningPlan(true);
    planBusy.current = true;
    try {
      const res = await studyApi.drill(course, current.question_id, current.concept_id, {
        lang, cram_24h_mode: ui.study.cram24h.get(),
      });
      if (epoch !== courseReqRef.current || activeCourse.current !== course) return;
      if (res.id !== current.question_id) throw new Error('Unexpected question');
      setPlan(queue);
      setPracticeSubTab('drill');
      setView('practice');
      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch (err) {
      if (epoch !== courseReqRef.current) return;
      if (current.concept_id && err instanceof Error && /explanation check/.test(err.message)) {
        handleJumpToConcept(current.concept_id);
        toast.info(zh ? '请先完成这道题的分步讲解。' : 'Complete the guided check first.');
      } else toast.error(zh ? '此题暂不可用，请刷新计划后重试。' : 'Refresh the plan before trying this question again.');
    } finally {
      planBusy.current = false;
      setOpeningPlan(false);
    }
  }, [archived, courseLocked, course, lang, zh, ui, navigate, handleJumpToConcept, showPage, completeSet]);

  const focus = plan[0];
  const dashboardLocked = courseLocked && view !== 'dashboard' && view !== 'mock';
  const visible = inWorkspace && !bootError;
  return (
    <WorkspaceFrame courses={courses} course={course} lang={lang} theme={theme} onTheme={onTheme}
      onToggleLang={onToggleLang} zen={zen} health={health} onSelectCourse={handleSelectCourse} onNavigate={navigate}
      onHome={handleGoHome} view={view} onChangeCoachMode={handleChangeCoachMode}
      dueCount={dueCount} courseLocked={courseLocked} archived={archived}
      onPocket={isDesktopOnPhone ? () => ui.mobileDesktopOverride.set(false) : undefined}
      inWorkspace={visible} jobs={jobs}>
      <div data-drawer-canvas>
        <main id="study-content" tabIndex={-1} onMouseOver={event => {
          if ((event.target as Element).closest('[data-little-source]')) warmOverlay('little');
        }}>
          <ErrorBoundary fallbackTitle={zh ? '页面加载失败' : 'This view could not load'} onReset={() => {
            resetCourseScopedState();
            setView('dashboard');
            void bootstrap();
          }}>
            <div key={booting ? 'boot' : !visible ? 'welcome' : view === 'library' ? 'library' : course + ':' + view + ':' + libraryEpoch}
              className="nw-view" data-view={visible ? view : 'welcome'}>
              <Suspense fallback={<div className="nw-loading" role="status">{zh ? '正在加载…' : 'Loading…'}</div>}>
                {booting || dashboardLocked ? <div className="nw-loading" role="status">NaiWa Coach</div>
                : bootError ? <div className="nw-loading" role="alert">
                  {zh ? '未能连接本地学习库。' : 'Could not reach the local library.'}
                  <button className="nw-btn" onClick={() => void bootstrap()}>{zh ? '重新连接' : 'Reconnect'}</button>
                </div> : !visible ? (
                  <WelcomeView theme={theme} lang={lang} loadingDemo={loadingDemo}
                    hasAtlasDemo={courses.some(c => c.is_demo && c.name === 'Atlas')}
                    onStartDemo={handleStartAtlasDemo} onStartSentinel={handleStartSentinelDemo}
                    onOpenImport={() => ui.panel.set({ kind: 'importer', tab: 'import' })}
                    onReplayOnboarding={() => ui.panel.set({ kind: 'onboarding' })}
                    onLibrary={() => navigate('library')} onContinue={course ? () => navigate('dashboard') : undefined} />
                ) : view === 'library' ? (
                  <LibraryView courses={courses} course={course} health={health} onHealth={setHealth}
                    undoId={undoId} onStudy={handleSelectCourse} onChange={changeLibrary} initialTab={libraryTab} onTabChange={setLibraryTab} lang={lang} />
                ) : view === 'dashboard' ? (
                  <DashboardView course={course} courses={courses} overview={overview} dashboard={dashboard}
                    loading={loadingDash} outline={outline} dataVersion={dataVersion} onRefresh={refreshDashboard}
                    onSelectCourse={handleSelectCourse} onSelectConcept={handleJumpToConcept}
                    onResumeStudy={handleResumeStudy} onResumeExam={resumeExam} onRunLens={openLens}
                    onJumpToFsrs={openReview} onJumpToTutor={openTutor} onOpenMock={openMock}
                    onCoursesChanged={loadCoursesOnly} onPlan={openPlan} openingPlan={openingPlan}
                    onManage={() => navigate('library')} lang={lang} />
                ) : view === 'tutor' ? (
                  <TutorView
                    course={course}
                    outline={outline}
                    lenses={lenses}
                    dataVersion={dataVersion}
                    onChangeCoachMode={handleChangeCoachMode}
                    selectedConceptId={selectedConceptId}
                    topicPlan={focus && !focus.question_id && !focus.card_id && focus.concept_id === selectedConceptId
                      ? { firstStepOnly: focus.first_step_only, minutes: focus.minutes, remaining: plan.length - 1,
                        busy: openingPlan, next: () => void openPlan(plan.slice(1)) } : undefined}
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
                    key={course + ':' + (focus?.question_id ?? ('card-' + (focus?.card_id ?? 0)))}
                    cardPlan={focus && !focus.question_id && focus.card_id ? {
                      id: focus.card_id, firstStepOnly: focus.first_step_only, minutes: focus.minutes, remaining: plan.length - 1,
                    } : undefined}
                    planBusy={openingPlan}
                    closedBook={courses.find(c => c.name === course)?.mode === 'closed'}
                    onProgress={dataChanged}
                    focusPlan={focus?.question_id ? { questionId: focus.question_id, firstStepOnly: focus.first_step_only, minutes: focus.minutes, remaining: plan.length - 1 } : null}
                    onPlanNext={() => void openPlan(plan.slice(1))}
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
                    initialMedia={initialMedia}
                    course={course}
                    outline={outline}
                    settings={settings}
                    onRunAsyncJob={runAsyncJob}
                    onOpenPage={showPage}
                    onOpenSettings={openSettings}
                    onJumpToFsrs={openReview}
                    lang={lang}
                  />
                ) : view === 'graph' ? (
                  <GraphView archived={archived}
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
                    onOpenPage={showPage}
                    onJumpToConcept={handleJumpToConcept}
                    onJumpToFsrs={openReview}
                    onRunLens={openLens}
                    lang={lang}
                  />
                )}
              </Suspense>
            </div>
          </ErrorBoundary>
        </main>
      </div>
      <WorkspacePanels key={libraryEpoch} course={course} courses={courses} archived={archived}
        studyVisible={visible} courseLocked={courseLocked} lang={lang}
        settings={settings} outline={outline} lenses={lenses} jobs={jobs} loadingDemo={loadingDemo}
        onStartDemo={startDemo} onClearDemo={clearDemo} onRefreshLenses={loadLenses}
        onSettingsUpdated={s => { setSettings(s); if (course) void refreshOutline(); }}
        onSelectCourse={handleSelectCourse} onView={navigate} onConcept={handleJumpToConcept}
        onLibraryChanged={changeLibrary}
        onImported={async name => {
          resetCourseScopedState(true);
          dataChanged();
          setView('dashboard');
          setShowWelcome(false);
          await bootstrap(name);
        }}
        onRefresh={() => { void refreshDashboard(); void loadCoursesOnly(); }}
        onVision={media => { setInitialMedia(media); navigate('vision'); }} />
    </WorkspaceFrame>
  );
}
