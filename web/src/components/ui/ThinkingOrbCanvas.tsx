import { useEffect, useRef } from 'react';
import { isMotionReduced } from '@/lib/prismMotion';
import { createFrameTask } from '@/lib/frameClock';
import { themePalette } from '@/lib/prismOptics';
import { cn } from '@/lib/utils';

export interface OrbDot {
  x: number;
  y: number;
  z: number;
  r: number;
  /** 0 = high contrast foreground, 1 = faint background */
  weight: number;
  alpha: number;
}

export interface OrbitFrame {
  dots: OrbDot[];
}

function hashD(a: number, b: number): number {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return h - Math.floor(h);
}

/**
 * Pure 3D tilted-orbit particle projection (zero DOM / Canvas dependency).
 * Returns z-sorted dots ready for 2D canvas painting.
 */
export function computeOrbitFrame(size: number, tSec: number): OrbitFrame {
  const cx = size / 2;
  const cy = size / 2;
  const R = (size / 2) * 0.84;
  const yaw = tSec * 0.36;
  const tilt = 0.32;
  const st = Math.sin(tilt);
  const ct = Math.cos(tilt);
  const sy = Math.sin(yaw);
  const cyw = Math.cos(yaw);
  const rs = Math.max(0.28, (size / 300) ** 0.56);

  const dots: OrbDot[] = [];
  const orbitN = 7;
  const ghostN = 18;
  const particles = 2;

  const proj = (x: number, y: number, z: number): [number, number, number] => {
    const x1 = x * cyw + z * sy;
    const z1 = -x * sy + z * cyw;
    const y1 = y * ct - z1 * st;
    const z2 = y * st + z1 * ct;
    return [cx + x1, cy - y1, z2];
  };

  for (let orb = 0; orb < orbitN; orb++) {
    const h1 = hashD(orb, 1.7);
    const h2 = hashD(orb, 5.2);
    const h3 = hashD(orb, 8.9);
    const ro = R * (0.48 + 0.48 * h1);
    const th = h1 * 2 * Math.PI;
    const phi = Math.acos(2 * h2 - 1);
    const nx = Math.sin(phi) * Math.cos(th);
    const ny = Math.cos(phi);
    const nz = Math.sin(phi) * Math.sin(th);
    let ux = -ny;
    let uy = nx;
    const uz = 0;
    const ul = Math.max(1e-6, Math.hypot(ux, uy));
    ux /= ul;
    uy /= ul;
    const vx = ny * uz - nz * uy;
    const vy = nz * ux - nx * uz;
    const vz = nx * uy - ny * ux;
    const speed = (0.9 + 1.15 * h3) * (h3 > 0.5 ? 1 : -1);

    for (let k = 0; k < ghostN; k++) {
      const a = (k / ghostN) * 2 * Math.PI;
      const [px, py, z] = proj(
        (ux * Math.cos(a) + vx * Math.sin(a)) * ro,
        (uy * Math.cos(a) + vy * Math.sin(a)) * ro,
        (uz * Math.cos(a) + vz * Math.sin(a)) * ro,
      );
      const depth = (z / ro + 1) / 2;
      dots.push({
        x: px,
        y: py,
        z,
        r: Math.max(0.45, 0.9 * rs),
        weight: 0.72,
        alpha: 0.22 * (0.45 + 0.55 * depth),
      });
    }

    for (let m = 0; m < particles; m++) {
      const a = tSec * speed + (m / particles) * 2 * Math.PI + h2 * 6;
      const [px, py, z] = proj(
        (ux * Math.cos(a) + vx * Math.sin(a)) * ro,
        (uy * Math.cos(a) + vy * Math.sin(a)) * ro,
        (uz * Math.cos(a) + vz * Math.sin(a)) * ro,
      );
      const depth = (z / ro + 1) / 2;
      dots.push({
        x: px,
        y: py,
        z,
        r: Math.max(0.85, (1.5 + 1.65 * depth) * rs),
        weight: 0.12 + 0.24 * (1 - depth),
        alpha: 0.58 + 0.42 * depth,
      });
    }
  }

  dots.sort((a, b) => a.z - b.z);
  return { dots };
}

const SIZE_PX: Record<'sm' | 'md' | 'lg', number> = {
  sm: 22,
  md: 28,
  lg: 36,
};

/**
 * 3D dotted orbital thinking indicator powered by plain 2D canvas fills.
 * Zero inline styles, theme-aware via computed `--accent` / `--ink`, and
 * true 0fps hibernation when offscreen, hidden, blurred, or reduced-motion.
 */
export function ThinkingOrbCanvas({
  size = 'sm',
  paused = false,
  className,
  ariaLabel = 'Thinking',
}: {
  size?: 'sm' | 'md' | 'lg';
  paused?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const px = SIZE_PX[size];

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(px * dpr);
    canvas.height = Math.round(px * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = themePalette((cs) => ({
      accent: cs.getPropertyValue('--accent').trim() || '#1c6258',
      ink: cs.getPropertyValue('--ink').trim() || '#241e17',
    }));

    const draw = (tSec: number) => {
      const { accent, ink } = palette();
      const frame = computeOrbitFrame(px, tSec);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, px, px);

      for (const d of frame.dots) {
        ctx.globalAlpha = d.alpha;
        ctx.fillStyle = d.weight < 0.45 ? accent : ink;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    if (isMotionReduced() || paused) draw(0.75);
    if (paused) return;

    const task = createFrameTask(canvas, (now) => {
      draw(now / 1000);
      return true;
    });
    task.request();
    return task.dispose;
  }, [px, paused]);

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={ariaLabel}
      className={cn(
        'cc-thinking-orb shrink-0',
        size === 'sm' && 'cc-thinking-orb--sm',
        size === 'md' && 'cc-thinking-orb--md',
        size === 'lg' && 'cc-thinking-orb--lg',
        className,
      )}
    />
  );
}
