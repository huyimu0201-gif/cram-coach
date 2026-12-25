import { memo, useEffect, useMemo, useState } from 'react';
import { FileText, GitFork, Square } from 'lucide-react';
import { MASCOT_ASSETS } from '@/lib/assets';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import type { EvidenceHop, Lang } from '@/lib/types';
import { cn } from '@/lib/utils';
import { ThinkingBar } from '@/components/ui/PromptKit';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';

export const EvidenceHopsBar = memo(function EvidenceHopsBar({
  hops,
  onOpenPage,
  lang = 'zh',
  className,
}: {
  hops?: EvidenceHop[];
  onOpenPage?: (pageId: number, cite?: string) => void;
  lang?: Lang;
  className?: string;
}) {
  if (!hops || hops.length === 0) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)} data-testid="evidence-hops-bar">
      {hops.map((h, i) => {
        const isT0Auth = h.authority === 'T0_final_review' || h.tier === 'T0';
        return (
          <button
            key={`${h.hop}-${h.page_id}-${i}`}
            type="button"
            onClick={() => onOpenPage?.(h.page_id)}
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold cursor-pointer transition-colors',
              h.hop === 1 && isT0Auth
                ? 'cc-tier-t0'
                : h.hop === 2
                  ? 'border border-[var(--accent)]/35 bg-[var(--tint)]/65 text-[var(--accent)]'
                  : 'cc-tier-t2',
            )}
          >
            {h.hop === 2 ? <GitFork className="size-2.5" /> : <FileText className="size-2.5" />}
            <span>
              {h.hop === 1
                ? isT0Auth
                  ? lang === 'zh' ? `H1 T0 权威 p#${h.page_id}` : `H1 T0 p#${h.page_id}`
                  : lang === 'zh' ? `H1 主证 ${h.tier} p#${h.page_id}` : `H1 ${h.tier} p#${h.page_id}`
                : lang === 'zh' ? `H2 先修补查 ${h.tier} p#${h.page_id}` : `H2 Prereq ${h.tier} p#${h.page_id}`}
            </span>
          </button>
        );
      })}
    </div>
  );
});

/**
 * Isolated SSE thinking indicator subscribing strictly to matching job(s).
 * Shows real-time 2-hop evidence progress and smooth streaming markdown tail.
 */
export const EvidenceThinkingBar = memo(function EvidenceThinkingBar({
  course,
  tasks,
  onOpenPage,
  onCancel,
  lang = 'zh',
  className,
}: {
  course: string;
  tasks: readonly string[];
  onOpenPage?: (pageId: number, cite?: string) => void;
  onCancel?: (jobId: string) => void;
  lang?: Lang;
  className?: string;
}) {
  const { jobs } = useWorkspace();
  const allJobs = useStore(jobs);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const activeJob = useMemo(() => {
    const list = Object.values(allJobs);
    return (
      list.find(
        (j) =>
          (j.phase === 'running' || j.phase === 'streaming') &&
          (!j.course || j.course === course) &&
          tasks.includes(j.task),
      ) ?? null
    );
  }, [allJobs, course, tasks]);

  useEffect(() => {
    if (!activeJob) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeJob?.jobId]);

  if (!activeJob) return null;

  const elapsedSec = Math.max(0, Math.floor((nowMs - activeJob.startedAt) / 1000));
  const elapsedLabel = `${String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:${String(elapsedSec % 60).padStart(2, '0')}`;

  const stageText =
    activeJob.stage === 'evidence'
      ? lang === 'zh'
        ? '正在执行 2 跳证据补查（优先核验 T0 权威来源）...'
        : 'Running 2-hop evidence lookup...'
      : activeJob.label;

  return (
    <div
      data-testid="evidence-thinking-bar"
      className={cn(
        'rounded-2xl border border-[var(--accent)]/35 bg-[var(--tint)]/28 p-3.5 space-y-2.5',
        className,
      )}
    >
      <div className="flex items-center gap-2.5">
        <img
          src={MASCOT_ASSETS.thinking}
          alt=""
          width={24}
          height={24}
          loading="lazy"
          decoding="async"
          className="size-6 shrink-0 rounded-lg object-contain"
        />
        <ThinkingBar text={stageText} className="flex-1 min-w-0" />
        <span className="shrink-0 rounded-full bg-[var(--side)] px-2 py-0.5 font-mono text-[10px] text-[var(--mute)] cc-tabular">
          {elapsedLabel}
        </span>
        {onCancel ? (
          <button
            type="button"
            data-testid="lens-runner-cancel-btn"
            onClick={() => onCancel(activeJob.jobId)}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--danger)]/40 bg-[var(--danger-tint)]/75 px-2.5 py-1 text-[11px] font-semibold text-[var(--danger)] hover:brightness-95 cursor-pointer"
          >
            <Square className="size-2.5 fill-current" />
            <span>{lang === 'zh' ? '取消' : 'Cancel'}</span>
          </button>
        ) : null}
      </div>

      {activeJob.evidence_hops?.length ? (
        <EvidenceHopsBar hops={activeJob.evidence_hops} onOpenPage={onOpenPage} lang={lang} />
      ) : null}

      {activeJob.deltaText ? (
        <div className="rounded-xl border border-[var(--line)]/70 bg-[var(--card)]/90 px-3.5 py-2.5 cc-reading-column">
          <StreamMarkdown
            content={activeJob.deltaText}
            streaming
            onOpenPage={onOpenPage}
            lang={lang}
            className="text-sm"
          />
        </div>
      ) : null}
    </div>
  );
});
