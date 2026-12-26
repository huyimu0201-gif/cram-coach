import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Loader2,
  RotateCcw,
  Scale,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost } from '@/lib/api';
import { hasModel, modelProvider, providerName } from './preferences/modelPrivacy';
import { getLensAsset } from '@/lib/assets';
import { useOverlayLayer } from '@/lib/overlayStack';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { detectSectionTone } from '@/lib/v5Helpers';
import type {
  ConceptSummary,
  Lang,
  LensMeta,
  LensRunResponse,
  LensSection,
  SettingsConfig,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { getMotionTransition, usePrismPrefs } from '@/lib/prismMotion';
import { playSound } from '@/lib/prismSound';
import { OpticalBadge } from '@/components/ui/OpticalBadge';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { TraceCapsule } from '@/components/ui/TraceCapsule';
import { ThinkingOrbCanvas } from '@/components/ui/ThinkingOrbCanvas';
import { EvidenceHopsBar, EvidenceThinkingBar } from '@/components/ui/EvidenceThinkingBar';
import { toast } from '@/components/ui/sonner';

export interface LensRunnerTarget {
  lensId: string;
  conceptId?: number | null;
  questionId?: number | null;
  topic?: string;
  compareTarget?: string;
  autoRun?: boolean;
}

export interface LensRunnerModalProps {
  open: boolean;
  course: string;
  lenses: LensMeta[];
  concepts?: ConceptSummary[];
  target: LensRunnerTarget | null;
  settings: SettingsConfig | null;
  onClose: () => void;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onCancelJob?: (jobId: string) => void;
  onOpenPage: (pageId: number, cite?: string) => void;
  onJumpToConcept: (conceptId: number) => void;
  onOpenMemory: () => void;
  lang: Lang;
}

function SectionCards({
  sections,
  onOpenPage,
  lang,
}: {
  sections: LensSection[];
  onOpenPage: (pageId: number, cite?: string) => void;
  lang: Lang;
}) {
  return (
    <div className="space-y-2.5">
      {sections.map((sec, idx) => {
        const tone = detectSectionTone(`${sec.title}\n${sec.content}`);
        return (
          <div
            key={`${sec.title}-${idx}`}
            className={cn(
              'rounded-2xl border border-l-[3px] p-3.5 space-y-1.5',
              tone === 'inferred'
                ? 'border-[var(--danger)]/40 border-l-[var(--danger)] bg-[var(--danger-tint)]/35'
                : tone === 'extra'
                  ? 'border-[var(--warn)]/45 border-l-[var(--warn)] bg-[var(--warn-tint)]/40'
                  : 'border-[var(--line)] border-l-[var(--accent)] bg-[var(--paper)]/80',
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-[var(--ink)]">{sec.title}</h4>
              {tone === 'inferred' ? (
                <span className="cc-badge-danger rounded-full px-2 py-0.5 text-[10px] font-semibold">
                  {lang === 'zh' ? '⚠️ 推断/自编内容' : '⚠️ Inferred'}
                </span>
              ) : tone === 'extra' ? (
                <span className="cc-badge-warn rounded-full px-2 py-0.5 text-[10px] font-semibold">
                  {lang === 'zh' ? '🟡 资料外类比' : '🟡 Analogy'}
                </span>
              ) : null}
            </div>
            <StreamMarkdown
              content={sec.content}
              onOpenPage={onOpenPage}
              lang={lang}
              className="text-xs leading-relaxed"
            />
          </div>
        );
      })}
    </div>
  );
}

export function LensRunnerModal({
  open,
  course,
  lenses,
  concepts = [],
  target,
  settings,
  onClose,
  onRunAsyncJob,
  onCancelJob,
  onOpenPage,
  onJumpToConcept,
  onOpenMemory,
  lang,
}: LensRunnerModalProps) {
  const { zClass } = useOverlayLayer('lens-runner', 'lens-runner', open, onClose);
  const { jobs } = useWorkspace();
  const allJobs = useStore(jobs);
  const activeLensJob = useMemo(
    () =>
      Object.values(allJobs).find(
        (j) =>
          j.task === 'lens_run' &&
          (!j.course || j.course === course) &&
          (j.phase === 'running' || j.phase === 'streaming'),
      ) ?? null,
    [allJobs, course],
  );
  const [prefs] = usePrismPrefs();
  const [lensId, setLensId] = useState(target?.lensId ?? 'explain_twice');
  const [topic, setTopic] = useState(target?.topic ?? '');
  const [compareTarget, setCompareTarget] = useState(target?.compareTarget ?? '');
  const [message, setMessage] = useState('');
  const [useAi, setUseAi] = useState(false);
  const [busy, setBusy] = useState(false);

  // Results history (for socratic_probe multi-round or single-run replacement)
  const [history, setHistory] = useState<Array<{ userMessage?: string; res: LensRunResponse }>>([]);
  const [probeId, setProbeId] = useState<number | null>(null);
  const [probeRound, setProbeRound] = useState(0);
  const [probeComplete, setProbeComplete] = useState(false);

  const reasoningEnabled = hasModel(settings, 'reasoning');
  const activeLens = lenses.find((l) => l.id === lensId) ?? null;
  const isSocratic = lensId === 'socratic_probe';

  const executeRun = useCallback(
    async (opts: {
      overrideLensId?: string;
      overrideMessage?: string;
      resetProbe?: boolean;
      overrideOnline?: boolean;
    } = {}) => {
      const idToRun = opts.overrideLensId ?? lensId;
      if (!course || !idToRun) return;
      const msg = (opts.overrideMessage ?? message).trim();
      const continuingProbe =
        idToRun === 'socratic_probe' && probeId !== null && !opts.resetProbe && !probeComplete;

      const payload: Record<string, unknown> = continuingProbe
        ? {
            course,
            lens_id: idToRun,
            probe_id: probeId,
            message: msg,
          }
        : {
            course,
            lens_id: idToRun,
            ...(target?.conceptId ? { concept_id: target.conceptId } : {}),
            ...(target?.questionId ? { question_id: target.questionId } : {}),
            ...(topic.trim() ? { topic: topic.trim() } : {}),
            ...(msg ? { message: msg } : {}),
            ...(idToRun === 'steelman_compare' && compareTarget.trim()
              ? { compare_target: compareTarget.trim() }
              : {}),
          };

      if (continuingProbe && !msg) {
        toast.warning(lang === 'zh' ? '请先输入你的回答再继续追问' : 'Enter a reply to continue');
        return;
      }

      const online = reasoningEnabled && (opts.overrideOnline ?? useAi);
      setBusy(true);
      try {
        let res: LensRunResponse | null = null;
        if (online) {
          res = await onRunAsyncJob<LensRunResponse>(
            'lens_run',
            payload,
            `${activeLens?.title ?? idToRun} · ${course}`,
          );
        } else {
          res = await apiPost<LensRunResponse>('lens_run', { ...payload, offline: true });
        }
        if (!res) return;
        if (res.error) {
          toast.error(res.error);
          return;
        }
        playSound('pebble');
        if (idToRun === 'socratic_probe') {
          setProbeId(res.probe_id ?? null);
          setProbeRound(res.round ?? 1);
          setProbeComplete(Boolean(res.complete));
          setHistory((prev) =>
            opts.resetProbe || !continuingProbe
              ? [{ userMessage: msg || undefined, res }]
              : [...prev, { userMessage: msg || undefined, res }],
          );
        } else {
          setProbeId(null);
          setProbeRound(0);
          setProbeComplete(false);
          setHistory([{ userMessage: msg || undefined, res }]);
        }
        setMessage('');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [
      activeLens?.title,
      compareTarget,
      course,
      reasoningEnabled,
      lang,
      lensId,
      message,
      onRunAsyncJob,
      probeComplete,
      probeId,
      target?.conceptId,
      target?.questionId,
      topic,
      useAi,
    ],
  );

  // Sync target when modal opens
  useEffect(() => {
    if (!open || !target) return;
    setLensId(target.lensId);
    setTopic(target.topic ?? '');
    setCompareTarget(target.compareTarget ?? '');
    setMessage('');
    setUseAi(false);
    setHistory([]);
    setProbeId(null);
    setProbeRound(0);
    setProbeComplete(false);
    if (target.autoRun !== false) {
      // Trigger initial run cleanly using target values
      const payload: Record<string, unknown> = {
        course,
        lens_id: target.lensId,
        offline: true,
        ...(target.conceptId ? { concept_id: target.conceptId } : {}),
        ...(target.questionId ? { question_id: target.questionId } : {}),
        ...(target.topic ? { topic: target.topic } : {}),
        ...(target.lensId === 'steelman_compare' && target.compareTarget
          ? { compare_target: target.compareTarget }
          : {}),
      };
      setBusy(true);
      apiPost<LensRunResponse>('lens_run', payload)
        .then((res) => {
          if (res.error) {
            toast.error(res.error);
            return;
          }
          setHistory([{ res }]);
          if (target.lensId === 'socratic_probe') {
            setProbeId(res.probe_id ?? null);
            setProbeRound(res.round ?? 1);
            setProbeComplete(Boolean(res.complete));
          }
        })
        .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
        .finally(() => setBusy(false));
    }
  }, [open, target, course]);

  const latest = history.length > 0 ? history[history.length - 1].res : null;

  return (
    <AnimatePresence>
      {open ? (
        <div className={cn('fixed inset-0 flex items-center justify-center p-3 sm:p-5', zClass)}>
          <div className="fixed inset-0 bg-black/52" onClick={onClose} />
          <motion.div
            data-testid="lens-runner-modal"
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={getMotionTransition('snappy', prefs.motion)}
            className="glass-drawer relative z-10 flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2.5 min-w-0">
                {activeLens?.builtin ? (
                  <OpticalBadge
                    src={getLensAsset(activeLens.id)}
                    assetId={activeLens.id}
                    size="sm"
                  />
                ) : (
                  <Sparkles className="size-4 text-[var(--accent)] shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate text-sm sm:text-base font-bold text-[var(--ink)]">
                      {activeLens?.title ?? lensId}
                    </h2>
                    {isSocratic && probeRound > 0 ? (
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold',
                          probeComplete ? 'cc-badge-good' : 'cc-badge-accent',
                        )}
                      >
                        {lang === 'zh' ? `第 ${probeRound}/6 轮` : `Round ${probeRound}/6`}
                      </span>
                    ) : null}
                  </div>
                  <div className="truncate text-[11px] text-[var(--mute)]">
                    {latest?.topic || activeLens?.summary || course}
                    {target?.conceptId ? ` · #C${target.conceptId}` : ''}
                    {target?.questionId ? ` · #Q${target.questionId}` : ''}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={lang === 'zh' ? '关闭' : 'Close'}
                className="rounded-xl p-1.5 text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Lens Switcher Bar */}
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)]/70 bg-[var(--side)]/40 px-5 py-2.5 text-xs">
              <select
                aria-label={lang === 'zh' ? '切换认知透镜' : 'Switch lens'}
                value={lensId}
                onChange={(e) => {
                  const next = e.target.value;
                  playSound('snap');
                  setLensId(next);
                  setProbeId(null);
                  setProbeRound(0);
                  setProbeComplete(false);
                  setHistory([]);
                }}
                className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink)]"
              >
                {lenses.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.builtin ? '' : '★ '}
                    {l.title} · {l.category}
                  </option>
                ))}
              </select>

              {activeLens?.requires_compare_target ? (
                <div className="flex flex-1 items-center gap-1.5 min-w-[180px]">
                  <Scale className="size-3.5 text-[var(--accent)] shrink-0" />
                  <input
                    type="text"
                    value={compareTarget}
                    onChange={(e) => setCompareTarget(e.target.value)}
                    placeholder={lang === 'zh' ? '对比项 B（留空自动匹配）' : 'Compare target B (optional)'}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-xs text-[var(--ink)]"
                    list="lens-compare-concepts"
                  />
                  <datalist id="lens-compare-concepts">
                    {concepts.slice(0, 20).map((c) => (
                      <option key={c.id} value={c.title} />
                    ))}
                  </datalist>
                </div>
              ) : (
                <input
                  type="text"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder={lang === 'zh' ? '可选主题关键词...' : 'Optional topic...'}
                  className="flex-1 min-w-[140px] rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-xs text-[var(--ink)]"
                />
              )}

              {reasoningEnabled && settings ? (
                <label className="inline-flex items-center gap-1 text-[11px] text-[var(--mute)] cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={useAi}
                    onChange={(e) => setUseAi(e.target.checked)}
                  />
                  <span>{lang === 'zh' ? '模型推理' : 'Use AI'} · {providerName(modelProvider(settings, 'reasoning'), lang)}</span>
                </label>
              ) : null}

              {activeLensJob && onCancelJob ? (
                <button
                  type="button"
                  data-testid="lens-runner-toolbar-cancel-btn"
                  onClick={() => onCancelJob(activeLensJob.jobId)}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--danger)]/45 bg-[var(--danger-tint)]/80 px-3 py-1.5 text-xs font-semibold text-[var(--danger)] hover:brightness-95 cursor-pointer"
                >
                  <Square className="size-3 fill-current" />
                  <span>{lang === 'zh' ? '取消' : 'Cancel'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => executeRun({ resetProbe: true })}
                  className="inline-flex items-center gap-1 rounded-xl bg-[var(--solid)] px-3 py-1.5 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                >
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
                  <span>{lang === 'zh' ? (history.length > 0 ? '重新运行' : '运行透镜') : 'Run'}</span>
                </button>
              )}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <EvidenceThinkingBar
                course={course}
                tasks={['lens_run']}
                onOpenPage={onOpenPage}
                onCancel={onCancelJob}
                lang={lang}
              />
              {latest?.evidence_hops?.length ? (
                <EvidenceHopsBar
                  hops={latest.evidence_hops}
                  onOpenPage={onOpenPage}
                  lang={lang}
                />
              ) : null}
              {busy && history.length === 0 ? (
                <div className="flex items-center justify-center gap-3 py-16 text-xs text-[var(--mute)]">
                  <ThinkingOrbCanvas size="md" ariaLabel="Running lens" />
                  <span>{lang === 'zh' ? '正在执行认知透镜...' : 'Running lens...'}</span>
                </div>
              ) : history.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--line)] p-8 text-center text-xs text-[var(--mute)] space-y-1">
                  <p className="font-semibold text-[var(--ink)]">{activeLens?.title}</p>
                  <p>{activeLens?.summary}</p>
                  <p className="pt-2">
                    {lang === 'zh' ? '点击上方「运行透镜」或输入问题开始。' : 'Click Run or enter a question to begin.'}
                  </p>
                </div>
              ) : (
                history.map((entry, idx) => (
                  <div key={idx} className="space-y-3">
                    {entry.userMessage ? (
                      <div className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[var(--solid)] px-3.5 py-2 text-xs text-[var(--solid-ink)] whitespace-pre-wrap">
                          {entry.userMessage}
                        </div>
                      </div>
                    ) : null}

                    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--mute)]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[var(--accent)]">
                            {activeLens?.title ?? entry.res.lens_id}
                          </span>
                          {entry.res.compare_target ? (
                            <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 font-medium text-[var(--accent)]">
                              vs {entry.res.compare_target}
                            </span>
                          ) : null}
                          {entry.res.round ? (
                            <span className="font-mono">R{entry.res.round}/6</span>
                          ) : null}
                        </div>
                        <span className="rounded-md bg-[var(--side)] px-1.5 py-0.5 font-mono">
                          {entry.res.provider}
                        </span>
                      </div>

                      {entry.res.warning ? (
                        <div className="flex items-start gap-2 rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-tint)]/65 px-3 py-2 text-[11px] text-[var(--warn)]">
                          <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                          <span>{entry.res.warning}</span>
                        </div>
                      ) : null}

                      {entry.res.sections && entry.res.sections.length > 0 ? (
                        <SectionCards
                          sections={entry.res.sections}
                          onOpenPage={onOpenPage}
                          lang={lang}
                        />
                      ) : (
                        <StreamMarkdown
                          content={entry.res.content}
                          onOpenPage={onOpenPage}
                          lang={lang}
                          className="text-xs leading-relaxed"
                        />
                      )}

                      {entry.res.sources && entry.res.sources.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {entry.res.sources.map((src, si) => (
                            <button
                              key={`${src.page_id}-${si}`}
                              type="button"
                              title={src.quote}
                              onClick={() => onOpenPage(src.page_id, src.cite)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                            >
                              <FileText className="size-2.5" />
                              <span>{src.cite}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}

                      <TraceCapsule
                        trace={entry.res.trace}
                        onOpenPage={onOpenPage}
                        onJumpToConcept={onJumpToConcept}
                        onOpenMemory={onOpenMemory}
                        lang={lang}
                      />
                    </div>
                  </div>
                ))
              )}

              {isSocratic && probeComplete ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--good)]/40 bg-[var(--good-tint)]/65 px-4 py-3 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-[var(--good)]">
                    <CheckCircle2 className="size-4" />
                    <span>
                      {lang === 'zh'
                        ? '苏格拉底 6 轮追问已收敛为判断准则'
                        : 'Socratic probe completed (6 rounds converged)'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => executeRun({ resetProbe: true, overrideMessage: '' })}
                    className="rounded-xl bg-[var(--solid)] px-3 py-1.5 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer"
                  >
                    {lang === 'zh' ? '开启新追问' : 'Start New Probe'}
                  </button>
                </div>
              ) : null}
            </div>

            {/* Footer Composer */}
            <div className="border-t border-[var(--line)] bg-[var(--card)]/90 px-5 py-3">
              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  disabled={busy || (isSocratic && probeComplete)}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey || !e.shiftKey) && e.key === 'Enter') {
                      e.preventDefault();
                      executeRun();
                    }
                  }}
                  placeholder={
                    isSocratic && probeId !== null && !probeComplete
                      ? lang === 'zh'
                        ? `回答第 ${probeRound} 轮追问...`
                        : `Reply to round ${probeRound}...`
                      : lang === 'zh'
                        ? '输入补充问题（可选），按 Enter 运行...'
                        : 'Optional question or follow-up...'
                  }
                  className="flex-1 resize-none rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={busy || (isSocratic && probeComplete)}
                  onClick={() => executeRun()}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                >
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                  <span>
                    {isSocratic && probeId !== null && !probeComplete
                      ? lang === 'zh'
                        ? '回应'
                        : 'Reply'
                      : lang === 'zh'
                        ? '发送'
                        : 'Send'}
                  </span>
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
