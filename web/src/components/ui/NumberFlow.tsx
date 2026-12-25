import { useMemo, useRef } from 'react';
import { cn } from '@/lib/utils';
import { isMotionReduced, isWindowBlurred } from '@/lib/prismMotion';
import { formatNumberParts } from '@/lib/v5Helpers';

export interface NumberFlowProps {
  value: number;
  locales?: string | string[];
  format?: Intl.NumberFormatOptions;
  prefix?: string;
  suffix?: string;
  className?: string;
  ariaLabel?: string;
}

/**
 * CSP-safe Light DOM NumberFlow animation component.
 * Uses Intl.NumberFormat.formatToParts and static CSS animations driven by
 * `--prism-dur-micro` / `--prism-spring-micro` (zero Shadow DOM <style> injection).
 */
export function NumberFlow({
  value,
  locales,
  format,
  prefix,
  suffix,
  className,
  ariaLabel,
}: NumberFlowProps) {
  const prevValueRef = useRef<number>(value);
  const prevPartsRef = useRef<Array<{ type: string; value: string }> | null>(null);
  const prevValue = prevValueRef.current;
  const direction = value > prevValue ? 'up' : value < prevValue ? 'down' : null;
  prevValueRef.current = value;

  const shouldAnimate = direction !== null && !isMotionReduced() && !isWindowBlurred();

  const parts = useMemo(
    () => formatNumberParts(value, { locales, format }),
    [value, locales, format],
  );
  const prevParts = prevPartsRef.current;
  prevPartsRef.current = parts;

  const label = ariaLabel ?? `${prefix ?? ''}${parts.map((p) => p.value).join('')}${suffix ?? ''}`;

  return (
    <span
      className={cn('cc-number-flow', className)}
      aria-label={label}
      data-value={value}
    >
      {prefix ? <span className="cc-number-flow-part">{prefix}</span> : null}
      {parts.map((part, idx) => {
        const oldPart = prevParts?.[idx];
        const changed = !oldPart || oldPart.value !== part.value || oldPart.type !== part.type;
        const roll =
          shouldAnimate && part.type === 'integer' && changed ? direction : undefined;
        return (
          <span
            key={`${part.type}-${idx}-${roll ? value : 's'}`}
            data-roll={roll}
            className="cc-number-flow-part"
          >
            {part.value}
          </span>
        );
      })}
      {suffix ? <span className="cc-number-flow-part">{suffix}</span> : null}
    </span>
  );
}
