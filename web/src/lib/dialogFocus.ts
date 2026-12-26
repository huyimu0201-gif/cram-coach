import { useLayoutEffect, type RefObject } from 'react';

const sequence: HTMLElement[] = [];
let overflow = '';
const tabbable = [
  'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea',
  '[contenteditable=true]', '[tabindex]', 'summary',
].join(',');

/** Keep nested citations keyboard-accessible and return to their exact trigger. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open: boolean) {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !open) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (sequence.length === 0) {
      overflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    sequence.push(node);
    node.tabIndex = -1;
    const title = node.querySelector('h1,h2,h3');
    if (title && !node.hasAttribute('aria-label')) {
      title.id ||= 'nw-dialog-title-' + sequence.length;
      node.setAttribute('aria-labelledby', title.id);
    }
    const targets = () => Array.from(node.querySelectorAll<HTMLElement>(tabbable)).filter(
      el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert],[aria-hidden=true]') && el.getClientRects().length,
    );
    const first = node.querySelector<HTMLElement>('[data-autofocus]') ?? targets()[0] ?? node;
    if (!node.contains(document.activeElement)) first.focus({ preventScroll: true });
    function wrap(event: KeyboardEvent) {
      if (event.key !== 'Tab' || event.defaultPrevented || sequence.at(-1) !== node) return;
      const list = targets();
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (i === -1 || (event.shiftKey ? i === 0 : i === list.length - 1)) {
        event.preventDefault();
        (event.shiftKey ? list.at(-1) ?? node : list[0] ?? node)?.focus();
      }
    }
    document.addEventListener('keydown', wrap);
    return () => {
      document.removeEventListener('keydown', wrap);
      const index = sequence.indexOf(node);
      if (index >= 0) sequence.splice(index, 1);
      if (!sequence.length) document.body.style.overflow = overflow;
      if (trigger && trigger !== document.body && !node.contains(trigger) && trigger.isConnected) {
        queueMicrotask(() => {
          if (trigger.isConnected && (!sequence.length || sequence.at(-1)?.contains(trigger))) trigger.focus({ preventScroll: true });
        });
      }
    };
  }, [ref, open]);
}
