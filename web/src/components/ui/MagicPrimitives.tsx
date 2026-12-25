import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { flushSync } from 'react-dom';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useSpring,
  useReducedMotion,
  type Transition,
  type Variants,
} from 'motion/react';
import { Moon, Sun, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { createFrameTask, gateCssMotion, observeMotion } from '@/lib/frameClock';
import { getMotionTransition, usePrismPrefs } from '@/lib/prismMotion';
import { useOverlayLayer } from '@/lib/overlayStack';
import { LiquidGlassRim } from '@/components/ui/LiquidGlass';

/* Clean, CSP-safe ports from magicui, motion-primitives, cult-ui, and smoothui (all MIT).
 * Zero inline HTML style injection, zero external URLs, honors prefers-reduced-motion & blur pause.
 */

/* 1. BlurFade (magicui) */
export function BlurFade({
  children,
  className,
  delay = 0,
  duration = 0.34,
  offset = 8,
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  duration?: number;
  offset?: number;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  if (reduced || prefs.motion === 'off') {
    return <div className={className}>{children}</div>;
  }
  const effectiveDur = prefs.motion === 'subtle' ? Math.min(0.18, duration) : duration;
  return (
    <motion.div
      initial={{ opacity: 0, y: offset }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay, duration: effectiveDur, ease: [0.22, 1, 0.36, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/* 2. AnimatedGroup (motion-primitives) */
export function AnimatedGroup({
  children,
  className,
  preset = 'blur-slide',
  stagger = 0.045,
}: {
  children: React.ReactNode;
  className?: string;
  preset?: 'fade' | 'blur-slide' | 'scale';
  stagger?: number;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  if (reduced || prefs.motion === 'off') {
    return <div className={className}>{children}</div>;
  }
  const itemVariants: Variants =
    preset === 'scale'
      ? {
          hidden: { opacity: 0, scale: 0.94 },
          visible: { opacity: 1, scale: 1, transition: { type: 'spring', stiffness: 360, damping: 28 } },
        }
      : preset === 'fade'
        ? {
            hidden: { opacity: 0 },
            visible: { opacity: 1, transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] } },
          }
        : {
            hidden: { opacity: 0, y: 12 },
            visible: {
              opacity: 1,
              y: 0,
              transition: { duration: prefs.motion === 'subtle' ? 0.16 : 0.32, ease: [0.22, 1, 0.36, 1] },
            },
          };

  return (
    <motion.div
      initial="hidden"
      animate="visible"
      variants={{
        hidden: {},
        visible: { transition: { staggerChildren: prefs.motion === 'subtle' ? 0.02 : stagger } },
      }}
      className={className}
    >
      {React.Children.map(children, (child, idx) =>
        React.isValidElement(child) ? (
          <motion.div key={child.key ?? idx} variants={itemVariants} className="min-w-0">
            {child}
          </motion.div>
        ) : (
          child
        ),
      )}
    </motion.div>
  );
}

/* 3. Magnetic (motion-primitives) */
export function Magnetic({
  children,
  intensity = 0.22,
  range = 88,
  className,
}: {
  children: React.ReactNode;
  intensity?: number;
  range?: number;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const ref = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const springX = useSpring(x, { stiffness: 260, damping: 20, mass: 0.25 });
  const springY = useSpring(y, { stiffness: 260, damping: 20, mass: 0.25 });

  const active = !reduced && prefs.motion === 'standard';

  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    let px = 0;
    let py = 0;
    let rect: DOMRect;
    const task = createFrameTask(el, () => {
      const dx = px - (rect.left + rect.width / 2);
      const dy = py - (rect.top + rect.height / 2);
      const dist = Math.hypot(dx, dy);
      if (dist <= range) {
        const scale = 1 - dist / range;
        x.set(dx * intensity * (0.4 + 0.6 * scale));
        y.set(dy * intensity * (0.4 + 0.6 * scale));
      }
    }, {
      measure: () => { rect = el.getBoundingClientRect(); },
      suspend: () => {
        x.jump(0);
        y.jump(0);
        springX.jump(0);
        springY.jump(0);
      },
    });
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      px = e.clientX;
      py = e.clientY;
      task.request();
    };
    const leave = () => {
      task.cancel();
      x.set(0);
      y.set(0);
    };
    el.addEventListener('pointermove', move, { passive: true });
    el.addEventListener('pointerleave', leave);
    return () => {
      task.dispose();
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
    };
  }, [active, intensity, range, springX, springY, x, y]);

  if (!active) {
    return <div className={cn('inline-flex', className)}>{children}</div>;
  }

  return (
    <motion.div
      ref={ref}
      style={{ x: springX, y: springY }}
      className={cn('inline-flex', className)}
    >
      {children}
    </motion.div>
  );
}

/* 4. TextShimmerWave (motion-primitives) */
export function TextShimmerWave({
  children,
  className,
  duration = 1.4,
}: {
  children: string;
  className?: string;
  duration?: number;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const host = useRef<HTMLSpanElement>(null);
  const enabled = !reduced && prefs.motion !== 'off' && children.length <= 48;
  useEffect(() => {
    const el = host.current;
    if (!enabled || !el || !el.animate) return;
    const cycle = duration + 0.45;
    const end = duration / cycle;
    const frames = [
      { transform: 'translateY(0)', opacity: 0.58, offset: 0, easing: 'ease-in-out' },
      { transform: 'translateY(-1.8px)', opacity: 1, offset: end / 2, easing: 'ease-in-out' },
      { transform: 'translateY(0)', opacity: 0.58, offset: end },
      { transform: 'translateY(0)', opacity: 0.58, offset: 1 },
    ];
    const animations = Array.from(el.children, (letter, i) => letter.animate(frames, {
      duration: cycle * 1000, iterations: Infinity, delay: i * 55, fill: 'both',
    }));
    const stop = observeMotion(el, (active) => {
      for (const animation of animations) {
        if (active) animation.play();
        else animation.pause();
      }
    });
    return () => {
      stop();
      animations.forEach((animation) => animation.cancel());
    };
  }, [children, duration, enabled]);

  if (!enabled) {
    return <span className={cn('font-medium text-[var(--ink)]', className)}>{children}</span>;
  }
  return (
    <span ref={host} className={cn('inline-flex items-baseline whitespace-pre font-medium', className)}>
      {Array.from(children, (char, i) => <span key={i} className="inline-block">{char}</span>)}
    </span>
  );
}

/* 5. BorderBeam (magicui) & BorderBeamButton (cult-ui) */
export function BorderBeam({
  className,
  duration = 5.5,
  size = 86,
  borderWidth = 1.5,
}: {
  className?: string;
  duration?: number;
  size?: number;
  borderWidth?: number;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    hostRef.current.style.setProperty('--cc-beam-w', `${borderWidth}px`);
    hostRef.current.style.setProperty('--cc-beam-size', `${size}px`);
    hostRef.current.style.setProperty('--cc-beam-duration', `${duration}s`);
    return gateCssMotion(hostRef.current);
  }, [borderWidth, size, duration, reduced, prefs.motion]);

  if (reduced || prefs.motion === 'off') return null;

  return (
    <div ref={hostRef} aria-hidden="true" className={cn('cc-magic-beam-mask', className)}>
      <div className="cc-magic-beam-dot" />
    </div>
  );
}

export function BorderBeamButton({
  children,
  className,
  activeBeam = true,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  activeBeam?: boolean;
}) {
  return (
    <button
      {...props}
      className={cn(
        'relative inline-flex items-center justify-center overflow-hidden rounded-2xl transition-transform active:scale-[0.97]',
        className,
      )}
    >
      {activeBeam && !props.disabled ? <BorderBeam size={58} duration={4.2} /> : null}
      <span className="relative z-10 inline-flex items-center gap-2">{children}</span>
    </button>
  );
}

/* 6. GlareHover (magicui) */
export function GlareHover({
  children,
  className,
  opacity = 0.28,
}: {
  children: React.ReactNode;
  className?: string;
  opacity?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.style.setProperty('--gh-opacity', String(opacity));
  }, [opacity]);

  return (
    <div ref={ref} className={cn('cc-glare-hover relative overflow-hidden', className)}>
      {children}
    </div>
  );
}

/* 7. AnimatedCircularProgressBar (magicui) */
export function AnimatedCircularProgressBar({
  value,
  max = 100,
  min = 0,
  label,
  tone = 'accent',
  size = 'md',
  className,
}: {
  value: number;
  max?: number;
  min?: number;
  label?: string;
  tone?: 'accent' | 'good' | 'warn' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const span = Math.max(1, max - min);
  const pct = Math.max(0, Math.min(100, Math.round(((value - min) / span) * 100)));
  const r = 42;
  const circ = 2 * Math.PI * r;
  const dash = (pct / 100) * circ;
  const strokeVar =
    tone === 'good'
      ? 'var(--good)'
      : tone === 'warn'
        ? 'var(--warn)'
        : tone === 'danger'
          ? 'var(--danger)'
          : 'var(--accent)';

  const dimCls = size === 'sm' ? 'size-12 text-[11px]' : size === 'lg' ? 'size-24 text-lg' : 'size-16 text-sm';

  return (
    <div
      className={cn('relative inline-flex items-center justify-center shrink-0 font-mono font-bold tabular-nums', dimCls, className)}
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <svg viewBox="0 0 100 100" className="size-full -rotate-90" fill="none">
        <circle cx="50" cy="50" r={r} stroke="var(--line)" strokeWidth="9" />
        <circle
          cx="50"
          cy="50"
          r={r}
          stroke={strokeVar}
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circ}`}
        />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center leading-none text-[var(--ink)]">
        <span>{pct}%</span>
        {label ? <span className="mt-0.5 text-[8px] font-sans font-medium text-[var(--mute)]">{label}</span> : null}
      </span>
    </div>
  );
}

/* 8. AnimatedListItem (magicui) */
export function AnimatedListItem({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  if (reduced || prefs.motion === 'off') {
    return <div className={className}>{children}</div>;
  }
  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 360, damping: 32 }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/* 9. AnimatedThemeToggler (magicui View Transitions circular light-wave reveal) */
export function AnimatedThemeToggler({
  isDark,
  onToggle,
  className,
  title,
  ariaLabel,
  duration = 420,
}: {
  isDark: boolean;
  onToggle: () => void;
  className?: string;
  title?: string;
  ariaLabel?: string;
  duration?: number;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();

  const handleClick = useCallback(() => {
    const btn = btnRef.current;
    const canVT =
      typeof document !== 'undefined' &&
      typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === 'function' &&
      !reduced &&
      prefs.motion !== 'off' &&
      !busyRef.current &&
      btn;

    if (!canVT) {
      onToggle();
      return;
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = btn.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const maxR = Math.hypot(Math.max(cx, vw - cx), Math.max(cy, vh - cy));
    const px = `${(cx / vw) * 100}%`;
    const py = `${(cy / vh) * 100}%`;
    const endR = `${(maxR / (Math.hypot(vw, vh) / Math.SQRT2)) * 100}%`;
    const clipPaths = [`circle(0% at ${px} ${py})`, `circle(${endR} at ${px} ${py})`];

    const root = document.documentElement;
    root.dataset.themeVt = 'active';
    root.style.setProperty('--theme-vt-clip-from', clipPaths[0]);
    busyRef.current = true;

    const cleanup = () => {
      busyRef.current = false;
      delete root.dataset.themeVt;
      root.style.removeProperty('--theme-vt-clip-from');
    };

    try {
      const vt = (
        document as Document & {
          startViewTransition: (cb: () => void) => {
            ready: Promise<void>;
            finished: Promise<void>;
          };
        }
      ).startViewTransition(() => {
        flushSync(() => {
          onToggle();
        });
      });

      vt.finished.finally(cleanup).catch(() => {});
      vt.ready
        .then(() => {
          root.animate(
            { clipPath: clipPaths },
            {
              duration,
              easing: 'ease-in-out',
              fill: 'forwards',
              pseudoElement: '::view-transition-new(root)',
            },
          );
        })
        .catch(() => {});
    } catch {
      cleanup();
      onToggle();
    }
  }, [duration, onToggle, prefs.motion, reduced]);

  return (
    <button
      ref={btnRef}
      type="button"
      data-testid="util-theme-wave"
      onClick={handleClick}
      title={title}
      aria-label={ariaLabel}
      className={cn(className)}
    >
      {isDark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
    </button>
  );
}

/* 10. DirectionAwareTabs (cult-ui) — uses native ResizeObserver */
export interface DirectionTabItem<T extends string = string> {
  id: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  content?: React.ReactNode;
  testId?: string;
}

export function DirectionAwareTabs<T extends string = string>({
  tabs,
  value,
  onValueChange,
  layoutGroupId,
  className,
  panelClassName,
  renderContent = false,
}: {
  tabs: ReadonlyArray<DirectionTabItem<T>>;
  value: T;
  onValueChange: (next: T) => void;
  layoutGroupId?: string;
  className?: string;
  panelClassName?: string;
  renderContent?: boolean;
}) {
  const autoId = useId();
  const groupId = layoutGroupId || `dat-${autoId}`;
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const prevIdxRef = useRef(Math.max(0, tabs.findIndex((t) => t.id === value)));
  const curIdx = Math.max(0, tabs.findIndex((t) => t.id === value));
  const direction = curIdx >= prevIdxRef.current ? 1 : -1;
  prevIdxRef.current = curIdx;

  const measureRef = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (!renderContent || !measureRef.current || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect?.height;
      if (typeof h === 'number' && h > 0) setPanelHeight(Math.ceil(h));
    });
    ro.observe(measureRef.current);
    return () => ro.disconnect();
  }, [renderContent, value]);

  const spring = getMotionTransition('snappy', prefs.motion, reduced);
  const activeTab = tabs[curIdx];

  return (
    <div className={cn('w-full', renderContent && 'space-y-3')}>
      <div
        role="tablist"
        className={cn(
          'inline-flex flex-wrap items-center gap-0.5 rounded-2xl border border-[var(--line)] bg-[var(--side)]/75 p-1',
          className,
        )}
      >
        {tabs.map((tab) => {
          const active = tab.id === value;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={tab.testId}
              onClick={() => {
                if (tab.id !== value) onValueChange(tab.id);
              }}
              className={cn(
                'relative z-10 inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors',
                active ? 'text-[var(--accent)] font-semibold' : 'text-[var(--mute)] hover:text-[var(--ink)]',
              )}
            >
              {active ? (
                <motion.span
                  layoutId={groupId}
                  transition={spring}
                  className="absolute inset-0 -z-10 rounded-xl bg-[var(--card)] shadow-xs border border-[var(--line)]/80"
                />
              ) : null}
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {renderContent && activeTab?.content ? (
        <motion.div
          animate={panelHeight !== undefined && !reduced && prefs.motion !== 'off' ? { height: panelHeight } : undefined}
          transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
          className={cn('relative overflow-hidden', panelClassName)}
        >
          <div ref={measureRef}>
            <AnimatePresence mode="wait" initial={false} custom={direction}>
              <motion.div
                key={value}
                custom={direction}
                initial={
                  reduced || prefs.motion === 'off'
                    ? false
                    : { opacity: 0, x: 26 * direction }
                }
                animate={{ opacity: 1, x: 0 }}
                exit={
                  reduced || prefs.motion === 'off'
                    ? undefined
                    : { opacity: 0, x: -26 * direction }
                }
                transition={{ duration: reduced || prefs.motion === 'off' ? 0 : 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
                {activeTab.content}
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.div>
      ) : null}
    </div>
  );
}

/* 11. TransitionPanel (motion-primitives) */
export function TransitionPanel({
  children,
  activeIndex,
  direction = 1,
  className,
  transition,
}: {
  children: React.ReactNode[];
  activeIndex: number;
  direction?: number;
  className?: string;
  transition?: Transition;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  return (
    <div className={cn('relative', className)}>
      <AnimatePresence mode="wait" initial={false} custom={direction}>
        <motion.div
          key={activeIndex}
          custom={direction}
          initial={
            reduced || prefs.motion === 'off'
              ? false
              : { opacity: 0, x: 28 * direction }
          }
          animate={{ opacity: 1, x: 0 }}
          exit={
            reduced || prefs.motion === 'off'
              ? undefined
              : { opacity: 0, x: -28 * direction }
          }
          transition={
            transition || {
              duration: reduced || prefs.motion === 'off' ? 0 : prefs.motion === 'subtle' ? 0.16 : 0.26,
              ease: [0.22, 1, 0.36, 1],
            }
          }
        >
          {children[activeIndex]}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/* 12. AnimatedStepper (smoothui) */
export interface StepperItem {
  label: string;
  description?: string;
  icon?: React.ReactNode;
}

export function AnimatedStepper({
  steps,
  activeStep,
  onStepChange,
  className,
}: {
  steps: StepperItem[];
  activeStep: number;
  onStepChange?: (idx: number) => void;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const spring = getMotionTransition('snappy', prefs.motion, reduced);

  return (
    <div
      role="tablist"
      aria-label="Onboarding steps"
      className={cn('flex items-center justify-between gap-2 w-full', className)}
    >
      {steps.map((step, idx) => {
        const isActive = idx === activeStep;
        const isDone = idx < activeStep;
        return (
          <React.Fragment key={step.label}>
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onStepChange?.(idx)}
              className={cn(
                'flex items-center gap-2 rounded-2xl px-2 py-1.5 text-left transition-colors cursor-pointer shrink-0',
                isActive ? 'text-[var(--ink)]' : isDone ? 'text-[var(--accent)]' : 'text-[var(--mute)]',
              )}
            >
              <span
                className={cn(
                  'relative flex size-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold transition-colors',
                  isActive
                    ? 'border-[var(--accent)] bg-[var(--solid)] text-[var(--solid-ink)]'
                    : isDone
                      ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                      : 'border-[var(--line-strong)] bg-[var(--card)] text-[var(--mute)]',
                )}
              >
                {isActive && !reduced && prefs.motion !== 'off' ? (
                  <motion.span
                    key={`pulse-${idx}`}
                    initial={{ opacity: 0.6, scale: 1 }}
                    animate={{ opacity: 0, scale: 1.55 }}
                    transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                    className="pointer-events-none absolute inset-0 rounded-full border-2 border-[var(--accent)]"
                  />
                ) : null}
                {isDone ? (
                  <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6}>
                    <motion.path
                      d="M5 13l4 4L19 7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      initial={reduced ? false : { pathLength: 0 }}
                      animate={{ pathLength: 1 }}
                      transition={{ duration: 0.28 }}
                    />
                  </svg>
                ) : (
                  <span>{step.icon ?? idx + 1}</span>
                )}
              </span>
              <span className="hidden sm:flex flex-col leading-tight">
                <span className="text-xs font-semibold">{step.label}</span>
                {step.description ? (
                  <span className="text-[10px] text-[var(--mute)]">{step.description}</span>
                ) : null}
              </span>
            </button>
            {idx < steps.length - 1 ? (
              <div className="h-0.5 flex-1 overflow-hidden rounded-full bg-[var(--line)]">
                <motion.div
                  initial={false}
                  animate={{ scaleX: idx < activeStep ? 1 : 0 }}
                  transition={spring}
                  className="h-full w-full origin-left bg-[var(--accent)]"
                />
              </div>
            ) : null}
          </React.Fragment>
        );
      })}
    </div>
  );
}

/* 13. ApertureBlurTransition (smoothui) — optical expanding ring sweep */
export function ApertureBlurTransition({
  transitionKey,
  children,
  className,
}: {
  transitionKey: string | number;
  children: React.ReactNode;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const [ringKey, setRingKey] = useState(0);
  const prevKeyRef = useRef(transitionKey);

  useEffect(() => {
    if (prevKeyRef.current !== transitionKey) {
      prevKeyRef.current = transitionKey;
      setRingKey((k) => k + 1);
    }
  }, [transitionKey]);

  return (
    <div className={cn('relative overflow-hidden', className)}>
      {children}
      <AnimatePresence>
        {ringKey > 0 && !reduced && prefs.motion !== 'off' ? (
          <motion.div
            key={ringKey}
            aria-hidden="true"
            initial={{ opacity: 0.48, scale: 0.2 }}
            animate={{ opacity: 0, scale: 2.4 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.56, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none absolute inset-0 m-auto size-56 rounded-full border-2 border-[var(--accent)]/60 blur-[2px]"
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/* 14. ConfettiCanvas (magicui zero-dep 2D canvas celebration) */
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  w: number;
  h: number;
  color: string;
  alpha: number;
}

export function ConfettiCanvas({
  fireKey,
  className,
}: {
  fireKey: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();

  useEffect(() => {
    if (!fireKey || reduced || prefs.motion === 'off') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = vw * dpr;
    canvas.height = vh * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = ['#1c6258', '#38bdf8', '#f59e0b', '#10b981', '#818cf8', '#f472b6'];
    const particles: Particle[] = Array.from({ length: 46 }, (_, i) => {
      const fromLeft = i % 2 === 0;
      const angle = (fromLeft ? -0.55 : -2.59) + (Math.random() - 0.5) * 0.65;
      const speed = 7 + Math.random() * 8;
      return {
        x: fromLeft ? vw * 0.25 : vw * 0.75,
        y: vh * 0.62,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.28,
        w: 6 + Math.random() * 5,
        h: 3.5 + Math.random() * 3,
        color: colors[i % colors.length],
        alpha: 1,
      };
    });

    const start = performance.now();

    const step = (now: number) => {
      const elapsed = now - start;
      ctx.clearRect(0, 0, vw, vh);
      let alive = 0;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.28;
        p.vx *= 0.99;
        p.rot += p.vr;
        p.alpha = Math.max(0, 1 - elapsed / 1750);
        if (p.alpha > 0.02 && p.y < vh + 24) {
          alive++;
          ctx.save();
          ctx.globalAlpha = p.alpha;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
        }
      }
      if (alive > 0 && elapsed < 1850) return true;
      ctx.clearRect(0, 0, vw, vh);
    };

    const task = createFrameTask(canvas, step);
    task.request();
    return () => {
      task.dispose();
      ctx.clearRect(0, 0, vw, vh);
    };
  }, [fireKey, reduced, prefs.motion]);

  if (!fireKey || reduced || prefs.motion === 'off') return null;

  const node = (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn('pointer-events-none fixed inset-0 z-[94] h-full w-full', className)}
    />
  );
  if (typeof document === 'undefined') return null;
  return createPortal(node, document.body);
}

/* 15. FamilyModalShell (cult-ui family-drawer with pinned footer + auto-scroll reset) */
export function FamilyModalShell({
  open,
  onClose,
  overlayId = 'family-modal',
  overlayKind = 'onboarding',
  title,
  subtitle,
  headerRight,
  footer,
  scrollResetKey,
  testId,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  overlayId?: string;
  overlayKind?: 'onboarding' | 'modal' | 'lens-runner';
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  headerRight?: React.ReactNode;
  footer?: React.ReactNode;
  scrollResetKey?: string | number;
  testId?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const { zClass } = useOverlayLayer(overlayId, overlayKind, open, onClose);
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const scrollBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    scrollBodyRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [scrollResetKey, open]);

  const shell = (
    <AnimatePresence>
      {open ? (
        <div
          data-testid={testId}
          className={cn('fixed inset-0 flex items-center justify-center p-3 sm:p-5', zClass)}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.2 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/56"
          />
          <motion.div
            initial={
              reduced || prefs.motion === 'off'
                ? false
                : { opacity: 0, scale: 0.94, y: 16 }
            }
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={
              reduced || prefs.motion === 'off'
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: 12 }
            }
            transition={{ type: 'spring', stiffness: 360, damping: 30 }}
            className={cn(
              'relative z-10 w-full max-w-2xl max-h-[calc(100dvh-24px-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] sm:max-h-[min(90dvh,820px)]',
              className,
            )}
          >
            <LiquidGlassRim>
              <div
                className={cn(
                  'glass-drawer relative grid overflow-hidden rounded-[28px] shadow-2xl max-h-[calc(100dvh-24px-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] sm:max-h-[min(90dvh,820px)]',
                  footer ? 'grid-rows-[auto_minmax(0,1fr)_auto]' : 'grid-rows-[auto_minmax(0,1fr)]',
                )}
              >
                <BorderBeam size={110} duration={7} />
                {(title || headerRight) ? (
                  <div className="relative z-10 flex items-start justify-between gap-3 border-b border-[var(--line)]/70 px-5 py-3.5 sm:px-6">
                    <div className="min-w-0">
                      {title ? (
                        <h2 className="text-base sm:text-lg font-bold tracking-tight text-[var(--ink)]">
                          {title}
                        </h2>
                      ) : null}
                      {subtitle ? (
                        <p className="mt-0.5 text-xs text-[var(--mute)]">{subtitle}</p>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {headerRight}
                      <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        className="inline-flex size-8 items-center justify-center rounded-full border border-[var(--line)]/80 bg-[var(--card)]/70 text-[var(--mute)] hover:text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer transition-colors"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  </div>
                ) : null}

                <div
                  ref={scrollBodyRef}
                  className="relative z-10 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6"
                >
                  {children}
                </div>

                {footer ? (
                  <div className="relative z-10 border-t border-[var(--line)]/70 bg-[var(--card)]/96 px-4 py-3 sm:px-6 sm:py-3.5">
                    {footer}
                  </div>
                ) : null}
              </div>
            </LiquidGlassRim>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(shell, document.body);
}
