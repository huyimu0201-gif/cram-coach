import React, { useEffect, useId, useRef } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

// Ported from liquid-glass-react (MIT) shader-utils.ts
// Generates rounded-rect SDF displacement map via Blob URL (100% compatible with strict CSP img-src 'self' blob:)

interface Vec2 {
  x: number;
  y: number;
}

function smoothStep(a: number, b: number, t: number): number {
  const clamped = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return clamped * clamped * (3 - 2 * clamped);
}

function roundedRectSDF(x: number, y: number, w: number, h: number, r: number): number {
  const qx = Math.abs(x) - w + r;
  const qy = Math.abs(y) - h + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

function createLiquidGlassMap(width: number, height: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      resolve(null);
      return;
    }

    let maxScale = 1;
    const raw: number[] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const uv: Vec2 = { x: x / width, y: y / height };
        const ix = uv.x - 0.5;
        const iy = uv.y - 0.5;
        const dist = roundedRectSDF(ix, iy, 0.34, 0.22, 0.55);
        const disp = smoothStep(0.8, 0, dist - 0.14);
        const scaled = smoothStep(0, 1, disp);
        const px = ix * scaled + 0.5;
        const py = iy * scaled + 0.5;
        const dx = px * width - x;
        const dy = py * height - y;
        maxScale = Math.max(maxScale, Math.abs(dx), Math.abs(dy));
        raw.push(dx, dy);
      }
    }

    const img = ctx.createImageData(width, height);
    const data = img.data;
    let ri = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = raw[ri++];
        const dy = raw[ri++];
        const edge = Math.min(1, Math.min(x, y, width - x - 1, height - y - 1) / 2);
        const r = (dx * edge) / maxScale + 0.5;
        const g = (dy * edge) / maxScale + 0.5;
        const p = (y * width + x) * 4;
        data[p] = Math.max(0, Math.min(255, r * 255));
        data[p + 1] = Math.max(0, Math.min(255, g * 255));
        data[p + 2] = Math.max(0, Math.min(255, g * 255));
        data[p + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    canvas.toBlob(resolve, 'image/png');
  });
}

// All instances use the same dimensions and SDF. Cache the encoded pixels,
// including the in-flight conversion, while keeping URL lifetimes per mount.
let displacementMap: Promise<Blob | null> | undefined;

export function LiquidGlassRim({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const filterId = useId().replace(/:/g, '');
  const reduced = useReducedMotion();
  const image = useRef<SVGFEImageElement>(null);

  useEffect(() => {
    const target = image.current;
    if (reduced || !target) return;
    let alive = true;
    let createdUrl: string | null = null;
    displacementMap ??= createLiquidGlassMap(120, 44);
    displacementMap.then((blob) => {
      if (!alive || !blob) return;
      createdUrl = URL.createObjectURL(blob);
      target.setAttribute('href', createdUrl);
    });
    return () => {
      alive = false;
      if (createdUrl) {
        target.removeAttribute('href');
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [reduced]);

  return (
    <div className={cn('cc-liquid-glass relative', className)}>
      {!reduced ? (
        <svg className="pointer-events-none absolute size-0 overflow-hidden" aria-hidden="true">
          <defs>
            <filter id={`lg-${filterId}`} x="-5%" y="-5%" width="110%" height="110%">
              <feImage ref={image} result="dispMap" preserveAspectRatio="none" />
              <feDisplacementMap
                in="SourceGraphic"
                in2="dispMap"
                scale="6"
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
          </defs>
        </svg>
      ) : null}
      {children}
    </div>
  );
}
