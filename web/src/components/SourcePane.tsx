import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  FileText,
  History,
  Image as ImageIcon,
  Loader2,
  PanelLeftClose,
  ScanText,
  X,
} from 'lucide-react';
import { apiPost, fetchPagePreview, getMediaUrl } from '@/lib/api';
import { VISION_ERROR_META } from '@/lib/i18n';
import { emitLightboxOpen } from '@/lib/overlayStack';
import type { Lang, MediaItem, PageRecognizeResult, PageRecord } from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { registerLittleSourceText } from '@/lib/littleSource';
import { parseSourceBodySegments } from '@/lib/codeHighlight';
import { CodeSnippetCard } from '@/components/ui/CodeSnippetCard';
import { PrismImageLightbox } from '@/components/ui/PrismPrimitives';
import { toast } from '@/components/ui/sonner';

export interface SourcePaneProps {
  course: string;
  pageId: number | null;
  highlightCite?: string | null;
  onClose?: () => void;
  onRunAsyncJob?: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onOpenSettings?: () => void;
  lang: Lang;
  mode?: 'sidebar' | 'drawer';
  className?: string;
}

export function SourcePane({
  course,
  pageId,
  highlightCite,
  onClose,
  onRunAsyncJob,
  onOpenSettings,
  lang,
  mode = 'sidebar',
  className,
}: SourcePaneProps) {
  const pageKey = `${course}\0${pageId ?? ''}`;
  const [pageEntry, setPageEntry] = useState<{
    key: string;
    course: string;
    record: PageRecord;
  } | null>(null);
  const page = pageEntry && pageEntry.key === pageKey ? pageEntry.record : null;
  const pageCourse = pageEntry && pageEntry.key === pageKey ? pageEntry.course : '';
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  // Lightbox & OCR state
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; meta?: string } | null>(null);
  const [selectedMediaId, setSelectedMediaId] = useState<number | null>(null);
  const [ocrError, setOcrError] = useState<{ code: string; warning: string } | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);

  useEffect(() => {
    if (!course || pageId === null) {
      setPageEntry(null);
      setImgUrl(null);
      setError(null);
      setOcrError(null);
      setSelectedMediaId(null);
      return;
    }

    const controller = new AbortController();
    let createdBlobUrl: string | null = null;
    setLoading(true);
    setError(null);
    setOcrError(null);
    setPageEntry((prev) => (prev && prev.key === pageKey ? prev : null));

    // P1-10: Use Promise.allSettled so a rejected `page` request never leaks
    // an object URL already allocated by `preview`.
    Promise.allSettled([
      apiPost<PageRecord>('page', { course, id: pageId }),
      fetchPagePreview(course, pageId, controller.signal),
    ])
      .then(([pageResult, previewResult]) => {
        const previewBlob =
          previewResult.status === 'fulfilled' && previewResult.value.kind === 'image'
            ? previewResult.value.blobUrl
            : null;

        if (controller.signal.aborted || pageResult.status === 'rejected') {
          if (previewBlob) URL.revokeObjectURL(previewBlob);
          if (!controller.signal.aborted && pageResult.status === 'rejected') {
            const err = pageResult.reason;
            setError(err instanceof Error ? err.message : String(err));
            setPageEntry(null);
            setImgUrl(null);
          }
          return;
        }

        const pageData = pageResult.value;
        setPageEntry({ key: pageKey, course, record: pageData });
        setSelectedMediaId(null);
        // Register exact backend text for Little Tutor verification
        if (pageData.current !== false) {
          const rawCombined = `${pageData.title || ''}\n${pageData.anchor || ''}\n${pageData.body || ''}`;
          registerLittleSourceText('page', pageData.id, rawCombined);
        }
        if (previewBlob) {
          createdBlobUrl = previewBlob;
          setImgUrl(previewBlob);
        } else {
          setImgUrl(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
      if (createdBlobUrl) {
        URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [course, pageId, pageKey, reloadTick]);

  const bodySegments = useMemo(
    () => (page?.body ? parseSourceBodySegments(page.body) : []),
    [page?.body],
  );

  const handleRecognizePage = async () => {
    if (!page || !onRunAsyncJob || ocrBusy) return;
    setOcrError(null);
    setOcrBusy(true);
    const params: Record<string, unknown> = {
      course,
      id: page.id,
      ...(selectedMediaId ? { media_id: selectedMediaId } : {}),
    };
    try {
      // P1-09: onRunAsyncJob now awaits terminal SSE completion before returning.
      const res = await onRunAsyncJob<PageRecognizeResult>(
        'page_recognize',
        params,
        lang === 'zh' ? `识别扫描页 · p.${page.num}` : `Recognizing page p.${page.num}`,
      );
      if (!res) return;
      if (res.error) {
        toast.error(res.error);
        return;
      }
      if (res.code) {
        setOcrError({ code: res.code, warning: res.warning });
        toast.warning(res.warning || VISION_ERROR_META[res.code]?.[lang] || res.code);
        return;
      }
      playSound('crystal');
      toast.success(
        lang === 'zh'
          ? '扫描页识别完成，已附加待核对转写文本'
          : 'Page OCR complete — text appended for review',
      );
      setReloadTick((t) => t + 1);
    } finally {
      setOcrBusy(false);
    }
  };

  if (pageId === null) {
    return (
      <div
        className={cn(
          'surface-card flex flex-col items-center justify-center rounded-2xl p-6 text-center text-xs text-[var(--mute)]',
          className,
        )}
      >
        <FileText className="mb-2 size-6 opacity-50" />
        <p>{lang === 'zh' ? '点击讲解中的页码引用查看讲义原页' : 'Click any page citation to preview the original page'}</p>
      </div>
    );
  }

  const mediaList: MediaItem[] = page?.media ?? [];

  return (
    <>
      <aside
        data-testid="source-pane"
        className={cn(
          'surface-card flex flex-col overflow-hidden rounded-2xl',
          mode === 'drawer' && 'max-h-[78vh] w-full',
          className,
        )}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--side)]/55 px-3.5 py-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="size-4 shrink-0 text-[var(--accent)]" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-semibold text-[var(--ink)]">
                  {page ? `${page.filename} · p.${page.num}` : `#${pageId}`}
                </span>
                {page?.current === false ? (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--warn-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warn)] shrink-0">
                    <History className="size-2.5" />
                    {lang === 'zh' ? '历史版本' : 'History'}
                  </span>
                ) : null}
              </div>
              {page?.anchor ? (
                <div className="truncate text-xs text-[var(--mute)]">{page.anchor}</div>
              ) : null}
            </div>
          </div>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label={lang === 'zh' ? '收起原页' : 'Close source pane'}
              className="inline-flex size-[var(--control-h)] shrink-0 items-center justify-center rounded-lg text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)] cursor-pointer"
            >
              {mode === 'sidebar' ? <PanelLeftClose className="size-4" /> : <X className="size-4" />}
            </button>
          ) : null}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {highlightCite ? (
            <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--tint)]/70 px-3 py-1.5 text-xs font-medium text-[var(--accent)]">
              {lang === 'zh' ? `已定位引用 ${highlightCite}` : `Focused citation ${highlightCite}`}
            </div>
          ) : null}

          {/* On-demand OCR banner for scanned/low-text pages */}
          {page?.ocr === 1 ? (
            <div
              data-testid="source-ocr-banner"
              className="rounded-xl border border-[var(--warn)]/45 bg-[var(--warn-tint)]/75 p-3 space-y-2 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="size-4 shrink-0 text-[var(--warn)] mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-[var(--warn)]">
                      {lang === 'zh' ? '检测到扫描或低文本图片页' : 'Scanned / Low-text image page'}
                    </div>
                    <p className="text-sm text-[var(--ink)] leading-relaxed">
                      {lang === 'zh'
                        ? '识别会将所选页图提交给已配置的视觉模型，转写内容会标为待核对并保存在本地。'
                        : 'Recognition sends the selected page image to your configured vision model and saves its transcription locally for review.'}
                    </p>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {mediaList.length > 1 ? (
                  <select
                    aria-label={lang === 'zh' ? '选择待识别图片' : 'Select image to recognize'}
                    value={selectedMediaId ?? ''}
                    onChange={(e) => setSelectedMediaId(e.target.value ? Number(e.target.value) : null)}
                    className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-sm min-h-[var(--control-h)] text-[var(--ink)]"
                  >
                    <option value="">{lang === 'zh' ? '默认整页预览/最大图' : 'Default best image'}</option>
                    {mediaList.map((m) => (
                      <option key={m.id} value={m.id}>
                        #{m.id} ({m.width}×{m.height})
                      </option>
                    ))}
                  </select>
                ) : null}
                {onRunAsyncJob ? (
                  <button
                    type="button"
                    data-testid="source-recognize-btn"
                    disabled={ocrBusy}
                    onClick={handleRecognizePage}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--solid)] px-3 py-2 text-sm min-h-[var(--control-h)] font-semibold text-[var(--solid-ink)] hover:brightness-95 cursor-pointer disabled:opacity-60"
                  >
                    {ocrBusy ? <Loader2 className="size-3.5 animate-spin" /> : <ScanText className="size-3.5" />}
                    <span>{lang === 'zh' ? '识别本页 (OCR)' : 'Recognize Page'}</span>
                  </button>
                ) : null}
              </div>

              {ocrError ? (
                <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--card)] p-2.5 text-xs text-[var(--danger)] space-y-1.5">
                  <p>{ocrError.warning || VISION_ERROR_META[ocrError.code]?.[lang]}</p>
                  {ocrError.code === 'vision_unavailable' && onOpenSettings ? (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      {lang === 'zh' ? '前往设置开启视觉识图 →' : 'Open Vision Settings →'}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {loading ? (
            <div className="flex items-center justify-center py-10 text-[var(--mute)]">
              <Loader2 className="size-5 animate-spin" />
            </div>
          ) : error ? (
            <div className="rounded-xl bg-[var(--danger-tint)] p-3 text-xs text-[var(--danger)]">
              {error}
            </div>
          ) : (
            <>
              {imgUrl ? (
                <button
                  type="button"
                  onClick={() => {
                    emitLightboxOpen();
                    setLightbox({
                      src: imgUrl,
                      alt: page ? `${page.filename} p.${page.num}` : 'Source page',
                    });
                  }}
                  className="block w-full overflow-hidden rounded-xl border border-[var(--line)] bg-black/5 hover:border-[var(--accent)] transition-colors cursor-zoom-in"
                >
                  <img
                    decoding="async"
                    src={imgUrl}
                    alt={page ? `${page.filename} p.${page.num}` : 'Source page'}
                    className="w-full h-auto object-contain"
                  />
                </button>
              ) : null}

              {/* Courseware Embedded Media Gallery */}
              {mediaList.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mute)]">
                    <ImageIcon className="size-3.5 text-[var(--accent)]" />
                    <span>
                      {lang === 'zh'
                        ? `课件原图 (${mediaList.length})`
                        : `Embedded Media (${mediaList.length})`}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {mediaList.map((m) => {
                      const url = getMediaUrl(pageCourse, m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            emitLightboxOpen();
                            setLightbox({
                              src: url,
                              alt: page ? `${page.filename} p.${page.num} #${m.id}` : `Media #${m.id}`,
                              meta: `${m.width} × ${m.height} · ${m.mime}`,
                            });
                          }}
                          className="group relative overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--paper)] hover:border-[var(--accent)] transition-colors cursor-zoom-in"
                        >
                          <img
                            src={url}
                            alt={`Media #${m.id}`}
                            loading="lazy"
                            decoding="async"
                            className="aspect-[4/3] w-full object-contain bg-black/[0.03]"
                          />
                          <div className="px-2 py-1 text-left font-mono text-[10px] text-[var(--mute)] border-t border-[var(--line)]/60 truncate">
                            #{m.id} · {m.width}×{m.height}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {page ? (
                <div className="space-y-2">
                  {page.title ? (
                    <h4 className="text-sm font-semibold text-[var(--ink)]">{page.title}</h4>
                  ) : null}
                  <div
                    data-testid="source-page-body"
                    data-little-source={page.current !== false ? 'page' : undefined}
                    data-little-id={page.current !== false ? page.id : undefined}
                    className="cc-reading-prose rounded-xl border border-[var(--line)] bg-[var(--paper)]/80 p-3.5 text-base leading-relaxed text-[var(--ink)] space-y-2.5"
                  >
                    {bodySegments.length === 0 ? (
                      <div className="text-[var(--mute)]">
                        {lang === 'zh' ? '（本页无文本内容）' : '(No extracted text)'}
                      </div>
                    ) : (
                      bodySegments.map((seg, idx) =>
                        seg.kind === 'code' ? (
                          <CodeSnippetCard
                            key={`code-${idx}`}
                            language={seg.language}
                            source={seg.source}
                            lang={lang}
                          />
                        ) : (
                          <div
                            key={`txt-${idx}`}
                            className="whitespace-pre-wrap text-base leading-relaxed text-[var(--ink)]"
                          >
                            {seg.text}
                          </div>
                        ),
                      )
                    )}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </aside>

      <PrismImageLightbox
        src={lightbox?.src ?? null}
        alt={lightbox?.alt}
        meta={lightbox?.meta}
        onClose={() => setLightbox(null)}
        lang={lang}
      />
    </>
  );
}
