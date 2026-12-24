import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

// Ported from smoothui (MIT) ai-context-meter

const VIEWBOX = 32;
const CENTER = VIEWBOX / 2;
const RADIUS = 13;
const STROKE_WIDTH = 3;

export interface AIContextBreakdownItem {
  label: string;
  chars: number;
}

const formatCount = (n: number): string => {
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
};

export function AIContextMeter({
  used,
  limit,
  breakdown,
  className,
}: {
  used: number;
  limit: number;
  breakdown?: AIContextBreakdownItem[];
  className?: string;
}) {
  const shouldReduceMotion = useReducedMotion();
  const [isOpen, setIsOpen] = useState(false);

  const fraction = limit > 0 ? Math.min(1, Math.max(0, used / limit)) : 0;
  const percent = Math.round(fraction * 100);
  const strokeColor =
    fraction >= 0.95 ? 'var(--danger)' : fraction >= 0.8 ? 'var(--warn)' : 'var(--accent)';
  const hasBreakdown = Boolean(breakdown?.length);

  return (
    <div className={cn('relative inline-block', className)}>
      <button
        type="button"
        aria-expanded={hasBreakdown ? isOpen : undefined}
        aria-label={`Context budget ${percent}% (${formatCount(used)} / ${formatCount(limit)})`}
        disabled={!hasBreakdown}
        onClick={() => hasBreakdown && setIsOpen((v) => !v)}
        onMouseEnter={() => hasBreakdown && setIsOpen(true)}
        onMouseLeave={() => setIsOpen(false)}
        className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-xs text-[var(--mute)] hover:text-[var(--ink)] transition-colors cursor-pointer disabled:cursor-default"
      >
        <svg aria-hidden="true" className="size-4 -rotate-90" viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`}>
          <circle
            cx={CENTER}
            cy={CENTER}
            fill="none"
            r={RADIUS}
            stroke="currentColor"
            strokeOpacity={0.22}
            strokeWidth={STROKE_WIDTH}
          />
          <motion.circle
            animate={{
              stroke: strokeColor,
              strokeDasharray: `${fraction} ${1 - fraction}`,
            }}
            cx={CENTER}
            cy={CENTER}
            fill="none"
            pathLength={1}
            r={RADIUS}
            strokeLinecap="round"
            strokeWidth={STROKE_WIDTH}
            transition={shouldReduceMotion ? { duration: 0 } : { type: 'spring', duration: 0.28, bounce: 0.1 }}
          />
        </svg>
        <span className="tabular-nums font-mono text-[11px]">
          {formatCount(used)}/{formatCount(limit)}
        </span>
      </button>

      <AnimatePresence>
        {isOpen && hasBreakdown ? (
          <motion.div
            initial={{ opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.96 }}
            transition={{ duration: 0.16 }}
            className="glass-panel absolute bottom-full right-0 z-50 mb-1.5 w-52 rounded-xl p-2.5 text-xs"
          >
            <ul className="space-y-1">
              {breakdown?.map((item) => (
                <li key={item.label} className="flex items-center justify-between gap-2">
                  <span className="truncate text-[var(--mute)]">{item.label}</span>
                  <span className="shrink-0 font-mono tabular-nums text-[var(--ink)]">
                    {formatCount(item.chars)}
                  </span>
                </li>
              ))}
            </ul>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
