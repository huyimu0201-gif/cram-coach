import { scheduleFrame } from './frameClock';
import { isMotionReduced } from './prismMotion';

/**
 * Native input keeps wheel, trackpad and nested scrolling on the browser's
 * compositor. Smooth anchor navigation is enabled separately in screen CSS.
 */
export function initSmoothScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  const root = document.documentElement;
  root.classList.add('prism-native-scroll');
  return () => root.classList.remove('prism-native-scroll');
}

const pending = new WeakMap<Element, () => void>();

export function focusAndScroll(element: HTMLElement) {
  pending.get(element)?.();
  element.focus({ preventScroll: true });
  const cancel = scheduleFrame(() => {
    pending.delete(element);
    if (element.isConnected && document.activeElement === element) {
      element.scrollIntoView({ behavior: isMotionReduced() ? 'instant' : 'smooth', block: 'center' });
    }
  });
  pending.set(element, cancel);
  return () => {
    if (pending.get(element) === cancel) pending.delete(element);
    cancel();
  };
}
