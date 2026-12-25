import { useState } from 'react';
import {
  ChevronDown,
  FileText,
  GitBranch,
  Lightbulb,
  ListOrdered,
  Loader2,
  Table2,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { apiPost } from '@/lib/api';
import type { ConceptSummary, Lang, PageRecord, TeachingBlock, TutorResponse } from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { StrictMermaidDiagram } from '@/components/ui/StrictMermaidDiagram';
import { toast } from '@/components/ui/sonner';

function StepsBlock({
  steps,
  cite,
  pages,
  onOpenPage,
  lang,
}: {
  steps: Array<{ number: number; text: string }>;
  cite: string;
  pages?: PageRecord[];
  onOpenPage?: (pageId: number, cite?: string) => void;
  lang: Lang;
}) {
  const [revealed, setRevealed] = useState(1);
  const allShown = revealed >= steps.length;

  return (
    <div
      data-testid="block-steps"
      className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent)]">
          <ListOrdered className="size-3.5" />
          <span>{lang === 'zh' ? '分步推导展开卡' : 'Step-by-Step Derivation'}</span>
        </span>
        {cite ? (
          <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent)]">
            {cite}
          </span>
        ) : null}
      </div>

      <div className="space-y-2">
        {steps.slice(0, revealed).map((st) => (
          <motion.div
            key={st.number}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 32 }}
            className="flex gap-2.5 rounded-xl border border-[var(--line)]/80 bg-[var(--paper)]/75 p-2.5 text-xs"
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-mono text-[10px] font-bold text-[var(--solid-ink)]">
              {st.number}
            </span>
            <div className="min-w-0 flex-1">
              <StreamMarkdown content={st.text} pages={pages} onOpenPage={onOpenPage} lang={lang} />
            </div>
          </motion.div>
        ))}
      </div>

      {steps.length > 1 ? (
        <div className="flex items-center gap-2 pt-1">
          {!allShown ? (
            <>
              <button
                type="button"
                onClick={() => {
                  playSound('pebble');
                  setRevealed((r) => Math.min(steps.length, r + 1));
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-[var(--solid)] px-3 py-1.5 text-[11px] font-semibold text-[var(--solid-ink)] cursor-pointer"
              >
                <ChevronDown className="size-3" />
                <span>
                  {lang === 'zh'
                    ? `展开下一步 (${revealed}/${steps.length})`
                    : `Next Step (${revealed}/${steps.length})`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setRevealed(steps.length)}
                className="rounded-xl border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                {lang === 'zh' ? '全部展开' : 'Show All'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setRevealed(1)}
              className="rounded-xl border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
            >
              {lang === 'zh' ? '收起至第 1 步' : 'Collapse'}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function TeachingBlockView({
  block,
  pages,
  onOpenPage,
  onSelectConcept,
  lang,
}: {
  block: TeachingBlock;
  pages?: PageRecord[];
  onOpenPage?: (pageId: number, cite?: string) => void;
  onSelectConcept?: (conceptId: number) => void;
  lang: Lang;
}) {
  if (block.type === 'intuition') {
    return (
      <div
        data-testid="block-intuition"
        className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--tint)]/30 p-4 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent)]">
            <Lightbulb className="size-3.5" />
            <span>{lang === 'zh' ? `直觉对照 · ${block.concept}` : `Intuition · ${block.concept}`}</span>
          </span>
          {block.cite ? (
            <span className="rounded-full bg-[var(--card)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent)]">
              {block.cite}
            </span>
          ) : null}
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1">
            <div className="text-[11px] font-semibold text-[var(--warn)]">
              {lang === 'zh' ? '生活直觉' : 'Intuition'}
            </div>
            <StreamMarkdown content={block.intuition} pages={pages} onOpenPage={onOpenPage} lang={lang} className="text-xs" />
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1">
            <div className="text-[11px] font-semibold text-[var(--good)]">
              {lang === 'zh' ? '严谨原理 / 定义' : 'Principle'}
            </div>
            <StreamMarkdown content={block.principle} pages={pages} onOpenPage={onOpenPage} lang={lang} className="text-xs" />
          </div>
        </div>
      </div>
    );
  }

  if (block.type === 'matrix') {
    return (
      <div
        data-testid="block-matrix"
        className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-2.5 overflow-x-auto"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
          <Table2 className="size-3.5" />
          <span>{block.columns.join('/') === '原理/特征/防护'
            ? lang === 'zh' ? '实务对照' : 'Operational comparison'
            : lang === 'zh' ? '跨章对比矩阵' : 'Comparison Matrix'}</span>
        </div>
        <table className="w-full min-w-[440px] border-collapse text-xs">
          <thead>
            <tr className="bg-[var(--side)]/70">
              {block.columns.map((col, idx) => (
                <th
                  key={idx}
                  className="border border-[var(--line)] px-3 py-2 text-left font-semibold text-[var(--ink)]"
                >
                  {col}
                </th>
              ))}
              <th className="border border-[var(--line)] px-3 py-2 text-left font-semibold text-[var(--ink)]">
                {lang === 'zh' ? '来源' : 'Source'}
              </th>
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row) => (
              <tr key={row.concept_id} className="hover:bg-[var(--paper)]/70">
                {row.cells.map((cell, ci) => (
                  <td
                    key={ci}
                    className="border border-[var(--line)] px-3 py-2 align-top text-[var(--ink)]"
                  >
                    {ci === 0 ? (
                      <div className="space-y-0.5">
                        <div className="font-semibold">{cell}</div>
                        <div className="text-[10px] text-[var(--mute)]">{row.chapter}</div>
                      </div>
                    ) : (
                      <div className="line-clamp-4 whitespace-pre-wrap text-[11px]">{cell}</div>
                    )}
                  </td>
                ))}
                <td className="border border-[var(--line)] px-3 py-2 align-top">
                  <button
                    type="button"
                    onClick={() => onOpenPage?.(row.page_id, row.cite)}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--tint)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent)] hover:brightness-95 cursor-pointer whitespace-nowrap"
                  >
                    <FileText className="size-2.5" />
                    <span>{row.cite}</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (block.type === 'steps') {
    return (
      <StepsBlock
        steps={block.steps}
        cite={block.cite}
        pages={pages}
        onOpenPage={onOpenPage}
        lang={lang}
      />
    );
  }

  if (block.type === 'mermaid') {
    return <StrictMermaidDiagram source={block.source} onNodeClick={onSelectConcept} lang={lang} />;
  }

  return null;
}

export function TutorVisualBar({
  course,
  sessionId,
  currentConceptId,
  allConcepts,
  pages,
  onOpenPage,
  onSelectConcept,
  lang,
}: {
  course: string;
  sessionId: number;
  currentConceptId: number;
  allConcepts: ConceptSummary[];
  pages?: PageRecord[];
  onOpenPage: (pageId: number, cite?: string) => void;
  onSelectConcept: (conceptId: number) => void;
  lang: Lang;
}) {
  const [compareId, setCompareId] = useState<number | ''>('');
  const [activeVisual, setActiveVisual] = useState<TeachingBlock['type'] | null>(null);
  const [fetchedBlocks, setFetchedBlocks] = useState<TeachingBlock[]>([]);
  const [loading, setLoading] = useState(false);

  const loadVisual = async (visual: TeachingBlock['type']) => {
    setLoading(true);
    setActiveVisual(visual);
    try {
      const res = await apiPost<TutorResponse>('tutor_state', {
        course,
        session_id: sessionId,
        visual,
        ...(visual === 'matrix' && compareId !== '' ? { compare_id: compareId } : {}),
      });
      const list = res.blocks ?? [];
      if (list.length === 0) {
        setFetchedBlocks([]);
        toast.info(
          visual === 'steps'
            ? lang === 'zh'
              ? '需推进到第 4 步揭晓例题后才可展开推导卡'
              : 'Steps block unlocks at Step 4'
            : visual === 'mermaid'
              ? lang === 'zh'
                ? '当前考点暂无相邻先修关系边'
                : 'No adjacent prerequisite edges for this concept'
              : lang === 'zh'
                ? '当前阶段暂无可生成的互动块'
                : 'No visual block available yet',
        );
      } else {
        playSound('glint');
        setFetchedBlocks(list);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const buttons: ReadonlyArray<{ id: TeachingBlock['type']; zh: string; en: string; icon: typeof Lightbulb }> = [
    { id: 'intuition', zh: '直觉对照', en: 'Intuition', icon: Lightbulb },
    { id: 'matrix', zh: '跨章矩阵', en: 'Matrix', icon: Table2 },
    { id: 'steps', zh: '分步推导', en: 'Steps', icon: ListOrdered },
    { id: 'mermaid', zh: '关系图', en: 'Mermaid', icon: GitBranch },
  ];

  const others = allConcepts.filter((c) => c.id !== currentConceptId);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-[var(--mute)] mr-1">
          {lang === 'zh' ? '互动块：' : 'Blocks:'}
        </span>
        {buttons.map((b) => {
          const Icon = b.icon;
          const active = activeVisual === b.id && fetchedBlocks.length > 0;
          return (
            <button
              key={b.id}
              type="button"
              data-testid={`visual-btn-${b.id}`}
              disabled={loading}
              onClick={() => loadVisual(b.id)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                active
                  ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                  : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)]',
              )}
            >
              <Icon className="size-3" />
              <span>{lang === 'zh' ? b.zh : b.en}</span>
            </button>
          );
        })}

        {others.length > 0 ? (
          <select
            aria-label={lang === 'zh' ? '对比考点' : 'Compare concept'}
            value={compareId === '' ? '' : String(compareId)}
            onChange={(e) => setCompareId(e.target.value === '' ? '' : Number(e.target.value))}
            className="ml-auto max-w-[160px] rounded-full border border-[var(--line)] bg-[var(--paper)] px-2.5 py-1 text-[10px] text-[var(--mute)]"
          >
            <option value="">{lang === 'zh' ? '矩阵对比：自动跨章' : 'Matrix: Auto'}</option>
            {others.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        ) : null}

        {loading ? <Loader2 className="size-3.5 animate-spin text-[var(--accent)]" /> : null}
      </div>

      {fetchedBlocks.length > 0 ? (
        <div className="relative space-y-2.5">
          <button
            type="button"
            onClick={() => {
              setFetchedBlocks([]);
              setActiveVisual(null);
            }}
            aria-label={lang === 'zh' ? '关闭互动块' : 'Close block'}
            className="absolute right-2 top-2 z-10 rounded-full bg-[var(--card)]/90 p-1 text-[var(--mute)] hover:text-[var(--ink)] border border-[var(--line)] cursor-pointer"
          >
            <X className="size-3" />
          </button>
          {fetchedBlocks.map((blk, i) => (
            <TeachingBlockView
              key={`${blk.type}-${i}`}
              block={blk}
              pages={pages}
              onOpenPage={onOpenPage}
              onSelectConcept={onSelectConcept}
              lang={lang}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
