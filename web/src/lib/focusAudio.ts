import { createStore } from './workspaceStore';

export type FocusSound = 'rain' | 'brown' | 'soft';
export type FocusMinutes = 25 | 50;
type FocusState = { minutes: FocusMinutes; remaining: number; status: 'idle' | 'running' | 'paused' | 'done' };

const FADE_SECONDS = 0.4;
const BED_LOOP_SECONDS = 8;
const TEXTURE_LOOP_SECONDS = 10;
const MASTER_LOWPASS_HZ = 2800;

/** A deadline, not a tick counter, keeps background tabs in sync. No global React subscriptions. */
export function createFocusTimer(now: () => number = Date.now) {
  const store = createStore<FocusState>({ minutes: 25, remaining: 1500, status: 'idle' });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let deadline = 0;
  let remainingMs = 0;

  function tick() {
    clearTimeout(timeout);
    const current = store.get();
    if (current.status !== 'running') return;
    remainingMs = Math.max(0, deadline - now());
    const remaining = Math.ceil(remainingMs / 1000);
    if (remainingMs) timeout = setTimeout(tick, remainingMs % 1000 || 1000);
    if (remaining !== current.remaining)
      store.set({ ...current, remaining, status: remaining ? 'running' : 'done' });
  }

  function run(minutes: FocusMinutes, duration: number) {
    deadline = now() + duration;
    store.set({ minutes, remaining: Math.ceil(duration / 1000), status: 'running' });
    tick();
  }

  return {
    store, tick,
    start(minutes: FocusMinutes = 25) { run(minutes, minutes * 60_000); },
    pause() {
      tick();
      const current = store.get();
      if (current.status !== 'running') return;
      clearTimeout(timeout);
      store.set({ ...current, status: 'paused' });
    },
    resume() {
      const current = store.get();
      if (current.status === 'paused') run(current.minutes, remainingMs);
    },
    stop() {
      clearTimeout(timeout);
      const { minutes } = store.get();
      store.set({ minutes, remaining: minutes * 60, status: 'idle' });
    },
  };
}
export const focusTimer = createFocusTimer();

/** True Paul Kellet 7-pole pink noise filter (-3 dB/octave warm spectrum). */
function createPinkGenerator() {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  return (white: number) => {
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;
    return pink;
  };
}

/** Sample-rate-invariant leaky-integrated brown noise (-6 dB/octave velvet rumble). */
function createBrownGenerator(rate: number, cornerHz = 16) {
  const safeRate = Math.max(8000, rate);
  const decay = Math.exp((-2 * Math.PI * cornerHz) / safeRate);
  const step = (1 - decay) * Math.sqrt(safeRate / (2 * Math.PI * cornerHz)) * 0.52;
  let state = 0;
  return (white: number) => {
    state = state * decay + white * step;
    if (state > 1.5) state = 1.5;
    else if (state < -1.5) state = -1.5;
    return state;
  };
}

/** Robert Bristow-Johnson 2nd-order biquad filter for smooth frequency shaping. */
function createBiquad(kind: 'lowpass' | 'bandpass', freqHz: number, q: number, rate: number) {
  const safeRate = Math.max(8000, rate);
  const clampedFreq = Math.max(20, Math.min(safeRate * 0.45, freqHz));
  const w0 = (2 * Math.PI * clampedFreq) / safeRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.2, q));

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  if (kind === 'lowpass') {
    b0 = (1 - cosW0) * 0.5;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) * 0.5;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }
  const a0 = 1 + alpha;
  const a1 = -2 * cosW0;
  const a2 = 1 - alpha;

  const nb0 = b0 / a0;
  const nb1 = b1 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  return (x0: number) => {
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    return y0;
  };
}

/** Sparse, very-low-volume, heavily-damped raindrop envelope (zero sharp impulses). */
function createSoftRaindrops(rate: number) {
  const safeRate = Math.max(8000, rate);
  const attackSamples = Math.max(12, Math.floor(0.006 * safeRate));
  const triggerProb = 3.2 / safeRate;

  let active = false;
  let age = 0;
  let decay = 0.999;
  let amp = 0;
  let phase = 0;
  let phaseInc = 0;

  return (random: () => number) => {
    if (!active && random() < triggerProb) {
      active = true;
      age = 0;
      const decaySec = 0.028 + random() * 0.026;
      decay = Math.exp(-1 / (decaySec * safeRate));
      amp = 0.022 + random() * 0.028;
      const freq = 520 + random() * 540;
      phase = 0;
      phaseInc = (2 * Math.PI * freq) / safeRate;
    }
    if (!active) return 0;

    age++;
    phase += phaseInc;
    // Smooth raised-sine attack prevents any percussive click, followed by damped decay
    const env = age < attackSamples
      ? Math.sin((age / attackSamples) * Math.PI * 0.5)
      : Math.pow(decay, age - attackSamples);
    if (env < 0.001) {
      active = false;
      return 0;
    }
    return Math.sin(phase) * env * amp;
  };
}

function softClip(value: number) {
  return Math.tanh(value);
}

/** Apply equal-power head/tail crossfade on a synthesized buffer for seamless looping. */
function synthesizeWithLoop(
  samples: Float32Array,
  rate: number,
  sampleAt: (index: number) => number,
) {
  const len = samples.length;
  if (len === 0) return;

  const isLoopBuffer = len >= rate * 2;
  if (!isLoopBuffer) {
    const edgeSamples = Math.max(1, 0.005 * rate);
    for (let i = 0; i < len; i++) {
      const fade = Math.min(1, Math.min(i, len - 1 - i) / edgeSamples);
      samples[i] = fade * Math.max(-1, Math.min(1, sampleAt(i)));
    }
    return;
  }

  // Warm up recursive filters briefly before capturing loop body
  const warmup = Math.min(2048, Math.floor(rate * 0.05));
  for (let i = 0; i < warmup; i++) sampleAt(i);

  const xfade = Math.min(Math.floor(0.75 * rate), Math.floor(len / 4));
  for (let i = 0; i < len; i++) {
    samples[i] = Math.max(-1, Math.min(1, sampleAt(i)));
  }
  // Equal-power overlap-add of the continuation tail into the head eliminates loop clicks
  for (let i = 0; i < xfade; i++) {
    const tail = Math.max(-1, Math.min(1, sampleAt(len + i)));
    const t = i / xfade;
    const headWeight = Math.sin(t * Math.PI * 0.5);
    const tailWeight = Math.cos(t * Math.PI * 0.5);
    samples[i] = Math.max(-1, Math.min(1, samples[i] * headWeight + tail * tailWeight));
  }
}

/** Synthesize a single-layer looping noise bed (brown or pink) for dual-layer Web Audio playback. */
function synthesizeLayerBuffer(
  layer: 'rain-bed' | 'rain-threads' | 'brown-bed' | 'soft-pink',
  samples: Float32Array,
  rate: number,
  random = Math.random,
) {
  const pink = createPinkGenerator();
  const brown = createBrownGenerator(rate, layer === 'brown-bed' ? 14 : 18);
  const bedLp = createBiquad('lowpass', layer === 'rain-bed' ? 350 : 380, 0.707, rate);
  const threadBp = createBiquad('bandpass', 900, 1.05, rate);
  const threadCut1 = createBiquad('lowpass', 2600, 0.707, rate);
  const threadCut2 = createBiquad('lowpass', 2600, 0.707, rate);
  const softLp = createBiquad('lowpass', 2400, 0.707, rate);
  const drops = createSoftRaindrops(rate);

  synthesizeWithLoop(samples, rate, () => {
    const white = 2 * random() - 1;
    if (layer === 'rain-bed') {
      return softClip(bedLp(brown(white)) * 0.78);
    }
    if (layer === 'rain-threads') {
      const p = pink(white);
      const mid = threadBp(p) * 1.15 + p * 0.14;
      const drop = drops(random);
      return softClip(threadCut2(threadCut1(mid + drop)) * 0.65);
    }
    if (layer === 'brown-bed') {
      return softClip(bedLp(brown(white)) * 0.85);
    }
    // soft-pink: warm Paul Kellet pink + touch of brown body, gently rolled off <= 2.4kHz
    const warm = pink(white) * 0.72 + brown(white) * 0.18;
    return softClip(softLp(warm) * 0.75);
  });
}

export function synthesizeNoise(mode: FocusSound, samples: Float32Array, rate: number, random = Math.random) {
  const safeRate = Math.max(8000, rate);
  const pink = createPinkGenerator();
  const brown = createBrownGenerator(safeRate, mode === 'brown' ? 14 : 18);

  // Rain: 350Hz LP brown bed + 650-1200Hz BP pink threads + steep 4th-order 2.6kHz high-cut (<2.8kHz)
  const rainBedLp = createBiquad('lowpass', 350, 0.707, safeRate);
  const rainMidBp = createBiquad('bandpass', 900, 1.05, safeRate);
  const rainCut1 = createBiquad('lowpass', 2600, 0.707, safeRate);
  const rainCut2 = createBiquad('lowpass', 2600, 0.707, safeRate);
  const drops = createSoftRaindrops(safeRate);

  // Brown & Soft: warm roll-off strictly <= 3.2kHz
  const brownLp = createBiquad('lowpass', 380, 0.707, safeRate);
  const softLp = createBiquad('lowpass', 2400, 0.707, safeRate);

  const lfoRate = mode === 'rain' ? 0.08 : 0.05;
  const twoPi = 2 * Math.PI;

  synthesizeWithLoop(samples, safeRate, (i) => {
    const white = 2 * random() - 1;
    const t = i / safeRate;

    if (mode === 'brown') {
      const swell = 0.94 + 0.06 * Math.sin(twoPi * lfoRate * t);
      return softClip(brownLp(brown(white)) * 0.86 * swell);
    }

    if (mode === 'soft') {
      const swell = 0.96 + 0.04 * Math.sin(twoPi * lfoRate * t);
      const body = pink(white) * 0.68 + brown(white) * 0.16;
      return softClip(softLp(body) * 0.72 * swell);
    }

    // Rain: warm low rain-curtain bed + gentle mid rain threads + slow 0.08Hz swell + soft damped drops
    const swell = 0.84 + 0.16 * Math.sin(twoPi * lfoRate * t);
    const bed = rainBedLp(brown(white)) * 0.46;
    const p = pink(white);
    const threads = rainCut2(rainCut1((rainMidBp(p) * 1.1 + p * 0.12) * swell + drops(random))) * 0.54;
    return softClip(bed + threads);
  });
}

type ActiveGraph = {
  ctx: AudioContext;
  gain: GainNode;
  stopNodes: Array<() => void>;
  disconnectNodes: Array<() => void>;
  started: boolean;
};

function clampVolume(volume: number) {
  return Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
}

function canUseRichWebAudio(ctx: AudioContext): boolean {
  return (
    typeof ctx.createBiquadFilter === 'function' &&
    typeof ctx.createOscillator === 'function' &&
    typeof ctx.currentTime === 'number'
  );
}

function canRampGain(ctx: AudioContext, gain: GainNode): boolean {
  return (
    typeof ctx.currentTime === 'number' &&
    typeof gain.gain.cancelScheduledValues === 'function' &&
    typeof gain.gain.setValueAtTime === 'function' &&
    typeof gain.gain.linearRampToValueAtTime === 'function'
  );
}

function teardownGraph(graph: ActiveGraph) {
  for (const fn of graph.stopNodes) {
    try { fn(); } catch { /* ignore */ }
  }
  for (const fn of graph.disconnectNodes) {
    try { fn(); } catch { /* ignore */ }
  }
  if (graph.ctx.state !== 'closed') void graph.ctx.close().catch(() => {});
}

/** Start only from a user gesture. Creation/import is silent, even in non-browser runtimes. */
export function createFocusAudio(makeContext = () => new AudioContext()) {
  let active: ActiveGraph | undefined;
  let pendingCtx: AudioContext | undefined;

  function stop() {
    if (pendingCtx) {
      const closing = pendingCtx;
      pendingCtx = undefined;
      if (closing.state !== 'closed') void closing.close().catch(() => {});
    }
    const graph = active;
    active = undefined;
    if (!graph) return;

    if (graph.started && canRampGain(graph.ctx, graph.gain)) {
      const now = graph.ctx.currentTime;
      const currentVal = Number.isFinite(graph.gain.gain.value) ? Math.max(0, graph.gain.gain.value) : 0;
      graph.gain.gain.cancelScheduledValues(now);
      graph.gain.gain.setValueAtTime(currentVal, now);
      graph.gain.gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
      setTimeout(() => teardownGraph(graph), Math.ceil((FADE_SECONDS + 0.05) * 1000));
      return;
    }

    teardownGraph(graph);
  }

  function setVolume(volume: number) {
    if (!active) return;
    const target = clampVolume(volume);
    const now = active.ctx.currentTime ?? 0;
    if (canRampGain(active.ctx, active.gain)) {
      active.gain.gain.cancelScheduledValues(now);
      active.gain.gain.setTargetAtTime(target, now, 0.04);
    } else {
      active.gain.gain.setTargetAtTime(target, now, 0.02);
    }
  }

  async function play(mode: FocusSound, volume = 0.25) {
    stop();
    let current: AudioContext | undefined;
    try {
      current = pendingCtx = makeContext();
      if (current.state === 'suspended') await current.resume();
      if (pendingCtx !== current) return false;
      pendingCtx = undefined;

      const targetVol = clampVolume(volume);
      const masterGain = current.createGain();
      const now = current.currentTime ?? 0;
      masterGain.gain.value = 0;

      const stopNodes: Array<() => void> = [];
      const disconnectNodes: Array<() => void> = [() => masterGain.disconnect()];

      if (canUseRichWebAudio(current)) {
        // Master safety lowpass (<= 2.8kHz, strictly <= 3.2kHz) for every preset
        const masterLp = current.createBiquadFilter();
        masterLp.type = 'lowpass';
        masterLp.frequency.value = mode === 'brown' ? 420 : mode === 'soft' ? 2600 : MASTER_LOWPASS_HZ;
        masterLp.Q.value = 0.707;
        masterLp.connect(masterGain);
        masterGain.connect(current.destination);
        disconnectNodes.push(() => masterLp.disconnect());

        if (mode === 'rain') {
          // Layer 1: Low-frequency brown rain-curtain bed (8s seamless loop + 350Hz lowpass)
          const bedBuf = current.createBuffer(1, current.sampleRate * BED_LOOP_SECONDS, current.sampleRate);
          synthesizeLayerBuffer('rain-bed', bedBuf.getChannelData(0), current.sampleRate);
          const bedSrc = current.createBufferSource();
          bedSrc.buffer = bedBuf;
          bedSrc.loop = true;

          const bedLp = current.createBiquadFilter();
          bedLp.type = 'lowpass';
          bedLp.frequency.value = 350;
          bedLp.Q.value = 0.707;

          const bedGain = current.createGain();
          bedGain.gain.value = 0.56;

          bedSrc.connect(bedLp);
          bedLp.connect(bedGain);
          bedGain.connect(masterLp);

          // Layer 2: Mid-frequency warm pink rain threads (10s coprime loop + 650-1200Hz BP + steep 2.6kHz high-cut)
          const threadBuf = current.createBuffer(1, current.sampleRate * TEXTURE_LOOP_SECONDS, current.sampleRate);
          synthesizeLayerBuffer('rain-threads', threadBuf.getChannelData(0), current.sampleRate);
          const threadSrc = current.createBufferSource();
          threadSrc.buffer = threadBuf;
          threadSrc.loop = true;

          const threadBp = current.createBiquadFilter();
          threadBp.type = 'bandpass';
          threadBp.frequency.value = 900;
          threadBp.Q.value = 1.05;

          const highCut1 = current.createBiquadFilter();
          highCut1.type = 'lowpass';
          highCut1.frequency.value = 2600;
          highCut1.Q.value = 0.707;

          const highCut2 = current.createBiquadFilter();
          highCut2.type = 'lowpass';
          highCut2.frequency.value = 2600;
          highCut2.Q.value = 0.707;

          const threadGain = current.createGain();
          threadGain.gain.value = 0.68;

          // Ultra-slow ~0.08Hz LFO for natural rain swell & subtle tone breathing
          const lfo = current.createOscillator();
          lfo.type = 'sine';
          lfo.frequency.value = 0.08;

          const lfoGainDepth = current.createGain();
          lfoGainDepth.gain.value = 0.14;

          const lfoFreqDepth = current.createGain();
          lfoFreqDepth.gain.value = 110;

          lfo.connect(lfoGainDepth);
          lfoGainDepth.connect(threadGain.gain);
          lfo.connect(lfoFreqDepth);
          lfoFreqDepth.connect(threadBp.frequency);

          threadSrc.connect(threadBp);
          threadBp.connect(highCut1);
          highCut1.connect(highCut2);
          highCut2.connect(threadGain);
          threadGain.connect(masterLp);

          bedSrc.start();
          threadSrc.start();
          lfo.start();

          stopNodes.push(() => bedSrc.stop(), () => threadSrc.stop(), () => lfo.stop());
          disconnectNodes.push(
            () => bedSrc.disconnect(),
            () => bedLp.disconnect(),
            () => bedGain.disconnect(),
            () => threadSrc.disconnect(),
            () => threadBp.disconnect(),
            () => highCut1.disconnect(),
            () => highCut2.disconnect(),
            () => threadGain.disconnect(),
            () => lfo.disconnect(),
            () => lfoGainDepth.disconnect(),
            () => lfoFreqDepth.disconnect(),
          );
        } else {
          // Brown & Soft presets: coprime dual-layer warm brown + pink bed with gentle <= 3.2kHz roll-off
          const primaryBuf = current.createBuffer(1, current.sampleRate * BED_LOOP_SECONDS, current.sampleRate);
          synthesizeLayerBuffer(
            mode === 'brown' ? 'brown-bed' : 'soft-pink',
            primaryBuf.getChannelData(0),
            current.sampleRate,
          );
          const primarySrc = current.createBufferSource();
          primarySrc.buffer = primaryBuf;
          primarySrc.loop = true;

          const primaryGain = current.createGain();
          primaryGain.gain.value = mode === 'brown' ? 0.9 : 0.78;
          primarySrc.connect(primaryGain);
          primaryGain.connect(masterLp);

          const warmBuf = current.createBuffer(1, current.sampleRate * TEXTURE_LOOP_SECONDS, current.sampleRate);
          synthesizeLayerBuffer('brown-bed', warmBuf.getChannelData(0), current.sampleRate);
          const warmSrc = current.createBufferSource();
          warmSrc.buffer = warmBuf;
          warmSrc.loop = true;

          const warmGain = current.createGain();
          warmGain.gain.value = mode === 'brown' ? 0.22 : 0.2;
          warmSrc.connect(warmGain);
          warmGain.connect(masterLp);

          primarySrc.start();
          warmSrc.start();

          stopNodes.push(() => primarySrc.stop(), () => warmSrc.stop());
          disconnectNodes.push(
            () => primarySrc.disconnect(),
            () => primaryGain.disconnect(),
            () => warmSrc.disconnect(),
            () => warmGain.disconnect(),
          );
        }
      } else {
        // Fallback path for minimal AudioContext environments (e.g. headless unit-test mocks)
        const buffer = current.createBuffer(1, current.sampleRate * BED_LOOP_SECONDS, current.sampleRate);
        synthesizeNoise(mode, buffer.getChannelData(0), current.sampleRate);
        const source = current.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(masterGain);
        masterGain.connect(current.destination);
        source.start();
        stopNodes.push(() => source.stop());
        disconnectNodes.push(() => source.disconnect());
      }

      // Smooth 0.4s fade-in
      if (canRampGain(current, masterGain)) {
        masterGain.gain.setValueAtTime(0, now);
        masterGain.gain.linearRampToValueAtTime(targetVol, now + FADE_SECONDS);
      } else {
        masterGain.gain.setTargetAtTime(targetVol, now, FADE_SECONDS / 3);
      }

      active = { ctx: current, gain: masterGain, stopNodes, disconnectNodes, started: true };
      return true;
    } catch {
      if (pendingCtx === current) {
        pendingCtx = undefined;
        if (current && current.state !== 'closed') void current.close().catch(() => {});
      } else if (active?.ctx === current) {
        stop();
      }
      return false;
    }
  }
  return { play, setVolume, stop };
}
