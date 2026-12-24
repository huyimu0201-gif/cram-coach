import { useCallback, useEffect, useRef, useState } from 'react';
import { Home } from 'lucide-react';
import { apiPost, startModelJob, type JobHandle } from '@/lib/api';
import type {
  ActiveJobState,
  CourseInfo,
  Lang,
  MainView,
  OutlineResponse,
  SettingsConfig,
  ThemeName,
} from '@/lib/types';
import { isDarkTheme } from '@/lib/utils';
import { Toaster, toast } from '@/components/ui/sonner';
import { DynamicIsland } from '@/components/DynamicIsland';
import { TopUtilities } from '@/components/TopUtilities';
import { WelcomeView } from '@/components/WelcomeView';
import { TutorView } from '@/views/TutorView';
import { PracticeView } from '@/views/PracticeView';
import { GraphView } from '@/views/GraphView';
import { MockExamView } from '@/views/MockExamView';
import { CheatsheetDrawer } from '@/components/CheatsheetDrawer';
import { SettingsDrawer } from '@/components/SettingsDrawer';
import {
  ImportDrawer,
  OfflineBridgeModal,
  SearchModal,
} from '@/components/SearchAndImportModals';
import { SourcePane } from '@/components/SourcePane';

const VALID_THEMES: ReadonlySet<string> = new Set(['crystal', 'alabaster', 'obsidian', 'warm']);

function readInitialTheme(): ThemeName {
  const saved = localStorage.getItem('cc_theme') || localStorage.getItem('theme') || 'crystal';
  if (VALID_THEMES.has(saved)) return saved as ThemeName;
  return saved === 'dark' ? 'obsidian' : 'crystal';
}

function readInitialLang(): Lang {
  const saved = localStorage.getItem('cc_lang') || localStorage.getItem('lang');
  if (saved === 'en' || saved === 'zh') return saved;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export default function App() {
  const [theme, setTheme] = useState<ThemeName>(readInitialTheme);
  const [lang, setLang] = useState<Lang>(readInitialLang);
  const [courses, setCourses] = useState<CourseInfo[]>([]);
  const [course, setCourse] = useState<string>(() => localStorage.getItem('cc_course') || 'Orbit');
  const [showWelcome, setShowWelcome] = useState<boolean>(() =>
    new URLSearchParams(window.location.search).get('welcome') === '1',
  );
  const [booting, setBooting] = useState(true);
  const [loadingDemo, setLoadingDemo] = useState(false);

  const [settings, setSettings] = useState<SettingsConfig | null>(null);
  const [outline, setOutline] = useState<OutlineResponse | null>(null);
  const [view, setView] = useState<MainView>('tutor');
  const [selectedConceptId, setSelectedConceptId] = useState<number | null>(null);
  const [practiceSubTab, setPracticeSubTab] = useState<'drill' | 'fsrs'>('drill');

  // Drawers & modals
  const [searchOpen, setSearchOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [cheatsheetOpen, setCheatsheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bridgeModal, setBridgeModal] = useState<{ title: string; prompt: string } | null>(null);
  const [quickPageModal, setQuickPageModal] = useState<{ pageId: number; cite: string } | null>(null);

  // Live SSE job for Dynamic Island
  const [activeJob, setActiveJob] = useState<ActiveJobState | null>(null);
  const jobHandleRef = useRef<JobHandle | null>(null);
  const bridgeCbRef = useRef<(() => void) | null>(null);

  // Apply theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle('dark', isDarkTheme(theme));
    localStorage.setItem('cc_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    localStorage.setItem('cc_lang', lang);
  }, [lang]);

  // Global keyboard shortcuts (Ctrl+K search, Esc close modals)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (courses.length > 0 && !showWelcome) {
          e.preventDefault();
          setSearchOpen((v) => !v);
        }
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setSettingsOpen(false);
        setCheatsheetOpen(false);
        setImportOpen(false);
        setBridgeModal(null);
        setQuickPageModal(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [courses.length, showWelcome]);

  const loadOutline = useCallback(async (targetCourse: string) => {
    try {
      const res = await apiPost<OutlineResponse>('outline', { course: targetCourse });
      setOutline(res);
      setSelectedConceptId((prev) => {
        if (prev !== null && res.concepts.some((c) => c.id === prev)) return prev;
        return res.concepts[0]?.id ?? null;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const bootstrap = useCallback(
    async (preferredCourse?: string) => {
      try {
        const [courseRes, settingsRes] = await Promise.all([
          apiPost<{ courses: CourseInfo[] }>('courses'),
          apiPost<SettingsConfig>('settings'),
        ]);
        const list = courseRes.courses ?? [];
        setCourses(list);
        setSettings(settingsRes);

        if (list.length === 0) {
          setShowWelcome(true);
          setOutline(null);
          return;
        }

        const picked =
          (preferredCourse && list.some((c) => c.name === preferredCourse) && preferredCourse) ||
          (list.some((c) => c.name === course) && course) ||
          list[0].name;

        setCourse(picked);
        localStorage.setItem('cc_course', picked);
        await loadOutline(picked);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBooting(false);
      }
    },
    [course, loadOutline],
  );

  useEffect(() => {
    bootstrap();
  }, []);

  const handleSelectCourse = async (nextCourse: string) => {
    setCourse(nextCourse);
    localStorage.setItem('cc_course', nextCourse);
    setSelectedConceptId(null);
    setShowWelcome(false);
    await loadOutline(nextCourse);
  };

  const handleStartDemo = async () => {
    setLoadingDemo(true);
    try {
      await apiPost('demo');
      setShowWelcome(false);
      await bootstrap('Orbit');
      toast.success(lang === 'zh' ? '示例课程已就绪' : 'Demo courses ready');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDemo(false);
    }
  };

  const clearJob = useCallback(() => {
    jobHandleRef.current?.close();
    jobHandleRef.current = null;
    bridgeCbRef.current = null;
    setActiveJob(null);
  }, []);

  const handleCancelJob = useCallback(async () => {
    const handle = jobHandleRef.current;
    if (!handle) {
      setActiveJob(null);
      return;
    }
    try {
      await handle.cancel();
      toast.info(lang === 'zh' ? '已取消当前 AI 任务' : 'AI task cancelled');
    } catch {
      // Ignore already finished
    } finally {
      clearJob();
    }
  }, [clearJob, lang]);

  const handleOfflineBridgeFromIsland = useCallback(async () => {
    const cb = bridgeCbRef.current;
    await handleCancelJob();
    if (cb) cb();
  }, [handleCancelJob]);

  const runAsyncJob = useCallback(
    async <T,>(
      task: string,
      params: Record<string, unknown>,
      label: string,
      onDone: (result: T) => void,
      onOfflineBridge?: () => void,
    ) => {
      // Close any previous job cleanly
      jobHandleRef.current?.close();
      bridgeCbRef.current = onOfflineBridge ?? null;

      try {
        const handle = await startModelJob<T>(task, params, {
          onRunning: () => {
            setActiveJob((prev) =>
              prev ? { ...prev, phase: 'thinking' } : prev,
            );
          },
          onDelta: (chunk) => {
            setActiveJob((prev) =>
              prev
                ? {
                    ...prev,
                    phase: 'streaming',
                    deltaText: prev.deltaText + chunk,
                  }
                : prev,
            );
          },
          onDone: (result) => {
            clearJob();
            onDone(result);
          },
          onCancelled: () => {
            clearJob();
          },
          onError: (err) => {
            clearJob();
            toast.error(err.message);
          },
        });

        jobHandleRef.current = handle;
        setActiveJob({
          jobId: handle.jobId,
          task,
          label,
          phase: 'thinking',
          startedAt: Date.now(),
          deltaText: '',
        });
      } catch (err) {
        clearJob();
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [clearJob],
  );

  const handleStartPracticeForConcept = async (conceptId: number) => {
    try {
      await apiPost('practice', { course, id: conceptId, lang });
      setPracticeSubTab('drill');
      setView('practice');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleJumpToConcept = (conceptId: number) => {
    setSelectedConceptId(conceptId);
    setView('tutor');
    setShowWelcome(false);
  };

  const inWorkspace = !showWelcome && courses.length > 0;

  return (
    <div className="min-h-screen bg-[var(--paper)] text-[var(--ink)]">
      {/* Persistent Top-Layer Dynamic Island (Always above drawers/modals!) */}
      {inWorkspace ? (
        <DynamicIsland
          courses={courses}
          course={course}
          onSelectCourse={handleSelectCourse}
          view={view}
          onSelectView={(v) => {
            setView(v);
            setShowWelcome(false);
          }}
          daysLeft={outline?.days ?? null}
          activeJob={activeJob}
          onCancelJob={handleCancelJob}
          onOfflineBridge={bridgeCbRef.current ? handleOfflineBridgeFromIsland : undefined}
          lang={lang}
        />
      ) : null}

      {/* Top-Left subtle Welcome toggle when in workspace */}
      {inWorkspace ? (
        <button
          type="button"
          data-testid="util-home"
          onClick={() => setShowWelcome(true)}
          title={lang === 'zh' ? '返回欢迎首页' : 'Welcome Home'}
          aria-label={lang === 'zh' ? '返回首页' : 'Home'}
          className="fixed left-3 top-3.5 z-[60] hidden lg:inline-flex size-8 items-center justify-center rounded-full border border-[var(--line)]/80 bg-[var(--card)]/78 text-[var(--mute)] backdrop-blur-md hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          <Home className="size-3.5" />
        </button>
      ) : null}

      {/* Top-Right Secondary Utilities (Strictly separate from Dynamic Island) */}
      <TopUtilities
        theme={theme}
        onChangeTheme={setTheme}
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'zh' ? 'en' : 'zh'))}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenImport={() => setImportOpen(true)}
        onOpenCheatsheet={() => setCheatsheetOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        settings={settings}
        showCourseTools={inWorkspace}
      />

      {/* Main Content */}
      <main>
        {booting ? (
          <div className="flex min-h-screen items-center justify-center text-sm text-[var(--mute)]">
            {lang === 'zh' ? '正在载入工作台...' : 'Loading workspace...'}
          </div>
        ) : showWelcome || courses.length === 0 ? (
          <WelcomeView
            theme={theme}
            lang={lang}
            loadingDemo={loadingDemo}
            onStartDemo={handleStartDemo}
            onOpenImport={() => setImportOpen(true)}
          />
        ) : view === 'tutor' ? (
          <TutorView
            course={course}
            outline={outline}
            selectedConceptId={selectedConceptId}
            onSelectConcept={setSelectedConceptId}
            onRefreshOutline={() => loadOutline(course)}
            onStartPracticeForConcept={handleStartPracticeForConcept}
            onRunAsyncJob={runAsyncJob}
            onOpenBridge={(prompt, title) => setBridgeModal({ prompt, title })}
            settings={settings}
            lang={lang}
          />
        ) : view === 'practice' ? (
          <PracticeView
            course={course}
            initialSubTab={practiceSubTab}
            onJumpToConcept={handleJumpToConcept}
            lang={lang}
          />
        ) : view === 'graph' ? (
          <GraphView
            course={course}
            onSelectConceptForTutor={handleJumpToConcept}
            lang={lang}
          />
        ) : (
          <MockExamView
            course={course}
            settings={settings}
            onRunAsyncJob={runAsyncJob}
            lang={lang}
          />
        )}
      </main>

      {/* Drawers & Modals (z-50 — always strictly below Dynamic Island z-[70]!) */}
      <CheatsheetDrawer
        open={cheatsheetOpen}
        onClose={() => setCheatsheetOpen(false)}
        course={course}
        lang={lang}
      />

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onSettingsUpdated={(s) => {
          setSettings(s);
          if (inWorkspace) loadOutline(course);
        }}
        onRunAsyncJob={runAsyncJob}
        lang={lang}
      />

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        course={course}
        onJumpToPage={(pageId, cite) => setQuickPageModal({ pageId, cite })}
        lang={lang}
      />

      <ImportDrawer
        open={importOpen}
        onClose={() => setImportOpen(false)}
        course={course}
        onImported={async (name) => {
          setShowWelcome(false);
          await bootstrap(name);
        }}
        lang={lang}
      />

      <OfflineBridgeModal
        open={Boolean(bridgeModal)}
        title={bridgeModal?.title ?? ''}
        prompt={bridgeModal?.prompt ?? ''}
        onClose={() => setBridgeModal(null)}
        lang={lang}
      />

      {/* Quick Page Modal opened from Ctrl+K Search */}
      {quickPageModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-xs"
            onClick={() => setQuickPageModal(null)}
          />
          <div className="relative z-10 w-full max-w-2xl">
            <SourcePane
              course={course}
              pageId={quickPageModal.pageId}
              highlightCite={quickPageModal.cite}
              onClose={() => setQuickPageModal(null)}
              lang={lang}
              mode="drawer"
            />
          </div>
        </div>
      ) : null}

      {/* Ported Sonner Physics-Stacked Toast Notifications */}
      <Toaster
        position="bottom-left"
        theme={isDarkTheme(theme) ? 'dark' : 'light'}
        richColors
        closeButton
      />
    </div>
  );
}
