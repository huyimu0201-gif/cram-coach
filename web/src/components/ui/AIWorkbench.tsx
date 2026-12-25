import { useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Globe, Scale } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { CrossGradeInfo, Lang, LittleSourceRef, MemoryItem } from '@/lib/types';
import { cn } from '@/lib/utils';
import { emitLightboxOpen, useLightboxOpenEffect } from '@/lib/overlayStack';

/* High-craft AI teaching & adjudication components ported from prompt-kit & kokonutui (MIT). */

/* 1. ChainOfThought (prompt-kit) — vertical-rail collapsible reasoning timeline */
export function ChainOfThought({
  title,
  badge,
  defaultOpen = false,
  steps,
  className,
}: {
  title: React.ReactNode;
  badge?: React.ReactNode;
  defaultOpen?: boolean;
  steps: Array<{ label: string; detail?: React.ReactNode; tone?: 'neutral' | 'good' | 'warn' | 'danger' }>;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (!steps.length) return null;

  return (
    <div className={cn('rounded-2xl border border-[var(--line)] bg-[var(--card)]/75 overflow-hidden', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--ink)] hover:bg-[var(--side)]/50 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown className="size-3.5 shrink-0 text-[var(--accent)]" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-[var(--mute)]" />
          )}
          <span className="truncate">{title}</span>
        </span>
        {badge ? <span className="shrink-0">{badge}</span> : null}
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden border-t border-[var(--line)]/60"
          >
            <div className="px-4 py-3 space-y-2.5">
              {steps.map((step, i) => {
                const dotCls =
                  step.tone === 'good'
                    ? 'bg-[var(--good)]'
                    : step.tone === 'warn'
                      ? 'bg-[var(--warn)]'
                      : step.tone === 'danger'
                        ? 'bg-[var(--danger)]'
                        : 'bg-[var(--accent)]';
                return (
                  <div key={i} className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-2.5">
                    <div className="flex flex-col items-center">
                      <span className={cn('mt-1 size-2 rounded-full shrink-0', dotCls)} />
                      {i < steps.length - 1 ? (
                        <span className="mt-1 w-px flex-1 bg-[var(--line-strong)]/70" />
                      ) : null}
                    </div>
                    <div className="pb-1 min-w-0 space-y-0.5 text-xs">
                      <div className="font-semibold text-[var(--ink)]">{step.label}</div>
                      {step.detail ? (
                        <div className="text-[11px] text-[var(--mute)] leading-relaxed">{step.detail}</div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/* 2. AICitationsBar (kokonutui) — interactive citation pills with hover quote preview */
export function AICitationsBar({
  sources,
  onOpenPage,
  lang = 'zh',
  className,
}: {
  sources: Array<Pick<LittleSourceRef, 'page_id' | 'cite'> & { quote?: string }>;
  onOpenPage?: (pageId: number, cite?: string) => void;
  lang?: Lang;
  className?: string;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // V5-09: Immediately hide hover previews when any lightbox opens.
  useLightboxOpenEffect(() => {
    setHoveredIdx(null);
  });

  if (!sources.length) return null;

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {sources.map((src, idx) => (
        <div
          key={`${src.page_id}-${idx}`}
          className="relative"
          onMouseEnter={() => {
            if (src.quote) setHoveredIdx(idx);
          }}
          onMouseLeave={() => setHoveredIdx((cur) => (cur === idx ? null : cur))}
        >
          <button
            type="button"
            onClick={() => {
              setHoveredIdx(null);
              emitLightboxOpen();
              onOpenPage?.(src.page_id, src.cite);
            }}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--tint)]/80 px-2.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent)] hover:border-[var(--accent)] transition-colors cursor-pointer"
          >
            <FileText className="size-2.5 shrink-0" />
            <span>{src.cite}</span>
          </button>

          <AnimatePresence>
            {hoveredIdx === idx && src.quote ? (
              <motion.div
                initial={{ opacity: 0, y: 4, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 3, scale: 0.97 }}
                transition={{ duration: 0.14 }}
                className="pointer-events-none absolute bottom-full left-0 z-40 mb-1.5 w-64 max-w-[78vw] rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5 shadow-lg text-[11px] text-[var(--ink)]"
              >
                <div className="mb-1 flex items-center justify-between text-[9px] font-semibold uppercase text-[var(--accent)]">
                  <span>{lang === 'zh' ? '原页摘录' : 'Excerpt'}</span>
                  <span className="font-mono">p.{src.page_id}</span>
                </div>
                <p className="line-clamp-4 leading-relaxed text-[var(--mute)]">{src.quote}</p>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      ))}
    </div>
  );
}

/* 3. AICrossGradeDiff (kokonutui ai-diff-review) — dual-model side-by-side adjudication */
export function AICrossGradeDiff({
  cg,
  points,
  adjudicating,
  onAdjudicate,
  lang,
}: {
  cg: CrossGradeInfo;
  points: number;
  adjudicating: boolean;
  onAdjudicate: (decision: 'primary' | 'auxiliary' | 'review') => void;
  lang: Lang;
}) {
  const gapPct = Math.round((cg.gap_ratio ?? 0) * 100);
  const sides = [
    { key: 'primary' as const, label: lang === 'zh' ? '主评阅 (Primary)' : 'Primary' },
    { key: 'auxiliary' as const, label: lang === 'zh' ? '辅助评阅 (Auxiliary)' : 'Auxiliary' },
  ];

  return (
    <div
      data-testid="cross-grade-card"
      className={cn(
        'overflow-hidden rounded-2xl border text-xs shadow-xs',
        cg.disputed
          ? 'border-[var(--danger)]/50 bg-[var(--danger-tint)]/25'
          : 'border-[var(--accent)]/35 bg-[var(--tint)]/20',
      )}
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)]/80 bg-[var(--card)]/75 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Scale className={cn('size-4', cg.disputed ? 'text-[var(--danger)]' : 'text-[var(--accent)]')} />
          <span className="font-bold text-[var(--ink)]">
            {lang === 'zh' ? '双模型交叉核分对照 (Diff Review)' : 'Dual-Model Diff Review'}
          </span>
          <span
            className={cn(
              'rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold',
              cg.disputed ? 'cc-badge-danger' : 'cc-badge-good',
            )}
          >
            {cg.disputed
              ? lang === 'zh' ? `争议 · 分差 ${gapPct}% (>20%)` : `Disputed · Δ${gapPct}%`
              : lang === 'zh' ? `一致 · 分差 ${gapPct}%` : `Agreed · Δ${gapPct}%`}
          </span>
          {cg.adjudicated ? (
            <span className="cc-badge-accent rounded-full px-2 py-0.5 text-[10px] font-semibold">
              {lang === 'zh' ? '已人工仲裁' : 'Adjudicated'}
            </span>
          ) : null}
        </div>
        <span className="font-mono text-[11px] text-[var(--mute)]">
          {lang === 'zh'
            ? `采纳：${cg.selected === 'auxiliary' ? '辅助评' : '主评'}`
            : `Selected: ${cg.selected}`}
        </span>
      </div>

      {cg.warning ? (
        <div className="border-b border-[var(--warn)]/30 bg-[var(--warn-tint)]/50 px-4 py-2 text-[11px] text-[var(--warn)]">
          {cg.warning}
        </div>
      ) : null}

      {/* Side-by-side Diff Columns */}
      <div className="grid divide-y md:grid-cols-2 md:divide-x md:divide-y-0 divide-[var(--line)]/80">
        {sides.map(({ key, label }) => {
          const side = cg[key];
          const isSelected = cg.selected === key;
          return (
            <div
              key={key}
              className={cn(
                'p-3.5 space-y-2 transition-colors',
                isSelected ? 'bg-[var(--card)]' : 'bg-[var(--paper)]/55',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      'size-2 rounded-full',
                      isSelected ? 'bg-[var(--accent)]' : 'bg-[var(--line-strong)]',
                    )}
                  />
                  <span className="font-bold text-[var(--ink)]">{label}</span>
                  {isSelected ? (
                    <span className="rounded bg-[var(--tint)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--accent)]">
                      {lang === 'zh' ? '生效中' : 'Active'}
                    </span>
                  ) : null}
                </div>
                <span className="font-mono font-bold text-[var(--accent)] tabular-nums">
                  {side.earned_points} / {points}
                </span>
              </div>

              <div className="overflow-hidden rounded-xl border border-[var(--line)]/80 font-mono text-[11px]">
                {(side.rubric ?? []).map((r, ri) => (
                  <div
                    key={ri}
                    className={cn(
                      'grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-1.5 px-2.5 py-1.5 border-b last:border-b-0 border-[var(--line)]/50',
                      r.hit
                        ? 'bg-[var(--good-tint)]/45 text-[var(--good)]'
                        : 'bg-[var(--danger-tint)]/45 text-[var(--danger)]',
                    )}
                  >
                    <span className="font-bold text-center">{r.hit ? '+' : '−'}</span>
                    <span className="font-sans text-[var(--ink)] leading-snug">{r.feedback}</span>
                    <span className="shrink-0 font-semibold tabular-nums">
                      {r.earned_points}/{r.points}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* Adjudication Controls */}
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)]/80 bg-[var(--card)]/70 px-4 py-2.5">
        <button
          type="button"
          disabled={adjudicating}
          onClick={() => onAdjudicate('primary')}
          className={cn(
            'rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-all active:scale-[0.97] disabled:opacity-50',
            cg.selected === 'primary'
              ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
              : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--accent)]',
          )}
        >
          {lang === 'zh' ? '采纳主评' : 'Adopt Primary'}
        </button>
        <button
          type="button"
          disabled={adjudicating}
          onClick={() => onAdjudicate('auxiliary')}
          className={cn(
            'rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-all active:scale-[0.97] disabled:opacity-50',
            cg.selected === 'auxiliary'
              ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
              : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--accent)]',
          )}
        >
          {lang === 'zh' ? '采纳辅助评' : 'Adopt Auxiliary'}
        </button>
        <button
          type="button"
          disabled={adjudicating}
          onClick={() => onAdjudicate('review')}
          className="rounded-lg border border-[var(--warn)]/45 bg-[var(--warn-tint)] px-2.5 py-1 text-[11px] font-semibold text-[var(--warn)] cursor-pointer transition-all active:scale-[0.97] disabled:opacity-50"
        >
          {lang === 'zh' ? '收入争议本并置顶复习' : 'Pin to Dispute Review'}
        </button>
      </div>
    </div>
  );
}

/* 4. AIMemoryBadge (kokonutui ai-memory) */
export function AIMemoryBadge({
  item,
  lang,
}: {
  item: Pick<MemoryItem, 'layer' | 'kind' | 'revision' | 'count' | 'mastered'>;
  lang: Lang;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
      {item.layer === 'L3' ? (
        <span className="cc-badge-accent inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold">
          <Globe className="size-2.5" />
          <span>{item.kind === 'analogy' ? (lang === 'zh' ? '跨课类比偏好' : 'Analogy') : lang === 'zh' ? '跨课讲解风格' : 'Style'}</span>
        </span>
      ) : (
        <span className="rounded-full bg-[var(--side)] px-2 py-0.5 font-mono font-semibold text-[var(--mute)]">
          {item.layer} · {item.kind || 'record'}
        </span>
      )}
      <span className="rounded-full bg-[var(--paper)] border border-[var(--line)] px-1.5 py-0.5 font-mono text-[var(--mute)]">
        r{item.revision}
      </span>
      {item.count > 1 ? (
        <span className="rounded-full bg-[var(--warn-tint)] px-1.5 py-0.5 font-mono font-semibold text-[var(--warn)]">
          ×{item.count}
        </span>
      ) : null}
    </div>
  );
}
