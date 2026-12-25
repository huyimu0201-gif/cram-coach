import React, { useEffect, useId, useRef, useState } from 'react';
import {
  motion,
  motionValue,
  useSpring,
  useTransform,
  useReducedMotion,
  type MotionValue,
  type SpringOptions,
  type Transition,
} from 'motion/react';
import { cn } from '@/lib/utils';
import { createFrameTask, gateCssMotion } from '@/lib/frameClock';

// Ported from motion-primitives (MIT): BorderTrail, ProgressiveBlur, Spotlight, SlidingNumber

export function BorderTrail({
  className,
  size = 64,
  transition,
  style,
}: {
  className?: string;
  size?: number;
  transition?: Transition;
  style?: React.CSSProperties;
}) {
  const reduced = useReducedMotion();
  const mask = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mask.current) return gateCssMotion(mask.current);
  }, [reduced]);
  if (reduced) return null;

  return (
    <div ref={mask} className="pointer-events-none absolute inset-0 rounded-[inherit] border border-transparent [mask-clip:padding-box,border-box] [mask-composite:intersect] [mask-image:linear-gradient(transparent,transparent),linear-gradient(#000,#000)]">
      <motion.div
        className={cn(
          'absolute aspect-square rounded-full bg-[var(--accent)] opacity-80 blur-[1px]',
          !transition && 'prism-border-trail',
          className,
        )}
        style={{
          width: size,
          offsetPath: `rect(0 auto auto 0 round ${size}px)`,
          ...style,
        }}
        animate={transition ? { offsetDistance: ['0%', '100%'] } : undefined}
        transition={transition}
      />
    </div>
  );
}

const GRADIENT_ANGLES = {
  top: 0,
  right: 90,
  bottom: 180,
  left: 270,
};

export function ProgressiveBlur({
  direction = 'bottom',
  blurLayers = 6,
  className,
  blurIntensity = 0.35,
}: {
  direction?: keyof typeof GRADIENT_ANGLES;
  blurLayers?: number;
  className?: string;
  blurIntensity?: number;
}) {
  // Tint the edge once instead of sampling the scrolling content once per layer.
  const opacity = Math.min(0.9, Math.max(0, blurIntensity * Math.max(2, blurLayers) / 3));
  return (
    <div
      className={cn('pointer-events-none relative', className)}
      aria-hidden="true"
      style={{
        background: `linear-gradient(${GRADIENT_ANGLES[direction]}deg, transparent, var(--card))`,
        opacity,
      }}
    />
  );
}

export function Spotlight({
  className,
  size = 220,
  springOptions = { bounce: 0 },
}: {
  className?: string;
  size?: number;
  springOptions?: SpringOptions;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mouseX = useSpring(0, springOptions);
  const mouseY = useSpring(0, springOptions);

  useEffect(() => {
    const el = containerRef.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    parent.classList.add('prism-spot-host');
    let x = 0;
    let y = 0;
    let rect: DOMRect;
    const hide = () => {
      mouseX.stop();
      mouseY.stop();
      el.style.opacity = '';
    };
    const task = createFrameTask(parent, () => {
      el.style.opacity = '0.2';
      mouseX.set(x - rect.left - size / 2);
      mouseY.set(y - rect.top - size / 2);
    }, {
      measure: () => { rect = parent.getBoundingClientRect(); },
      suspend: hide,
    });
    const move = (event: MouseEvent) => {
      x = event.clientX;
      y = event.clientY;
      task.request();
    };
    const leave = () => {
      task.cancel();
      hide();
    };
    parent.addEventListener('mousemove', move, { passive: true });
    parent.addEventListener('mouseleave', leave);
    return () => {
      task.dispose();
      hide();
      parent.classList.remove('prism-spot-host');
      parent.removeEventListener('mousemove', move);
      parent.removeEventListener('mouseleave', leave);
    };
  }, [mouseX, mouseY, size]);

  return (
    <motion.div
      style={{ width: size, height: size, x: mouseX, y: mouseY }}
      ref={containerRef}
      aria-hidden="true"
      className={cn(
        'prism-spot-light pointer-events-none absolute rounded-full transition-opacity duration-200',
        className,
      )}
    />
  );
}

const SLIDE_TRANSITION = {
  type: 'spring' as const,
  stiffness: 280,
  damping: 20,
  mass: 0.3,
};

function SlideGlyph({ mv, digit, height }: { mv: MotionValue<number>; digit: number; height: number }) {
  const uniqueId = useId();
  const y = useTransform(mv, (latest) => {
    if (!height) return 0;
    const placeValue = latest % 10;
    const offset = (10 + digit - placeValue) % 10;
    let memo = offset * height;
    if (offset > 5) memo -= 10 * height;
    return memo;
  });

  return (
    <motion.span
      key={uniqueId}
      style={{ y }}
      className="absolute inset-0 flex items-center justify-center"
      transition={SLIDE_TRANSITION}
    >
      {digit}
    </motion.span>
  );
}

function SlideDigit({ value, place }: { value: number; place: number }) {
  const valueRoundedToPlace = Math.floor(value / place) % 10;
  const initialRef = useRef(motionValue(valueRoundedToPlace));
  const animatedValue = useSpring(initialRef.current, SLIDE_TRANSITION);
  const measureRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(16);

  useEffect(() => {
    animatedValue.set(valueRoundedToPlace);
  }, [animatedValue, valueRoundedToPlace]);

  useEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const update = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 4) setHeight(Math.round(h));
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, []);

  return (
    <span
      className="relative inline-block w-[1ch] overflow-hidden align-middle tabular-nums"
      style={{ height: `${height}px`, lineHeight: `${height}px` }}
    >
      <div ref={measureRef} className="invisible h-4 leading-4">
        0
      </div>
      {Array.from({ length: 10 }, (_, i) => (
        <SlideGlyph key={i} mv={animatedValue} digit={i} height={height} />
      ))}
    </span>
  );
}

export function SlidingNumber({
  value,
  padStart = false,
  className,
}: {
  value: number;
  padStart?: boolean;
  className?: string;
}) {
  const absValue = Math.max(0, Math.floor(Math.abs(value)));
  const str = String(absValue);
  const padded = padStart && absValue < 10 ? `0${str}` : str;
  const digits = padded.split('');
  const places = digits.map((_, i) => Math.pow(10, digits.length - i - 1));

  return (
    <span className={cn('inline-flex items-center tabular-nums', className)}>
      {value < 0 && '-'}
      {digits.map((_, i) => (
        <SlideDigit key={`pos-${places[i]}`} value={absValue} place={places[i]} />
      ))}
    </span>
  );
}
