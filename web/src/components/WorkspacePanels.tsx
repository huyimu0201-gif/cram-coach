import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { useOverlayGuard, useOverlayLayer } from '@/lib/overlayStack';
import { useDialogFocus } from '@/lib/dialogFocus';
import { useQuickPaste, QuickCapture } from './QuickCapture';
import {
  MemoryDrawer, SettingsDrawer, LittleTutorOverlay, OnboardingModal, LensRunnerModal, LensStudioDrawer,
  CheatsheetDrawer, CommandPalette, ImportDrawer, OfflineBridgeModal, NodeDigestDrawer, LanPairingDrawer,
} from '@/lib/overlayModules';
import { cn } from '@/lib/utils';
import { markOnboardingDone } from '@/lib/v5Helpers';
import type { CourseInfo, IngestStats, Lang, LensMeta, MainView, MediaItem, OutlineResponse, SettingsConfig } from '@/lib/types';
import type { useJobController } from '@/lib/useJobController';
import type { LibraryChange } from '@/lib/libraryState';
import { downloadAnkiPackage, downloadObsidianPackage, downloadSnapshot } from '@/lib/api';
import { toast } from './ui/sonner';

const SourcePane = lazy(() => import('./SourcePane').then(m => ({ default: m.SourcePane })));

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
  const reader = useRef<HTMLDivElement>(null);
  useDialogFocus(reader, true);
  const { zClass } = useOverlayLayer('quick-source-page', 'source-page', true, onClose);
  return (
    <div className={cn('fixed inset-0 flex items-center justify-center p-4', zClass)}>
      <div className="fixed inset-0 bg-black/52" onClick={onClose} />
      <div ref={reader} role="dialog" aria-modal="true" aria-label={lang === 'zh' ? '原页' : 'Source page'} className="relative z-10 w-full max-w-2xl">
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

type PanelProps = {
  course: string;
  courses: CourseInfo[];
  courseLocked: boolean;
  archived: boolean;
  studyVisible: boolean;
  lang: Lang;
  settings: SettingsConfig | null;
  outline: OutlineResponse | null;
  lenses: LensMeta[];
  jobs: ReturnType<typeof useJobController>;
  loadingDemo: boolean;
  onStartDemo: (name: 'Atlas' | 'Sentinel') => Promise<void>;
  onClearDemo: (name: string) => Promise<void>;
  onRefreshLenses: () => Promise<void>;
  onSettingsUpdated: (s: SettingsConfig) => void;
  onSelectCourse: (course: string) => Promise<void>;
  onView: (view: MainView) => void;
  onConcept: (id: number) => void;
  onLibraryChanged: (change: LibraryChange) => Promise<void>;
  onImported: (name: string, stats?: IngestStats) => Promise<void>;
  onRefresh: () => void;
  onVision: (media: MediaItem) => void;
};

export function WorkspacePanels(props: PanelProps) {
  const { course, courses, courseLocked, archived, studyVisible, lang, settings, outline, lenses,
    onSelectCourse, onView, onConcept, onLibraryChanged, onRefresh, jobs } = props;
  const ui = useWorkspace();
  const { panel, source } = ui;
  const tool = useStore(panel);
  const page = useStore(source);
  const doctor = useStore(ui.study.doctor);
  const hasOverlay = useOverlayGuard();
  const { runAsyncJob, runIndexJob, handleCancelJob } = jobs;
  const zh = lang === 'zh';
  const close = () => { if (tool === panel.get()) panel.set(null); };
  const finishGuide = () => { markOnboardingDone(); close(); };
  const showSource = (pageId: number, cite = '') => source.set({ pageId, cite });
  const openMemory = () => panel.set({ kind: 'memory' });
  const openSettings = () => panel.set({ kind: 'settings' });
  const openLan = () => panel.set({ kind: 'lanPairing' });
  const openImport = () => panel.set({ kind: 'importer', tab: 'import' });
  const openConcept = (id: number) => { panel.set(null); source.set(null); onConcept(id); };
  const canStudy = studyVisible && !!course && !courseLocked && !archived;
  useQuickPaste(canStudy && !tool && !page, item => {
    if (!hasOverlay() && !panel.get() && !source.get()) panel.set({ kind: 'capture', course, ...item });
  });

  async function download(kind: 'anki' | 'obsidian' | 'backup') {
    try {
      if (kind === 'anki') {
        if (await downloadAnkiPackage(course) === 'no_cards') {
          toast.info(zh ? '还没有卡片，可在速查表中生成。' : 'Generate cards in the study sheet first.');
          panel.set({ kind: 'cheatsheet' });
        }
      } else if (kind === 'obsidian') await downloadObsidianPackage(course);
      else await downloadSnapshot(course);
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  }

  function activeTool(): ReactNode {
    if (!tool) return null;
    const shared = { open: true, onClose: close, lang };
    switch (tool.kind) {
      case 'command': return <CommandPalette {...shared} courses={courses} course={course} courseLocked={courseLocked}
        outline={outline} lenses={lenses} onSelectCourse={onSelectCourse} onSelectView={onView}
        externalEmbedding={settings?.embedding_provider === 'openai' ? settings.base_url : ''} onCapture={() => panel.set({ kind: 'capture', course })}
        onSelectConcept={openConcept} onRunLens={lensId => panel.set({ kind: 'lens', target: { lensId } })}
        onJumpToPage={showSource} onOpenCheatsheet={() => panel.set({ kind: 'cheatsheet' })}
        onOpenMemory={openMemory} onOpenImport={openImport} onOpenLensStudio={() => panel.set({ kind: 'studio' })}
        onOpenSettings={openSettings} onExportAnki={() => void download('anki')}
        onExportObsidian={() => void download('obsidian')} onExportSnapshot={() => void download('backup')}
        onOpenLanPairing={openLan} onToggleZen={() => ui.zenMode.set(v => !v)} />;
      case 'settings': return <SettingsDrawer {...shared} settings={settings} doctor={doctor}
        onDoctorUpdate={ui.study.doctor.set} onSettingsUpdated={props.onSettingsUpdated} onRunAsyncJob={runAsyncJob}
        onReplayOnboarding={() => panel.set({ kind: 'onboarding' })} onOpenLanPairing={openLan}
        onOpenLibrary={() => { close(); onView('library'); }} />;
      case 'onboarding': return <OnboardingModal {...shared} onSkip={finishGuide} onComplete={finishGuide}
        onOpenSettings={openSettings} onStartAtlasDemo={() => props.onStartDemo('Atlas')}
        onClearAtlasDemo={() => props.onClearDemo('Atlas')} onOpenImport={openImport}
        hasAtlasDemo={courses.some(c => c.name === 'Atlas' && c.is_demo)} loadingDemo={props.loadingDemo} />;
      case 'importer': return <ImportDrawer {...shared} course={course} settings={settings} courses={courses}
        hasCourses={courses.length > 0} courseNames={courses.map(c => c.name)} initialTab={tool.tab}
        onImported={props.onImported} onTiersChanged={onRefresh} onRunIndexJob={runIndexJob}
        onLibraryRestored={(target, undoId) => onLibraryChanged({ kind: 'restore', course: target, undoId })} />;
      case 'lanPairing': return <LanPairingDrawer {...shared} />;
      case 'capture': return canStudy && tool.course === course ? <QuickCapture {...shared} course={course}
        file={tool.file} text={tool.text} onVision={media => { close(); props.onVision(media); }}
        onSaved={saved => {
          if (saved.course !== course || tool !== panel.get()) return;
          close();
          onRefresh();
          showSource(saved.page_id);
        }} /> : null;
      case 'memory': return <MemoryDrawer {...shared} course={course} outline={outline} />;
      case 'studio': return <LensStudioDrawer {...shared} lenses={lenses} onRefreshLenses={props.onRefreshLenses}
        onRunLens={lensId => panel.set({ kind: 'lens', target: { lensId } })} courseLocked={courseLocked || archived} />;
      case 'lens': return <LensRunnerModal {...shared} course={course} lenses={lenses} concepts={outline?.concepts ?? []}
        target={tool.target} settings={settings} onRunAsyncJob={runAsyncJob} onCancelJob={handleCancelJob}
        onOpenPage={showSource} onJumpToConcept={openConcept} onOpenMemory={openMemory} />;
      case 'cheatsheet': return <CheatsheetDrawer {...shared} course={course} />;
      case 'bridge': return <OfflineBridgeModal {...shared} title={tool.title} prompt={tool.prompt} />;
      case 'nodeDigest': return <NodeDigestDrawer {...shared} course={tool.course} conceptId={tool.conceptId}
        onJumpToTutor={openConcept} initialEvergreen={tool.evergreen} archived={archived} onChanged={onRefresh} />;
    }
  }

  return <>
    {canStudy && <SelectionOverlay>
      <LittleTutorOverlay course={course} lenses={lenses} concepts={outline?.concepts ?? []}
        courseLocked={courseLocked} settings={settings} onRunAsyncJob={runAsyncJob}
        onOpenPage={showSource} onJumpToConcept={openConcept} onOpenMemory={openMemory} lang={lang} />
    </SelectionOverlay>}
    <Suspense fallback={null}>{activeTool()}</Suspense>
    {page && !courseLocked && <Suspense fallback={null}>
      <QuickSourcePageModal course={course} pageId={page.pageId} cite={page.cite}
        onClose={() => source.set(null)} onRunAsyncJob={runAsyncJob}
        onOpenSettings={() => { source.set(null); openSettings(); }} lang={lang} />
    </Suspense>}
  </>;
}
