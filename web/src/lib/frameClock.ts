import { isMotionReduced, isWindowBlurred, subscribePrismPrefs } from './prismMotion';

type FrameJob = {
  measure?: () => void;
  paint: (now: number) => void;
};

const pending = new Set<FrameJob>();
let frame: number | null = null;
let flushing = false;

// Read every pointer target before the first CSSOM write. Self-scheduling jobs
// rejoin the queue for the next frame, never the frame currently being drained.
function flush(now: number) {
  frame = null;
  flushing = true;
  const batch = Array.from(pending);
  // An individual canvas/context failure must not stall unrelated animations.
  try {
    for (const job of batch) {
      if (!pending.has(job)) continue;
      try {
        job.measure?.();
      } catch (error) {
        pending.delete(job);
        reportError(error);
      }
    }
    for (const job of batch) {
      if (!pending.delete(job)) continue;
      try {
        job.paint(now);
      } catch (error) {
        reportError(error);
      }
    }
  } finally {
    flushing = false;
    schedule();
  }
}

function schedule() {
  if (!flushing && frame === null && pending.size) frame = window.requestAnimationFrame(flush);
}

function enqueue(job: FrameJob) {
  pending.add(job);
  schedule();
}

function dequeue(job: FrameJob) {
  pending.delete(job);
  if (!pending.size && frame !== null) {
    window.cancelAnimationFrame(frame);
    frame = null;
  }
}

type Gate = (enabled: boolean) => void;
type Target = { inView: boolean; gates: Set<Gate> };
const targets = new Map<Element, Target>();
let observer: IntersectionObserver | undefined;
let unsubscribe: (() => void) | undefined;
let awake = false;

function sync() {
  awake = !isWindowBlurred() && !isMotionReduced();
  for (const { inView, gates } of targets.values()) {
    for (const gate of gates) gate(awake && inView);
  }
}

/** JS, CSS and WAAPI effects share one observer and one set of page listeners. */
export function observeMotion(element: Element, gate: Gate) {
  if (!targets.size) {
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const target = targets.get(entry.target);
          if (!target) continue;
          const { width, height } = entry.intersectionRect;
          target.inView = entry.isIntersecting && width > 0 && height > 0;
          for (const listener of target.gates) listener(awake && target.inView);
        }
      }, { threshold: [0, Number.EPSILON] });
    }
    sync();
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    unsubscribe = subscribePrismPrefs(sync);
  }
  let target = targets.get(element);
  if (!target) {
    target = { inView: !observer, gates: new Set() };
    targets.set(element, target);
    observer?.observe(element);
  }
  target.gates.add(gate);
  gate(awake && target.inView);

  return () => {
    if (!target.gates.delete(gate)) return;
    if (!target.gates.size) {
      observer?.unobserve(element);
      targets.delete(element);
    }
    if (!targets.size) {
      observer?.disconnect();
      observer = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
    }
  };
}

export function gateCssMotion(element: HTMLElement) {
  const stop = observeMotion(element, (enabled) => {
    element.toggleAttribute('data-prism-paused', !enabled);
  });
  return () => {
    stop();
    element.removeAttribute('data-prism-paused');
  };
}

/** Request one frame. Return true from draw only while another frame is needed. */
export function createFrameTask(
  target: Element,
  draw: (now: number) => boolean | void,
  options: { measure?: () => void; suspend?: () => void } = {},
) {
  let active = false;
  let requested = false;
  let disposed = false;
  const job: FrameJob = {
    measure: options.measure,
    paint(now) {
      requested = false;
      if (draw(now)) request();
    },
  };
  function request() {
    if (disposed) return;
    requested = true;
    if (active) enqueue(job);
  }
  function cancel() {
    requested = false;
    dequeue(job);
  }
  const stop = observeMotion(target, (enabled) => {
    if (active === enabled) return;
    active = enabled;
    if (active) {
      if (requested) enqueue(job);
    } else {
      dequeue(job);
      if (options.suspend) {
        requested = false;
        options.suspend();
      }
    }
  });
  return {
    request,
    cancel,
    dispose() {
      disposed = true;
      cancel();
      stop();
    },
  };
}

/** One-shot DOM work uses the same read/write queue even with reduced motion. */
export function scheduleFrame(paint: FrameJob['paint'], measure?: FrameJob['measure']) {
  const job = { paint, measure };
  enqueue(job);
  return () => dequeue(job);
}
