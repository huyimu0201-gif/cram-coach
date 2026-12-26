/* NaiWa Coach v4 · Second-Order Damped Spring Motion Engine & Hibernation Controller
 * Adapted from Conductor prism-motion.js — strictly CSP-compliant (CSSOM setProperty only).
 */

import { useEffect, useState } from 'react';
import type { MotionTier } from './types';

export interface PrismPrefs {
  motion: MotionTier;
  soundEnabled: boolean;
  glassRefraction: boolean;
}

const STORAGE_KEY = 'cc_prism_prefs_v4';
const DEFAULTS: PrismPrefs = {
  motion: 'standard',
  soundEnabled: false,
  glassRefraction: false,
};

export interface SpringSpec {
  stiffness: number;
  damping: number;
  mass: number;
}

export const SPRING_PRESETS: Record<
  'snappy' | 'bouncy' | 'default' | 'gentle' | 'micro' | 'indicator',
  SpringSpec
> = {
  snappy: { stiffness: 420, damping: 30, mass: 0.9 },
  bouncy: { stiffness: 380, damping: 20, mass: 1.0 },
  default: { stiffness: 380, damping: 26, mass: 1.0 },
  gentle: { stiffness: 260, damping: 26, mass: 1.05 },
  micro: { stiffness: 440, damping: 24, mass: 0.85 },
  indicator: { stiffness: 430, damping: 32, mass: 0.9 },
};

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const springCache = new Map<string, { easing: string; durationMs: number }>();

const supportsLinear = (() => {
  try {
    return typeof window !== 'undefined' && Boolean(window.CSS?.supports?.('animation-timing-function', 'linear(0, 1)'));
  } catch {
    return false;
  }
})();

export function solveSpring(
  preset: keyof typeof SPRING_PRESETS | SpringSpec,
): { easing: string; durationMs: number } {
  const spec = typeof preset === 'string' ? SPRING_PRESETS[preset] : preset;
  const k = clamp(spec.stiffness, 20, 3000);
  const c = clamp(spec.damping, 1, 400);
  const m = clamp(spec.mass, 0.05, 20);
  const n = 36;
  const key = `${k}|${c}|${m}`;
  const cached = springCache.get(key);
  if (cached) return cached;

  const w0 = Math.sqrt(k / m);
  const z = c / (2 * Math.sqrt(k * m));
  let pos: (t: number) => number;
  let vel: (t: number) => number;

  if (z < 1 - 1e-5) {
    const wd = w0 * Math.sqrt(1 - z * z);
    const b = -z * w0 / wd;
    pos = (t) => (t <= 0 ? 0 : 1 + Math.exp(-z * w0 * t) * (-Math.cos(wd * t) + b * Math.sin(wd * t)));
    vel = (t) => {
      if (t <= 0) return 0;
      const cv = Math.cos(wd * t);
      const sv = Math.sin(wd * t);
      return Math.exp(-z * w0 * t) * (-z * w0 * (-cv + b * sv) + wd * sv + b * wd * cv);
    };
  } else if (z > 1 + 1e-5) {
    const g = w0 * Math.sqrt(z * z - 1);
    const r1 = -z * w0 + g;
    const r2 = -z * w0 - g;
    const c1 = r2 / (2 * g);
    const c2 = -1 - c1;
    pos = (t) => (t <= 0 ? 0 : 1 + c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t));
    vel = (t) => (t <= 0 ? 0 : c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t));
  } else {
    const b = -w0;
    pos = (t) => (t <= 0 ? 0 : 1 + Math.exp(-w0 * t) * (-1 + b * t));
    vel = (t) => (t <= 0 ? 0 : Math.exp(-w0 * t) * (-w0 * (-1 + b * t) + b));
  }

  const dt = 1 / 240;
  let endT = 0.08;
  for (let t = dt; t <= 2.4; t += dt) {
    if (Math.abs(1 - pos(t)) > 0.001 || Math.abs(vel(t)) > 0.001) {
      endT = t;
    }
  }
  const sec = clamp(endT + dt, 0.08, 2.4);
  const samples = new Array<number>(n);
  samples[0] = 0;
  for (let i = 1; i < n - 1; i++) {
    samples[i] = Number(pos((i / (n - 1)) * sec).toFixed(4));
  }
  samples[n - 1] = 1;
  const easing = supportsLinear ? `linear(${samples.join(', ')})` : 'cubic-bezier(0.22, 1.22, 0.36, 1)';
  const res = { easing, durationMs: Math.round(sec * 1000) };
  springCache.set(key, res);
  return res;
}

function loadPrefs(): PrismPrefs {
  if (typeof window === 'undefined') return { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<PrismPrefs>;
    const motion: MotionTier =
      parsed.motion === 'standard' || parsed.motion === 'subtle' || parsed.motion === 'off'
        ? parsed.motion
        : DEFAULTS.motion;
    const soundEnabled =
      typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : DEFAULTS.soundEnabled;
    const glassRefraction =
      typeof parsed.glassRefraction === 'boolean'
        ? parsed.glassRefraction
        : DEFAULTS.glassRefraction;
    return { motion, soundEnabled, glassRefraction };
  } catch {
    return { ...DEFAULTS };
  }
}

let currentPrefs: PrismPrefs = loadPrefs();
const listeners = new Set<(prefs: PrismPrefs) => void>();
let initialized = false;
let reducedMql: MediaQueryList | null = null;
let reducedTransMql: MediaQueryList | null = null;

export function isMotionReduced(): boolean {
  if (typeof window === 'undefined') return false;
  if (currentPrefs.motion === 'off') return true;
  return Boolean(reducedMql?.matches ?? window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

export function prefersReducedTransparency(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    reducedTransMql?.matches ??
      window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches,
  );
}

export function isWindowBlurred(): boolean {
  if (typeof document === 'undefined') return false;
  return document.hidden || (document.hasFocus ? !document.hasFocus() : false);
}

export function getMotionTransition(
  preset: 'snappy' | 'bouncy' | 'gentle' | 'micro',
  motion: MotionTier,
  osReduced = false,
) {
  if (osReduced || motion === 'off') {
    return { duration: 0 };
  }
  if (motion === 'subtle') {
    return { duration: 0.15, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] };
  }
  const spec = SPRING_PRESETS[preset];
  return {
    type: 'spring' as const,
    stiffness: spec.stiffness,
    damping: spec.damping,
    mass: spec.mass,
  };
}

const animSlots = new WeakMap<Element, Map<string, Animation>>();

export function springAnimate(
  el: Element | null | undefined,
  keyframes: Keyframe[] | PropertyIndexedKeyframes,
  opts: {
    preset?: keyof typeof SPRING_PRESETS;
    slot?: string;
    delay?: number;
    durationMs?: number;
    fill?: FillMode;
  } = {},
): { finished: Promise<unknown>; cancel: () => void } {
  if (!el || typeof el.animate !== 'function' || isMotionReduced() || isWindowBlurred()) {
    return { finished: Promise.resolve(), cancel() {} };
  }
  const slot = opts.slot || 'default';
  let map = animSlots.get(el);
  if (!map) {
    map = new Map();
    animSlots.set(el, map);
  }
  const prev = map.get(slot);
  if (prev) {
    try {
      prev.cancel();
    } catch {
      // ignore
    }
  }
  const solved = solveSpring(opts.preset || 'snappy');
  const subtle = currentPrefs.motion === 'subtle';
  const duration = subtle ? Math.min(150, solved.durationMs) : opts.durationMs || solved.durationMs;
  const easing = subtle ? 'ease-out' : solved.easing;
  try {
    const anim = el.animate(keyframes, {
      duration,
      delay: opts.delay || 0,
      easing,
      fill: opts.fill || 'none',
    });
    map.set(slot, anim);
    anim.finished.then(
      () => {
        if (map?.get(slot) === anim) map.delete(slot);
      },
      () => {},
    );
    return {
      finished: anim.finished,
      cancel: () => {
        try {
          anim.cancel();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return { finished: Promise.resolve(), cancel() {} };
  }
}

function applyRootMotionState() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const osReduced = Boolean(reducedMql?.matches);
  const osReducedTrans = Boolean(reducedTransMql?.matches);
  const effective: MotionTier = osReduced ? 'off' : currentPrefs.motion;
  root.dataset.prismMotion = effective;
  root.dataset.prismSound = currentPrefs.soundEnabled ? '1' : '0';
  if (osReducedTrans) {
    root.dataset.prismReducedTrans = '1';
  } else {
    delete root.dataset.prismReducedTrans;
  }

  const names = ['snappy', 'bouncy', 'gentle', 'micro', 'indicator'] as const;
  for (const name of names) {
    const s = solveSpring(name);
    const dur = effective === 'off' ? 0 : effective === 'subtle' ? Math.min(180, s.durationMs) : s.durationMs;
    const ease = effective === 'off' ? 'linear' : effective === 'subtle' ? 'cubic-bezier(0.22, 1, 0.36, 1)' : s.easing;
    root.style.setProperty(`--prism-spring-${name}`, ease);
    root.style.setProperty(`--prism-dur-${name}`, `${dur}ms`);
  }
}

function emitPrefs() {
  applyRootMotionState();
  const snap = { ...currentPrefs };
  for (const fn of listeners) {
    try {
      fn(snap);
    } catch {
      // Isolate listener errors
    }
  }
}

export function getPrismPrefs(): PrismPrefs {
  return { ...currentPrefs };
}

export function setPrismPrefs(patch: Partial<PrismPrefs>): PrismPrefs {
  let changed = false;
  if (patch.motion && patch.motion !== currentPrefs.motion) {
    currentPrefs.motion = patch.motion;
    changed = true;
  }
  if (typeof patch.soundEnabled === 'boolean' && patch.soundEnabled !== currentPrefs.soundEnabled) {
    currentPrefs.soundEnabled = patch.soundEnabled;
    changed = true;
  }
  if (
    typeof patch.glassRefraction === 'boolean' &&
    patch.glassRefraction !== currentPrefs.glassRefraction
  ) {
    currentPrefs.glassRefraction = patch.glassRefraction;
    changed = true;
  }
  if (changed) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(currentPrefs));
    } catch {
      // Ignore storage quota issues
    }
    emitPrefs();
  }
  return { ...currentPrefs };
}

export function subscribePrismPrefs(fn: (prefs: PrismPrefs) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function initPrismMotion(): () => void {
  if (typeof window === 'undefined' || initialized) return () => {};
  initialized = true;
  reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
  reducedTransMql = window.matchMedia('(prefers-reduced-transparency: reduce)');

  const updateBlur = () => {
    const root = document.documentElement;
    if (document.hidden || (document.hasFocus && !document.hasFocus())) {
      root.dataset.prismWinBlur = '1';
    } else {
      delete root.dataset.prismWinBlur;
    }
  };

  const onReducedChange = () => emitPrefs();
  const onBlur = () => {
    document.documentElement.dataset.prismWinBlur = '1';
  };
  const onFocus = () => updateBlur();

  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', updateBlur);
  reducedMql.addEventListener('change', onReducedChange);
  reducedTransMql.addEventListener('change', onReducedChange);

  applyRootMotionState();
  updateBlur();

  return () => {
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', updateBlur);
    reducedMql?.removeEventListener('change', onReducedChange);
    reducedTransMql?.removeEventListener('change', onReducedChange);
    initialized = false;
  };
}

export function usePrismPrefs(): [PrismPrefs, (patch: Partial<PrismPrefs>) => void] {
  const [prefs, setPrefs] = useState<PrismPrefs>(() => getPrismPrefs());
  useEffect(() => subscribePrismPrefs(setPrefs), []);
  return [prefs, setPrismPrefs];
}
