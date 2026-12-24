import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  FileText,
  FolderPlus,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, ApiError } from '@/lib/api';
import type { CourseInfoSummary, CourseIssueItem, Lang, SearchHit } from '@/lib/types';
import { toast } from '@/components/ui/sonner';

export function SearchModal({
  open,
  onClose,
  course,
  onJumpToPage,
  lang,
}: {
  open: boolean;
  onClose: () => void;
  course: string;
  onJumpToPage: (pageId: number, cite: string) => void;
  lang: Lang;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchHit[]>([]);
  const [anchors, setAnchors] = useState<CourseInfoSummary['anchors']>([]);
  const [searching, setSearching] = useState(false);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    if (!open || !course) return;
    setQuery('');
    setResults([]);
    setNotFound(false);
    apiPost<CourseInfoSummary>('info', { course })
      .then((res) => setAnchors(res.anchors ?? []))
      .catch(() => setAnchors([]));
  }, [open, course]);

  const runSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setNotFound(false);
    try {
      const res = await apiPost<{ results: SearchHit[] }>('search', { course, query: q });
      setResults(res.results ?? []);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setResults([]);
        setNotFound(true);
      } else {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSearching(false);
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-24">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-xs" onClick={onClose} />
          <motion.div
            data-testid="search-modal"
            initial={{ opacity: 0, y: -10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.97 }}
            transition={{ duration: 0.16 }}
            className="glass-panel relative z-10 w-full max-w-xl overflow-hidden rounded-2xl"
          >
            <div className="flex items-center gap-2 border-b border-[var(--line)] px-4 py-3">
              <Search className="size-4 text-[var(--accent)] shrink-0" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') runSearch();
                  if (e.key === 'Escape') onClose();
                }}
                placeholder={lang === 'zh' ? '搜索讲义正文或公式锚点，按回车...' : 'Search pages or anchors, press Enter...'}
                className="flex-1 bg-transparent text-sm text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none"
              />
              {searching ? <Loader2 className="size-4 animate-spin text-[var(--mute)]" /> : null}
              <button
                type="button"
                onClick={onClose}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto p-3 space-y-2">
              {notFound ? (
                <div className="py-8 text-center text-xs text-[var(--mute)]">
                  {lang === 'zh' ? '未找到匹配的原页内容' : 'No matching pages found'}
                </div>
              ) : results.length > 0 ? (
                results.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => {
                      onJumpToPage(hit.id, hit.cite);
                      onClose();
                    }}
                    className="block w-full rounded-xl border border-[var(--line)] bg-[var(--paper)]/75 p-3 text-left hover:border-[var(--accent)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[var(--ink)]">{hit.anchor || hit.title}</span>
                      <span className="font-mono text-[11px] text-[var(--accent)]">{hit.cite}</span>
                    </div>
                    <div className="mt-1 line-clamp-2 text-xs text-[var(--mute)]">{hit.excerpt}</div>
                  </button>
                ))
              ) : (
                <div className="space-y-1.5">
                  <div className="px-1 text-[11px] font-semibold text-[var(--mute)]">
                    {lang === 'zh' ? '本课锚点速览' : 'Course Anchors'}
                  </div>
                  {anchors.slice(0, 12).map((a) => (
                    <button
                      key={`${a.id}-${a.anchor}`}
                      type="button"
                      onClick={() => {
                        onJumpToPage(a.id, `(${a.filename} p.${a.num})`);
                        onClose();
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs hover:bg-[var(--side)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 truncate text-[var(--ink)]">
                        <FileText className="size-3.5 text-[var(--accent)] shrink-0" />
                        <span className="truncate">{a.anchor}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--mute)]">
                        {a.filename} p.{a.num}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}

export function ImportDrawer({
  open,
  onClose,
  course,
  onImported,
  lang,
}: {
  open: boolean;
  onClose: () => void;
  course: string;
  onImported: (courseName: string) => Promise<void>;
  lang: Lang;
}) {
  const [name, setName] = useState('');
  const [folderPath, setFolderPath] = useState('');
  const [template, setTemplate] = useState<'stem_formula' | 'domain_anchor'>('stem_formula');
  const [mode, setMode] = useState<'closed' | 'open'>('closed');
  const [examDate, setExamDate] = useState('');
  const [dailyHours, setDailyHours] = useState(2);
  const [safeMode, setSafeMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [issues, setIssues] = useState<CourseIssueItem[]>([]);

  useEffect(() => {
    if (open && course) {
      apiPost<{ issues: CourseIssueItem[] }>('issues', { course })
        .then((res) => setIssues(res.issues ?? []))
        .catch(() => setIssues([]));
    }
  }, [open, course]);

  const handleImport = async () => {
    const targetName = name.trim();
    if (!targetName) {
      toast.error(lang === 'zh' ? '请填写课程名称' : 'Enter a course name');
      return;
    }
    setSubmitting(true);
    try {
      const common = {
        course: targetName,
        template,
        mode,
        daily_hours: dailyHours,
        ...(examDate ? { exam_date: examDate } : {}),
      };
      if (folderPath.trim()) {
        const res = await apiPost<{ pages: number; questions: number }>('ingest', {
          ...common,
          path: folderPath.trim(),
          safe: safeMode,
        });
        toast.success(
          lang === 'zh'
            ? `已导入 ${res.pages} 页 · ${res.questions} 题`
            : `Ingested ${res.pages} pages · ${res.questions} questions`,
        );
      } else {
        await apiPost('setup', common);
        toast.success(lang === 'zh' ? '课程配置已保存' : 'Course saved');
      }
      await onImported(targetName);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-xs" onClick={onClose} />
          <motion.div
            data-testid="import-drawer"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            className="glass-panel relative z-10 flex h-full w-full max-w-md flex-col pt-16 sm:pt-20"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <FolderPlus className="size-4 text-[var(--accent)]" />
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '新建 / 导入本地课件' : 'New Course / Import Folder'}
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

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <label className="block space-y-1">
                <span className="font-semibold text-[var(--ink)]">{lang === 'zh' ? '课程名称' : 'Course Name'}</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Linear Algebra"
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '本地文件夹路径（可选，留空仅建课）' : 'Local Folder Path (optional)'}
                </span>
                <input
                  type="text"
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                  placeholder="C:\Courses\Math"
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[var(--mute)]">{lang === 'zh' ? '学科模板' : 'Template'}</span>
                  <select
                    value={template}
                    onChange={(e) => setTemplate(e.target.value as 'stem_formula' | 'domain_anchor')}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                  >
                    <option value="stem_formula">{lang === 'zh' ? '理工公式' : 'STEM Formula'}</option>
                    <option value="domain_anchor">{lang === 'zh' ? '人文规则' : 'Domain Anchor'}</option>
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
                  <span className="text-[var(--mute)]">{lang === 'zh' ? '考试日期' : 'Exam Date'}</span>
                  <input
                    type="date"
                    value={examDate}
                    onChange={(e) => setExamDate(e.target.value)}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                  />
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
              </div>

              <label className="flex items-center gap-2 text-[var(--mute)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={safeMode}
                  onChange={(e) => setSafeMode(e.target.checked)}
                />
                <span>{lang === 'zh' ? '安全纯文本导入模式 (safe)' : 'Safe text-only import'}</span>
              </label>

              {issues.length > 0 ? (
                <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--warn)]">
                    <AlertTriangle className="size-3.5" />
                    <span>
                      {lang === 'zh'
                        ? `当前课程 (${course}) 导入异常台账 (${issues.length})`
                        : `Import Ledger (${issues.length})`}
                    </span>
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-1">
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
                disabled={submitting}
                onClick={handleImport}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
              >
                {submitting ? <Loader2 className="size-3.5 animate-spin" /> : null}
                <span>{lang === 'zh' ? '确认导入' : 'Confirm'}</span>
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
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
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success(lang === 'zh' ? '已复制围栏提示词' : 'Prompt copied');
    } catch {
      toast.error(lang === 'zh' ? '复制失败，请手动全选' : 'Copy failed');
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/45 backdrop-blur-xs" onClick={onClose} />
          <motion.div
            data-testid="bridge-modal"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            className="glass-panel relative z-10 w-full max-w-2xl rounded-2xl p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--ink)]">{title}</h3>
              <button
                type="button"
                onClick={onClose}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>
            <textarea
              readOnly
              rows={12}
              value={prompt}
              className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 font-mono text-xs text-[var(--ink)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs text-[var(--mute)] cursor-pointer"
              >
                {lang === 'zh' ? '关闭' : 'Close'}
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer"
              >
                <Copy className="size-3.5" />
                <span>{lang === 'zh' ? '复制提示词' : 'Copy Prompt'}</span>
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
