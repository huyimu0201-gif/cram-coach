import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BookOpen,
  CalendarClock,
  ChevronDown,
  ClipboardCheck,
  Network,
  Sparkles,
  Square,
  Unplug,
} from 'lucide-react';
import type { ActiveJobState, CourseInfo, Lang, MainView } from '@/lib/types';
import { cn } from '@/lib/utils';
import { AIOrbFace } from '@/components/ui/AIOrbFace';
import { BorderTrail, SlidingNumber } from '@/components/ui/MotionPrimitives';
import { TextShimmer } from '@/components/ui/PromptKit';
import { LiquidGlassRim } from '@/components/ui/LiquidGlass';

const NAV_ITEMS: ReadonlyArray<{
  id: MainView;
  zh: string;
  en: string;
  icon: typeof BookOpen;
}> = [
  { id: 'tutor', zh: '精讲', en: 'Tutor', icon: BookOpen },
  { id: 'practice', zh: '刷题', en: 'Practice', icon: Sparkles },
  { id: 'graph', zh: '图谱', en: 'Graph', icon: Network },
  { id: 'mock', zh: '模考', en: 'Mock', icon: ClipboardCheck },
];

export interface DynamicIslandProps {
  courses: CourseInfo[];
  course: string;
  onSelectCourse: (name: string) => void;
  view: MainView;
  onSelectView: (v: MainView) => void;
  daysLeft: number | null;
  activeJob: ActiveJobState | null;
  onCancelJob: () => void;
  onOfflineBridge?: () => void;
  lang: Lang;
}

export function DynamicIsland({
  courses,
  course,
  onSelectCourse,
  view,
  onSelectView,
  daysLeft,
  activeJob,
  onCancelJob,
  onOfflineBridge,
  lang,
}: DynamicIslandProps) {
  const reduced = useReducedMotion();
  const [elapsedSec, setElapsedSec] = useState(0);

  const isRunning = activeJob?.phase === 'thinking' || activeJob?.phase === 'streaming';

  useEffect(() => {
    if (!isRunning || !activeJob) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - activeJob.startedAt) / 1000)));
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [isRunning, activeJob]);

  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;

  return (
    <header
      className="pointer-events-none fixed inset-x-0 top-3 z-[70] flex justify-center px-2 sm:px-4"
      aria-label={lang === 'zh' ? '主导航灵动岛' : 'Primary Navigation Island'}
    >
      <LiquidGlassRim className="pointer-events-auto max-w-[calc(100vw-16px)]">
        <motion.div
          layout={!reduced}
          data-testid="dynamic-island"
          data-state={activeJob?.phase ?? 'idle'}
          transition={{ type: 'spring', stiffness: 380, damping: 32, mass: 0.85 }}
          className={cn(
            'glass-island relative overflow-hidden transition-colors',
            isRunning ? 'rounded-[28px] px-3.5 py-2.5 sm:px-4' : 'rounded-full px-2 py-1.5 sm:px-2.5',
          )}
        >
          {isRunning ? <BorderTrail size={52} /> : null}

          {/* Idle core row: strictly 3 elements — Course switcher, 4-view segments, Countdown */}
          <nav className="flex items-center gap-1.5 sm:gap-2.5">
            {/* 1. Course Switcher */}
            <div className="relative flex items-center pl-1.5 pr-1">
              <span
                className={cn(
                  'mr-1.5 size-2 shrink-0 rounded-full',
                  isRunning
                    ? 'bg-[var(--warn)] animate-pulse'
                    : 'bg-[var(--accent)]',
                )}
                aria-hidden="true"
              />
              <select
                aria-label={lang === 'zh' ? '切换课程' : 'Switch course'}
                value={course}
                onChange={(e) => onSelectCourse(e.target.value)}
                className="appearance-none bg-transparent pr-5 py-1 text-xs sm:text-[13px] font-semibold text-[var(--ink)] max-w-[92px] sm:max-w-[138px] truncate cursor-pointer focus:outline-none"
              >
                {courses.map((c) => (
                  <option
                    key={c.name}
                    value={c.name}
                    className="bg-[var(--card)] text-[var(--ink)]"
                  >
                    {c.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-0.5 size-3.5 text-[var(--mute)]"
                aria-hidden="true"
              />
            </div>

            {/* 2. 4-View Segmented Control with Spring Highlight */}
            <div
              role="tablist"
              aria-label={lang === 'zh' ? '功能视图' : 'Views'}
              className="flex items-center rounded-full bg-[var(--side)]/90 p-0.5 border border-[var(--line)]/60"
            >
              {NAV_ITEMS.map((item) => {
                const active = view === item.id;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`nav-${item.id}`}
                    onClick={() => onSelectView(item.id)}
                    className={cn(
                      'relative z-10 inline-flex items-center gap-1 rounded-full px-2.5 py-1 sm:px-3.5 sm:py-1.5 text-xs sm:text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer',
                      active ? 'text-[var(--accent)] font-semibold' : 'text-[var(--mute)] hover:text-[var(--ink)]',
                    )}
                  >
                    {active ? (
                      <motion.span
                        layoutId="island-active-pill"
                        transition={
                          reduced
                            ? { duration: 0 }
                            : { type: 'spring', stiffness: 460, damping: 34 }
                        }
                        className="absolute inset-0 -z-10 rounded-full bg-[var(--card)] shadow-sm border border-[var(--line)]/70"
                      />
                    ) : null}
                    <Icon className="hidden sm:inline size-3.5 shrink-0" aria-hidden="true" />
                    <span>{lang === 'zh' ? item.zh : item.en}</span>
                  </button>
                );
              })}
            </div>

            {/* 3. Compact Exam Countdown Pill */}
            <div
              title={
                daysLeft !== null
                  ? lang === 'zh'
                    ? `距离考试还有 ${daysLeft} 天`
                    : `${daysLeft} days until exam`
                  : lang === 'zh'
                    ? '未设置考试日期'
                    : 'No exam date set'
              }
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums shrink-0',
                daysLeft !== null && daysLeft <= 3
                  ? 'bg-[var(--danger-tint)] text-[var(--danger)]'
                  : 'bg-[var(--tint)] text-[var(--accent)]',
              )}
            >
              <CalendarClock className="size-3.5 shrink-0 hidden xs:inline" aria-hidden="true" />
              <span>{daysLeft !== null ? `${daysLeft}d` : '—'}</span>
            </div>
          </nav>

          {/* Expanded Live AI Running State */}
          <AnimatePresence initial={false}>
            {isRunning && activeJob ? (
              <motion.div
                key="island-live"
                data-testid="island-live-panel"
                initial={reduced ? { opacity: 1 } : { opacity: 0, height: 0, marginTop: 0 }}
                animate={{ opacity: 1, height: 'auto', marginTop: 10 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0, marginTop: 0 }}
                transition={{ type: 'spring', stiffness: 360, damping: 30 }}
                className="overflow-hidden border-t border-[var(--line)]/70 pt-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AIOrbFace
                      pose={activeJob.phase === 'streaming' ? 'speaking' : 'thinking'}
                      size={28}
                    />
                    <div className="min-w-0">
                      <TextShimmer className="block truncate text-xs sm:text-sm">
                        {activeJob.label}
                      </TextShimmer>
                      {activeJob.deltaText ? (
                        <div className="truncate max-w-[200px] sm:max-w-[300px] text-[11px] text-[var(--mute)]">
                          {activeJob.deltaText.slice(-64)}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="inline-flex items-center rounded-full bg-[var(--side)] px-2 py-0.5 font-mono text-xs text-[var(--mute)]">
                      <SlidingNumber value={mins} padStart />
                      <span className="mx-0.5">:</span>
                      <SlidingNumber value={secs} padStart />
                    </span>
                    <button
                      type="button"
                      data-testid="island-cancel-btn"
                      onClick={onCancelJob}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-xs font-medium text-[var(--danger)] hover:bg-[var(--danger-tint)] transition-colors cursor-pointer"
                    >
                      <Square className="size-3 fill-current" />
                      <span>{lang === 'zh' ? '取消' : 'Cancel'}</span>
                    </button>
                    {onOfflineBridge ? (
                      <button
                        type="button"
                        data-testid="island-bridge-btn"
                        onClick={onOfflineBridge}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-xs font-medium text-[var(--mute)] hover:text-[var(--ink)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                      >
                        <Unplug className="size-3" />
                        <span className="hidden sm:inline">
                          {lang === 'zh' ? '转离线桥接' : 'Offline Bridge'}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </motion.div>
      </LiquidGlassRim>
    </header>
  );
}
