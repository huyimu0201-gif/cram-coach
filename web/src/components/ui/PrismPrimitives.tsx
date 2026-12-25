import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '@/lib/utils';
import { createFrameTask, gateCssMotion } from '@/lib/frameClock';
import { isMotionReduced, isWindowBlurred } from '@/lib/prismMotion';
import { emitLightboxOpen, useOverlayLayer } from '@/lib/overlayStack';
import type { Lang } from '@/lib/types';

/* 1. Breathing Orb (.prism-orb) */
export function PrismOrb({
  state = 'ready',
  size = 'sm',
  className,
}: {
  state?: 'ready' | 'active' | 'paused' | 'warn' | 'blocked';
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (ref.current) return gateCssMotion(ref.current);
  }, []);
  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-orb-state={state}
      className={cn(
        'prism-orb',
        size === 'xs' && 'prism-orb--xs',
        size === 'sm' && 'prism-orb--sm',
        size === 'md' && 'prism-orb--md',
        className,
      )}
    />
  );
}

/* 2. Per-Digit Spring Ticker (.prism-ticker) — mutates only changed digits via DOM */
export function PrismTicker({
  value,
  padStart = 0,
  className,
  ariaLabel,
}: {
  value: number | string;
  padStart?: number;
  className?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const prevRef = useRef<string | null>(null);
  const text =
    padStart > 0 && typeof value === 'number'
      ? String(Math.max(0, Math.floor(value))).padStart(padStart, '0')
      : String(value);

  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const prev = prevRef.current;
    if (prev === text) return;
    prevRef.current = text;

    const canRoll = prev !== null && !isWindowBlurred() && !isMotionReduced();
    const numericUp = Number(text) >= Number(prev);

    const frag = document.createDocumentFragment();
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      const digit = document.createElement('span');
      digit.textContent = char;
      const oldIdx = prev !== null ? i - (text.length - prev.length) : -1;
      const old = oldIdx >= 0 && prev !== null ? prev[oldIdx] : undefined;

      if (canRoll && old && old !== char && /\d/.test(char) && /\d/.test(old)) {
        digit.dataset.roll = numericUp ? 'up' : 'down';
        const ghost = document.createElement('span');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.dataset.previous = old;
        digit.appendChild(ghost);
        const settle = () => {
          ghost.remove();
          delete digit.dataset.roll;
        };
        digit.addEventListener('animationend', settle, { once: true });
        digit.addEventListener('animationcancel', settle, { once: true });
      }
      frag.appendChild(digit);
    }
    host.replaceChildren(frag);
  }, [text]);

  return (
    <span
      ref={ref}
      aria-label={ariaLabel ?? text}
      className={cn('prism-ticker tabular-nums', className)}
    >
      {text}
    </span>
  );
}

/* 3. Dynamic Progress Bar (CSSOM --bar-scale, zero inline HTML style) */
export function PrismProgressBar({
  value,
  max = 100,
  tone = 'accent',
  thin = false,
  indeterminate = false,
  className,
}: {
  value: number;
  max?: number;
  tone?: 'accent' | 'good' | 'warn' | 'danger';
  thin?: boolean;
  indeterminate?: boolean;
  className?: string;
}) {
  const fillRef = useRef<HTMLDivElement>(null);
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0;

  useEffect(() => {
    const el = fillRef.current;
    if (!el) return;
    if (indeterminate) {
      el.style.removeProperty('--bar-scale');
      return gateCssMotion(el);
    } else {
      el.style.setProperty('--bar-scale', String(pct / 100));
    }
  }, [pct, indeterminate]);

  return (
    <div
      role="progressbar"
      aria-valuenow={indeterminate ? undefined : pct}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn('cc-bar-track', thin && 'cc-bar-track--thin', className)}
    >
      <div
        ref={fillRef}
        className={cn(
          'cc-bar-fill',
          tone === 'good' && 'cc-bar-fill--good',
          tone === 'warn' && 'cc-bar-fill--warn',
          tone === 'danger' && 'cc-bar-fill--danger',
          indeterminate && 'cc-bar-fill--indeterminate',
        )}
      />
    </div>
  );
}

/* 4. Mouse Spotlight + Optional Subtle 3D Micro-Tilt Card (CSSOM only) */
export function PrismSpotlightCard({
  children,
  tilt = false,
  maxTilt = 4.5,
  className,
}: {
  children: React.ReactNode;
  tilt?: boolean;
  maxTilt?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const spotRef = useRef<HTMLSpanElement>(null);
  const lightRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    const spot = spotRef.current;
    const light = lightRef.current;
    if (!el || !spot || !light) return;

    let ptrX = 0;
    let ptrY = 0;
    let rect: DOMRect;
    const reset = () => {
      spot.style.opacity = '';
      if (tilt) el.style.transform = '';
    };
    const task = createFrameTask(el, () => {
      if (rect.width === 0 || rect.height === 0) return;
      const x = ptrX - rect.left;
      const y = ptrY - rect.top;
      light.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      spot.style.opacity = '1';
      if (tilt) {
        const rx = (1 - 2 * y / rect.height) * maxTilt;
        const ry = (2 * x / rect.width - 1) * maxTilt;
        el.style.transform = `perspective(920px) rotateX(${rx}deg) rotateY(${ry}deg)`;
      }
    }, {
      measure: () => { rect = el.getBoundingClientRect(); },
      suspend: reset,
    });
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      ptrX = e.clientX;
      ptrY = e.clientY;
      task.request();
    };
    const onLeave = () => {
      task.cancel();
      reset();
    };

    el.addEventListener('pointermove', onMove, { passive: true });
    el.addEventListener('pointerleave', onLeave, { passive: true });
    return () => {
      task.dispose();
      reset();
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
    };
  }, [tilt, maxTilt]);

  return (
    <div ref={ref} className={cn('prism-spotlight', tilt && 'prism-holo', className)}>
      <span ref={spotRef} className="prism-spot" aria-hidden="true">
        <span ref={lightRef} className={tilt ? 'prism-holo-glare' : undefined} />
      </span>
      {children}
    </div>
  );
}

/* 5. Full-Size Media Lightbox (portaled to document.body so hover previews/sticky cards never cover it) */
export function PrismImageLightbox({
  src,
  alt,
  meta,
  onClose,
  lang = 'zh',
}: {
  src: string | null;
  alt?: string;
  meta?: string;
  onClose: () => void;
  lang?: Lang;
}) {
  const [zoomed, setZoomed] = useState(false);
  const { zClass } = useOverlayLayer('global-lightbox', 'lightbox', Boolean(src), onClose);

  useEffect(() => {
    setZoomed(false);
    if (src) {
      // V5-09: Force-close all hover/selection popovers immediately on lightbox open.
      emitLightboxOpen();
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
  }, [src]);

  const content = (
    <AnimatePresence>
      {src ? (
        <div
          data-testid="media-lightbox"
          className={cn('fixed inset-0 flex items-center justify-center p-4', zClass)}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/78"
            onClick={onClose}
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 380, damping: 32 }}
            className="relative z-10 flex max-h-[90vh] max-w-[92vw] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[var(--card)] shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-2.5 text-xs">
              <div className="min-w-0">
                <div className="truncate font-semibold text-[var(--ink)]">{alt || (lang === 'zh' ? '图片预览' : 'Image Preview')}</div>
                {meta ? <div className="font-mono text-[11px] text-[var(--mute)]">{meta}</div> : null}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setZoomed((z) => !z)}
                  className="inline-flex size-7 items-center justify-center rounded-lg border border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                  aria-label={zoomed ? (lang === 'zh' ? '缩小' : 'Zoom out') : lang === 'zh' ? '放大' : 'Zoom in'}
                >
                  {zoomed ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex size-7 items-center justify-center rounded-lg border border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                  aria-label={lang === 'zh' ? '关闭' : 'Close'}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
            <div className="overflow-auto bg-black/20 p-3 flex items-center justify-center">
              <img
                decoding="async"
                src={src}
                alt={alt || 'Preview'}
                onClick={() => setZoomed((z) => !z)}
                className={cn(
                  'rounded-lg object-contain transition-transform duration-200 cursor-zoom-in',
                  zoomed ? 'max-w-none w-[150%] cursor-zoom-out' : 'max-h-[76vh] max-w-full',
                )}
              />
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(content, document.body);
}
