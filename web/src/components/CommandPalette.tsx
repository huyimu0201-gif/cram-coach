import { useEffect, useRef, useState } from 'react';
import { Command } from 'cmdk';
import {
  BookOpen, Brain, ClipboardCheck, ClipboardPlus, Download, FileText, FolderSync, ImagePlus,
  LayoutDashboard, LibraryBig, Loader2, Maximize2, Network, Search, SlidersHorizontal, Smartphone,
  Sparkles, Target, X, type LucideIcon,
} from 'lucide-react';
import { apiPost } from '@/lib/api';
import { useOverlayLayer } from '@/lib/overlayStack';
import { useDialogFocus } from '@/lib/dialogFocus';
import { playSound } from '@/lib/prismSound';
import type { CourseInfo, CourseInfoSummary, Lang, LensMeta, MainView, OutlineResponse, SearchHit } from '@/lib/types';
import '@/styles/commands.css';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  courses: CourseInfo[];
  course: string;
  courseLocked: boolean;
  externalEmbedding: string;
  outline: OutlineResponse | null;
  lenses: LensMeta[];
  onSelectCourse: (name: string) => void;
  onSelectView: (v: MainView) => void;
  onSelectConcept: (conceptId: number) => void;
  onRunLens: (lensId: string) => void;
  onJumpToPage: (pageId: number, cite: string) => void;
  onOpenCheatsheet: () => void;
  onOpenMemory: () => void;
  onOpenImport: () => void;
  onOpenLensStudio: () => void;
  onOpenSettings: () => void;
  onExportAnki: () => void;
  onExportObsidian: () => void;
  onExportSnapshot: () => void;
  onOpenLanPairing: () => void;
  onToggleZen: () => void;
  onCapture: () => void;
  lang: Lang;
}
type Result = Partial<SearchHit> & {
  id: number; filename: string; num: number; course?: string; body?: string;
  term?: string; status?: string; tier?: string; partial?: boolean;
};
type Entry = {
  id: string; text: string; keywords?: string; icon: LucideIcon; hint?: string; run: () => void;
};
const views = [
  ['dashboard', '今日学习', 'Today', LayoutDashboard],
  ['tutor', '分步精讲', 'Tutor', BookOpen],
  ['practice', '刷题与复习', 'Practice & review', Target],
  ['vision', '截图解题', 'Vision', ImagePlus],
  ['graph', '知识图谱', 'Knowledge graph', Network],
  ['mock', '模拟考试', 'Mock exam', ClipboardCheck],
  ['library', '课程与数据', 'Library', LibraryBig],
] as const;

export function CommandPalette(p: CommandPaletteProps) {
  const { open, onClose, course, courses, courseLocked, lang, externalEmbedding } = p;
  const zh = lang === 'zh';
  const dialog = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useDialogFocus(dialog, open);
  const { zClass } = useOverlayLayer('command-palette', 'command-palette', open, onClose);
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(true);
  const [consent, setConsent] = useState('');
  const [composing, setComposing] = useState(false);
  const [found, setFound] = useState<{ key: string; hits: Result[]; truncated?: boolean; failed?: boolean }>();
  const [anchors, setAnchors] = useState<CourseInfoSummary['anchors']>([]);
  const archived = courses.some(c => c.name === course && c.status === 'archived');
  const commandsOnly = query.trimStart().startsWith('> ');
  const q = (commandsOnly ? query.trimStart().slice(2) : query).trim();
  const terms = q.toLowerCase().split(/\s+/);
  const match = (...values: (string | undefined)[]) => !q || terms.every(term => values.join(' ').toLowerCase().includes(term));
  const selection = JSON.stringify([course, all, query, externalEmbedding]);
  const remote = !!externalEmbedding && selection === consent;
  const key = JSON.stringify([selection, remote]);
  const shouldSearch = open && !courseLocked && !commandsOnly && !composing && q.length > 0 && q.length <= 500;
  const result = shouldSearch && key === found?.key ? found : null;
  const pending = shouldSearch && !result;
  useEffect(() => {
    if (!open || !course || courseLocked) return;
    let alive = true;
    apiPost<CourseInfoSummary>('info', { course }).then(data => { if (alive) setAnchors(data.anchors ?? []); }).catch(() => {});
    return () => { alive = false; };
  }, [open, course, courseLocked]);
  useEffect(() => {
    if (!shouldSearch) return;
    let alive = true;
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiPost<{ results: Result[]; truncated?: boolean }>('search_evidence', {
          ...(all ? {} : { course }), query: q,
          embedding_destination: remote ? externalEmbedding : '',
        });
        if (alive) setFound({ key, hits: res.results ?? [], truncated: res.truncated });
      } catch {
        if (alive) setFound({ key, hits: [], failed: true });
      }
    }, 190);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [shouldSearch, q, key, all, course, remote, externalEmbedding]);
  function run(task: () => void) { playSound('pebble'); onClose(); task(); }
  const actions: Entry[] = views.flatMap(([id, cn, en, icon], i) => {
    if ((archived && !['dashboard','graph','library'].includes(id)) || (courseLocked && id !== 'mock')) return [];
    return [{ id, icon, text: zh ? cn : en, keywords: [cn, en, id === 'library' ? '备份 快照 回收站 时间机器 backup trash' : ''].join(' '),
      hint: i < 6 ? 'Alt ' + (i + 1) : '', run: () => p.onSelectView(id) }];
  });
  const utilities: Array<[string, string, string, LucideIcon, () => void, boolean?]> = [
    ['capture paste ctrl v', '快速收录', 'Quick capture', ClipboardPlus, p.onCapture, true],
    ['cheatsheet a4 print', '速查表', 'Study sheet', FileText, p.onOpenCheatsheet, true],
    ['lens studio', '认知透镜', 'Lens studio', Sparkles, p.onOpenLensStudio, true],
    ['memory', '学情记忆', 'Coach memory', Brain, p.onOpenMemory, true],
    ['import sync paper split', '导入资料与拆卷', 'Import and split papers', FolderSync, p.onOpenImport],
    ['anki apkg', '导出 Anki 牌组', 'Export Anki deck', Download, p.onExportAnki],
    ['obsidian zip', '导出 Obsidian 库', 'Export Obsidian vault', Download, p.onExportObsidian],
    ['backup snapshot zip', '导出单课快照', 'Export course snapshot', Download, p.onExportSnapshot],
    ['settings model', '设置与模型', 'Settings and models', SlidersHorizontal, p.onOpenSettings],
    ['lan mobile pair phone', '手机配对', 'Pair a phone', Smartphone, p.onOpenLanPairing],
    ['zen focus', '切换专注模式', 'Toggle focus mode', Maximize2, p.onToggleZen],
  ];
  const group = (name: string, rows: Entry[], limit = 60) => {
    const visible = rows.filter(r => match(r.text, r.keywords, r.hint)).slice(0, limit);
    return visible.length ? <Command.Group heading={name}>
      {visible.map(({ id, icon: Icon, text, hint, run: action }) =>
        <Command.Item value={id} key={id} onSelect={() => run(action)}>
          <Icon /><span title={text}>{text}</span>{hint && <small>{hint}</small>}
        </Command.Item>)}
    </Command.Group> : null;
  };
  if (!open) return null;
  return <div className={'nw-shade nw-command-shade ' + zClass} onClick={e => { if (e.currentTarget === e.target) onClose(); }}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={zh ? '搜索与命令' : 'Search and commands'}
      data-testid="search-modal" className="nw-sheet nw-command cc-cmdk-root">
      <Command label={zh ? '搜索与命令' : 'Search and commands'} shouldFilter={false} loop>
        <header>
          {pending ? <Loader2 className="animate-spin" /> : <Search />}
          <Command.Input ref={search} value={query} maxLength={500} data-autofocus onValueChange={value => { setConsent(''); setQuery(value); }}
            onCompositionStart={() => { setConsent(''); setComposing(true); }} onCompositionEnd={() => setComposing(false)}
            placeholder={zh ? '搜索资料、考点或命令' : 'Search pages, topics and commands'} />
          <button className="nw-btn" aria-pressed={all} data-testid="search-scope" onClick={() => { setConsent(''); setAll(v => !v); search.current?.focus(); }}>
            {all ? (zh ? '全部课程' : 'All courses') : (zh ? '当前课程' : 'This course')}</button>
          <button className="nw-icon" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}><X /></button>
        </header>
        {externalEmbedding && !commandsOnly && <label className="nw-search-permission">
          <input type="checkbox" checked={remote} disabled={!shouldSearch} data-testid="search-remote"
            onChange={e => setConsent(e.target.checked ? selection : '')} />
          <span>{zh ? '仅本次检索允许将查询和课程片段发送到 ' : 'For this query only, send search text and course excerpts to '}
            <bdi>{externalEmbedding}</bdi></span>
        </label>}
        <Command.List>
          <Command.Empty>{pending ? (zh ? '搜索中…' : 'Searching…') : result?.failed
            ? (zh ? '无法查询资料，请检查本机连接。' : 'Search unavailable. Check the local connection.')
            : (zh ? '没有匹配项，请换个关键词。' : 'No results. Try another keyword.')}</Command.Empty>
          {!!result?.hits.length && <Command.Group heading={(all ? (zh ? '跨课资料' : 'All course pages') : (zh ? '本课资料' : 'Course pages')) +
            (result.truncated ? (zh ? ' · 部分结果' : ' · Partial results') : '')}>
            {result.hits.map((hit, i) => {
              const cite = hit.cite ?? hit.filename + ' p.' + hit.num;
              return <Command.Item key={hit.id + '-' + i} value={'page-' + hit.id} data-testid="search-result" onSelect={() => run(() => {
                if (hit.course && hit.course !== course) p.onSelectCourse(hit.course);
                p.onJumpToPage(hit.id, cite);
              })}>
                <FileText /><span><b>{[hit.course || course, hit.tier, hit.anchor || hit.title || hit.filename].filter(Boolean).join(' · ')}</b>
                  <span>{(hit.excerpt || hit.body || '').slice(0, 220)}</span></span>
                <small title={cite}>{hit.status === 'archived' ? (zh ? '归档 · ' : 'Archived · ') : ''}{cite}</small>
              </Command.Item>;
            })}
          </Command.Group>}
          {group(zh ? '前往' : 'Go to', actions)}
          {group(zh ? '工具与导出' : 'Tools and exports', utilities.flatMap(([id, cn, en, icon, task, active]) =>
            archived && active ? [] : [{ id, text: zh ? cn : en, keywords: [id, cn, en].join(' '), icon, run: task }]))}
          {!commandsOnly && group(zh ? '切换课程' : 'Courses', courses.map(c => ({
            id: 'course-' + c.name, icon: BookOpen, text: c.name, hint: c.status === 'archived' ? (zh ? '归档' : 'Archived') :
              c.name === course ? (zh ? '当前' : 'Current') : c.term, run: () => p.onSelectCourse(c.name),
          })))}
          {!commandsOnly && !archived && group(zh ? '考点' : 'Topics', (p.outline?.concepts ?? []).map(c => ({
            id: 'concept-' + c.id, text: c.title, hint: c.chapter, icon: Target, run: () => p.onSelectConcept(c.id),
          })), q ? 50 : 10)}
          {!commandsOnly && !archived && group(zh ? '透镜' : 'Lenses', p.lenses.map(l => ({
            id: 'lens-' + l.id, text: l.title, hint: l.category, icon: Sparkles, keywords: l.summary, run: () => p.onRunLens(l.id),
          })))}
          {!result?.hits.length && !commandsOnly && group(zh ? '原页索引' : 'Page index', anchors.map(a => ({
            id: 'anchor-' + a.id, icon: FileText, text: a.anchor, hint: a.filename + ' p.' + a.num,
            run: () => p.onJumpToPage(a.id, a.filename + ' p.' + a.num),
          })), 10)}
        </Command.List>
        <footer><span>{zh ? '↑ ↓ 移动　↵ 打开　Esc 关闭' : '↑ ↓ Move　↵ Open　Esc Close'}</span>
          <span>{zh ? '输入 > 加空格仅搜命令' : 'Type > and space for commands'}</span></footer>
      </Command>
    </div>
  </div>;
}
