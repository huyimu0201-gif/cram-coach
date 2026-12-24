import React, { useEffect, useId, useState } from 'react';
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

function createLiquidGlassBlobUrl(width: number, height: number): Promise<string | null> {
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
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve(null);
        return;
      }
      resolve(URL.createObjectURL(blob));
    }, 'image/png');
  });
}

export function LiquidGlassRim({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const filterId = useId().replace(/:/g, '');
  const reduced = useReducedMotion();
  const [mapUrl, setMapUrl] = useState<string | null>(null);

  useEffect(() => {
    if (reduced) return;
    let alive = true;
    let createdUrl: string | null = null;
    createLiquidGlassBlobUrl(120, 44).then((url) => {
      if (!alive) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      createdUrl = url;
      setMapUrl(url);
    });
    return () => {
      alive = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [reduced]);

  return (
    <div className={cn('relative', className)}>
      {mapUrl && !reduced ? (
        <svg className="pointer-events-none absolute size-0 overflow-hidden" aria-hidden="true">
          <defs>
            <filter id={`lg-${filterId}`} x="-5%" y="-5%" width="110%" height="110%">
              <feImage href={mapUrl} result="dispMap" preserveAspectRatio="none" />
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
