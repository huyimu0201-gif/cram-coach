import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
  type Placement,
} from '@floating-ui/react-dom';
import { cn } from '@/lib/utils';

export interface FloatingPopoverProps {
  open: boolean;
  /** Either a DOM element reference or a virtual element (e.g. from Range.getBoundingClientRect()) */
  reference: Element | { getBoundingClientRect: () => DOMRect } | null;
  placement?: Placement;
  offsetPx?: number;
  paddingPx?: number;
  className?: string;
  children: React.ReactNode;
}

/**
 * CSP-safe wrapper around `@floating-ui/react-dom`.
 * Applies computed coordinates strictly via CSSOM custom properties `--flt-x` / `--flt-y`.
 * Memoizes middleware and callback refs to avoid React #185 update loops.
 */
export function FloatingPopover({
  open,
  reference,
  placement = 'top',
  offsetPx = 8,
  paddingPx = 12,
  className,
  children,
}: FloatingPopoverProps) {
  const middleware = useMemo(
    () => [offset(offsetPx), flip({ padding: paddingPx }), shift({ padding: paddingPx })],
    [offsetPx, paddingPx],
  );

  const { refs, x, y, strategy } = useFloating({
    open,
    placement,
    strategy: 'fixed',
    middleware,
    whileElementsMounted: autoUpdate,
  });

  const hostRef = useRef<HTMLDivElement | null>(null);
  const setFloating = refs.setFloating;
  const setReference = refs.setReference;

  const setFloatingRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (hostRef.current === node) return;
      hostRef.current = node;
      setFloating(node);
    },
    [setFloating],
  );

  useEffect(() => {
    setReference(reference as Parameters<typeof setReference>[0]);
  }, [reference, setReference]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !open) return;
    el.style.setProperty('--flt-x', `${Math.round(x)}px`);
    el.style.setProperty('--flt-y', `${Math.round(y)}px`);
  }, [x, y, open, strategy]);

  if (!open || !reference) return null;

  return (
    <div ref={setFloatingRef} className={cn('cc-floating-popover', className)}>
      {children}
    </div>
  );
}
