import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileText } from 'lucide-react';
import { cn } from '@/lib/utils';

// Ported from prompt-kit (MIT): TextShimmer, ThinkingBar, SourcePill (100% offline), Steps

export function TextShimmer({
  as = 'span',
  className,
  duration = 3.2,
  spread = 22,
  children,
}: {
  as?: 'span' | 'div' | 'p';
  className?: string;
  duration?: number;
  spread?: number;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const dynamicSpread = Math.min(Math.max(spread, 6), 45);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty('--shimmer-spread', `${dynamicSpread}%`);
    el.style.setProperty('--shimmer-dur', `${duration}s`);
  }, [dynamicSpread, duration]);

  const Component = as;
  return (
    <Component
      ref={ref as React.Ref<HTMLSpanElement & HTMLDivElement & HTMLParagraphElement>}
      className={cn(
        'cc-text-shimmer bg-clip-text font-medium text-transparent animate-shimmer',
        className,
      )}
    >
      {children}
    </Component>
  );
}

export function ThinkingBar({
  text,
  onStop,
  stopLabel = '停止',
  className,
}: {
  text: string;
  onStop?: () => void;
  stopLabel?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex items-center justify-between gap-3', className)}>
      <TextShimmer className="text-sm">{text}</TextShimmer>
      {onStop ? (
        <button
          type="button"
          onClick={onStop}
          className="text-xs text-[var(--mute)] hover:text-[var(--ink)] underline underline-offset-4 cursor-pointer"
        >
          {stopLabel}
        </button>
      ) : null}
    </div>
  );
}

export function SourcePill({
  label,
  onClick,
  active,
  className,
}: {
  label: string;
  onClick?: () => void;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors cursor-pointer',
        active
          ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
          : 'border-[var(--line)] bg-[var(--side)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)]',
        className,
      )}
    >
      <FileText className="size-3 shrink-0" />
      <span className="truncate max-w-[180px]">{label}</span>
    </button>
  );
}

export function CollapsibleStep({
  title,
  defaultOpen = false,
  leftIcon,
  children,
  className,
}: {
  title: React.ReactNode;
  defaultOpen?: boolean;
  leftIcon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={cn('rounded-xl border border-[var(--line)] bg-[var(--card)]/70', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-sm font-medium text-[var(--ink)] hover:bg-[var(--side)]/50 rounded-xl transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          {leftIcon}
          <span className="truncate">{title}</span>
        </span>
        {open ? (
          <ChevronDown className="size-4 shrink-0 text-[var(--mute)]" />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-[var(--mute)]" />
        )}
      </button>
      {open ? (
        <div className="px-3.5 pb-3 pt-0.5 border-t border-[var(--line)]/60">
          <div className="mt-2.5 grid grid-cols-[2px_minmax(0,1fr)] gap-x-3">
            <div className="bg-[var(--line-strong)] rounded-full" aria-hidden="true" />
            <div className="min-w-0 space-y-2">{children}</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ScrollToBottomButton({
  visible,
  onClick,
  label = '回到底部',
}: {
  visible: boolean;
  onClick: () => void;
  label?: string;
}) {
  if (!visible) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="glass-panel fixed bottom-24 right-6 z-30 inline-flex size-9 items-center justify-center rounded-full text-[var(--ink)] hover:border-[var(--accent)] transition-all cursor-pointer"
    >
      <ChevronDown className="size-4" />
    </button>
  );
}
