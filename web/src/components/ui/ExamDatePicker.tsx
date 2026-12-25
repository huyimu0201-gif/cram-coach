import { useEffect, useMemo, useRef, useState } from 'react';
import { DayPicker } from 'react-day-picker';
import { AnimatePresence, motion } from 'motion/react';
import { Calendar as CalendarIcon, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getMotionTransition, usePrismPrefs } from '@/lib/prismMotion';
import { playSound } from '@/lib/prismSound';
import type { Lang } from '@/lib/types';

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseIsoDate(iso: string): Date | undefined {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export interface ExamDatePickerProps {
  value: string;
  onChange: (isoDate: string) => void;
  lang?: Lang;
  placeholder?: string;
  inline?: boolean;
  className?: string;
}

/**
 * Exam date & sprint calendar selector built on `react-day-picker`.
 */
export function ExamDatePicker({
  value,
  onChange,
  lang = 'zh',
  placeholder,
  inline = false,
  className,
}: ExamDatePickerProps) {
  const [open, setOpen] = useState(inline);
  const [prefs] = usePrismPrefs();
  const hostRef = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => parseIsoDate(value), [value]);

  useEffect(() => {
    if (inline || !open) return;
    const onDown = (e: MouseEvent) => {
      if (hostRef.current && !hostRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, inline]);

  const applyOffset = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    playSound('pebble');
    onChange(toIsoDate(d));
    if (!inline) setOpen(false);
  };

  const pickerBody = (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {[
          { d: 3, zh: '+3天', en: '+3d' },
          { d: 7, zh: '+7天', en: '+7d' },
          { d: 14, zh: '+14天', en: '+14d' },
          { d: 30, zh: '+30天', en: '+30d' },
        ].map((p) => (
          <button
            key={p.d}
            type="button"
            onClick={() => applyOffset(p.d)}
            className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
          >
            {lang === 'zh' ? p.zh : p.en}
          </button>
        ))}
        {value ? (
          <button
            type="button"
            onClick={() => {
              onChange('');
              if (!inline) setOpen(false);
            }}
            className="ml-auto rounded-lg px-2 py-0.5 text-[10px] font-medium text-[var(--danger)] hover:bg-[var(--danger-tint)] cursor-pointer"
          >
            {lang === 'zh' ? '清除' : 'Clear'}
          </button>
        ) : null}
      </div>
      <div className="cc-day-picker">
        <DayPicker
          mode="single"
          selected={selected}
          onSelect={(date) => {
            if (date) playSound('pebble');
            onChange(date ? toIsoDate(date) : '');
            if (!inline && date) setOpen(false);
          }}
        />
      </div>
    </div>
  );

  if (inline) {
    return (
      <div className={cn('rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3', className)}>
        {pickerBody}
      </div>
    );
  }

  return (
    <div ref={hostRef} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <CalendarIcon className="size-3.5 text-[var(--accent)] shrink-0" />
          <span className={cn(!value && 'text-[var(--mute)]', 'font-mono truncate')}>
            {value || placeholder || (lang === 'zh' ? '选择考试日期' : 'Pick exam date')}
          </span>
        </span>
        {value ? (
          <span
            role="button"
            tabIndex={0}
            aria-label={lang === 'zh' ? '清除日期' : 'Clear date'}
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.stopPropagation();
                onChange('');
              }
            }}
            className="rounded p-0.5 text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--ink)]"
          >
            <X className="size-3" />
          </span>
        ) : null}
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            initial={prefs.motion === 'off' ? { opacity: 1 } : { opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={prefs.motion === 'off' ? { opacity: 0 } : { opacity: 0, y: 4, scale: 0.97 }}
            transition={getMotionTransition('micro', prefs.motion)}
            className="glass-panel cc-z-modal-top absolute left-0 top-full mt-2 w-auto min-w-[268px] rounded-2xl p-3"
          >
            {pickerBody}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
