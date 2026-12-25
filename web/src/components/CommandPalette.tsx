import { useEffect, useState } from 'react';
import { Command } from 'cmdk';
import {
  BookOpen,
  Brain,
  ClipboardCheck,
  Download,
  FileText,
  FolderSync,
  ImagePlus,
  LayoutDashboard,
  Loader2,
  Lock,
  Maximize2,
  Network,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Target,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, ApiError } from '@/lib/api';
import { EMPTY_ASSETS } from '@/lib/assets';
import { useOverlayLayer } from '@/lib/overlayStack';
import type {
  CourseInfo,
  CourseInfoSummary,
  Lang,
  LensMeta,
  MainView,
  OutlineResponse,
  SearchHit,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { getMotionTransition, usePrismPrefs } from '@/lib/prismMotion';
import { playSound } from '@/lib/prismSound';
import { EmptyIllustration } from '@/components/ui/OpticalBadge';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  courses: CourseInfo[];
  course: string;
  courseLocked: boolean;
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
  onOpenLanPairing?: () => void;
  onToggleZen?: () => void;
  lang: Lang;
}

/**
 * Global `Ctrl/Cmd + K` command palette powered by `cmdk`.
 * Covers course switching, views, 10+ Thinking Lenses, concept jumps,
 * cross-semester full-text source search, and cheatsheet/Anki/Obsidian/snapshot exports.
 */
export function CommandPalette({
  open,
  onClose,
  courses,
  course,
  courseLocked,
  outline,
  lenses,
  onSelectCourse,
  onSelectView,
  onSelectConcept,
  onRunLens,
  onJumpToPage,
  onOpenCheatsheet,
  onOpenMemory,
  onOpenImport,
  onOpenLensStudio,
  onOpenSettings,
  onExportAnki,
  onExportObsidian,
  onExportSnapshot,
  onOpenLanPairing,
  onToggleZen,
  lang,
}: CommandPaletteProps) {
  const { zClass } = useOverlayLayer('command-palette', 'command-palette', open, onClose);
  const [prefs] = usePrismPrefs();
  const [query, setQuery] = useState('');
  const [globalScope, setGlobalScope] = useState(true);
  const [hits, setHits] = useState<Array<SearchHit & { course?: string; status?: string; term?: string }>>([]);
  const [anchors, setAnchors] = useState<CourseInfoSummary['anchors']>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setHits([]);
    if (course && !courseLocked) {
      apiPost<CourseInfoSummary>('info', { course })
        .then((res) => setAnchors(res.anchors ?? []))
        .catch(() => setAnchors([]));
    } else {
      setAnchors([]);
    }
  }, [open, course, courseLocked]);

  // Debounced full-text source search (cross-semester or current course) when query length >= 2
  useEffect(() => {
    if (!open || courseLocked) return;
    if (!globalScope && !course) return;
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(async () => {
      setSearching(true);
      try {
        const params = globalScope ? { query: q } : { course, query: q };
        const res = await apiPost<{ results: Array<SearchHit & { course?: string; status?: string; term?: string }> }>('search', params);
        if (!cancelled) setHits(res.results ?? []);
      } catch (err) {
        if (!cancelled) {
          if (err instanceof ApiError && err.status === 404) setHits([]);
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, query, course, courseLocked, globalScope]);

  const runAndClose = (fn: () => void) => {
    playSound('pebble');
    onClose();
    fn();
  };

  return (
    <AnimatePresence>
      {open ? (
        <div className={cn('fixed inset-0 flex items-start justify-center px-3 pt-20 sm:pt-24', zClass)}>
          <div className="fixed inset-0 bg-black/52" onClick={onClose} />
          <motion.div
            data-testid="search-modal"
            data-prism-refract="1"
            initial={{ opacity: 0, y: -12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.97 }}
            transition={getMotionTransition('snappy', prefs.motion)}
            className="glass-drawer cc-cmdk-root relative z-10 w-full max-w-2xl overflow-hidden rounded-2xl shadow-2xl"
          >
            <Command label={lang === 'zh' ? '全局命令面板' : 'Command Palette'} loop>
              <div className="flex items-center gap-2 border-b border-[var(--line)] px-4 py-3">
                <Search className="size-4 text-[var(--accent)] shrink-0" />
                <Command.Input
                  autoFocus
                  value={query}
                  onValueChange={setQuery}
                  placeholder={
                    lang === 'zh'
                      ? '输入命令、透镜、考点或跨学期原页关键词...'
                      : 'Search commands, lenses, concepts, or pages across semesters...'
                  }
                />
                <button
                  type="button"
                  onClick={() => setGlobalScope((v) => !v)}
                  className={cn(
                    'shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold cursor-pointer',
                    globalScope
                      ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                      : 'border-[var(--line)] text-[var(--mute)]',
                  )}
                >
                  {globalScope ? (lang === 'zh' ? '跨学期' : 'All terms') : lang === 'zh' ? '当前课' : 'Current'}
                </button>
                {searching ? <Loader2 className="size-4 animate-spin text-[var(--mute)] shrink-0" /> : null}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={lang === 'zh' ? '关闭' : 'Close'}
                  className="rounded-lg p-1 text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>

              <Command.List className="max-h-[62vh] overflow-y-auto p-2">
                <Command.Empty>
                  <div className="flex flex-col items-center gap-3 py-4">
                    <EmptyIllustration src={EMPTY_ASSETS.search} size="sm" />
                    <span>{lang === 'zh' ? '未找到匹配项，换个关键词试试' : 'No matching commands or pages'}</span>
                  </div>
                </Command.Empty>

                {/* Views */}
                <Command.Group heading={lang === 'zh' ? '视图切换' : 'Views'}>
                  {[
                    { id: 'dashboard' as MainView, zh: '冲刺驾驶舱', en: 'Sprint Cockpit', icon: LayoutDashboard },
                    { id: 'tutor' as MainView, zh: '精讲 / 以题带课', en: 'Tutor', icon: BookOpen },
                    { id: 'practice' as MainView, zh: '刷题与 FSRS', en: 'Practice & FSRS', icon: Sparkles },
                    { id: 'vision' as MainView, zh: '截图解题 (Vision)', en: 'Vision Solver', icon: ImagePlus },
                    { id: 'graph' as MainView, zh: '知识图谱', en: 'Knowledge Graph', icon: Network },
                    { id: 'mock' as MainView, zh: '模拟考场', en: 'Mock Exam', icon: ClipboardCheck },
                  ].map((v) => {
                    const Icon = v.icon;
                    const disabled = courseLocked && v.id !== 'mock' && v.id !== 'dashboard';
                    return (
                      <Command.Item
                        key={v.id}
                        value={`${v.zh} ${v.en} view`}
                        disabled={disabled}
                        onSelect={() => runAndClose(() => onSelectView(v.id))}
                      >
                        <span className="flex items-center gap-2">
                          <Icon className="size-3.5 text-[var(--accent)]" />
                          <span>{lang === 'zh' ? v.zh : v.en}</span>
                        </span>
                        {disabled ? <Lock className="size-3 text-[var(--danger)]" /> : null}
                      </Command.Item>
                    );
                  })}
                </Command.Group>

                {/* Courses */}
                {courses.length > 0 ? (
                  <Command.Group heading={lang === 'zh' ? '切换课程' : 'Courses'}>
                    {courses.map((c) => (
                      <Command.Item
                        key={c.name}
                        value={`course ${c.name}`}
                        onSelect={() => runAndClose(() => onSelectCourse(c.name))}
                      >
                        <span className="flex items-center gap-2">
                          <BookOpen className="size-3.5 text-[var(--mute)]" />
                          <span>{c.name}</span>
                        </span>
                        {c.name === course ? (
                          <span className="text-[10px] font-semibold text-[var(--accent)]">
                            {lang === 'zh' ? '当前' : 'Current'}
                          </span>
                        ) : null}
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null}

                {/* Thinking Lenses */}
                {!courseLocked && lenses.length > 0 ? (
                  <Command.Group heading={lang === 'zh' ? '认知透镜 (Thinking Lenses)' : 'Thinking Lenses'}>
                    {lenses.map((l) => (
                      <Command.Item
                        key={l.id}
                        value={`lens ${l.title} ${l.category} ${l.id} ${l.summary}`}
                        onSelect={() => runAndClose(() => onRunLens(l.id))}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Sparkles className="size-3.5 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{l.title}</span>
                          <span className="truncate text-[10px] text-[var(--mute)]">{l.summary}</span>
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--mute)]">{l.category}</span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null}

                {/* Concepts */}
                {!courseLocked && (outline?.concepts.length ?? 0) > 0 ? (
                  <Command.Group heading={lang === 'zh' ? '考点直达' : 'Jump to Concept'}>
                    {(outline?.concepts ?? []).slice(0, 30).map((c) => (
                      <Command.Item
                        key={c.id}
                        value={`concept ${c.title} ${c.chapter}`}
                        onSelect={() => runAndClose(() => onSelectConcept(c.id))}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Target className="size-3.5 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{c.title}</span>
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--mute)]">{c.chapter}</span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null}

                {/* Full-text search hits */}
                {!courseLocked && hits.length > 0 ? (
                  <Command.Group heading={globalScope ? (lang === 'zh' ? '跨学期讲义匹配' : 'Cross-Semester Hits') : lang === 'zh' ? '讲义原页匹配' : 'Source Page Hits'}>
                    {hits.map((hit, idx) => (
                      <Command.Item
                        key={`hit-${hit.course ?? course}-${hit.id}-${idx}`}
                        value={`hit ${hit.course ?? ''} ${hit.term ?? ''} ${hit.anchor} ${hit.title} ${hit.excerpt} ${query}`}
                        onSelect={() =>
                          runAndClose(() => {
                            if (hit.course && hit.course !== course) {
                              onSelectCourse(hit.course);
                            }
                            onJumpToPage(hit.id, hit.cite);
                          })
                        }
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <FileText className="size-3.5 text-[var(--accent)] shrink-0" />
                          {hit.course ? (
                            <span className={cn(
                              'shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold',
                              hit.status === 'archived'
                                ? 'bg-[var(--side)] text-[var(--mute)]'
                                : 'bg-[var(--tint)] text-[var(--accent)]',
                            )}>
                              {hit.course}{hit.status === 'archived' ? (lang === 'zh' ? ' · 归档' : ' · Arch') : ''}
                            </span>
                          ) : null}
                          <span className="truncate">{hit.anchor || hit.title || hit.excerpt.slice(0, 32)}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--mute)]">{hit.cite}</span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null}

                {/* Anchors */}
                {!courseLocked && hits.length === 0 && anchors.length > 0 ? (
                  <Command.Group heading={lang === 'zh' ? '本课锚点速览' : 'Anchors'}>
                    {anchors.slice(0, 10).map((a) => (
                      <Command.Item
                        key={`anchor-${a.id}-${a.anchor}`}
                        value={`anchor ${a.anchor} ${a.filename}`}
                        onSelect={() =>
                          runAndClose(() => onJumpToPage(a.id, `(${a.filename} p.${a.num})`))
                        }
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <FileText className="size-3.5 text-[var(--mute)] shrink-0" />
                          <span className="truncate">{a.anchor}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--mute)]">
                          {a.filename} p.{a.num}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null}

                <Command.Separator />

                {/* Tools & Exports */}
                <Command.Group heading={lang === 'zh' ? '工具与导出' : 'Tools & Exports'}>
                  <Command.Item
                    value="cheatsheet a4 print 速查表 小抄"
                    disabled={courseLocked}
                    onSelect={() => runAndClose(onOpenCheatsheet)}
                  >
                    <span className="flex items-center gap-2">
                      <FileText className="size-3.5 text-[var(--accent)]" />
                      <span>{lang === 'zh' ? 'A4 考前速查表' : 'A4 Cheatsheet'}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="lens studio 透镜工坊 自定义透镜"
                    onSelect={() => runAndClose(onOpenLensStudio)}
                  >
                    <span className="flex items-center gap-2">
                      <Sparkles className="size-3.5 text-[var(--accent)]" />
                      <span>{lang === 'zh' ? '认知透镜工坊' : 'Lens Studio'}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="memory 学情记忆 L1 L2 L3"
                    disabled={courseLocked}
                    onSelect={() => runAndClose(onOpenMemory)}
                  >
                    <span className="flex items-center gap-2">
                      <Brain className="size-3.5 text-[var(--accent)]" />
                      <span>{lang === 'zh' ? '三层学情记忆' : 'Learning Memory'}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="import sync paper split 导入 同步 拆卷 快照"
                    onSelect={() => runAndClose(onOpenImport)}
                  >
                    <span className="flex items-center gap-2">
                      <FolderSync className="size-3.5 text-[var(--accent)]" />
                      <span>{lang === 'zh' ? '导入、真题拆卷与快照迁移' : 'Import, Papers & Snapshots'}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="export anki apkg 导出"
                    disabled={courseLocked}
                    onSelect={() => runAndClose(onExportAnki)}
                  >
                    <span className="flex items-center gap-2">
                      <Download className="size-3.5 text-[var(--good)]" />
                      <span>{lang === 'zh' ? '导出 Anki 牌组 (.apkg)' : 'Export Anki (.apkg)'}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="export obsidian zip 双链 导出"
                    disabled={courseLocked}
                    onSelect={() => runAndClose(onExportObsidian)}
                  >
                    <span className="flex items-center gap-2">
                      <Download className="size-3.5 text-[var(--good)]" />
                      <span>{lang === 'zh' ? '导出 Obsidian 库 (.zip)' : 'Export Obsidian (.zip)'}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="export snapshot zip 快照 备份"
                    disabled={courseLocked}
                    onSelect={() => runAndClose(onExportSnapshot)}
                  >
                    <span className="flex items-center gap-2">
                      <Download className="size-3.5 text-[var(--accent)]" />
                      <span>{lang === 'zh' ? '导出单课快照 (.zip)' : 'Export Course Snapshot'}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="settings model vision 4role 模型设置 体检"
                    onSelect={() => runAndClose(onOpenSettings)}
                  >
                    <span className="flex items-center gap-2">
                      <SlidersHorizontal className="size-3.5 text-[var(--mute)]" />
                      <span>{lang === 'zh' ? '四角色模型与视觉设置' : 'Model & Vision Settings'}</span>
                    </span>
                  </Command.Item>
                  {onOpenLanPairing ? (
                    <Command.Item
                      value="lan pair mobile qr phone tablet 手机 平板 配对 二维码"
                      onSelect={() => runAndClose(onOpenLanPairing)}
                    >
                      <span className="flex items-center gap-2">
                        <Smartphone className="size-3.5 text-[var(--accent)]" />
                        <span>{lang === 'zh' ? '手机 / 平板局域网扫码配对' : 'LAN Mobile Pairing (QR)'}</span>
                      </span>
                    </Command.Item>
                  ) : null}
                  {onToggleZen ? (
                    <Command.Item
                      value="zen focus mode 专注模式 极简"
                      onSelect={() => runAndClose(onToggleZen)}
                    >
                      <span className="flex items-center gap-2">
                        <Maximize2 className="size-3.5 text-[var(--good)]" />
                        <span>{lang === 'zh' ? '切换 Zen 专注模式' : 'Toggle Zen Focus Mode'}</span>
                      </span>
                    </Command.Item>
                  ) : null}
                </Command.Group>
              </Command.List>
              <div className="flex items-center justify-between border-t border-[var(--line)]/80 bg-[var(--side)]/45 px-4 py-2 text-[10px] text-[var(--mute)]">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex items-center gap-1">
                    <kbd className="cc-kbd">↑</kbd>
                    <kbd className="cc-kbd">↓</kbd>
                    <span>{lang === 'zh' ? '移动' : 'Move'}</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <kbd className="cc-kbd">↵</kbd>
                    <span>{lang === 'zh' ? '执行' : 'Select'}</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <kbd className="cc-kbd">Esc</kbd>
                    <span>{lang === 'zh' ? '关闭' : 'Close'}</span>
                  </span>
                </div>
                <span className="font-mono text-[var(--accent)]">Cram Coach 5.0</span>
              </div>
            </Command>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
