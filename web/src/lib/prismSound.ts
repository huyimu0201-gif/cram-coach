/* NaiWa Coach v4 · Pure Web Audio Micro-Tactile Synthesizer
 * Adapted from Conductor prism-sound.js (recipes: pebble, snap, glint, crystal, uplink).
 * Zero external audio assets; lazy AudioContext unlock; strictly silent when muted/hidden/reduced-motion.
 */

import { getPrismPrefs, isMotionReduced } from './prismMotion';

export type SoundName =
  | 'pebble'
  | 'snap'
  | 'glint'
  | 'crystal'
  | 'uplink'
  | 'checkPass'
  | 'checkMiss'
  | 'flip'
  | 'lock';

let audioCtx: AudioContext | null = null;
let pinkBuf: AudioBuffer | null = null;
let lastPlayed = 0;
let unlocked = false;

function isSoundAllowed(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (document.hidden || isMotionReduced()) return false;
  return getPrismPrefs().soundEnabled;
}

function ensureCtx(): AudioContext | null {
  if (audioCtx) {
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    audioCtx = new AC();
  } catch {
    return null;
  }
  return audioCtx;
}

function getPinkNoise(ctx: AudioContext): AudioBuffer {
  if (pinkBuf && pinkBuf.sampleRate === ctx.sampleRate) return pinkBuf;
  const len = Math.floor(ctx.sampleRate * 0.5);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const out = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
    b6 = white * 0.115926;
  }
  pinkBuf = buf;
  return buf;
}

interface ToneOpts {
  freqFrom: number;
  freqTo?: number;
  rampTime?: number;
  at?: number;
  gain?: number;
  attack?: number;
  decay?: number;
  type?: OscillatorType;
}

function tone(ctx: AudioContext, dest: AudioNode, opts: ToneOpts) {
  const { freqFrom, freqTo, rampTime = 0.04, at = 0, gain = 0.08, attack = 0.002, decay = 0.08, type = 'sine' } = opts;
  const t0 = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqFrom, t0);
  if (freqTo && freqTo !== freqFrom) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqTo), t0 + rampTime);
  }
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(gain, t0 + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  osc.connect(env);
  env.connect(dest);
  osc.start(t0);
  osc.stop(t0 + attack + decay + 0.02);
}

interface NoiseOpts {
  at?: number;
  gain?: number;
  attack?: number;
  decay?: number;
  freqFrom?: number;
  freqTo?: number;
  q?: number;
}

function noiseBurst(ctx: AudioContext, dest: AudioNode, opts: NoiseOpts) {
  const { at = 0, gain = 0.06, attack = 0.001, decay = 0.015, freqFrom = 1200, freqTo = 0, q = 1.0 } = opts;
  const t0 = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = getPinkNoise(ctx);
  const flt = ctx.createBiquadFilter();
  flt.type = 'bandpass';
  flt.Q.setValueAtTime(q, t0);
  flt.frequency.setValueAtTime(freqFrom, t0);
  if (freqTo && freqTo !== freqFrom) {
    flt.frequency.exponentialRampToValueAtTime(Math.max(80, freqTo), t0 + attack + decay);
  }
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(gain, t0 + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  src.connect(flt);
  flt.connect(env);
  env.connect(dest);
  src.start(t0);
  src.stop(t0 + attack + decay + 0.03);
}

const RECIPES: Record<SoundName, (ctx: AudioContext, out: AudioNode) => void> = {
  pebble(a, out) {
    tone(a, out, { freqFrom: 560, freqTo: 380, rampTime: 0.028, gain: 0.11, attack: 0.0015, decay: 0.075 });
    tone(a, out, { freqFrom: 1120, freqTo: 820, rampTime: 0.02, gain: 0.025, attack: 0.0015, decay: 0.03 });
    noiseBurst(a, out, { gain: 0.04, decay: 0.009, freqFrom: 1150, q: 0.8 });
  },
  snap(a, out) {
    tone(a, out, { freqFrom: 500, freqTo: 1400, rampTime: 0.024, gain: 0.03, attack: 0.014, decay: 0.01 });
    noiseBurst(a, out, { at: 0.022, gain: 0.07, attack: 0.0006, decay: 0.006, freqFrom: 1900, q: 1.2 });
    tone(a, out, { freqFrom: 1500, freqTo: 1200, rampTime: 0.006, at: 0.022, gain: 0.055, attack: 0.001, decay: 0.02 });
    tone(a, out, { freqFrom: 659.26, freqTo: 659.26, at: 0.022, gain: 0.075, attack: 0.002, decay: 0.045 });
  },
  glint(a, out) {
    tone(a, out, { freqFrom: 1318.51, freqTo: 1318.51, gain: 0.065, attack: 0.002, decay: 0.36 });
    tone(a, out, { freqFrom: 1975.53, freqTo: 1975.53, at: 0.03, gain: 0.035, attack: 0.002, decay: 0.26 });
    noiseBurst(a, out, { gain: 0.025, attack: 0.03, decay: 0.14, freqFrom: 2500, freqTo: 5400, q: 0.7 });
  },
  crystal(a, out) {
    tone(a, out, { freqFrom: 1174.66, freqTo: 1174.66, gain: 0.068, attack: 0.003, decay: 0.6 });
    tone(a, out, { freqFrom: 1760, freqTo: 1760, at: 0.04, gain: 0.048, attack: 0.003, decay: 0.5 });
    tone(a, out, { freqFrom: 2349.32, freqTo: 2349.32, at: 0.09, gain: 0.034, attack: 0.003, decay: 0.44 });
    tone(a, out, { freqFrom: 1567.98, freqTo: 1567.98, at: 0.16, gain: 0.026, attack: 0.003, decay: 0.34 });
  },
  uplink(a, out) {
    noiseBurst(a, out, { gain: 0.05, attack: 0.11, decay: 0.08, freqFrom: 600, freqTo: 2000, q: 0.85 });
    tone(a, out, { freqFrom: 1174.66, freqTo: 1318.51, rampTime: 0.14, at: 0.13, gain: 0.065, attack: 0.002, decay: 0.34 });
  },
  checkPass(a, out) {
    tone(a, out, { freqFrom: 659.25, freqTo: 659.25, gain: 0.072, attack: 0.002, decay: 0.16 });
    tone(a, out, { freqFrom: 987.77, freqTo: 987.77, at: 0.055, gain: 0.064, attack: 0.002, decay: 0.28 });
    noiseBurst(a, out, { at: 0.01, gain: 0.02, attack: 0.005, decay: 0.05, freqFrom: 2600, freqTo: 4200, q: 0.9 });
  },
  checkMiss(a, out) {
    tone(a, out, { freqFrom: 310, freqTo: 210, rampTime: 0.09, gain: 0.095, attack: 0.002, decay: 0.14, type: 'triangle' });
    noiseBurst(a, out, { gain: 0.032, decay: 0.018, freqFrom: 680, q: 1.1 });
  },
  flip(a, out) {
    noiseBurst(a, out, { gain: 0.048, attack: 0.008, decay: 0.065, freqFrom: 900, freqTo: 2200, q: 0.75 });
    tone(a, out, { freqFrom: 420, freqTo: 580, rampTime: 0.04, gain: 0.032, attack: 0.003, decay: 0.05 });
  },
  lock(a, out) {
    tone(a, out, { freqFrom: 440, freqTo: 330, rampTime: 0.05, gain: 0.085, attack: 0.002, decay: 0.09, type: 'triangle' });
    tone(a, out, { freqFrom: 329.63, freqTo: 261.63, rampTime: 0.07, at: 0.08, gain: 0.078, attack: 0.002, decay: 0.14, type: 'triangle' });
    noiseBurst(a, out, { at: 0.075, gain: 0.038, decay: 0.012, freqFrom: 1400, q: 1.3 });
  },
};

export function playSound(name: SoundName, force = false) {
  if (!isSoundAllowed()) return;
  const now = performance.now();
  if (!force && now - lastPlayed < 38) return;
  const fn = RECIPES[name];
  if (!fn) return;
  const ctx = ensureCtx();
  if (!ctx || ctx.state !== 'running') return;
  lastPlayed = now;
  try {
    const master = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 6800;
    master.gain.value = 0.16;
    filter.connect(master);
    master.connect(ctx.destination);
    fn(ctx, filter);
  } catch {
    // Ignore transient audio scheduling issues
  }
}

export function initPrismSound(): () => void {
  if (typeof window === 'undefined' || unlocked) return () => {};
  const unlock = () => {
    if (!isSoundAllowed()) return;
    const ctx = ensureCtx();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (ctx && ctx.state === 'running') {
      unlocked = true;
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true, capture: true });
  window.addEventListener('keydown', unlock, { passive: true, capture: true });
  return () => {
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('keydown', unlock, true);
  };
}
