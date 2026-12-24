import { useCallback, useEffect, useState } from 'react';
import {
  Download,
  FileCode2,
  FileText,
  Layers,
  Loader2,
  Printer,
  Sparkles,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, downloadAnkiPackage } from '@/lib/api';
import type { Lang, PracticeState } from '@/lib/types';
import { cn } from '@/lib/utils';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { toast } from '@/components/ui/sonner';

export function CheatsheetDrawer({
  open,
  onClose,
  course,
  lang,
}: {
  open: boolean;
  onClose: () => void;
  course: string;
  lang: Lang;
}) {
  const [sheetMode, setSheetMode] = useState<'closed' | 'open'>('closed');
  const [mdContent, setMdContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [ankiBusy, setAnkiBusy] = useState(false);
  const [needsFlashcards, setNeedsFlashcards] = useState(false);

  const loadCheatsheet = useCallback(async () => {
    if (!course) return;
    setLoading(true);
    try {
      const res = await apiPost<PracticeState>('cheatsheet', {
        course,
        mode: sheetMode,
        format: 'md',
        lang,
      });
      setMdContent(res.content ?? '');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [course, sheetMode, lang]);

  useEffect(() => {
    if (open) {
      setNeedsFlashcards(false);
      loadCheatsheet();
    }
  }, [open, loadCheatsheet]);

  const downloadBlob = (content: string, ext: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${course}-${sheetMode}-cheatsheet.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  };

  const handleDownloadHtml = async () => {
    try {
      const res = await apiPost<PracticeState>('cheatsheet', {
        course,
        mode: sheetMode,
        format: 'html',
        lang,
      });
      downloadBlob(res.content ?? '', 'html', 'text/html;charset=utf-8');
      toast.success(lang === 'zh' ? '已下载 HTML 小抄' : 'Downloaded HTML cheatsheet');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownloadAnki = async () => {
    setAnkiBusy(true);
    try {
      const status = await downloadAnkiPackage(course);
      if (status === 'no_cards') {
        setNeedsFlashcards(true);
        toast.info(
          lang === 'zh'
            ? '本课尚无可导出的闪卡，点击一键生成后再导出。'
            : 'No flashcards yet. Generate them first.',
        );
      } else {
        setNeedsFlashcards(false);
        toast.success(lang === 'zh' ? '已开始下载 Anki (.apkg)' : 'Anki (.apkg) download started');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setAnkiBusy(false);
    }
  };

  const handleGenerateAndDownloadAnki = async () => {
    setAnkiBusy(true);
    try {
      await apiPost('flashcards', { course });
      const status = await downloadAnkiPackage(course);
      if (status === 'ok') {
        setNeedsFlashcards(false);
        toast.success(lang === 'zh' ? '已生成闪卡并导出 .apkg' : 'Flashcards generated & .apkg exported');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setAnkiBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-xs no-print"
            onClick={onClose}
          />
          <motion.div
            data-testid="cheatsheet-drawer"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            className="glass-panel relative z-10 flex h-full w-full max-w-3xl flex-col pt-24 sm:pt-28"
          >
            {/* Header */}
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-3">
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '考前小抄排版预览' : 'Cheatsheet Preview'}
                </h2>
                <div className="inline-flex rounded-xl border border-[var(--line)] bg-[var(--side)] p-0.5 text-xs">
                  {(['closed', 'open'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSheetMode(m)}
                      className={cn(
                        'rounded-lg px-2.5 py-1 font-medium cursor-pointer transition-colors',
                        sheetMode === m
                          ? 'bg-[var(--card)] text-[var(--accent)] font-semibold'
                          : 'text-[var(--mute)]',
                      )}
                    >
                      {m === 'closed'
                        ? lang === 'zh'
                          ? '闭卷速背'
                          : 'Closed'
                        : lang === 'zh'
                          ? '开卷索引'
                          : 'Open'}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                data-testid="cheatsheet-close-btn"
                onClick={onClose}
                aria-label={lang === 'zh' ? '关闭小抄' : 'Close'}
                className="inline-flex size-8 items-center justify-center rounded-xl text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Magazine 2-Column WYSIWYG Preview */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-8 bg-[var(--paper)]/75">
              {loading ? (
                <div className="flex items-center justify-center py-20 text-[var(--mute)]">
                  <Loader2 className="size-5 animate-spin mr-2" />
                  <span className="text-sm">{lang === 'zh' ? '正在排版生成小抄...' : 'Formatting cheatsheet...'}</span>
                </div>
              ) : (
                <article
                  data-testid="cheatsheet-rendered"
                  className="mx-auto max-w-2xl rounded-2xl border border-[var(--line)] bg-[var(--card)] p-6 sm:p-8 shadow-sm"
                >
                  <StreamMarkdown content={mdContent} lang={lang} className="cheatsheet-sheet" />
                </article>
              )}
            </div>

            {/* Anki Missing Cards Callout */}
            {needsFlashcards ? (
              <div className="no-print border-t border-[var(--warn)]/35 bg-[var(--warn-tint)] px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--warn)]">
                <span>
                  {lang === 'zh'
                    ? '当前课程还没有已生成的闪卡，可一键生成推理闪卡并立即导出 .apkg。'
                    : 'No flashcards generated yet for this course.'}
                </span>
                <button
                  type="button"
                  data-testid="anki-generate-retry-btn"
                  disabled={ankiBusy}
                  onClick={handleGenerateAndDownloadAnki}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--warn)] px-3 py-1.5 font-semibold text-white cursor-pointer"
                >
                  <Sparkles className="size-3.5" />
                  <span>{lang === 'zh' ? '一键生成并导出 Anki' : 'Generate & Export'}</span>
                </button>
              </div>
            ) : null}

            {/* Action Footer */}
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-5 py-3.5 bg-[var(--card)]/90">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Printer className="size-3.5" />
                  <span>{lang === 'zh' ? '打印' : 'Print'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadHtml}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <FileCode2 className="size-3.5" />
                  <span>{lang === 'zh' ? '下载 HTML' : 'HTML'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadBlob(mdContent, 'md', 'text/markdown;charset=utf-8')
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <FileText className="size-3.5" />
                  <span>{lang === 'zh' ? '下载 Markdown' : 'Markdown'}</span>
                </button>
              </div>

              <button
                type="button"
                data-testid="anki-export-btn"
                disabled={ankiBusy}
                onClick={handleDownloadAnki}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer disabled:opacity-60"
              >
                {ankiBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                <Layers className="size-3.5" />
                <span>{lang === 'zh' ? '导出 Anki (.apkg)' : 'Export Anki (.apkg)'}</span>
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
