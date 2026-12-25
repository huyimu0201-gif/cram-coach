import { useState } from 'react';
import { FileText, ZoomIn } from 'lucide-react';
import { getMediaUrl } from '@/lib/api';
import { emitLightboxOpen, useLightboxOpenEffect } from '@/lib/overlayStack';
import type { InlineMediaItem, Lang, PageRecord } from '@/lib/types';
import { interleaveInlineMedia } from '@/lib/v5Helpers';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { cn } from '@/lib/utils';

const KIND_LABELS: Record<string, { zh: string; en: string }> = {
  question: { zh: '题图', en: 'Question' },
  lecture: { zh: '原页图', en: 'Lecture' },
  formula: { zh: '公式图', en: 'Formula' },
  answer: { zh: '解析图', en: 'Answer' },
  draft: { zh: '手写草稿', en: 'Draft' },
};

export interface InlineMediaTextProps {
  course: string;
  content: string;
  inlineMedia?: InlineMediaItem[];
  pages?: PageRecord[];
  onOpenPage?: (pageId: number, cite?: string) => void;
  onOpenImage?: (src: string, alt: string, meta?: string) => void;
  lang?: Lang;
  className?: string;
}

/**
 * Renders assistant/turn text line-by-line while interleaving `inline_media[]`
 * at exact `after_line` positions (0 before line 1, k after line k).
 */
export function InlineMediaText({
  course,
  content,
  inlineMedia,
  pages = [],
  onOpenPage,
  onOpenImage,
  lang = 'zh',
  className,
}: InlineMediaTextProps) {
  const [hoveredId, setHoveredId] = useState<number | null>(null);

  // V5-09: Immediately hide hover state when any lightbox opens.
  useLightboxOpenEffect(() => {
    setHoveredId(null);
  });

  if (!inlineMedia || inlineMedia.length === 0) {
    return (
      <StreamMarkdown
        content={content}
        pages={pages}
        onOpenPage={onOpenPage}
        lang={lang}
        className={className}
      />
    );
  }

  const interleaved = interleaveInlineMedia(content, inlineMedia);

  const renderMediaCard = (m: InlineMediaItem, key: string) => {
    const src = getMediaUrl(course, m.media_id);
    const kindMeta = KIND_LABELS[m.kind] ?? { zh: m.kind, en: m.kind };
    const alt = `${lang === 'zh' ? kindMeta.zh : kindMeta.en} #${m.media_id}`;
    const meta = `${m.width}×${m.height} · ${m.mime}`;
    const isHovered = hoveredId === m.media_id;
    return (
      <figure
        key={key}
        data-testid={`inline-media-${m.media_id}`}
        onMouseEnter={() => setHoveredId(m.media_id)}
        onMouseLeave={() => setHoveredId((cur) => (cur === m.media_id ? null : cur))}
        className="my-2.5 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-xs transition-shadow hover:shadow-md"
      >
        <button
          type="button"
          onClick={() => {
            setHoveredId(null);
            emitLightboxOpen();
            playSound('pebble');
            onOpenImage?.(src, alt, meta);
          }}
          className="group relative block w-full bg-black/[0.025] cursor-zoom-in p-1.5"
        >
          <img
            src={src}
            alt={alt}
            loading="lazy"
            decoding="async"
            className="mx-auto max-h-64 w-auto max-w-full rounded-lg object-contain transition-transform duration-200 group-hover:scale-[1.01]"
          />
          <span
            className={cn(
              'pointer-events-none absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-0.5 text-[10px] font-medium text-white transition-opacity',
              isHovered ? 'opacity-100' : 'opacity-0',
            )}
          >
            <ZoomIn className="size-3" />
            <span>{lang === 'zh' ? '放大' : 'Zoom'}</span>
          </span>
        </button>
        <figcaption className="flex items-center justify-between gap-2 border-t border-[var(--line)]/70 bg-[var(--side)]/30 px-3 py-1.5 text-[10px] text-[var(--mute)]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink)]">
            <span className="rounded bg-[var(--tint)] px-1.5 py-0.5 text-[9px] text-[var(--accent)]">
              {lang === 'zh' ? kindMeta.zh : kindMeta.en}
            </span>
            <span className="font-mono text-[var(--mute)]">#{m.media_id}</span>
          </span>
          {m.page_id !== null && onOpenPage ? (
            <button
              type="button"
              onClick={() => onOpenPage(m.page_id!)}
              className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              <FileText className="size-2.5" />
              <span>{lang === 'zh' ? `溯源原页 #${m.page_id}` : `Source #${m.page_id}`}</span>
            </button>
          ) : (
            <span className="font-mono">{m.width}×{m.height}</span>
          )}
        </figcaption>
      </figure>
    );
  };

  return (
    <div className={cn('space-y-1', className)}>
      {interleaved.mediaBefore.map((m, idx) => renderMediaCard(m, `before-${m.media_id}-${idx}`))}
      {interleaved.lines.map((line) => (
        <div key={`line-${line.lineNumber}`}>
          {line.text.trim() ? (
            <StreamMarkdown
              content={line.text}
              pages={pages}
              onOpenPage={onOpenPage}
              lang={lang}
            />
          ) : (
            <div className="h-2" />
          )}
          {line.mediaAfter.map((m, idx) =>
            renderMediaCard(m, `after-${line.lineNumber}-${m.media_id}-${idx}`),
          )}
        </div>
      ))}
      {interleaved.mediaOverflow.map((m, idx) =>
        renderMediaCard(m, `overflow-${m.media_id}-${idx}`),
      )}
    </div>
  );
}
