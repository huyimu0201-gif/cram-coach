import { type CSSProperties, useEffect, useRef } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

// Ported from smoothui (MIT) ai-orb-face — styles placed in static themes.css for strict CSP.

export type OrbPose = 'idle' | 'listening' | 'thinking' | 'speaking' | 'done' | 'blocked';

type EyeShape = readonly [number, number, number, number, number];

const EYES: Record<OrbPose, EyeShape> = {
  blocked: [17, 17, -1, 5, 11.5],
  done: [28, 28, 0, -4, 12.5],
  idle: [30, 30, -1.5, -3, 11.5],
  listening: [34, 34, 0, -8, 13.5],
  speaking: [30, 30, 0, -3, 11.5],
  thinking: [20, 26, 4, -7, 11.5],
};

const FOLLOWS_POINTER: ReadonlySet<OrbPose> = new Set(['idle', 'listening', 'speaking']);

function usePointerGaze(
  root: React.RefObject<HTMLElement | null>,
  active: boolean,
  strength = 1,
) {
  useEffect(() => {
    const element = root.current;
    if (!(active && element)) return;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
    const controller = new AbortController();
    const options = { passive: true, signal: controller.signal };
    let frame = 0;
    let last = 0;
    let x = 0;
    let y = 0;
    let targetX = 0;
    let targetY = 0;
    let cursor: { x: number; y: number } | null = null;

    const write = () => {
      element.style.setProperty('--gaze-x', `${x.toFixed(2)}%`);
      element.style.setProperty('--gaze-y', `${y.toFixed(2)}%`);
    };

    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
      x = 0;
      y = 0;
      targetX = 0;
      targetY = 0;
      element.style.removeProperty('--gaze-x');
      element.style.removeProperty('--gaze-y');
    };

    const step = (time: number) => {
      frame = 0;
      const elapsed = Math.min(time - (last || time - 16), 46);
      const weight = 1 - Math.exp(-elapsed / (cursor ? 57 : 112));
      last = time;
      x += (targetX - x) * weight;
      y += (targetY - y) * weight;
      if (Math.abs(x - targetX) + Math.abs(y - targetY) < 0.04) {
        x = targetX;
        y = targetY;
        last = 0;
      } else {
        frame = requestAnimationFrame(step);
      }
      write();
    };

    const aim = () => {
      if (reducedMotion.matches || !finePointer.matches || document.hidden) {
        reset();
        return;
      }
      const box = element.getBoundingClientRect();
      const dx = cursor ? cursor.x - box.left - box.width / 2 : 0;
      const dy = cursor ? cursor.y - box.top - box.height / 2 : 0;
      const distance = Math.hypot(dx, dy, Math.max(39, box.width * 0.51));
      targetX = (14 * strength * dx) / distance;
      targetY = (10.2 * strength * dy) / distance;
      if (!frame && Math.abs(x - targetX) + Math.abs(y - targetY) >= 0.04) {
        frame = requestAnimationFrame(step);
      }
    };

    const leave = () => {
      cursor = null;
      aim();
    };

    window.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerType === 'mouse') {
          cursor = { x: event.clientX, y: event.clientY };
          aim();
        }
      },
      options,
    );
    document.documentElement.addEventListener('pointerleave', leave, options);
    window.addEventListener('blur', leave, options);

    return () => {
      controller.abort();
      reset();
    };
  }, [active, root, strength]);
}

export function AIOrbFace({
  pose = 'idle',
  size = 28,
  gaze = true,
  className,
}: {
  pose?: OrbPose;
  size?: number;
  gaze?: boolean;
  className?: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const reduce = Boolean(useReducedMotion());
  usePointerGaze(root, gaze && !reduce && FOLLOWS_POINTER.has(pose), pose === 'speaking' ? 0.68 : 1);

  const [left, right, x, y, spacing] = EYES[pose];
  const motionMode = pose === 'thinking' || pose === 'speaking' ? pose : 'idle';

  return (
    <span
      ref={root}
      aria-hidden="true"
      className={cn('sui-agent-orb-face shrink-0', className)}
      data-pose={pose}
    >
      <span className="sui-agent-orb-face-acting" data-pose={pose}>
        <span
          className="sui-agent-orb"
          data-motion={motionMode}
          style={{ '--sui-agent-orb-size': `${size}px` } as CSSProperties}
        >
          <span className="sui-agent-orb-body">
            <span className="sui-agent-orb-layer sui-agent-orb-layer-1" />
            <span className="sui-agent-orb-layer sui-agent-orb-layer-2" />
            <span className="sui-agent-orb-layer sui-agent-orb-layer-3" />
            <span className="sui-agent-orb-sheen" />
          </span>
        </span>
        <svg className="sui-agent-orb-face-eyes" viewBox="0 0 100 100" focusable="false">
          <g className="sui-agent-orb-face-gaze">
            <g transform={`translate(${x} ${y})`}>
              {[left, right].map((height, index) => {
                const center = 50 + (index === 0 ? -spacing : spacing);
                if (pose === 'done') {
                  return (
                    <path
                      key={center}
                      d={`M${center - 5} 50 Q${center} 36 ${center + 5} 50`}
                      fill="none"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeWidth="7"
                    />
                  );
                }
                return (
                  <rect
                    key={center}
                    fill="currentColor"
                    height={height}
                    rx="5"
                    width="10"
                    x={center - 5}
                    y={48 - height / 2}
                  />
                );
              })}
            </g>
          </g>
        </svg>
      </span>
    </span>
  );
}
