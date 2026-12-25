import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Loader2,
  MessageSquare,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { getLensAsset } from '@/lib/assets';
import { friendlyError } from '@/lib/friendlyErrors';
import { mistakeTagLabel } from '@/lib/i18n';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import type { Lang } from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { OpticalBadge } from '@/components/ui/OpticalBadge';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { toast } from '@/components/ui/sonner';

export interface NodeDigestDrawerProps {
  open: boolean;
  course: string;
  conceptId: number | null;
  onClose: () => void;
  onJumpToTutor: (conceptId: number) => void;
  lang: Lang;
}

/**
 * Knowledge Graph node recall drawer (Vaul secondary sheet).
 * Shows distilled Study Digest upfront; raw concept_messages stay collapsed by default.
 */
export function NodeDigestDrawer({
  open,
  course,
  conceptId,
  onClose,
  onJumpToTutor,
  lang,
}: NodeDigestDrawerProps) {
  const { study } = useWorkspace();
  const digest = useStore(study.nodeDigest);
  const [loading, setLoading] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [conversationOpen, setConversationOpen] = useState(false);
  const [revealedQids, setRevealedQids] = useState<Record<number, boolean>>({});
  const [evergreen, setEvergreen] = useState(false);
  const [evergreenBusy, setEvergreenBusy] = useState(false);

  useEffect(() => {
    if (!open || !course || conceptId === null) return;
    setConversationOpen(false);
    setRevealedQids({});
    setEvergreen(false);
    setLoading(true);
    study
      .refreshNodeDigest(course, conceptId)
      .catch((err) => toast.error(friendlyError(err).message))
      .finally(() => setLoading(false));
  }, [open, course, conceptId, study]);

  const handleSummarize = async () => {
    if (!course || conceptId === null) return;
    setSummarizing(true);
    try {
      await study.summarizeNodeDigest(course, conceptId);
      playSound('crystal');
      toast.success(lang === 'zh' ? '已提炼 3 句考前要点' : 'Generated 3-sentence summary');
    } catch (err) {
      toast.error(friendlyError(err).message);
    } finally {
      setSummarizing(false);
    }
  };

  const handleToggleEvergreen = async () => {
    if (!course || conceptId === null) return;
    setEvergreenBusy(true);
    try {
      const next = !evergreen;
      await study.setEvergreen(course, { concept_id: conceptId }, next);
      setEvergreen(next);
      playSound('snap');
      toast.success(next ? (lang === 'zh' ? '已加常青星标（保留率 0.80）' : 'Marked evergreen') : lang === 'zh' ? '已取消常青星标' : 'Unmarked evergreen');
    } catch (err) {
      toast.error(friendlyError(err).message);
    } finally {
      setEvergreenBusy(false);
    }
  };

  const active = digest && digest.course === course && digest.concept_id === conceptId ? digest : null;

  return (
    <VaulDrawerShell
      open={open}
      onClose={onClose}
      overlayId="node-digest-drawer"
      testId="node-digest-drawer"
      maxWidthClass="max-w-xl"
      panelClassName="pt-20 sm:pt-24"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">
            {lang === 'zh' ? '节点学习精华卡' : 'Node Study Digest'}
          </div>
          <h2 className="mt-0.5 truncate text-base font-bold text-[var(--ink)]">
            {active?.title ?? (lang === 'zh' ? '正在载入节点...' : 'Loading node...')}
          </h2>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {conceptId !== null ? (
            <button
              type="button"
              disabled={evergreenBusy}
              onClick={handleToggleEvergreen}
              title={lang === 'zh' ? '常青星标（长期 0.80 保留率）' : 'Evergreen star'}
              className={cn(
                'inline-flex size-8 items-center justify-center rounded-xl border cursor-pointer disabled:opacity-50',
                evergreen
                  ? 'cc-tier-t0 border-transparent'
                  : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--warn)]',
              )}
            >
              <Star className={cn('size-3.5', evergreen && 'fill-current')} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label={lang === 'zh' ? '关闭节点精华' : 'Close node digest'}
            className="inline-flex size-8 items-center justify-center rounded-xl text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs cc-reading-prose">
        {loading && !active ? (
          <div className="flex items-center justify-center py-16 text-[var(--mute)]">
            <Loader2 className="size-5 animate-spin mr-2" />
            <span>{lang === 'zh' ? '正在聚合节点精华...' : 'Loading digest...'}</span>
          </div>
        ) : active ? (
          <>
            {/* AI 3-Sentence Summary Action + Display */}
            <section className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--tint)]/30 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-bold text-[var(--ink)]">
                  <Sparkles className="size-3.5 text-[var(--accent)]" />
                  <span>{lang === 'zh' ? '考前 3 句精华要点' : '3-Sentence Exam Summary'}</span>
                </span>
                <button
                  type="button"
                  data-testid="node-digest-summarize-btn"
                  disabled={summarizing || active.conversation.rounds === 0}
                  onClick={handleSummarize}
                  title={
                    active.conversation.rounds === 0
                      ? lang === 'zh' ? '暂无历史讨论可浓缩' : 'No conversation to summarize'
                      : undefined
                  }
                  className="inline-flex items-center gap-1 rounded-xl bg-[var(--solid)] px-3 py-1 text-[11px] font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer disabled:opacity-45"
                >
                  {summarizing ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
                  <span>
                    {active.summary.length > 0
                      ? lang === 'zh' ? '已生成要点' : 'Summarized'
                      : lang === 'zh' ? 'AI 一键浓缩 3 句要点' : 'AI Summarize (3 lines)'}
                  </span>
                </button>
              </div>
              {active.summary.length > 0 ? (
                <ol className="space-y-1.5 pl-4 list-decimal text-[var(--ink)] leading-relaxed">
                  {active.summary.map((pt, i) => (
                    <li key={i}>{pt}</li>
                  ))}
                </ol>
              ) : (
                <p className="text-[11px] text-[var(--mute)]">
                  {active.conversation.rounds > 0
                    ? lang === 'zh'
                      ? '点击右上按钮，让已配置的推理模型将完整讨论浓缩为 3 句高频考前要点（仅显式点击时调用）。'
                      : 'Click above to distill past rounds into 3 concise exam points.'
                    : lang === 'zh'
                      ? '当前节点尚未产生多轮讨论，进入精讲舞台学习后即可浓缩。'
                      : 'Start a tutor lesson to generate summary points.'}
                </p>
              )}
            </section>

            {/* Core Conclusion */}
            <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-1.5">
              <div className="font-semibold text-[var(--mute)]">
                {lang === 'zh' ? '核心结论' : 'Core Definition'}
              </div>
              <div className="cc-reading-column">
                <StreamMarkdown content={active.core} lang={lang} className="text-xs leading-relaxed" />
              </div>
            </section>

            {/* User Notes */}
            {active.note ? (
              <section className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/80 p-4 space-y-1.5">
                <div className="font-semibold text-[var(--accent)]">
                  {lang === 'zh' ? '我的笔记' : 'My Notes'}
                </div>
                <div className="whitespace-pre-wrap text-[var(--ink)] leading-relaxed cc-reading-column">
                  {active.note}
                </div>
              </section>
            ) : null}

            {/* Red Cards Summary */}
            {active.red_cards.length > 0 ? (
              <section className="rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger-tint)]/35 p-4 space-y-2">
                <div className="flex items-center gap-1.5 font-bold text-[var(--danger)]">
                  <AlertTriangle className="size-3.5" />
                  <span>{lang === 'zh' ? `关联红牌错题 (${active.red_cards.length})` : `Red Cards (${active.red_cards.length})`}</span>
                </div>
                <div className="space-y-1.5">
                  {active.red_cards.map((q) => (
                    <div key={`red-${q.qid}`} className="rounded-xl border border-[var(--danger)]/25 bg-[var(--card)]/90 p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-mono font-bold text-[var(--danger)]">Q#{q.qid}</span>
                        {q.mistake_tag ? (
                          <span className="cc-badge-warn rounded-full px-1.5 py-0.2 font-semibold">
                            {mistakeTagLabel(q.mistake_tag, lang)}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[var(--ink)] line-clamp-2">{q.stem}</div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {/* Associated T0 Questions */}
            {active.t0_questions.length > 0 ? (
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[var(--ink)]">
                    {lang === 'zh' ? `关联 T0 原题 (${active.t0_questions.length})` : `T0 Questions (${active.t0_questions.length})`}
                  </span>
                  <span className="text-[10px] text-[var(--mute)]">
                    {lang === 'zh' ? '默认隐藏答案，先回忆再核对' : 'Tap to reveal'}
                  </span>
                </div>
                <div className="space-y-2">
                  {active.t0_questions.map((q) => {
                    const shown = Boolean(revealedQids[q.qid]);
                    return (
                      <div key={q.qid} className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="cc-tier-t0 rounded-full px-1.5 py-0.2 font-mono text-[9.5px] font-semibold">
                            T0 · Q#{q.qid}
                          </span>
                          <button
                            type="button"
                            onClick={() => setRevealedQids((prev) => ({ ...prev, [q.qid]: !prev[q.qid] }))}
                            className="text-[10px] font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            {shown ? (lang === 'zh' ? '收起答案' : 'Hide') : lang === 'zh' ? '展开参考答案' : 'Reveal'}
                          </button>
                        </div>
                        <div className="text-[var(--ink)] leading-relaxed">{q.stem}</div>
                        {shown ? (
                          <div className="rounded-lg border border-[var(--good)]/35 bg-[var(--good-tint)]/45 p-2.5 text-[11px] space-y-1">
                            <div className="font-semibold text-[var(--good)]">{q.answer || '—'}</div>
                            {q.analysis ? <div className="text-[var(--ink)]">{q.analysis}</div> : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Applied Thinking Lenses */}
            {active.lenses.length > 0 ? (
              <section className="space-y-2">
                <div className="font-bold text-[var(--ink)]">
                  {lang === 'zh' ? `已跑过的认知透镜 (${active.lenses.length})` : `Applied Lenses (${active.lenses.length})`}
                </div>
                <div className="space-y-2">
                  {active.lenses.map((l) => (
                    <div key={l.lens_id} className="flex items-start gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--paper)]/75 p-3">
                      <OpticalBadge
                        src={getLensAsset(l.lens_id)}
                        assetId={l.lens_id}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-mono text-[10px] font-semibold text-[var(--accent)]">{l.lens_id}</div>
                        <p className="text-[11px] text-[var(--ink)] leading-relaxed line-clamp-4">{l.summary}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {/* Collapsed Original Conversation */}
            <section className="border-t border-[var(--line)]/80 pt-3">
              <button
                type="button"
                data-testid="node-digest-conversation-toggle"
                aria-expanded={conversationOpen}
                onClick={() => setConversationOpen((v) => !v)}
                className="flex w-full items-center justify-between rounded-xl border border-[var(--line)] bg-[var(--paper)]/70 px-3.5 py-2.5 text-xs font-semibold text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <MessageSquare className="size-3.5" />
                  <span>
                    {conversationOpen
                      ? lang === 'zh'
                        ? `收起当时完整推导（${active.conversation.rounds} 轮）`
                        : `Hide full derivation (${active.conversation.rounds} rounds)`
                      : lang === 'zh'
                        ? `展开当时完整推导（${active.conversation.rounds} 轮）`
                        : `Expand full derivation (${active.conversation.rounds} rounds)`}
                  </span>
                </span>
                {conversationOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>

              {conversationOpen ? (
                <div className="mt-2.5 space-y-2">
                  {active.conversation.messages.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-[var(--mute)]">
                      {lang === 'zh' ? '暂无原始对话记录' : 'No raw messages yet'}
                    </div>
                  ) : (
                    active.conversation.messages.map((m, idx) => (
                      <div
                        key={idx}
                        className={cn(
                          'rounded-xl px-3 py-2 text-[11px] leading-relaxed',
                          m.role === 'user'
                            ? 'bg-[var(--solid)] text-[var(--solid-ink)] ml-6'
                            : 'border border-[var(--line)] bg-[var(--card)] text-[var(--ink)] mr-4',
                        )}
                      >
                        <StreamMarkdown content={m.content} lang={lang} className="text-[11px]" />
                      </div>
                    ))
                  )}
                </div>
              ) : null}
            </section>
          </>
        ) : null}
      </div>

      {/* Footer CTA */}
      {conceptId !== null ? (
        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
          >
            {lang === 'zh' ? '关闭' : 'Close'}
          </button>
          <button
            type="button"
            data-testid="node-digest-open-tutor-btn"
            onClick={() => {
              onClose();
              onJumpToTutor(conceptId);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer"
          >
            <span>{lang === 'zh' ? '进入私教精讲舞台' : 'Open in Tutor'}</span>
            <ArrowRight className="size-3.5" />
          </button>
        </div>
      ) : null}
    </VaulDrawerShell>
  );
}
