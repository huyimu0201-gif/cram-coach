import { describe, expect, it } from 'bun:test';
import { scheduleFrame, createFrameTask, observeMotion } from '../frameClock';
import { initSmoothScroll } from '../smoothScroll';
import { themePalette } from '../prismOptics';

// The first legal animation handle can be zero. No DOM package or fake timers
// are needed: the test controls each frame, intersection and page event.
function fakePage() {
  const frames = new Map<number, FrameRequestCallback>();
  const observed = new Set<Element>();
  const classes = new Set<string>();
  let observers = 0;
  let next = 0;
  let styleReads = 0;
  let focus = true;
  let motionReduced = false;
  let deliver: (entries: Partial<IntersectionObserverEntry>[]) => void;
  class Observer {
    constructor(callback: typeof deliver) {
      observers++;
      deliver = callback;
    }
    observe(el: Element) { observed.add(el); }
    unobserve(el: Element) { observed.delete(el); }
    disconnect() { observed.clear(); }
  }
  function getComputedStyle() {
    styleReads++;
    return { getPropertyValue: () => 'color' };
  }
  const window = Object.assign(new EventTarget(), {
    getComputedStyle,
    matchMedia: () => ({ matches: motionReduced }),
    requestAnimationFrame(callback: FrameRequestCallback) {
      frames.set(next, callback);
      return next++;
    },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    hasFocus: () => focus,
    documentElement: {
      classList: { add: (cls: string) => classes.add(cls), remove: (cls: string) => classes.delete(cls) },
      dataset: { theme: 'alabaster' },
    },
  });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window, document, getComputedStyle, IntersectionObserver: Observer })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  return {
    frames, observed, classes, document, window,
    observers: () => observers,
    reads: () => styleReads,
    intersect(target: Element, visible: boolean) {
      const width = visible ? 16 : 0;
      deliver([{ target, isIntersecting: visible, intersectionRect: { width, height: 8 } as DOMRectReadOnly }]);
    },
    tick(now: number) {
      for (const [id, cb] of [...frames]) if (frames.delete(id)) cb(now);
    },
    focus(active: boolean) {
      focus = active;
      window.dispatchEvent(new Event(active ? 'focus' : 'blur'));
    },
    hidden(hidden: boolean) {
      document.hidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    reduce(enabled: boolean) {
      motionReduced = enabled;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    restore() {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

describe('shared effect clock', () => {
  it('coalesces pointer bursts, reads before paint and sleeps on the final frame', () => {
    const page = fakePage();
    const events: string[] = [];
    const targets = [{}, {}] as Element[];
    const tasks = targets.map((target, index) => createFrameTask(target, (now) => {
      events.push(`paint${index}@${now}`);
    }, { measure: () => events.push(`read${index}`) }));
    try {
      expect(page.observers()).toBe(1);
      for (const task of tasks) task.request();
      expect(page.frames.size).toBe(0);
      targets.forEach((target) => page.intersect(target, true));
      for (let i = 0; i < 100; i++) tasks.forEach((task) => task.request());
      expect(page.frames.size).toBe(1);
      page.tick(16);
      expect(events).toEqual(['read0', 'read1', 'paint0@16', 'paint1@16']);
      expect(page.frames.size).toBe(0);
      tasks[0].request();
      tasks[0].cancel();
      expect(page.frames.size).toBe(0);
    } finally {
      tasks.forEach((task) => task.dispose());
      page.restore();
    }
  });

  it('freezes looping work while offscreen, hidden, blurred or reduced, then resumes exactly once', () => {
    const page = fakePage();
    const el = {} as Element;
    const gates: boolean[] = [];
    const stop = observeMotion(el, (value) => gates.push(value));
    let draws = 0;
    const task = createFrameTask(el, () => {
      draws++;
      return true;
    });
    try {
      task.request();
      page.intersect(el, true);
      expect(page.frames.size).toBe(1);
      page.intersect(el, false);
      expect(page.frames.size).toBe(0);
      page.tick(16);
      expect(draws).toBe(0);
      page.intersect(el, true);
      page.tick(32);
      expect(draws).toBe(1);
      expect(page.frames.size).toBe(1);
      page.focus(false);
      page.hidden(true);
      page.focus(true);
      expect(page.frames.size).toBe(0);
      page.hidden(false);
      expect(page.frames.size).toBe(1);
      page.reduce(true);
      expect(page.frames.size).toBe(0);
      page.reduce(false);
      expect(gates.at(-1)).toBe(true);
      expect(page.frames.size).toBe(1);
      stop();
      expect(page.observed.has(el)).toBe(true);
      task.dispose();
      task.request();
      expect(page.frames.size).toBe(0);
      expect(page.observed.size).toBe(0);
    } finally {
      stop();
      task.dispose();
      page.restore();
    }
  });

  it('drops pending pointer work on suspension and on disposal during another draw', () => {
    const page = fakePage();
    const target = {} as Element;
    let resets = 0;
    let draws = 0;
    const other = createFrameTask(target, () => { pointer.dispose(); });
    const pointer = createFrameTask(target, () => { draws++; }, { suspend: () => { resets++; } });
    try {
      page.intersect(target, true);
      pointer.request();
      page.intersect(target, false);
      page.intersect(target, true);
      expect(resets).toBe(1);
      expect(page.frames.size).toBe(0);
      other.request();
      pointer.request();
      page.tick(16);
      expect(draws).toBe(0);
      expect(page.frames.size).toBe(0);
    } finally {
      pointer.dispose();
      other.dispose();
      page.restore();
    }
  });

  it('batches single-frame measurements before writes and cancels stale focus work', () => {
    const page = fakePage();
    try {
      const events: number[] = [];
      scheduleFrame(() => { events.push(3); }, () => events.push(1));
      scheduleFrame(() => { events.push(4); }, () => events.push(2));
      scheduleFrame(() => { events.push(5); })();
      expect(page.frames.size).toBe(1);
      page.frames.values().next().value!(0);
      expect(events).toEqual([1, 2, 3, 4]);
    } finally {
      page.restore();
    }
  });

  it('leaves wheel default handling intact and reads theme styles once per theme', () => {
    const page = fakePage();
    const dispose = initSmoothScroll();
    try {
      const palette = themePalette((style) => style.getPropertyValue('--accent'));
      expect(page.classes.has('prism-native-scroll')).toBe(true);
      for (let i = 0; i < 100; i++) {
        const wheel = new Event('wheel', { cancelable: true });
        page.window.dispatchEvent(wheel);
        expect(wheel.defaultPrevented).toBe(false);
      }
      expect(page.reads()).toBe(0);
      expect(page.frames.size).toBe(0);
      for (let i = 0; i < 100; i++) palette();
      expect(page.reads()).toBe(1);
      page.document.documentElement.dataset.theme = 'warm';
      palette();
      expect(page.reads()).toBe(2);
      dispose();
      expect(page.classes.size).toBe(0);
    } finally {
      dispose();
      page.restore();
    }
  });
});
