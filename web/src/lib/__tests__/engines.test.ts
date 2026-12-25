import { describe, expect, it } from 'bun:test';
import { buildClozeDeck, scoreCloze } from '../clozeEngine';
import { highlightCode } from '../codeHighlight';
import { createFocusAudio, createFocusTimer, synthesizeNoise } from '../focusAudio';
import { friendlyError } from '../friendlyErrors';
import { bindShortcuts, shortcutFor } from '../shortcuts';
import { markOnboardingDone, resetOnboardingDone, shouldAutoOpenOnboarding } from '../v5Helpers';

describe('offline tokenizer', () => {
  it('recognizes all seven languages, preserving source, empty lines and explicit marks', () => {
    for (const [language, first] of Object.entries({
      http: 'POST', python: 'def', sql: 'SELECT', c: 'int', bash: 'echo', asm: 'mov', log: 'INFO',
    })) {
      const source = first + ' x, "a \\\" b" <b>\n\n  ok';
      const lines = highlightCode(source, language, [2]);
      expect(lines.map(line => line.tokens.map(t => t.text).join('')).join('\n')).toBe(source);
      expect(lines[0].tokens[0].kind).toBe('keyword');
      expect(lines[1]).toEqual({ lineNumber: 2, suspicious: true, tokens: [] });
    }
  });
  it('handles comments, variables, unknown languages and suspicious logs', () => {
    expect(highlightCode('int x;/*\ntext */ return', 'c')[1].tokens[0].kind).toBe('comment');
    expect(highlightCode('echo $name # comment', 'bash')[0].tokens.map(t => t.kind))
      .toEqual(['keyword', 'plain', 'variable', 'plain', 'comment']);
    expect(highlightCode('HTTP/1.1 404 Not Found', 'http')[0].suspicious).toBe(true);
    expect(highlightCode('ERROR something failed', 'log')[0].suspicious).toBe(true);
    expect(highlightCode('<b>ERROR</b>', 'unknown')[0].tokens).toEqual([{ kind: 'plain', text: '<b>ERROR</b>' }]);
  });
});

describe('focus controls', () => {
  it('tracks real elapsed time across pauses, throttled ticks and restarts', () => {
    let now = 0;
    const timer = createFocusTimer(() => now);
    const events: string[] = [];
    const off = timer.store.subscribe(() => events.push(timer.store.get().status));
    timer.start(50);
    expect(timer.store.get().remaining).toBe(3000);
    now += 2500;
    timer.pause();
    expect(timer.store.get().remaining).toBe(2998);
    now += 90_000;
    timer.resume();
    now += 500;
    timer.tick();
    expect(timer.store.get().remaining).toBe(2997);
    timer.start(25);
    now += 1500_000;
    timer.tick();
    expect(timer.store.get()).toEqual({ minutes: 25, status: 'done', remaining: 0 });
    expect(events).toContain('paused');
    off();
    timer.stop();
    expect(timer.store.get().remaining).toBe(1500);
    expect(events.at(-1)).toBe('done');
  });
  it('generates three distinct bounded waveforms and fades both endpoints', () => {
    const samples = new Float32Array(1024);
    const outputs = new Set<number>();
    for (const mode of ['brown', 'rain', 'soft'] as const) {
      synthesizeNoise(mode, samples, 44100, () => 0.6);
      expect(samples[0]).toBe(0);
      expect(samples.at(-1)).toBe(0);
      expect(samples.every(value => Math.abs(value) <= 1)).toBe(true);
      outputs.add(samples[500]);
    }
    expect(outputs.size).toBe(3);
  });
  it('does not tear down a newer session if an older context rejects resume', async () => {
    let closed = 0;
    let fail!: () => void;
    const first = new Promise<void>((_, reject) => { fail = () => reject(new Error('blocked')); });
    let count = 0;
    const audio = createFocusAudio(() => ({
      state: count++ === 0 ? 'suspended' : 'running', resume: () => first, sampleRate: 48000,
      createBuffer: () => ({ getChannelData: () => new Float32Array(128) }),
      createBufferSource: () => ({ connect() {}, disconnect() {}, start() {}, stop() {} }),
      createGain: () => ({ connect() {}, disconnect() {}, gain: { setTargetAtTime() {} } }),
      close: async () => { closed++; },
    } as unknown as AudioContext));
    const pending = audio.play('soft');
    expect(await audio.play('brown')).toBe(true);
    fail();
    expect(await pending).toBe(false);
    expect(closed).toBe(1);
    audio.stop();
    expect(closed).toBe(2);
  });
  it('synthesizes warm band-limited 6s+ looping buffers with smooth seam and muted high frequencies', () => {
    const rate = 24000;
    const len = rate * 6;
    let seed = 0x12345678;
    const prng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (const mode of ['rain', 'brown', 'soft'] as const) {
      const buf = new Float32Array(len);
      synthesizeNoise(mode, buf, rate, prng);
      expect(buf.every(v => Number.isFinite(v) && Math.abs(v) <= 1)).toBe(true);
      // Compare 1st-difference (high-frequency energy) to RMS: harsh white noise has ratio ~1.41, warm rolled-off noise is much lower
      let sumSq = 0;
      let diffSq = 0;
      for (let i = 1; i < len; i++) {
        sumSq += buf[i] * buf[i];
        const d = buf[i] - buf[i - 1];
        diffSq += d * d;
      }
      const rms = Math.sqrt(sumSq / len);
      const diffRms = Math.sqrt(diffSq / len);
      expect(rms).toBeGreaterThan(0.01);
      expect(diffRms / rms).toBeLessThan(mode === 'brown' ? 0.2 : 0.45);
      // Loop seam continuity: wrap delta stays smooth (no click spike)
      expect(Math.abs(buf[0] - buf[len - 1])).toBeLessThan(0.18);
    }
  });
  it('wires dual looping buffers, <=3.2kHz lowpass, 0.08Hz rain LFO, and 0.4s fades on rich AudioContext', async () => {
    const filters: Array<{ type: string; freq: number }> = [];
    const lfos: number[] = [];
    const ramps: Array<[number, number]> = [];
    let bufferCount = 0;
    const audio = createFocusAudio(() => ({
      state: 'running',
      currentTime: 10,
      sampleRate: 24000,
      destination: {},
      resume: async () => {},
      close: async () => {},
      createBuffer: (_ch: number, length: number) => {
        bufferCount++;
        return { length, getChannelData: () => new Float32Array(length) };
      },
      createBufferSource: () => ({ buffer: null, loop: false, connect() {}, disconnect() {}, start() {}, stop() {} }),
      createBiquadFilter: () => {
        const entry = { type: 'lowpass', freq: 0 };
        filters.push(entry);
        return {
          get type() { return entry.type; },
          set type(v: string) { entry.type = v; },
          frequency: { get value() { return entry.freq; }, set value(v: number) { entry.freq = v; } },
          Q: { value: 1 },
          connect() {},
          disconnect() {},
        };
      },
      createOscillator: () => ({
        type: 'sine',
        frequency: { set value(v: number) { lfos.push(v); } },
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      }),
      createGain: () => ({
        connect() {},
        disconnect() {},
        gain: {
          value: 0,
          cancelScheduledValues() {},
          setValueAtTime() {},
          setTargetAtTime() {},
          linearRampToValueAtTime(v: number, t: number) { ramps.push([v, t]); },
        },
      }),
    } as unknown as AudioContext));
    expect(await audio.play('rain', 0.3)).toBe(true);
    expect(bufferCount).toBe(2);
    expect(lfos).toContain(0.08);
    const lowpasses = filters.filter(f => f.type === 'lowpass');
    expect(lowpasses.length).toBeGreaterThanOrEqual(3);
    expect(lowpasses.every(f => f.freq <= 3200)).toBe(true);
    expect(ramps[0]).toEqual([0.3, 10.4]);
    audio.stop();
    expect(ramps.at(-1)).toEqual([0, 10.4]);
  });
});

describe('onboarding trigger policy', () => {
  it('auto-opens only on first run with no user courses and stays silent once skipped or completed', () => {
    const store = new Map<string, string>();
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
    try {
      resetOnboardingDone();
      expect(shouldAutoOpenOnboarding([])).toBe(true);
      expect(shouldAutoOpenOnboarding([{ is_demo: true }])).toBe(true);
      expect(shouldAutoOpenOnboarding([{ is_demo: false }])).toBe(false);
      expect(shouldAutoOpenOnboarding([], true)).toBe(false);
      markOnboardingDone();
      expect(shouldAutoOpenOnboarding([])).toBe(false);
      expect(shouldAutoOpenOnboarding([{ is_demo: true }])).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev });
    }
  });
});

describe('shortcut bus', () => {
  const key = (key: string, extras = {}) => ({ key, ...extras }) as KeyboardEvent;
  it('accepts exact modifiers only and avoids editing, composition and native controls', () => {
    for (const k of ['[', ']', '1', '2', '3', '4']) expect(shortcutFor(key(k))).toBe(k);
    for (const k of '123456') expect(shortcutFor(key(k, { altKey: true }))).toBe('Alt+' + k);
    expect(shortcutFor(key('/', { ctrlKey: true }))).toBe('Mod+/');
    expect(shortcutFor(key('K', { metaKey: true }))).toBe('Mod+K');
    expect(shortcutFor(key('Escape'))).toBe('Esc');
    expect(shortcutFor(key(' '))).toBe('Space');
    for (const block of [{ repeat: true }, { shiftKey: true }, { defaultPrevented: true }, { isComposing: true },
      { target: { isContentEditable: true } }, { composedPath: () => [{ closest: () => ({}) }] }]) {
      expect(shortcutFor(key('1', block))).toBeUndefined();
    }
  });
  it('runs one active handler, falls through on false and removes listeners', () => {
    const target = new EventTarget() as unknown as Window;
    const calls: string[] = [];
    const fire = () => target.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: '1' }));
    const outer = bindShortcuts({ '1': () => { calls.push('outer'); } }, target);
    const middle = bindShortcuts({ '1': () => { calls.push('middle'); } }, target);
    const inner = bindShortcuts({ '1': () => false }, target);
    expect(fire()).toBe(false);
    middle();
    fire();
    outer();
    inner();
    expect(fire()).toBe(true);
    expect(calls).toEqual(['middle', 'outer']);
  });
});

it('maps backend errors to recovery actions without reflecting raw secrets', () => {
  for (const [input, id] of [
    [{ status: 423 }, 'resume_exam'], [{ status: 409 }, 'reload_latest'], [423, 'resume_exam'],
    [{ payload: { warning: 'missing_adapter: catppt' } }, 'convert_ppt'],
    [{ payload: { error: 'exam_locked' } }, 'resume_exam'], [{ warning: 'API key missing' }, 'configure_api'],
    ['antiword', 'convert_doc'], ['catppt', 'convert_ppt'], [new Error('CLI timeout'), 'retry_cli'],
    [null, 'retry'],
  ]) expect(friendlyError(input).actionId).toBe(id);
  expect(friendlyError('API key secret-123').message).not.toContain('secret-123');
});

describe('48h cloze', () => {
  it('prioritizes T0 and specialized templates without mutating inputs or hiding citations as answers', () => {
    const cards = [
      { id: 1, front: 'other', back: 'ordinary' },
      { id: 2, front: '网络', back: '协议 HTTPS （示例）', template: 'cybersec_ops' },
      { id: 3, front: '公式', back: '能量 $E=mc^2$ (a.pdf p.3)', template: 'stem_formula', tier: 'T0' },
      { id: 4, front: '概念', back: '定义是关键词。作者《作品》', card_type: 'domain_anchor' },
      { id: 5, front: 'empty', back: '' },
    ];
    const deck = buildClozeDeck(cards);
    expect(deck.map(item => item.cardId)).toEqual([3, 2, 4, 1]);
    expect(cards[0].id).toBe(1);
    expect(deck.map(item => item.answers)).toEqual([['E=mc^2'], ['HTTPS'], ['关键词', '作品'], ['ordinary']]);
    expect(JSON.stringify(deck[0].fragments)).not.toContain('E=mc');
    expect(scoreCloze(deck[0], ['e=mc^2']).perfect).toBe(false);
    expect(scoreCloze(deck[2], [' 关键词 '])).toMatchObject({ correct: 1, total: 2, score: 50, perfect: false });
    expect(scoreCloze(deck[2], deck[2].answers).perfect).toBe(true);
  });
});
