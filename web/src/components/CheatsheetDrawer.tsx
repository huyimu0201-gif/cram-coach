import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  BookOpen,
  Download,
  FileCode2,
  FileText,
  Layers,
  Loader2,
  Printer,
  Sparkles,
  X,
} from 'lucide-react';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import {
  apiPost,
  downloadAnkiPackage,
  downloadObsidianPackage,
  downloadSnapshot,
  getMediaUrl,
} from '@/lib/api';
import { mistakeTagLabel } from '@/lib/i18n';
import type { CheatsheetResponse, Lang } from '@/lib/types';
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
  const [viewMode, setViewMode] = useState<'structured' | 'markdown'>('structured');
  const requestKey = `${course}\0${sheetMode}\0${lang}`;
  const [sheetEntry, setSheetEntry] = useState<{
    key: string;
    course: string;
    data: CheatsheetResponse;
  } | null>(null);
  const reqSeqRef = useRef(0);
  const sheet = sheetEntry && sheetEntry.key === requestKey ? sheetEntry.data : null;
  const sheetCourse = sheetEntry && sheetEntry.key === requestKey ? sheetEntry.course : '';
  const [loading, setLoading] = useState(false);
  const [ankiBusy, setAnkiBusy] = useState(false);
  const [obsidianBusy, setObsidianBusy] = useState(false);
  const [snapshotBusy, setSnapshotBusy] = useState(false);
  const [needsFlashcards, setNeedsFlashcards] = useState(false);

  useEffect(() => {
    if (!open || !course) {
      setSheetEntry((prev) => (prev && prev.course !== course ? null : prev));
      return;
    }
    setNeedsFlashcards(false);
    setSheetEntry((prev) => (prev && prev.key === requestKey ? prev : null));
    const seq = ++reqSeqRef.current;
    let cancelled = false;
    setLoading(true);
    apiPost<CheatsheetResponse>('cheatsheet', {
      course,
      mode: sheetMode,
      format: 'md',
      lang,
    })
      .then((res) => {
        if (!cancelled && seq === reqSeqRef.current) {
          setSheetEntry({ key: requestKey, course, data: res });
        }
      })
      .catch((err) => {
        if (!cancelled && seq === reqSeqRef.current) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled && seq === reqSeqRef.current) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      reqSeqRef.current += 1;
    };
  }, [open, course, sheetMode, lang, requestKey]);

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
      const res = await apiPost<CheatsheetResponse>('cheatsheet', {
        course,
        mode: sheetMode,
        format: 'html',
        lang,
      });
      downloadBlob(res.content ?? '', 'html', 'text/html;charset=utf-8');
      toast.success(lang === 'zh' ? '已下载 HTML 速查表' : 'Downloaded HTML cheatsheet');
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

  const handleDownloadObsidian = async () => {
    setObsidianBusy(true);
    try {
      await downloadObsidianPackage(course);
      toast.success(lang === 'zh' ? '已导出 Obsidian 双链库 (.zip)' : 'Exported Obsidian vault (.zip)');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setObsidianBusy(false);
    }
  };

  const handleDownloadSnapshot = async (scope: 'course' | 'all') => {
    setSnapshotBusy(true);
    try {
      await downloadSnapshot(scope === 'course' ? course : undefined);
      toast.success(
        scope === 'course'
          ? lang === 'zh' ? `已导出「${course}」单课快照 (.zip)` : 'Exported course snapshot'
          : lang === 'zh' ? '已导出整库快照 (.zip)' : 'Exported full library snapshot',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapshotBusy(false);
    }
  };

  const hasStructured =
    Boolean(sheet?.formulas?.length) ||
    Boolean(sheet?.confusion_matrix?.length) ||
    Boolean(sheet?.pitfalls?.length);

  return (
    <VaulDrawerShell
      open={open}
      onClose={onClose}
      overlayId="cheatsheet-drawer"
      testId="cheatsheet-drawer"
      maxWidthClass="max-w-5xl"
      containerClassName="cheatsheet-drawer-overlay"
      dimmerClassName="no-print"
      panelClassName="cheatsheet-drawer-print pt-20 sm:pt-24"
    >
            {/* Header */}
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? 'A4 考前速查表与导出中心' : 'A4 Cheatsheet & Exports'}
                </h2>
                <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]">
                  {sheet?.print_layout
                    ? `${sheet.print_layout.paper} · ${sheet.print_layout.columns} col · ${sheet.print_layout.margin_mm}mm`
                    : 'A4 · 3 col · 8mm'}
                </span>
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
                      {m === 'closed' ? (lang === 'zh' ? '闭卷速背' : 'Closed') : lang === 'zh' ? '开卷索引' : 'Open'}
                    </button>
                  ))}
                </div>
                <div className="inline-flex rounded-xl border border-[var(--line)] bg-[var(--side)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setViewMode('structured')}
                    className={cn(
                      'rounded-lg px-2 py-1 font-medium cursor-pointer',
                      viewMode === 'structured' ? 'bg-[var(--card)] text-[var(--accent)]' : 'text-[var(--mute)]',
                    )}
                  >
                    {lang === 'zh' ? 'A4 三栏' : 'A4 Grid'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('markdown')}
                    className={cn(
                      'rounded-lg px-2 py-1 font-medium cursor-pointer',
                      viewMode === 'markdown' ? 'bg-[var(--card)] text-[var(--accent)]' : 'text-[var(--mute)]',
                    )}
                  >
                    Markdown
                  </button>
                </div>
              </div>

              <button
                type="button"
                data-testid="cheatsheet-close-btn"
                onClick={onClose}
                aria-label={lang === 'zh' ? '关闭速查表' : 'Close'}
                className="inline-flex size-8 items-center justify-center rounded-xl text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-[var(--paper)]/75">
              {loading || !sheet ? (
                <div className="flex items-center justify-center py-20 text-[var(--mute)]">
                  <Loader2 className="size-5 animate-spin mr-2" />
                  <span className="text-sm">{lang === 'zh' ? '正在排版生成速查表...' : 'Formatting cheatsheet...'}</span>
                </div>
              ) : viewMode === 'structured' && hasStructured ? (
                <article
                  data-testid="cheatsheet-rendered"
                  className="mx-auto rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 sm:p-6 shadow-sm space-y-4"
                >
                  <div className="border-b-2 border-[var(--ink)] pb-2 flex items-baseline justify-between gap-2">
                    <h1 className="text-lg font-bold text-[var(--ink)]">
                      {course} · {sheetMode === 'closed' ? (lang === 'zh' ? '闭卷考前速查' : 'Closed Sheet') : lang === 'zh' ? '开卷索引速查' : 'Open Sheet'}
                    </h1>
                    <span className="font-mono text-[10px] text-[var(--mute)]">Cram Coach 5.0 · A4</span>
                  </div>

                  <div className="cheatsheet-print-a4">
                    {/* Formulas */}
                    {(sheet?.formulas?.length ?? 0) > 0 ? (
                      <>
                        <h2 className="cs-section-heading mb-2 text-xs font-bold uppercase tracking-wider text-[var(--accent)]">
                          {lang === 'zh' ? `核心公式与锚点 (${sheet!.formulas!.length})` : `Key Formulas (${sheet!.formulas!.length})`}
                        </h2>
                        {sheet!.formulas!.map((f, idx) => (
                          <div
                            key={`${f.concept_id}-${idx}`}
                            className="cs-block rounded-xl border border-[var(--line)] bg-[var(--paper)]/60 p-2.5 text-xs space-y-1"
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--mute)]">
                              <span className="font-semibold text-[var(--ink)] truncate">{f.title}</span>
                              <span className="font-mono shrink-0">{f.cite}</span>
                            </div>
                            <StreamMarkdown content={f.formula} lang={lang} className="text-xs font-medium" />
                            {f.media?.length ? (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {f.media.map((m) => (
                                  <img
                                    key={m.id}
                                    src={getMediaUrl(sheetCourse, m.id)}
                                    alt={`Formula ${m.id}`}
                                    loading="lazy"
                                    decoding="async"
                                    className="max-h-20 rounded border border-[var(--line)] object-contain bg-white"
                                  />
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </>
                    ) : null}

                    {/* Confusion Matrix */}
                    {(sheet?.confusion_matrix?.length ?? 0) > 0 ? (
                      <>
                        <h2 className="cs-section-heading mt-3 mb-2 text-xs font-bold uppercase tracking-wider text-[var(--warn)]">
                          {lang === 'zh' ? `易混对照 (${sheet!.confusion_matrix!.length})` : `Confusable Pairs (${sheet!.confusion_matrix!.length})`}
                        </h2>
                        {sheet!.confusion_matrix!.map((pair, idx) => (
                          <div
                            key={idx}
                            className="cs-block rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-tint)]/35 p-2.5 text-[11px] space-y-1"
                          >
                            <div className="font-semibold text-[var(--ink)]">
                              {pair.left.title} <span className="text-[var(--warn)]">⇄</span> {pair.right.title}
                            </div>
                            <div className="flex flex-wrap gap-1 text-[10px] text-[var(--mute)]">
                              <span>{pair.left.chapter}</span>
                              <span>·</span>
                              <span>{pair.right.chapter}</span>
                            </div>
                            {pair.shared?.length > 0 ? (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {pair.shared.map((s) => (
                                  <span
                                    key={s}
                                    className="rounded bg-[var(--card)] border border-[var(--line)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--accent)]"
                                  >
                                    {s}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </>
                    ) : null}

                    {/* Pitfalls */}
                    {(sheet?.pitfalls?.length ?? 0) > 0 ? (
                      <>
                        <h2 className="cs-section-heading mt-3 mb-2 text-xs font-bold uppercase tracking-wider text-[var(--danger)]">
                          {lang === 'zh' ? `高频易错点 (${sheet!.pitfalls!.length})` : `Top Pitfalls (${sheet!.pitfalls!.length})`}
                        </h2>
                        {sheet!.pitfalls!.map((pf, idx) => (
                          <div
                            key={idx}
                            className="cs-block rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-tint)]/30 p-2.5 text-[11px] space-y-1"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="cc-badge-danger rounded-full px-1.5 py-0.5 text-[9px] font-semibold">
                                {mistakeTagLabel(pf.tag, lang)} ×{pf.frequency}
                              </span>
                              <span className="font-mono text-[9px] text-[var(--mute)]">{pf.cite}</span>
                            </div>
                            <div className="font-medium text-[var(--ink)]">{pf.stem}</div>
                            {pf.tip ? (
                              <div className="text-[10px] text-[var(--warn)]">💡 {pf.tip}</div>
                            ) : null}
                            {pf.correction ? (
                              <div className="text-[10px] text-[var(--good)]">✓ {pf.correction}</div>
                            ) : null}
                            {pf.media?.length ? (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {pf.media.map((m) => (
                                  <img
                                    key={m.id}
                                    src={getMediaUrl(sheetCourse, m.id)}
                                    alt={`Pitfall ${m.id}`}
                                    loading="lazy"
                                    decoding="async"
                                    className="max-h-20 rounded border border-[var(--line)] object-contain bg-white"
                                  />
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </>
                    ) : null}
                  </div>
                </article>
              ) : (
                <article
                  data-testid="cheatsheet-rendered"
                  className="mx-auto max-w-4xl rounded-2xl border border-[var(--line)] bg-[var(--card)] p-6 sm:p-8 shadow-sm"
                >
                  <StreamMarkdown content={sheet?.content ?? ''} lang={lang} className="cheatsheet-sheet" />
                </article>
              )}
            </div>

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
                  className="cc-badge-warn inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-semibold cursor-pointer"
                >
                  <Sparkles className="size-3.5" />
                  <span>{lang === 'zh' ? '一键生成并导出 Anki' : 'Generate & Export'}</span>
                </button>
              </div>
            ) : null}

            {/* Action Footer */}
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-5 py-3 bg-[var(--card)]/90 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Printer className="size-3.5" />
                  <span>{lang === 'zh' ? 'A4 打印' : 'Print A4'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadHtml}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <FileCode2 className="size-3.5" />
                  <span>HTML</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadBlob(sheet?.content ?? '', 'md', 'text/markdown;charset=utf-8')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <FileText className="size-3.5" />
                  <span>MD</span>
                </button>
                <button
                  type="button"
                  disabled={snapshotBusy}
                  onClick={() => handleDownloadSnapshot('course')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                >
                  <Archive className="size-3.5 text-[var(--accent)]" />
                  <span>{lang === 'zh' ? '单课快照' : 'Course ZIP'}</span>
                </button>
                <button
                  type="button"
                  disabled={snapshotBusy}
                  onClick={() => handleDownloadSnapshot('all')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                >
                  <Archive className="size-3.5 text-[var(--mute)]" />
                  <span>{lang === 'zh' ? '整库快照' : 'Full ZIP'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="obsidian-export-btn"
                  disabled={obsidianBusy}
                  onClick={handleDownloadObsidian}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent)]/50 bg-[var(--tint)] px-3 py-1.5 font-semibold text-[var(--accent)] hover:brightness-95 cursor-pointer disabled:opacity-60"
                >
                  {obsidianBusy ? <Loader2 className="size-3.5 animate-spin" /> : <BookOpen className="size-3.5" />}
                  <span>{lang === 'zh' ? 'Obsidian 双链' : 'Obsidian ZIP'}</span>
                </button>
                <button
                  type="button"
                  data-testid="anki-export-btn"
                  disabled={ankiBusy}
                  onClick={handleDownloadAnki}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-1.5 font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer disabled:opacity-60"
                >
                  {ankiBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                  <Layers className="size-3.5" />
                  <span>{lang === 'zh' ? 'Anki (.apkg)' : 'Anki (.apkg)'}</span>
                </button>
              </div>
            </div>
    </VaulDrawerShell>
  );
}
