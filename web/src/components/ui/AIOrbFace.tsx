import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';
import { createFrameTask, gateCssMotion } from '@/lib/frameClock';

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
    const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
    const controller = new AbortController();
    const options = { passive: true, signal: controller.signal };
    const eyes = element.querySelector<SVGGElement>('.sui-agent-orb-face-gaze');
    if (!eyes) return;
    let x = 0;
    let y = 0;
    let box: DOMRect;
    const reset = () => { eyes.style.transform = ''; };
    const task = createFrameTask(element, () => {
      const dx = x - box.left - box.width / 2;
      const dy = y - box.top - box.height / 2;
      const scale = strength / Math.hypot(dx, dy, Math.max(39, box.width * 0.51));
      eyes.style.transform = `translate(${14 * dx * scale}%, ${10.2 * dy * scale}%)`;
    }, {
      measure: () => { box = element.getBoundingClientRect(); },
      suspend: reset,
    });
    element.addEventListener('pointermove', (event) => {
      if (event.pointerType !== 'mouse' || !finePointer.matches) return;
      x = event.clientX;
      y = event.clientY;
      task.request();
    }, options);
    element.addEventListener('pointerleave', () => {
      task.cancel();
      reset();
    }, options);

    return () => {
      controller.abort();
      task.dispose();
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
  const orbRef = useRef<HTMLSpanElement>(null);
  const reduce = Boolean(useReducedMotion());
  usePointerGaze(root, gaze && !reduce && FOLLOWS_POINTER.has(pose), pose === 'speaking' ? 0.68 : 1);

  useEffect(() => {
    if (root.current) return gateCssMotion(root.current);
  }, []);

  useEffect(() => {
    orbRef.current?.style.setProperty('--sui-agent-orb-size', `${size}px`);
  }, [size]);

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
          ref={orbRef}
          className="sui-agent-orb"
          data-motion={motionMode}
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
