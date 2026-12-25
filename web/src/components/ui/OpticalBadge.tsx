import { cn } from '@/lib/utils';

const EDGE_MASK_IDS = new Set([
  'first_principles',
  'devil_debate',
  'explain_twice',
  'reverse_engineer',
  'premortem',
]);

const WIDE_MASK_IDS = new Set([
  'steelman_compare',
  'redcard_zero',
  'cybersec_guard',
]);

const SIZE_CLASSES = {
  xs: 'size-5',
  sm: 'size-8',
  md: 'size-12',
  lg: 'size-16',
  xl: 'size-28',
} as const;

const PAD_CLASSES = {
  xs: 'p-0.5',
  sm: 'p-0.5',
  md: 'p-1',
  lg: 'p-1.5',
  xl: 'p-2.5',
} as const;

export interface OpticalBadgeProps {
  src: string;
  alt?: string;
  assetId?: string;
  variant?: 'lens' | 'badge';
  size?: keyof typeof SIZE_CLASSES;
  shape?: 'rounded' | 'circle';
  locked?: boolean;
  className?: string;
}

/**
 * Shared optical showcase slot for the 10 lens sculptures and 5 milestone badges.
 * - Dark themes: matched #090b10 well + inner hairline rim + soft per-asset mask.
 * - Light themes: intentional obsidian rounded gem pedestal frame (zero naked dark patch).
 */
export function OpticalBadge({
  src,
  alt = '',
  assetId,
  variant = 'lens',
  size = 'md',
  shape = 'rounded',
  locked = false,
  className,
}: OpticalBadgeProps) {
  const maskCls = assetId && EDGE_MASK_IDS.has(assetId)
    ? 'cc-optical-mask-edge'
    : assetId && WIDE_MASK_IDS.has(assetId)
      ? 'cc-optical-mask-wide'
      : 'cc-optical-mask-radial';

  const shapeCls =
    shape === 'circle'
      ? 'rounded-full p-0.5'
      : cn(variant === 'badge' ? 'rounded-2xl' : 'rounded-xl', size === 'lg' || size === 'xl' ? 'rounded-2xl' : '', PAD_CLASSES[size]);

  return (
    <span
      className={cn(
        'cc-optical-stage inline-flex shrink-0 items-center justify-center overflow-hidden',
        SIZE_CLASSES[size],
        shapeCls,
        className,
      )}
    >
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        className={cn(
          'h-full w-full object-contain',
          maskCls,
          locked && 'opacity-50 grayscale saturate-50',
        )}
      />
    </span>
  );
}

export interface EmptyIllustrationProps {
  src: string;
  alt?: string;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Shared 8:5 empty-state diorama illustration.
 * Dissolves seamlessly on dark themes; sits inside an obsidian mini-card on light themes.
 */
export function EmptyIllustration({
  src,
  alt = '',
  size = 'md',
  className,
}: EmptyIllustrationProps) {
  return (
    <div
      className={cn(
        'cc-empty-stage aspect-[8/5] overflow-hidden flex items-center justify-center shrink-0',
        size === 'sm' ? 'w-40' : 'w-48 sm:w-56',
        className,
      )}
    >
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        className="cc-empty-img h-full w-full object-contain"
      />
    </div>
  );
}
