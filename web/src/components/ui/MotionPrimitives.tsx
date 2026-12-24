import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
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
  if (reduced) return null;

  const defaultTransition: Transition = {
    repeat: Infinity,
    duration: 4.5,
    ease: 'linear',
  };

  return (
    <div className="pointer-events-none absolute inset-0 rounded-[inherit] border border-transparent [mask-clip:padding-box,border-box] [mask-composite:intersect] [mask-image:linear-gradient(transparent,transparent),linear-gradient(#000,#000)]">
      <motion.div
        className={cn(
          'absolute aspect-square rounded-full bg-[var(--accent)] opacity-80 blur-[1px]',
          className,
        )}
        style={{
          width: size,
          offsetPath: `rect(0 auto auto 0 round ${size}px)`,
          ...style,
        }}
        animate={{ offsetDistance: ['0%', '100%'] }}
        transition={transition || defaultTransition}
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
  const layers = Math.max(blurLayers, 2);
  const segmentSize = 1 / (layers + 1);
  const angle = GRADIENT_ANGLES[direction];

  return (
    <div className={cn('pointer-events-none relative', className)} aria-hidden="true">
      {Array.from({ length: layers }).map((_, index) => {
        const stops = [
          index * segmentSize,
          (index + 1) * segmentSize,
          (index + 2) * segmentSize,
          (index + 3) * segmentSize,
        ].map(
          (pos, posIndex) =>
            `rgba(255, 255, 255, ${posIndex === 1 || posIndex === 2 ? 1 : 0}) ${pos * 100}%`,
        );
        const gradient = `linear-gradient(${angle}deg, ${stops.join(', ')})`;
        return (
          <div
            key={index}
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{
              maskImage: gradient,
              WebkitMaskImage: gradient,
              backdropFilter: `blur(${index * blurIntensity}px)`,
              WebkitBackdropFilter: `blur(${index * blurIntensity}px)`,
            }}
          />
        );
      })}
    </div>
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
  const [isHovered, setIsHovered] = useState(false);
  const [parentElement, setParentElement] = useState<HTMLElement | null>(null);

  const mouseX = useSpring(0, springOptions);
  const mouseY = useSpring(0, springOptions);
  const spotlightLeft = useTransform(mouseX, (x) => `${x - size / 2}px`);
  const spotlightTop = useTransform(mouseY, (y) => `${y - size / 2}px`);

  useEffect(() => {
    const parent = containerRef.current?.parentElement;
    if (parent) {
      parent.style.position = 'relative';
      parent.style.overflow = 'hidden';
      setParentElement(parent);
    }
  }, []);

  const handleMouseMove = useCallback(
    (event: MouseEvent) => {
      if (!parentElement) return;
      const { left, top } = parentElement.getBoundingClientRect();
      mouseX.set(event.clientX - left);
      mouseY.set(event.clientY - top);
    },
    [mouseX, mouseY, parentElement],
  );

  useEffect(() => {
    if (!parentElement) return;
    const ac = new AbortController();
    parentElement.addEventListener('mousemove', handleMouseMove, { signal: ac.signal });
    parentElement.addEventListener('mouseenter', () => setIsHovered(true), { signal: ac.signal });
    parentElement.addEventListener('mouseleave', () => setIsHovered(false), { signal: ac.signal });
    return () => ac.abort();
  }, [parentElement, handleMouseMove]);

  return (
    <motion.div
      ref={containerRef}
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute rounded-full blur-2xl transition-opacity duration-200',
        isHovered ? 'opacity-20' : 'opacity-0',
        className,
      )}
      style={{
        width: size,
        height: size,
        left: spotlightLeft,
        top: spotlightTop,
        background: 'radial-gradient(circle at center, var(--accent), transparent 72%)',
      }}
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
