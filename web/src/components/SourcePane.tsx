import { useEffect, useState } from 'react';
import { FileText, Loader2, PanelLeftClose, X } from 'lucide-react';
import { apiPost, fetchPagePreview } from '@/lib/api';
import type { Lang, PageRecord } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface SourcePaneProps {
  course: string;
  pageId: number | null;
  highlightCite?: string | null;
  onClose?: () => void;
  lang: Lang;
  mode?: 'sidebar' | 'drawer';
  className?: string;
}

export function SourcePane({
  course,
  pageId,
  highlightCite,
  onClose,
  lang,
  mode = 'sidebar',
  className,
}: SourcePaneProps) {
  const [page, setPage] = useState<PageRecord | null>(null);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!course || pageId === null) {
      setPage(null);
      setImgUrl(null);
      setError(null);
      return;
    }

    const controller = new AbortController();
    let createdBlobUrl: string | null = null;
    setLoading(true);
    setError(null);

    Promise.all([
      apiPost<PageRecord>('page', { course, id: pageId }),
      fetchPagePreview(course, pageId, controller.signal),
    ])
      .then(([pageData, previewData]) => {
        if (controller.signal.aborted) {
          if (previewData.kind === 'image') URL.revokeObjectURL(previewData.blobUrl);
          return;
        }
        setPage(pageData);
        if (previewData.kind === 'image') {
          createdBlobUrl = previewData.blobUrl;
          setImgUrl(previewData.blobUrl);
        } else {
          setImgUrl(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : String(err));
          setPage(null);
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
  }, [course, pageId]);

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

  return (
    <aside
      data-testid="source-pane"
      className={cn(
        'surface-card flex flex-col overflow-hidden rounded-2xl',
        mode === 'drawer' && 'max-h-[75vh] w-full',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--side)]/55 px-3.5 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="size-4 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-[var(--ink)]">
              {page ? `${page.filename} · p.${page.num}` : `#${pageId}`}
            </div>
            {page?.anchor ? (
              <div className="truncate text-[11px] text-[var(--mute)]">{page.anchor}</div>
            ) : null}
          </div>
        </div>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={lang === 'zh' ? '收起原页' : 'Close source pane'}
            className="inline-flex size-7 items-center justify-center rounded-lg text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)] cursor-pointer"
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
              <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-black/5">
                <img
                  src={imgUrl}
                  alt={page ? `${page.filename} p.${page.num}` : 'Source page'}
                  className="w-full h-auto object-contain"
                />
              </div>
            ) : null}

            {page ? (
              <div className="space-y-2">
                {page.title ? (
                  <h4 className="text-sm font-semibold text-[var(--ink)]">{page.title}</h4>
                ) : null}
                <div
                  data-testid="source-page-body"
                  className="whitespace-pre-wrap rounded-xl border border-[var(--line)] bg-[var(--paper)]/70 p-3.5 text-xs leading-relaxed text-[var(--ink)] font-mono"
                >
                  {page.body || (lang === 'zh' ? '（本页无文本内容）' : '(No extracted text)')}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}
