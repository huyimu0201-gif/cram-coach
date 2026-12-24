import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Flag,
  HelpCircle,
  Loader2,
  Play,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { apiPost, MockSaveQueue } from '@/lib/api';
import { MISTAKE_TAGS, mistakeTagLabel } from '@/lib/i18n';
import type { Lang, MistakeTag, MockExam, SettingsConfig } from '@/lib/types';
import { cn, formatClock } from '@/lib/utils';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { toast } from '@/components/ui/sonner';

export interface MockExamViewProps {
  course: string;
  settings: SettingsConfig | null;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone: (result: T) => void,
  ) => Promise<void>;
  lang: Lang;
}

export function MockExamView({
  course,
  settings,
  onRunAsyncJob,
  lang,
}: MockExamViewProps) {
  // Setup options
  const [durationMin, setDurationMin] = useState<number>(90);
  const [count, setCount] = useState<number>(10);
  const [allowModelSupplement, setAllowModelSupplement] = useState(false);
  const [creating, setCreating] = useState(false);

  // Active or submitted exam
  const [exam, setExam] = useState<MockExam | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [remainingSec, setRemainingSec] = useState(0);
  const [syncedRev, setSyncedRev] = useState(0);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const saveQueueRef = useRef<MockSaveQueue | null>(null);
  const autoSubmittedRef = useRef(false);
  const isOnlineModel = Boolean(settings && settings.core !== 'offline');

  // Reset exam state when switching course
  useEffect(() => {
    setExam(null);
    setActiveIdx(0);
    saveQueueRef.current = null;
    autoSubmittedRef.current = false;
  }, [course]);

  const initExam = useCallback((loaded: MockExam) => {
    if (loaded.error) {
      toast.error(loaded.error);
      return;
    }
    setExam(loaded);
    setActiveIdx(0);
    setRemainingSec(loaded.remaining_seconds ?? 0);
    setSyncedRev(loaded.revision ?? 0);
    saveQueueRef.current = new MockSaveQueue(loaded.revision ?? 0);
    autoSubmittedRef.current = loaded.status === 'submitted';
  }, []);

  const handleSubmitExam = useCallback(async () => {
    if (!exam || exam.status === 'submitted' || submitting) return;
    setSubmitting(true);
    try {
      // Flush all pending serialized mock_save calls first so latest answers are committed!
      await saveQueueRef.current?.flush();
      const res = await apiPost<MockExam>('mock_submit', {
        course,
        exam_id: exam.exam_id,
      });
      initExam(res);
      toast.success(
        lang === 'zh'
          ? `已交卷 · 总分 ${res.score ?? 0}/${res.total_points}`
          : `Submitted · Score ${res.score ?? 0}/${res.total_points}`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }, [exam, submitting, course, initExam, lang]);

  // Countdown timer calibrated from server remaining_seconds
  useEffect(() => {
    if (!exam || exam.status !== 'active') return;
    const id = window.setInterval(() => {
      setRemainingSec((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          if (!autoSubmittedRef.current) {
            autoSubmittedRef.current = true;
            handleSubmitExam();
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [exam, handleSubmitExam]);

  const handleCreateExam = async () => {
    const payload = {
      course,
      duration_min: durationMin,
      count,
      total_points: 100,
    };

    if (allowModelSupplement && isOnlineModel) {
      await onRunAsyncJob<MockExam>(
        'mock_create',
        payload,
        lang === 'zh' ? '正在组卷并按需补充薄弱题...' : 'Generating mock exam...',
        (res) => initExam(res),
      );
      return;
    }

    setCreating(true);
    try {
      const res = await apiPost<MockExam>('mock_create', payload);
      initExam(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const enqueueSave = (
    itemId: number,
    patch: {
      student_answer?: string;
      flagged?: boolean;
      guessed?: boolean;
      mistake_tag?: string;
    },
  ) => {
    if (!exam || exam.status !== 'active' || !saveQueueRef.current) return;

    // Optimistically update local item state
    setExam((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((it) => (it.item_id === itemId ? { ...it, ...patch } : it)),
      };
    });

    setSaving(true);
    saveQueueRef.current
      .enqueue(
        {
          course,
          exam_id: exam.exam_id,
          item_id: itemId,
          ...patch,
        },
        (rev) => {
          setSyncedRev(rev);
        },
        (err) => {
          toast.error(err.message);
        },
      )
      .finally(() => setSaving(false));
  };

  // Setup View
  if (!exam) {
    return (
      <div className="mx-auto max-w-4xl px-3 pb-12 pt-20 max-lg:pt-28 sm:px-6">
        <div className="surface-card overflow-hidden rounded-[26px]">
          <div className="relative aspect-[16/6] min-h-[170px] w-full overflow-hidden">
            <img
              src="/assets/cover-sprint.webp"
              alt="Mock Exam Sprint"
              className="h-full w-full object-cover"
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(95deg, color-mix(in srgb, var(--card) 94%, transparent) 0%, color-mix(in srgb, var(--card) 72%, transparent) 48%, transparent 100%)',
              }}
            />
            <div className="absolute inset-0 flex flex-col justify-center p-6 sm:p-8 max-w-md">
              <h1 className="text-2xl font-bold tracking-tight text-[var(--ink)]">
                {lang === 'zh' ? '定时模拟考场' : 'Timed Mock Exam'}
              </h1>
              <p className="mt-1.5 text-xs sm:text-sm text-[var(--mute)]">
                {lang === 'zh'
                  ? '优先抽取高星真题与薄弱项，自动核分并回流 FSRS 队列。'
                  : 'Prioritizes high-yield & weak concepts with rubric grading and FSRS reflow.'}
              </p>
            </div>
          </div>

          <div className="p-6 sm:p-8 space-y-6">
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '考试时长' : 'Duration'}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[60, 90, 120].map((min) => (
                    <button
                      key={min}
                      type="button"
                      data-testid={`mock-dur-${min}`}
                      onClick={() => setDurationMin(min)}
                      className={cn(
                        'rounded-xl border py-2.5 text-sm font-semibold transition-all cursor-pointer',
                        durationMin === min
                          ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                          : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:border-[var(--line-strong)]',
                      )}
                    >
                      {min} {lang === 'zh' ? '分钟' : 'min'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '题数上限' : 'Max Questions'}
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={count}
                  onChange={(e) => setCount(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2.5 text-sm font-mono text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-[var(--mute)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allowModelSupplement}
                onChange={(e) => setAllowModelSupplement(e.target.checked)}
                disabled={!isOnlineModel}
                className="size-4 rounded"
              />
              <span>
                {isOnlineModel
                  ? lang === 'zh'
                    ? '题库不足时允许已配置模型补充 1–3 道 ⚠️ 标记题'
                    : 'Allow configured model to supplement 1–3 ⚠️ questions if needed'
                  : lang === 'zh'
                    ? '当前离线模式，使用本地题库极速组卷'
                    : 'Offline mode — local question bank assembly'}
              </span>
            </label>

            <div className="flex justify-end">
              <button
                type="button"
                data-testid="mock-create-btn"
                disabled={creating}
                onClick={handleCreateExam}
                className="inline-flex items-center gap-2 rounded-2xl bg-[var(--solid)] px-6 py-3 text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer disabled:opacity-60"
              >
                {creating ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                <span>{lang === 'zh' ? '开始模拟考试' : 'Start Mock Exam'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Submitted Report View
  if (exam.status === 'submitted' && exam.report) {
    const report = exam.report;
    return (
      <div
        data-testid="mock-report"
        className="mx-auto max-w-5xl px-3 pb-14 pt-20 max-lg:pt-28 sm:px-6 space-y-5"
      >
        {/* Score Header Card */}
        <section className="surface-card rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-xs font-semibold text-[var(--mute)]">{exam.title}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                data-testid="mock-final-score"
                className="text-4xl font-extrabold tabular-nums text-[var(--accent)]"
              >
                {report.score}
              </span>
              <span className="text-sm font-medium text-[var(--mute)]">/ {report.total_points}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {report.review_count > 0 ? (
              <div
                data-testid="mock-fsrs-reflow"
                className="inline-flex items-center gap-2 rounded-2xl border border-[var(--warn)]/40 bg-[var(--warn-tint)] px-3.5 py-2 text-xs font-medium text-[var(--warn)]"
              >
                <Sparkles className="size-4 shrink-0" />
                <span>
                  {lang === 'zh'
                    ? `已自动回流 ${report.review_count} 题至 FSRS 复习队列与考前小抄`
                    : `${report.review_count} item(s) reflowed to FSRS & cheatsheet`}
                </span>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => setExam(null)}
              className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
            >
              {lang === 'zh' ? '再考一场' : 'New Mock Exam'}
            </button>
          </div>
        </section>

        {/* Chapter Rates & Mistake Distribution */}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="surface-card rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-[var(--ink)]">
              {lang === 'zh' ? '各章得分率' : 'Chapter Mastery'}
            </h3>
            {Object.entries(report.chapters).map(([ch, stat]) => {
              const pct = Math.round(stat.rate * 100);
              return (
                <div key={ch} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="truncate text-[var(--ink)]">{ch}</span>
                    <span className="font-mono text-[var(--mute)]">
                      {stat.score}/{stat.total_points} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--side)]">
                    <div
                      className={cn(
                        'h-full rounded-full',
                        pct >= 80 ? 'bg-[var(--good)]' : pct >= 60 ? 'bg-[var(--accent)]' : 'bg-[var(--danger)]',
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="surface-card rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-[var(--ink)]">
              {lang === 'zh' ? '本次错因分布' : 'Mistake Breakdown'}
            </h3>
            {Object.keys(report.mistake_counts).length === 0 ? (
              <p className="text-xs text-[var(--good)]">
                {lang === 'zh' ? '本次未触发错因记录，继续保持！' : 'No mistakes tagged in this session.'}
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {Object.entries(report.mistake_counts).map(([tag, cnt]) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--warn)]/40 bg-[var(--warn-tint)] px-3 py-1 text-xs font-medium text-[var(--warn)]"
                  >
                    <span>{mistakeTagLabel(tag, lang)}</span>
                    <span className="font-mono font-bold">×{cnt}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Per-Question Rubric Details */}
        <section className="space-y-3">
          <h3 className="text-sm font-bold text-[var(--ink)]">
            {lang === 'zh' ? '逐题采分点明细' : 'Question Rubric Breakdown'}
          </h3>
          {exam.items.map((item) => (
            <div
              key={item.item_id}
              className="surface-card rounded-2xl p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="rounded-lg bg-[var(--side)] px-2 py-0.5 font-mono font-bold text-[var(--ink)]">
                    #{item.position}
                  </span>
                  <span className="text-[var(--mute)]">{item.chapter}</span>
                  {item.flagged ? (
                    <span className="rounded-full bg-[var(--warn-tint)] px-2 py-0.5 text-[var(--warn)]">
                      {lang === 'zh' ? '标疑' : 'Flagged'}
                    </span>
                  ) : null}
                  {item.guessed ? (
                    <span className="rounded-full bg-[var(--danger-tint)] px-2 py-0.5 text-[var(--danger)]">
                      {lang === 'zh' ? '猜答' : 'Guessed'}
                    </span>
                  ) : null}
                </div>
                <span className="font-mono text-sm font-bold text-[var(--accent)]">
                  {item.earned_points ?? 0} / {item.points}
                </span>
              </div>

              <StreamMarkdown content={item.stem} lang={lang} />

              <div className="grid gap-2 sm:grid-cols-2 text-xs">
                <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3">
                  <div className="mb-1 font-semibold text-[var(--mute)]">
                    {lang === 'zh' ? '你的作答' : 'Your Answer'}
                  </div>
                  <div className="whitespace-pre-wrap text-[var(--ink)]">
                    {item.student_answer || (lang === 'zh' ? '（未作答）' : '(Blank)')}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3">
                  <div className="mb-1 font-semibold text-[var(--good)]">
                    {lang === 'zh' ? '参考答案' : 'Reference Answer'}
                  </div>
                  <div className="whitespace-pre-wrap text-[var(--ink)]">
                    {item.answer || '—'}
                  </div>
                </div>
              </div>

              {item.rubric && item.rubric.length > 0 ? (
                <div className="space-y-1.5 pt-1">
                  {item.rubric.map((r, ri) => (
                    <div
                      key={ri}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-xs',
                        r.hit
                          ? 'bg-[var(--good-tint)]/60 text-[var(--good)]'
                          : 'bg-[var(--danger-tint)]/60 text-[var(--danger)]',
                      )}
                    >
                      <span className="flex items-center gap-1.5">
                        {r.hit ? <Check className="size-3.5" /> : <X className="size-3.5" />}
                        <span>{r.feedback}</span>
                      </span>
                      <span className="font-mono shrink-0">
                        {r.earned_points}/{r.points}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {item.analysis ? (
                <div className="rounded-xl bg-[var(--side)]/55 px-3.5 py-2.5 text-xs text-[var(--mute)]">
                  <StreamMarkdown content={item.analysis} lang={lang} />
                </div>
              ) : null}
            </div>
          ))}
        </section>
      </div>
    );
  }

  // Active Exam Taking View
  const currentItem = exam.items[activeIdx] ?? exam.items[0];
  const answeredCount = exam.items.filter((it) => it.student_answer.trim().length > 0).length;

  return (
    <div
      data-testid="mock-active-exam"
      className="mx-auto max-w-5xl px-3 pb-14 pt-20 max-lg:pt-28 sm:px-6 space-y-4"
    >
      {/* Compact Exam Top Strip: Calibrated Countdown + Save Status + Submit */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3">
        <div className="flex items-center gap-3">
          <div
            data-testid="mock-countdown"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-mono text-sm font-bold tabular-nums',
              remainingSec <= 300
                ? 'bg-[var(--danger-tint)] text-[var(--danger)]'
                : 'bg-[var(--tint)] text-[var(--accent)]',
            )}
          >
            <Clock className="size-4" />
            <span>{formatClock(remainingSec)}</span>
          </div>
          <div className="text-xs text-[var(--mute)]">
            <span className="font-semibold text-[var(--ink)]">{answeredCount}</span>/{exam.items.length}{' '}
            {lang === 'zh' ? '已答' : 'answered'}
          </div>
          <span
            data-testid="mock-sync-rev"
            className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-[var(--mute)]"
          >
            {saving ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <CheckCircle2 className="size-3 text-[var(--good)]" />
            )}
            <span>rev {syncedRev}</span>
          </span>
        </div>

        <button
          type="button"
          data-testid="mock-submit-btn"
          disabled={submitting}
          onClick={handleSubmitExam}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs sm:text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer disabled:opacity-60"
        >
          {submitting ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          <span>{lang === 'zh' ? '立即交卷' : 'Submit Exam'}</span>
        </button>
      </div>

      {/* Answer Sheet Thumbnail Strip */}
      <div className="surface-card flex flex-wrap items-center gap-1.5 rounded-2xl p-3">
        {exam.items.map((it, idx) => {
          const answered = it.student_answer.trim().length > 0;
          const active = idx === activeIdx;
          return (
            <button
              key={it.item_id}
              type="button"
              data-testid={`mock-sheet-btn-${idx + 1}`}
              onClick={() => setActiveIdx(idx)}
              className={cn(
                'relative flex size-9 items-center justify-center rounded-xl border font-mono text-xs font-semibold transition-all cursor-pointer',
                active
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--solid-ink)]'
                  : answered
                    ? 'border-[var(--good)]/50 bg-[var(--good-tint)]/70 text-[var(--good)]'
                    : 'border-[var(--line)] bg-[var(--paper)] text-[var(--mute)] hover:border-[var(--line-strong)]',
              )}
            >
              {it.position}
              {it.flagged ? (
                <span
                  className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-[var(--warn)] ring-2 ring-[var(--card)]"
                  title={lang === 'zh' ? '标疑' : 'Flagged'}
                />
              ) : null}
              {it.guessed ? (
                <span
                  className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-[var(--danger)] ring-2 ring-[var(--card)]"
                  title={lang === 'zh' ? '猜答' : 'Guessed'}
                />
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Active Question Card */}
      {currentItem ? (
        <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--mute)]">
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-[var(--side)] px-2.5 py-0.5 font-mono font-bold text-[var(--ink)]">
                Q{currentItem.position}
              </span>
              <span>{currentItem.chapter}</span>
              {currentItem.label ? (
                <span className="rounded-full bg-[var(--warn-tint)] px-2 py-0.5 text-[var(--warn)]">
                  {currentItem.label}
                </span>
              ) : null}
            </div>
            <span className="font-mono font-semibold text-[var(--accent)]">
              {currentItem.points} {lang === 'zh' ? '分' : 'pts'}
            </span>
          </div>

          <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-4">
            <StreamMarkdown content={currentItem.stem} lang={lang} />
            {currentItem.options ? (
              <div className="mt-3 border-t border-[var(--line)]/60 pt-2.5 text-sm text-[var(--mute)] whitespace-pre-wrap">
                {currentItem.options}
              </div>
            ) : null}
          </div>

          <textarea
            data-testid="mock-answer-input"
            rows={4}
            value={currentItem.student_answer}
            onChange={(e) =>
              enqueueSave(currentItem.item_id, { student_answer: e.target.value })
            }
            placeholder={lang === 'zh' ? '在此输入作答（自动串行增量保存）...' : 'Write your answer (auto-saved sequentially)...'}
            className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="mock-flag-btn"
                onClick={() =>
                  enqueueSave(currentItem.item_id, { flagged: !currentItem.flagged })
                }
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors',
                  currentItem.flagged
                    ? 'border-[var(--warn)] bg-[var(--warn-tint)] text-[var(--warn)]'
                    : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]',
                )}
              >
                <Flag className="size-3.5" />
                <span>{lang === 'zh' ? '标疑' : 'Flag'}</span>
              </button>

              <button
                type="button"
                data-testid="mock-guess-btn"
                onClick={() =>
                  enqueueSave(currentItem.item_id, { guessed: !currentItem.guessed })
                }
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors',
                  currentItem.guessed
                    ? 'border-[var(--danger)] bg-[var(--danger-tint)] text-[var(--danger)]'
                    : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]',
                )}
              >
                <HelpCircle className="size-3.5" />
                <span>{lang === 'zh' ? '猜答' : 'Guessed'}</span>
              </button>

              <select
                aria-label={lang === 'zh' ? '自标错因' : 'Tag mistake'}
                value={currentItem.mistake_tag || ''}
                onChange={(e) =>
                  enqueueSave(currentItem.item_id, {
                    mistake_tag: e.target.value as MistakeTag | '',
                  })
                }
                className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-xs text-[var(--ink)]"
              >
                <option value="">{lang === 'zh' ? '预设错因（可选）' : 'Mistake tag'}</option>
                {MISTAKE_TAGS.map((t) => (
                  <option key={t.tag} value={t.tag}>
                    {lang === 'zh' ? t.zh : t.en}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={activeIdx <= 0}
                onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink)] disabled:opacity-40 cursor-pointer"
              >
                {lang === 'zh' ? '上一题' : 'Prev'}
              </button>
              <button
                type="button"
                disabled={activeIdx >= exam.items.length - 1}
                onClick={() => setActiveIdx((i) => Math.min(exam.items.length - 1, i + 1))}
                className="rounded-xl border border-[var(--accent)] bg-[var(--tint)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent)] disabled:opacity-40 cursor-pointer"
              >
                {lang === 'zh' ? '下一题' : 'Next'}
              </button>
            </div>
          </div>
        </section>
      ) : (
        <div className="surface-card flex items-center gap-2 rounded-2xl p-6 text-sm text-[var(--mute)]">
          <AlertCircle className="size-4" />
          <span>{lang === 'zh' ? '试卷为空' : 'Empty exam'}</span>
        </div>
      )}
    </div>
  );
}
