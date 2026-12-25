import { useMemo, useState } from 'react';
import { ChevronDown, Grid3X3, Lock, Scale, Sparkles, X } from 'lucide-react';
import { getLensAsset } from '@/lib/assets';
import type { ConceptSummary, Lang, LensContext, LensMeta } from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { OpticalBadge } from '@/components/ui/OpticalBadge';

export interface LensSelectorProps {
  lenses: LensMeta[];
  context: LensContext;
  selectedLensId: string | null;
  compareTarget?: string;
  concepts?: ConceptSummary[];
  onSelect: (lensId: string | null) => void;
  onCompareTargetChange?: (val: string) => void;
  allowNone?: boolean;
  compact?: boolean;
  defaultExpanded?: boolean;
  lang?: Lang;
  className?: string;
}

/**
 * Context-aware Thinking Lens picker with 3D Obsidian Optical Matrix.
 * Default highlights the 2 best-matching lenses; clicking expands the full 10-lens grid.
 */
export function LensSelector({
  lenses,
  context,
  selectedLensId,
  compareTarget = '',
  concepts = [],
  onSelect,
  onCompareTargetChange,
  allowNone = true,
  compact = false,
  defaultExpanded = false,
  lang = 'zh',
  className,
}: LensSelectorProps) {
  const [matrixOpen, setMatrixOpen] = useState(defaultExpanded);

  const { recommended, builtins, customs } = useMemo(() => {
    const rec: LensMeta[] = [];
    const oth: LensMeta[] = [];
    const bi: LensMeta[] = [];
    const cu: LensMeta[] = [];
    for (const l of lenses) {
      if (l.builtin) bi.push(l);
      else cu.push(l);
      if (l.recommended_contexts?.includes(context)) rec.push(l);
      else oth.push(l);
    }
    const topRec = (rec.length > 0 ? rec : bi).slice(0, 2);
    return { recommended: topRec, builtins: bi, customs: cu, others: oth };
  }, [lenses, context]);

  const selectedLens = useMemo(
    () => lenses.find((l) => l.id === selectedLensId) ?? null,
    [lenses, selectedLensId],
  );

  if (lenses.length === 0) return null;

  return (
    <div className={cn('space-y-2.5', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        {allowNone ? (
          <button
            type="button"
            onClick={() => {
              playSound('snap');
              onSelect(null);
            }}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10.5px] font-medium cursor-pointer transition-colors',
              selectedLensId === null
                ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]',
            )}
          >
            {selectedLensId === null ? <Sparkles className="size-2.5" /> : null}
            <span>{lang === 'zh' ? '常规回答' : 'Standard'}</span>
          </button>
        ) : null}

        {recommended.map((lens) => {
          const active = selectedLensId === lens.id;
          return (
            <button
              key={lens.id}
              type="button"
              title={lens.summary}
              data-testid={`lens-chip-${lens.id}`}
              onClick={() => {
                playSound('snap');
                onSelect(active && allowNone ? null : lens.id);
              }}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border pl-1 pr-2.5 py-0.5 text-[10.5px] font-medium cursor-pointer transition-colors',
                active
                  ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                  : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--accent)]/60',
              )}
            >
              {lens.builtin ? (
                <OpticalBadge
                  src={getLensAsset(lens.id)}
                  assetId={lens.id}
                  size="xs"
                  shape="circle"
                />
              ) : (
                <Sparkles className="size-3 text-[var(--warn)] ml-1" />
              )}
              <span>{lens.title}</span>
              <span className="rounded-full bg-[var(--accent)]/15 px-1.5 py-0.2 text-[8.5px] font-semibold text-[var(--accent)]">
                {lang === 'zh' ? '推荐' : 'Top'}
              </span>
            </button>
          );
        })}

        {!compact ? (
          <button
            type="button"
            data-testid="lens-matrix-toggle"
            aria-expanded={matrixOpen}
            onClick={() => {
              playSound('pebble');
              setMatrixOpen((v) => !v);
            }}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10.5px] font-semibold cursor-pointer transition-colors',
              matrixOpen
                ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)]',
            )}
          >
            <Grid3X3 className="size-3" />
            <span>{lang === 'zh' ? `${builtins.length} 大透镜矩阵` : `${builtins.length} Lens Matrix`}</span>
            <ChevronDown className={cn('size-3 transition-transform', matrixOpen && 'rotate-180')} />
          </button>
        ) : null}

        {selectedLens && allowNone ? (
          <button
            type="button"
            onClick={() => {
              playSound('snap');
              onSelect(null);
            }}
            title={lang === 'zh' ? '清除透镜' : 'Clear lens'}
            className="inline-flex size-5 items-center justify-center rounded-full text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="size-3" />
          </button>
        ) : null}
      </div>

      {/* Expandable 10-Lens Optical Showcase Matrix */}
      {matrixOpen ? (
        <div
          data-testid="lens-matrix-grid"
          className="@container space-y-2.5 rounded-2xl border border-[var(--line)] bg-[var(--side)]/55 p-3"
        >
          <div className="grid grid-cols-2 @[460px]:grid-cols-3 @[680px]:grid-cols-4 @[900px]:grid-cols-5 gap-2.5">
            {builtins.map((lens) => {
              const active = selectedLensId === lens.id;
              const isRec = recommended.some((r) => r.id === lens.id);
              return (
                <button
                  key={lens.id}
                  type="button"
                  data-active={active ? 'true' : 'false'}
                  data-testid={`lens-tile-${lens.id}`}
                  onClick={() => {
                    playSound('snap');
                    onSelect(active && allowNone ? null : lens.id);
                    setMatrixOpen(false);
                  }}
                  className="cc-lens-tile flex flex-col items-center p-2.5 text-center cursor-pointer"
                >
                  <OpticalBadge
                    src={getLensAsset(lens.id)}
                    assetId={lens.id}
                    alt={lens.title}
                    size="lg"
                  />
                  <div className="mt-2 w-full line-clamp-2 text-xs font-bold leading-snug text-[var(--ink)]">
                    {lens.title}
                  </div>
                  <div className="mt-1 w-full line-clamp-2 text-[11px] leading-snug text-[var(--mute)]">
                    {lens.summary}
                  </div>
                  {isRec ? (
                    <span className="cc-badge-accent mt-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold">
                      {lang === 'zh' ? '最对症' : 'Best match'}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {customs.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 border-t border-[var(--line)]/60 pt-2">
              {customs.map((lens) => {
                const active = selectedLensId === lens.id;
                return (
                  <button
                    key={lens.id}
                    type="button"
                    onClick={() => {
                      playSound('snap');
                      onSelect(active && allowNone ? null : lens.id);
                      setMatrixOpen(false);
                    }}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-medium cursor-pointer',
                      active
                        ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                        : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--accent)]',
                    )}
                  >
                    <Sparkles className="size-2.5 text-[var(--warn)]" />
                    <span>{lens.title}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {selectedLens ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--mute)]">
          <span className="inline-flex items-center gap-1 rounded-md bg-[var(--side)] px-1.5 py-0.5 font-semibold text-[var(--ink)]">
            {selectedLens.builtin ? <Lock className="size-2.5 opacity-60" /> : <Sparkles className="size-2.5 text-[var(--warn)]" />}
            <span>{selectedLens.title}</span>
          </span>
          <span className="truncate">{selectedLens.summary}</span>
        </div>
      ) : null}

      {selectedLens?.requires_compare_target && onCompareTargetChange ? (
        <div className="space-y-1.5 rounded-xl border border-[var(--accent)]/35 bg-[var(--tint)]/35 p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--accent)]">
            <Scale className="size-3.5" />
            <span>
              {lang === 'zh'
                ? '钢人对比目标（留空将自动挑选本课易混考点）'
                : 'Compare Target (optional — auto-selects confusable concept)'}
            </span>
          </div>
          <input
            type="text"
            maxLength={500}
            value={compareTarget}
            onChange={(e) => onCompareTargetChange(e.target.value)}
            placeholder={lang === 'zh' ? '输入对比方法/公式/考点，如 P = 2 × (a + b)' : 'Enter concept/method B to compare...'}
            className="w-full rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
          />
          {concepts.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {concepts.slice(0, 6).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onCompareTargetChange(c.title)}
                  className="rounded-full border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 text-[10px] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                >
                  {c.title}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
