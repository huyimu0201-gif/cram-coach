import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BookOpenText, Brain, ChevronDown, ChevronRight, CircleHelp, ClipboardCheck, ClipboardPlus,
  FileText, FolderPlus, GraduationCap, Layers3, LibraryBig, Menu, Network, NotebookPen, Palette,
  PanelLeftOpen, PanelsTopLeft, ScanLine, Search, Settings2, ShieldAlert, ShieldCheck, Smartphone, Sparkles,
} from 'lucide-react';
import { DynamicIsland } from './DynamicIsland';
import { FocusControl, TopUtilities } from './TopUtilities';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { useOverlayLayer } from '@/lib/overlayStack';
import { warmOverlay } from '@/lib/overlayModules';
import { prefetchRouteData } from '@/lib/queryCache';
import { COACH_MODE_META } from '@/lib/i18n';
import type { BackupHealth, CoachMode, CourseInfo, Lang, MainView, ThemeName } from '@/lib/types';
import type { useJobController } from '@/lib/useJobController';

const routes = [
  ['dashboard', '今日学习', 'Today', PanelsTopLeft],
  ['tutor', '分步精讲', 'Tutor', BookOpenText],
  ['practice', '刷题与复习', 'Practice', NotebookPen],
  ['vision', '截图解题', 'Vision', ScanLine],
  ['graph', '知识图谱', 'Knowledge graph', Network],
  ['mock', '模拟考试', 'Mock exam', ClipboardCheck],
] as const;
const tools = [
  ['cheatsheet', '速查表', 'Study sheet', FileText],
  ['memory', '学情记忆', 'Coach memory', Brain],
  ['studio', '认知透镜', 'Lenses', Sparkles],
  ['lanPairing', '手机配对', 'Pair a phone', Smartphone],
] as const;
type MenuName = 'nav' | 'appearance' | 'focus' | 'jobs' | 'course';
type Props = {
  lang: Lang; theme: ThemeName; onTheme: (theme: ThemeName) => void; onToggleLang: () => void;
  course: string; courses: CourseInfo[]; view: MainView; dueCount: number; courseLocked: boolean;
  archived: boolean; zen: boolean; inWorkspace: boolean; health: BackupHealth | null;
  onHome: () => void; onSelectCourse: (name: string) => Promise<void>;
  onChangeCoachMode: (mode: CoachMode) => void;
  onNavigate: (v: MainView, tab?: 'courses' | 'backups' | 'trash') => void;
  onPocket?: () => void;
  jobs: ReturnType<typeof useJobController>;
  children: ReactNode;
};

export function WorkspaceFrame(props: Props) {
  const { lang, course, courses, zen, inWorkspace, theme, onToggleLang, onTheme, health, archived,
    onHome, onNavigate, view, courseLocked, dueCount, onSelectCourse, onChangeCoachMode, jobs } = props;
  const ui = useWorkspace();
  const zh = lang === 'zh';
  const [menu, setMenu] = useState<MenuName | null>(null);
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 899px)').matches);
  useEffect(() => {
    const width = window.matchMedia('(max-width: 899px)');
    const update = () => { setNarrow(width.matches); setMenu(null); };
    width.addEventListener('change', update);
    return () => width.removeEventListener('change', update);
  }, []);
  const button = useRef<HTMLElement | null>(null);
  const mode = useStore(ui.coachModes.forCourse(course));
  const toggle = (name: MenuName) => {
    button.current = document.activeElement as HTMLElement;
    setMenu(v => v === name ? null : name);
  };
  useOverlayLayer('workspace-controls', 'popover', !!menu, () => {
    setMenu(null);
    button.current?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (!menu) return;
    const outside = (event: Event) => {
      if (!(event.target instanceof Element) || event.target.closest('[data-menu]')?.getAttribute('data-menu') !== menu) setMenu(null);
    };
    const unsubscribe = ui.panel.subscribe(() => setMenu(null));
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      unsubscribe();
    };
  }, [menu, ui]);
  useEffect(() => { setMenu(null); }, [view, course, inWorkspace]);
  const enabled = !!course && !courseLocked;
  const search = () => ui.panel.set({ kind: 'command' });
  const newImport = () => ui.panel.set({ kind: 'importer', tab: 'import' });
  const nav = (id: MainView, tab?: 'courses' | 'backups' | 'trash') => {
    setMenu(null);
    onNavigate(id, tab);
  };
  const badge = health?.healthy ? (zh ? '每日备份正常' : 'Backup healthy')
    : health ? (zh ? '备份需检查' : 'Check backup') : (zh ? '备份状态待确认' : 'Check backups');
  const brand = <button className="nw-brand" type="button" data-testid="util-home" onClick={onHome} disabled={courseLocked}
    aria-label={zh ? 'NaiWa Coach 欢迎页' : 'NaiWa Coach home'}>
    <img src="/assets/app-icon-192.png" width={32} height={32} alt="" />
    <span>NaiWa <b>Coach</b></span>
  </button>;
  const route = routes.find(([id]) => id === view);
  const navigation = <>
    <nav aria-label={zh ? '学习' : 'Study'} className="nw-nav">
      <div className="nw-nav-heading">{zh ? '学习' : 'Study'}</div>
      {routes.map(([id, cn, en, Icon], index) => {
        const disabled = !course || (courseLocked && id !== 'mock' && id !== 'dashboard') ||
          (archived && id !== 'dashboard' && id !== 'graph');
        return <button type="button" key={id} aria-current={view === id ? 'page' : undefined}
          title={(zh ? cn : en) + ' · Alt+' + (index + 1)} aria-keyshortcuts={'Alt+' + (index + 1)}
          data-testid={'nav-' + id} aria-label={zh ? cn : en} disabled={disabled} onClick={() => nav(id)}
          onPointerEnter={e => { if (e.pointerType === 'mouse' && !disabled) prefetchRouteData(id, course); }}
          onFocus={() => { if (!disabled) prefetchRouteData(id, course); }}>
          <Icon /><span>{zh ? cn : en}</span>{id === 'practice' && dueCount > 0 && !archived && <small>{dueCount}</small>}
        </button>;
      })}
    </nav>
    <nav aria-label={zh ? '资料与工具' : 'Resources'} className="nw-nav">
      <div className="nw-nav-heading">{zh ? '资料与工具' : 'Resources'}</div>
      <button aria-current={view === 'library' ? 'page' : undefined} disabled={courseLocked} onClick={() => nav('library')}
        data-testid="nav-library" title={zh ? '课程与数据' : 'Library'} aria-label={zh ? '课程与数据' : 'Library'}>
        <LibraryBig /><span>{zh ? '课程与数据' : 'Library'}</span>
      </button>
      {tools.map(([kind, cn, en, Icon]) => <button type="button" key={kind} disabled={courseLocked || (kind !== 'lanPairing' && (!course || archived))}
        title={zh ? cn : en} aria-label={zh ? cn : en} data-testid={'util-' + (kind === 'studio' ? 'lenses' : kind)}
        onClick={() => ui.panel.set({ kind })} onMouseEnter={() => warmOverlay(kind)}>
        <Icon /><span>{zh ? cn : en}</span>
      </button>)}
    </nav>
    <div className="nw-nav nw-rail-bottom">
      <button className={'nw-health ' + (health && !health.healthy ? 'bad' : '')}
        title={badge} disabled={courseLocked} onClick={() => nav('library', 'backups')} aria-label={badge} data-testid="util-backups">
        {health?.healthy ? <ShieldCheck /> : <ShieldAlert />}<span>{badge}</span>
      </button>
      <button data-testid="util-settings" title={zh ? '设置' : 'Settings'} aria-label={zh ? '设置' : 'Settings'}
        disabled={courseLocked} onMouseEnter={() => warmOverlay('settings')} onClick={() => ui.panel.set({ kind: 'settings' })}>
        <Settings2 /><span>{zh ? '设置' : 'Settings'}</span>
      </button>
    </div>
  </>;
  return <div className="nw-shell" data-workspace={inWorkspace} data-zen={zen}>
    <a href="#study-content" className="nw-skip">{zh ? '跳到学习内容' : 'Skip to study content'}</a>
    {inWorkspace && !zen && !narrow && <aside className="nw-rail no-print">
      {brand}
      <button className="nw-search" data-testid="util-search" onClick={search} disabled={!enabled} title={zh ? '搜索与命令' : 'Search and commands'}
        onMouseEnter={() => warmOverlay('command')} aria-keyshortcuts="Control+K Meta+K" aria-label={zh ? '搜索与命令' : 'Search and commands'}>
        <Search /><span>{zh ? '搜索' : 'Search'}</span><kbd>Ctrl K</kbd>
      </button>
      {navigation}
    </aside>}
    <header className="nw-bar no-print" aria-label={zh ? '工作台' : 'Workspace'}>
      {inWorkspace ? <>
        <div data-menu="nav" className="nw-pop-anchor nw-small-nav">
          <button className="nw-icon" onClick={() => toggle('nav')} aria-expanded={menu === 'nav'} aria-label={zh ? '导航' : 'Navigation'}><Menu /></button>
          {menu === 'nav' && <aside className="nw-popover nw-nav-pop" onClick={e => { if ((e.target as HTMLElement).closest('button')) setMenu(null); }}>
            <div className="nw-nav">{brand}</div>
            {navigation}
          </aside>}
        </div>
        {zen && <button className="nw-icon" onClick={() => ui.zenMode.set(false)} aria-label={zh ? '显示侧栏' : 'Show navigation'}><PanelLeftOpen /></button>}
        {course && <div data-menu="course" className="nw-pop-anchor nw-course">
          <button aria-expanded={menu === 'course'} data-testid="course-switcher" className="nw-course-trigger"
            onClick={() => toggle('course')} disabled={courseLocked}>
            <GraduationCap /><span>{course}</span><ChevronDown />
          </button>
          {menu === 'course' && <section className="nw-popover nw-course-pop">
            <h2>{zh ? '切换课程' : 'Choose course'}</h2>
            <div>
              {courses.map(c => <button key={c.name} className="nw-course-option" aria-pressed={c.name === course}
                onClick={() => { setMenu(null); void onSelectCourse(c.name); }}>
                <span>{c.name}</span>
                <small>{c.status === 'archived' ? (zh ? '已归档' : 'Archived') : c.exam}</small>
              </button>)}
            </div>
            {!archived && <div className="nw-segment">
              {(['strict', 'free'] as const).map(v =>
                <button key={v} data-testid={'island-coach-' + v} aria-pressed={mode === v} onClick={() => onChangeCoachMode(v)}>
                  {COACH_MODE_META[v][lang]}</button>)}
            </div>}
            <button className="nw-btn quiet" onClick={() => nav('library')}><LibraryBig />{zh ? '管理课程与备份' : 'Manage library'}</button>
            <button className="nw-btn quiet" onClick={() => ui.panel.set({ kind: 'importer', tab: 'folders' })}><Layers3 />{zh ? '资料目录与同步' : 'Folders and sync'}</button>
          </section>}
        </div>}
        {course && <ChevronRight className="nw-crumb" />}
        <span className="nw-crumb">{route ? route[zh ? 1 : 2] : zh ? '课程与数据' : 'Library'}</span>
        {archived && <span className="nw-chip muted nw-wide">{zh ? '已归档' : 'Archived'}</span>}
      </> : brand}
      <div className="nw-bar-space" />
      <DynamicIsland lang={lang} controller={jobs} locked={courseLocked} onExam={() => nav('mock')}
        open={menu === 'jobs'} toggle={() => toggle('jobs')} />
      {props.onPocket && !courseLocked && <button className="nw-icon" onClick={props.onPocket} aria-label={zh ? '回到口袋复习' : 'Pocket mode'}><Smartphone /></button>}
      {inWorkspace && enabled && <>
        <button className="nw-icon nw-mobile-search" onClick={search} aria-label={zh ? '搜索' : 'Search'}><Search /></button>
        {!archived && <>
          <FocusControl lang={lang} open={menu === 'focus'} toggle={() => toggle('focus')} />
          <button className="nw-icon nw-clip-trigger" data-testid="util-capture" aria-label={zh ? '快速收录' : 'Quick capture'}
            onClick={() => ui.panel.set({ kind: 'capture', course })} title={zh ? '快速收录 · Ctrl V' : 'Quick capture · Ctrl V'}><ClipboardPlus /></button>
        </>}
        <button data-testid="util-import" className="nw-btn quiet nw-import" aria-label={zh ? '导入资料' : 'Import'}
          onClick={newImport} onMouseEnter={() => warmOverlay('importer')}><FolderPlus /><span>{zh ? '导入' : 'Import'}</span></button>
      </>}
      <div data-menu="appearance" className="nw-pop-anchor">
        <button data-testid="util-theme" className="nw-icon" aria-label={zh ? '外观与偏好' : 'Appearance'}
          title={zh ? '外观与偏好' : 'Appearance'} aria-expanded={menu === 'appearance'} onClick={() => toggle('appearance')}><Palette /></button>
        {menu === 'appearance' && <TopUtilities theme={theme} lang={lang} onTheme={onTheme} onToggleLang={onToggleLang} />}
      </div>
      {!inWorkspace && <>
        <button data-testid="util-settings" className="nw-icon" aria-label={zh ? '设置' : 'Settings'} onClick={() => ui.panel.set({ kind: 'settings' })}><Settings2 /></button>
        <button className="nw-icon" aria-label={zh ? '使用指南' : 'Guide'} onClick={() => ui.panel.set({ kind: 'onboarding' })}><CircleHelp /></button>
      </>}
    </header>
    {props.children}
  </div>;
}
