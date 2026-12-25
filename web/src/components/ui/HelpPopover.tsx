import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '@/lib/utils';

export function HelpPopover({
  title,
  children,
  align = 'right',
  className,
  size = 'sm',
  testId,
}: {
  title: string;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  align?: 'left' | 'right';
  className?: string;
  size?: 'xs' | 'compact' | 'sm';
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={cn('relative inline-flex', className)}>
      <button
        type="button"
        data-testid={testId}
        onClick={() => setOpen((v) => !v)}
        aria-label={title}
        aria-expanded={open}
        title={title}
        className={cn(
          'inline-flex items-center justify-center rounded-full border border-[var(--line)] bg-[var(--card)]/75 text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer',
          size === 'xs' ? 'size-6' : size === 'compact' ? 'size-7' : 'size-8',
        )}
      >
        <HelpCircle className={size === 'sm' ? 'size-4' : 'size-3.5'} />
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.96 }}
            transition={{ duration: 0.15 }}
            role="dialog"
            aria-label={title}
            className={cn(
              'glass-panel absolute top-full z-50 mt-2 w-72 sm:w-80 rounded-2xl p-4 text-xs leading-relaxed text-[var(--ink)]',
              align === 'right' ? 'right-0' : 'left-0',
            )}
          >
            <div className="mb-2 font-semibold text-sm text-[var(--ink)]">{title}</div>
            <div className="space-y-2 text-[var(--mute)]">
              {typeof children === 'function' ? children(() => setOpen(false)) : children}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
