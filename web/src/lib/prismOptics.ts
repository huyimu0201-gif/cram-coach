/* NaiWa Coach v5 · Liquid-Glass Bevel Refraction, Perimeter Sweep & Specular Rim Engine
 * Strictly CSP-compliant: uses Blob URLs (img-src 'self' blob:), zero inline styles, zero data: URLs.
 */

import { useEffect, type RefObject } from 'react';
import { createFrameTask } from './frameClock';
import {
  getPrismPrefs,
  isMotionReduced,
  isWindowBlurred,
  prefersReducedTransparency,
  subscribePrismPrefs,
} from './prismMotion';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FILTER_ID = 'cc-prism-lens';
const DEFS_ID = 'cc-prism-lens-defs';

/** Canvas effects need concrete colors only when their theme changes. */
export function themePalette<T>(read: (style: CSSStyleDeclaration) => T) {
  let theme: string | null = null;
  let palette: T;
  return () => {
    const root = document.documentElement;
    const next = root.dataset.theme ?? '';
    if (next !== theme) {
      palette = read(getComputedStyle(root));
      theme = next;
    }
    return palette;
  };
}

function smoothStep(a: number, b: number, t: number): number {
  const x = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}

/**
 * Generates a rounded-rect bevel normal map with a completely neutral interior
 * so liquid-glass refraction bends only the rim while keeping text razor-sharp.
 */
function buildLensMapBlob(w: number, h: number, radius: number): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const scale = Math.min(1, 320 / Math.max(1, w), 112 / Math.max(1, h));
    const width = Math.max(4, Math.round(w * scale));
    const height = Math.max(4, Math.round(h * scale));
    const cv = document.createElement('canvas');
    cv.width = width;
    cv.height = height;
    const ctx = cv.getContext('2d');
    if (!ctx) {
      resolve(null);
      return;
    }

    const img = ctx.createImageData(width, height);
    const rgba = img.data;
    const r = Math.max(1, Math.min(radius, w / 2, h / 2));
    const bevel = Math.min(18, r * 0.9, h * 0.28);

    for (let row = 0, i = 0; row < height; row++) {
      const y = ((row + 0.5) * h) / height - h / 2;
      const dy = Math.abs(y) - h / 2 + r;
      const edgeY = Math.min(row, height - row - 1);
      for (let col = 0; col < width; col++, i += 4) {
        const x = ((col + 0.5) * w) / width - w / 2;
        const dx = Math.abs(x) - w / 2 + r;
        const u = Math.max(0, dx);
        const v = Math.max(0, dy);
        const d = Math.hypot(u, v);
        const depth = r - d - Math.min(Math.max(dx, dy), 0);
        const f = smoothStep(0, 1, depth / Math.max(0.5, bevel));
        const edgeX = Math.min(col, width - col - 1);
        const edgeSmooth = Math.min(1, Math.min(edgeX, edgeY) / 2);
        const bend = 112 * (1 - f) * (1 - f) * edgeSmooth;
        rgba[i] = Math.max(
          0,
          Math.min(255, Math.round(128 - Math.sign(x) * bend * (d ? u / d : +(dx >= dy)))),
        );
        rgba[i + 1] = Math.max(
          0,
          Math.min(255, Math.round(128 - Math.sign(y) * bend * (d ? v / d : +(dy > dx)))),
        );
        rgba[i + 2] = 128;
        rgba[i + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    cv.toBlob((blob) => {
      cv.width = 0;
      cv.height = 0;
      if (!blob) {
        resolve(null);
        return;
      }
      resolve(URL.createObjectURL(blob));
    }, 'image/png');
  });
}

let opticsInitialized = false;
let lensSvgEl: SVGSVGElement | null = null;
let lensBlobUrl: string | null = null;
let lensBuilding = false;

function markRefractTargets(ready: boolean) {
  if (typeof document === 'undefined') return;
  // One shared SVG normal map also covers surfaces mounted after initialization.
  const root = document.documentElement;
  if (ready) root.dataset.prismLens = 'ready';
  else delete root.dataset.prismLens;
}

function mountLensSvg(blobUrl: string) {
  const existing = document.getElementById(DEFS_ID);
  if (existing) existing.remove();

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.id = DEFS_ID;
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'prism-svg-defs');

  const defs = document.createElementNS(SVG_NS, 'defs');
  const filter = document.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', FILTER_ID);
  filter.setAttribute('x', '0%');
  filter.setAttribute('y', '0%');
  filter.setAttribute('width', '100%');
  filter.setAttribute('height', '100%');
  filter.setAttribute('color-interpolation-filters', 'sRGB');

  const feImg = document.createElementNS(SVG_NS, 'feImage');
  feImg.setAttribute('preserveAspectRatio', 'none');
  feImg.setAttribute('x', '0%');
  feImg.setAttribute('y', '0%');
  feImg.setAttribute('width', '100%');
  feImg.setAttribute('height', '100%');
  feImg.setAttribute('result', 'normal');
  feImg.setAttribute('href', blobUrl);

  const feDisp = document.createElementNS(SVG_NS, 'feDisplacementMap');
  feDisp.setAttribute('in', 'SourceGraphic');
  feDisp.setAttribute('in2', 'normal');
  feDisp.setAttribute('xChannelSelector', 'R');
  feDisp.setAttribute('yChannelSelector', 'G');
  feDisp.setAttribute('scale', '11');

  filter.append(feImg, feDisp);
  defs.append(filter);
  svg.append(defs);
  document.body.append(svg);
  lensSvgEl = svg;
}

function syncOpticsState() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const prefs = getPrismPrefs();
  const root = document.documentElement;
  const allowed =
    prefs.glassRefraction && !prefersReducedTransparency() && prefs.motion !== 'off';

  if (!allowed) {
    delete root.dataset.prismGlass;
    markRefractTargets(false);
    return;
  }

  root.dataset.prismGlass = '1';
  const supportsSvgBackdrop = Boolean(
    window.CSS?.supports?.('backdrop-filter', `url("#${FILTER_ID}")`),
  );
  if (!supportsSvgBackdrop) return;

  if (lensBlobUrl && lensSvgEl?.isConnected) {
    markRefractTargets(true);
    return;
  }

  if (lensBuilding) return;
  lensBuilding = true;
  buildLensMapBlob(560, 72, 34).then((url) => {
    lensBuilding = false;
    if (!opticsInitialized) {
      if (url) URL.revokeObjectURL(url);
      return;
    }
    if (!url) return;
    if (lensBlobUrl) URL.revokeObjectURL(lensBlobUrl);
    lensBlobUrl = url;
    mountLensSvg(url);
    const cur = getPrismPrefs();
    if (cur.glassRefraction && !prefersReducedTransparency() && cur.motion !== 'off') {
      markRefractTargets(true);
    }
  });
}

export function initPrismOptics(): () => void {
  if (typeof window === 'undefined' || opticsInitialized) return () => {};
  opticsInitialized = true;
  syncOpticsState();
  const unsub = subscribePrismPrefs(() => syncOpticsState());

  return () => {
    opticsInitialized = false;
    unsub();
    if (lensSvgEl) {
      lensSvgEl.remove();
      lensSvgEl = null;
    }
    if (lensBlobUrl) {
      URL.revokeObjectURL(lensBlobUrl);
      lensBlobUrl = null;
    }
    delete document.documentElement.dataset.prismGlass;
    markRefractTargets(false);
  };
}

/**
 * Triggers a refined 4-layer SVG perimeter light sweep around a target host element
 * (e.g. Dynamic Island completion or card milestone). Strictly CSP-safe.
 */
export function triggerPrismSweep(
  hostEl: HTMLElement | null | undefined,
  tone: 'accent' | 'good' | 'warn' = 'good',
) {
  if (!hostEl || !hostEl.isConnected || isMotionReduced() || isWindowBlurred()) return;
  const w = Math.max(24, hostEl.offsetWidth);
  const h = Math.max(24, hostEl.offsetHeight);
  const rx = Math.min(w / 2, h / 2, parseFloat(getComputedStyle(hostEl).borderTopLeftRadius) || 24);

  hostEl.querySelectorAll(':scope > .prism-task-flow').forEach((n) => n.remove());

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'prism-task-flow');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset.tone = tone;

  for (let i = 0; i < 4; i++) {
    const r = document.createElementNS(SVG_NS, 'rect');
    r.setAttribute('x', '1');
    r.setAttribute('y', '1');
    r.setAttribute('width', String(Math.max(2, w - 2)));
    r.setAttribute('height', String(Math.max(2, h - 2)));
    r.setAttribute('rx', String(rx));
    r.setAttribute('ry', String(rx));
    r.setAttribute('pathLength', '1000');
    svg.appendChild(r);
  }
  hostEl.appendChild(svg);

  const dur = 920;
  try {
    svg.animate(
      [
        { opacity: 0 },
        { opacity: 1, offset: 0.14 },
        { opacity: 1, offset: 0.8 },
        { opacity: 0 },
      ],
      { duration: dur, easing: 'ease-out', fill: 'forwards' },
    );
  } catch {
    // ignore WAAPI errors in older engines
  }

  window.setTimeout(() => {
    svg.remove();
  }, dur + 80);
}

/** A fixed mask clips a translated highlight without repainting the shell. */
export function usePrismRim(ref: RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    const host = ref.current;
    if (!host || !enabled) return;
    const rim = document.createElement('span');
    rim.className = 'prism-rim-cv';
    rim.setAttribute('aria-hidden', 'true');
    const light = document.createElement('span');
    rim.append(light);
    host.append(rim);

    let x = 0;
    let y = 0;
    let rect: DOMRect;
    const clear = () => { rim.style.opacity = ''; };
    const task = createFrameTask(host, () => {
      light.style.transform = `translate3d(${x - rect.left}px, ${y - rect.top}px, 0)`;
      rim.style.opacity = '0.9';
    }, {
      measure: () => { rect = host.getBoundingClientRect(); },
      suspend: clear,
    });
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || prefersReducedTransparency()) return;
      x = event.clientX;
      y = event.clientY;
      task.request();
    };
    const leave = () => {
      task.cancel();
      clear();
    };
    host.addEventListener('pointermove', move, { passive: true });
    host.addEventListener('pointerleave', leave);
    return () => {
      task.dispose();
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
      rim.remove();
    };
  }, [ref, enabled]);
}
