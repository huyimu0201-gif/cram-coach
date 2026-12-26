import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  FileText,
  History,
  ImagePlus,
  Loader2,
  Settings2,
  Sparkles,
  Upload,
} from 'lucide-react';
import { apiPost, getMediaUrl, uploadMedia } from '@/lib/api';
import { canReadScans, destination, modelProvider, providerName } from '@/components/preferences/modelPrivacy';
import { MISTAKE_TAGS, VISION_ERROR_META, mistakeTagLabel } from '@/lib/i18n';
import type {
  Lang,
  MediaItem,
  MistakeTag,
  OutlineResponse,
  SettingsConfig,
  VisionSolution,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { DropzoneField } from '@/components/ui/DropzoneField';
import { TraceCapsule } from '@/components/ui/TraceCapsule';
import { PrismImageLightbox } from '@/components/ui/PrismPrimitives';
import '@/styles/vision.css';
import { AICitationsBar, ChainOfThought } from '@/components/ui/AIWorkbench';
import { toast } from '@/components/ui/sonner';

interface RecentVisionEntry {
  solution_id: number;
  media_id: number;
  snippet: string;
}

function loadRecent(course: string): RecentVisionEntry[] {
  try {
    const raw = localStorage.getItem(`cc_vision_recent_${course}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecent(course: string, list: RecentVisionEntry[]) {
  try {
    localStorage.setItem(`cc_vision_recent_${course}`, JSON.stringify(list.slice(0, 12)));
  } catch {
    // Ignore storage quota errors
  }
}

export function VisionSolverView({
  course,
  outline,
  settings,
  onRunAsyncJob,
  onOpenPage,
  onOpenSettings,
  onJumpToFsrs,
  initialMedia,
  lang,
}: {
  course: string;
  outline: OutlineResponse | null;
  settings: SettingsConfig | null;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onOpenPage: (pageId: number, cite?: string) => void;
  onOpenSettings: () => void;
  onJumpToFsrs: () => void;
  initialMedia?: MediaItem | null;
  lang: Lang;
}) {
  const [media, setMedia] = useState<MediaItem | null>(null);
  const [uploading, setUploading] = useState(false);
  const [questionNote, setQuestionNote] = useState('');
  const [conceptId, setConceptId] = useState<number | ''>('');
  const [solving, setSolving] = useState(false);
  const [solution, setSolution] = useState<VisionSolution | null>(null);
  const [saveTag, setSaveTag] = useState<MistakeTag>('no_idea');
  const [savingCard, setSavingCard] = useState(false);
  const [recent, setRecent] = useState<RecentVisionEntry[]>(() => loadRecent(course));
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; meta: string } | null>(null);

  const revision = useRef(0);

  useEffect(() => {
    revision.current++;
    setMedia(initialMedia ?? null);
    setSolution(null);
    setQuestionNote('');
    setConceptId('');
    setRecent(loadRecent(course));
    setUploading(false);
    setSolving(false);
    setSavingCard(false);
    return () => { revision.current++; };
  }, [course, initialMedia]);

  const handleUploadFile = useCallback(
    async (file: Blob) => {
      if (!course) return;
      const version = ++revision.current;
      setUploading(true);
      setSolution(null);
      try {
        const uploaded = await uploadMedia(course, file);
        if (version !== revision.current) return;
        playSound('glint');
        setMedia(uploaded);
        toast.success(
          lang === 'zh'
            ? `已上传图片 #${uploaded.id} (${uploaded.width}×${uploaded.height})`
            : `Uploaded image #${uploaded.id} (${uploaded.width}×${uploaded.height})`,
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        if (version === revision.current) setUploading(false);
      }
    },
    [course, lang],
  );

  const handleSolve = async () => {
    if (!media || solving || savingCard || !canReadScans(settings)) {
      if (!media) toast.error(lang === 'zh' ? '请先粘贴或上传题目截图' : 'Upload or paste a screenshot first');
      return;
    }
    const version = ++revision.current;
    setSolving(true);
    const params: Record<string, unknown> = {
      course,
      media_id: media.id,
      ...(questionNote.trim() ? { question: questionNote.trim() } : {}),
      ...(conceptId !== '' ? { concept_id: conceptId } : {}),
    };
    try {
      // P1-09: Wait for terminal SSE completion before clearing `solving`.
      const res = await onRunAsyncJob<VisionSolution>(
        'vision_solve',
        params,
        lang === 'zh' ? '正在识图并检索本课公式解题...' : 'Solving screenshot with course context...',
      );
      if (!res || version !== revision.current) return;
      if (res.error) {
        toast.error(res.error);
        return;
      }
      setSolution(res);
      if (res.code) {
        toast.warning(res.warning || VISION_ERROR_META[res.code]?.[lang] || res.code);
        return;
      }
      playSound('crystal');
      if (res.solution_id && res.media) {
        const nextEntry: RecentVisionEntry = {
          solution_id: res.solution_id,
          media_id: res.media.id,
          snippet: (res.question || res.formula || `Solution #${res.solution_id}`).slice(0, 32),
        };
        setRecent((prev) => {
          const next = [nextEntry, ...prev.filter((x) => x.solution_id !== res.solution_id)].slice(0, 12);
          saveRecent(course, next);
          return next;
        });
      }
    } finally {
      if (version === revision.current) setSolving(false);
    }
  };

  const handleLoadRecent = async (sid: number) => {
    const version = ++revision.current;
    try {
      const res = await apiPost<VisionSolution>('vision_get', { course, solution_id: sid });
      if (version !== revision.current) return;
      setSolution(res);
      setQuestionNote('');
      setConceptId('');
      if (res.media) setMedia(res.media);
      if (res.mistake_tag) setSaveTag(res.mistake_tag);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveToRadar = async () => {
    if (!solution?.solution_id) return;
    const version = ++revision.current;
    setSavingCard(true);
    try {
      const updated = await apiPost<VisionSolution>('vision_save', {
        course,
        solution_id: solution.solution_id,
        mistake_tag: saveTag,
      });
      if (version !== revision.current) return;
      setSolution(updated);
      playSound('crystal');
      toast.success(
        lang === 'zh'
          ? `已加入错题，并生成带图复习卡 #${updated.card_id}`
          : `Saved to radar & created FSRS card #${updated.card_id}`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      if (version === revision.current) setSavingCard(false);
    }
  };

  const visionDisabled = !canReadScans(settings);
  const busy = solving || savingCard || uploading;
  const zh = lang === 'zh';
  return (
    <div className="nw-page nw-vision">
      <header className="nw-heading">
        <h1>{zh ? '截图解题' : 'Solve a screenshot'}</h1>
        <button type="button" onClick={onOpenSettings} className="nw-btn" data-testid="vision-provider">
          <Settings2 />
          {visionDisabled || !settings ? (zh ? '设置识图服务' : 'Configure vision') :
            (zh ? '识图服务 · ' : 'Vision · ') + providerName(modelProvider(settings, 'vision'), lang)}
        </button>
      </header>
      <div className="grid gap-5 lg:grid-cols-[minmax(320px,0.92fr)_minmax(0,1.25fr)] items-start">
        {/* Left: Upload / Paste Zone */}
        <section className="space-y-4">
          <div className="surface-card rounded-2xl p-5 space-y-4">
            <DropzoneField
              testId="vision-dropzone"
              accept={{ 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'] }}
              maxSize={6 * 1024 * 1024}
              disabled={busy}
              onFiles={(files) => {
                if (files[0]) handleUploadFile(files[0]);
              }}
              onReject={(msg) => toast.error(msg)}
              className="flex min-h-[220px] flex-col items-center justify-center p-5 text-center"
            >
              {uploading ? (
                <div className="flex flex-col items-center gap-2 text-[var(--accent)]">
                  <Loader2 className="size-7 animate-spin" />
                  <span className="text-sm font-medium">{lang === 'zh' ? '正在检查图片…' : 'Uploading...'}</span>
                </div>
              ) : media ? (
                <div
                  className="w-full space-y-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setLightbox({
                        src: getMediaUrl(course, media.id),
                        alt: `Uploaded screenshot #${media.id}`,
                        meta: `${media.width} × ${media.height} · ${media.mime}`,
                      })
                    }
                    className="block w-full overflow-hidden rounded-xl border border-[var(--line)] bg-black/[0.03] cursor-zoom-in"
                  >
                    <img
                      decoding="async"
                      src={getMediaUrl(course, media.id)}
                      alt="Uploaded problem"
                      className="max-h-72 w-full object-contain"
                    />
                  </button>
                  <div className="flex items-center justify-between text-[13px] text-[var(--mute)]">
                    <span className="font-mono">
                      Media #{media.id} · {media.width}×{media.height} · {media.mime}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { revision.current++; setMedia(null); setSolution(null); }}
                      className="font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      {lang === 'zh' ? '更换图片' : 'Replace'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--tint)] text-[var(--accent)]">
                    <Upload className="size-5" />
                  </div>
                  <div className="text-sm font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '拖入图片、选择文件或按 Ctrl+V' : 'Press Ctrl+V to paste, or drop/click image'}
                  </div>
                  <p className="text-[13px] text-[var(--mute)]">
                    {lang === 'zh'
                      ? '支持 PNG / JPEG，单文件 ≤ 6 MiB（自动剥离元数据并按课程去重）'
                      : 'PNG / JPEG up to 6 MiB (metadata stripped, deduplicated)'}
                  </p>
                </div>
              )}
            </DropzoneField>

            <div className="space-y-3 text-sm">
              <label className="block space-y-1">
                <span className="font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '补充要求（可选，最多 2000 字）' : 'Additional prompt (optional)'}
                </span>
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={questionNote}
                  onChange={(e) => setQuestionNote(e.target.value)}
                  placeholder={lang === 'zh' ? '例如，请解释这里为什么用面积公式' : 'e.g., Explain why this formula applies'}
                  className="nw-input w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '关联考点（可选）' : 'Target concept (optional)'}
                </span>
                <select
                  value={conceptId === '' ? '' : String(conceptId)}
                  onChange={(e) => setConceptId(e.target.value ? Number(e.target.value) : '')}
                  className="nw-input w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm text-[var(--ink)]"
                >
                  <option value="">{lang === 'zh' ? '自动全课检索' : 'Auto course-wide recall'}</option>
                  {(outline?.concepts ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.chapter} · {c.title}
                    </option>
                  ))}
                </select>
              </label>

              <p className="nw-help nw-vision-privacy break-words" data-testid="vision-boundary">
                {visionDisabled
                  ? zh ? '图片只保存在本机。启用识图服务后再开始解题。' : 'Images are stored locally. Enable vision before solving.'
                  : settings && (zh
                    ? `点击解题后，图片、补充要求和必要的资料片段将发送到 ${destination(settings, 'vision', lang)}。`
                    : `Solving sends the image, your prompt and relevant excerpts to ${destination(settings, 'vision', lang)}.`)}
              </p>
                <button
                  type="button"
                  data-testid="vision-solve-btn"
                  disabled={!media || busy || visionDisabled}
                  onClick={handleSolve}
                  className="cc-press flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--solid)] py-2.5 text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer disabled:opacity-50"
                >
                  {solving ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                  {solving ? (
                    <span className="text-[var(--solid-ink)]">
                      {lang === 'zh' ? '识图推理中...' : 'Solving...'}
                    </span>
                  ) : (
                    <span>{lang === 'zh' ? '识图并结合课件解题' : 'Solve Screenshot'}</span>
                  )}
                </button>

            </div>
          </div>

          {/* Recent Solutions Strip */}
          {recent.length > 0 ? (
            <div className="surface-card rounded-2xl p-4 space-y-2">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--mute)]">
                <History className="size-3.5" />
                <span>{lang === 'zh' ? '本课最近解题记录' : 'Recent Solutions'}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {recent.map((r) => (
                  <button
                    key={r.solution_id}
                    type="button"
                    disabled={busy}
                    onClick={() => handleLoadRecent(r.solution_id)}
                    className={cn(
                      'rounded-xl border px-2.5 py-1 text-[13px] transition-colors cursor-pointer max-w-[180px] truncate',
                      solution?.solution_id === r.solution_id
                        ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                        : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:border-[var(--accent)]',
                    )}
                  >
                    #{r.solution_id} {r.snippet}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </section>

        {/* Right: Structured Solution Dossier */}
        <section className="relative surface-card overflow-hidden rounded-2xl p-5 sm:p-6 min-h-[380px] cc-reading-prose">
          {!solution ? (
            <div className="flex h-full min-h-[320px] flex-col items-center justify-center text-center text-sm text-[var(--mute)] space-y-2">
              <ImagePlus className="size-9 text-[var(--accent)]" />
              <p className="font-medium text-[var(--ink)]">
                {lang === 'zh' ? '这里会显示解题步骤' : 'Your solution will appear here'}
              </p>
              <p className="text-sm max-w-sm">
                {lang === 'zh'
                  ? '对照课件检查题干和推导。确认无误后可以把它存成带图复习卡。'
                  : 'Check the transcription and reasoning against the sources before saving a review card.'}
              </p>
            </div>
          ) : solution.code ? (
            <div
              data-testid="vision-error-card"
              className="rounded-2xl border border-[var(--warn)]/50 bg-[var(--warn-tint)]/70 p-5 space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="size-5 shrink-0 text-[var(--warn)] mt-0.5" />
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-[var(--warn)]">
                    {solution.code === 'vision_unavailable'
                      ? lang === 'zh' ? '视觉识图不可用 (vision_unavailable)' : 'Vision Unavailable'
                      : solution.code === 'image_unavailable'
                        ? lang === 'zh' ? '图片不可用 (image_unavailable)' : 'Image Unavailable'
                        : lang === 'zh' ? '识图结果核验未通过 (invalid_vision_result)' : 'Invalid Vision Result'}
                  </h3>
                  <p className="text-sm text-[var(--ink)] leading-relaxed">
                    {solution.warning || VISION_ERROR_META[solution.code]?.[lang]}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-sm font-semibold text-[var(--solid-ink)] cursor-pointer"
                >
                  <Settings2 className="size-3.5" />
                  <span>{lang === 'zh' ? '打开模型与视觉设置' : 'Open Vision Settings'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div data-testid="vision-solution-card" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
                <div className="flex items-center gap-2 text-sm">
                  <span className="rounded-full bg-[var(--tint)] px-2.5 py-0.5 font-mono font-semibold text-[var(--accent)]">
                    #{solution.solution_id}
                  </span>
                  <span className="rounded-full bg-[var(--side)] px-2.5 py-0.5 font-mono text-[var(--mute)]">
                    {solution.provider}
                  </span>
                </div>
                {solution.warning ? (
                  <span className="text-[13px] text-[var(--warn)]">{solution.warning}</span>
                ) : null}
              </div>

              {solution.question ? (
                <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/75 p-3.5 space-y-1">
                  <div className="text-[13px] font-semibold text-[var(--mute)]">
                    {lang === 'zh' ? '识别题干' : 'Transcribed Question'}
                  </div>
                  <StreamMarkdown content={solution.question} lang={lang} />
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                {solution.intuition ? (
                  <div className="rounded-xl border border-[var(--accent)]/35 bg-[var(--tint)]/35 p-3.5 space-y-1">
                    <div className="text-[13px] font-semibold text-[var(--accent)]">
                      {lang === 'zh' ? '直觉切入' : 'Intuition'}
                    </div>
                    <StreamMarkdown content={solution.intuition} lang={lang} className="text-sm" />
                  </div>
                ) : null}
                {solution.formula ? (
                  <div className="rounded-xl border border-[var(--good)]/40 bg-[var(--good-tint)]/45 p-3.5 space-y-1">
                    <div className="text-[13px] font-semibold text-[var(--good)]">
                      {lang === 'zh' ? '起始公式 / 规则' : 'Core Formula'}
                    </div>
                    <StreamMarkdown content={solution.formula} lang={lang} className="text-sm font-semibold" />
                  </div>
                ) : null}
              </div>

              {(solution.steps ?? []).length > 0 ? (
                <ChainOfThought
                  defaultOpen
                  title={lang === 'zh' ? `分步推导 (${solution.steps!.length} 步)` : `Derivation (${solution.steps!.length} steps)`}
                  steps={solution.steps!.map((st, idx) => ({
                    label: lang === 'zh' ? `第 ${idx + 1} 步` : `Step ${idx + 1}`,
                    detail: <StreamMarkdown content={st} lang={lang} />,
                    tone: idx === solution.steps!.length - 1 ? 'good' : 'neutral',
                  }))}
                />
              ) : null}

              {(solution.pitfalls ?? []).length > 0 ? (
                <div className="rounded-xl border border-[var(--warn)]/40 bg-[var(--warn-tint)]/55 p-3.5 space-y-1.5">
                  <div className="text-sm font-semibold text-[var(--warn)]">
                    {lang === 'zh' ? '易错警示' : 'Pitfalls'}
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-sm text-[var(--ink)]">
                    {solution.pitfalls!.map((pf, i) => (
                      <li key={i}>
                        <StreamMarkdown content={pf} lang={lang} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* Course Sources */}
              <div className="space-y-1.5">
                <div className="text-sm font-semibold text-[var(--mute)]">
                  {lang === 'zh' ? '课内出处' : 'Course Sources'}
                </div>
                {(solution.sources ?? []).length > 0 ? (
                  <AICitationsBar
                    sources={solution.sources!}
                    onOpenPage={onOpenPage}
                    lang={lang}
                  />
                ) : (
                  <div className="rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-tint)]/45 px-3 py-2 text-[13px] text-[var(--warn)]">
                    {lang === 'zh'
                      ? '模型未提供可核实的课内出处（sources 为空），解答请结合原教材核对。'
                      : 'No verifiable course sources provided — please double-check with your textbook.'}
                  </div>
                )}
              </div>

              <TraceCapsule
                trace={solution.trace}
                onOpenPage={onOpenPage}
                lang={lang}
              />

              {/* Save to Mistake Radar & Generate Image FSRS Card */}
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--side)]/55 p-4 space-y-3">
                {solution.card_id ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div className="flex items-center gap-2 text-[var(--good)] font-semibold">
                      <CheckCircle2 className="size-4" />
                      <span>
                        {lang === 'zh'
                          ? `已收进错题雷达并生成带图 FSRS 卡 #${solution.card_id}（错因：${mistakeTagLabel(solution.mistake_tag || 'no_idea', lang)}）`
                          : `Saved to FSRS Card #${solution.card_id} (${mistakeTagLabel(solution.mistake_tag || 'no_idea', lang)})`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={onJumpToFsrs}
                      className="cc-badge-good rounded-xl px-3 py-1.5 text-[13px] font-semibold cursor-pointer"
                    >
                      {lang === 'zh' ? '去 FSRS 队列查看' : 'Open FSRS Queue'}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="text-sm font-semibold text-[var(--ink)]">
                      {lang === 'zh' ? '收入错题雷达 & 生成带图 FSRS 卡（支持带图 Anki 导出）' : 'Save to Mistake Radar & Image FSRS Card'}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {MISTAKE_TAGS.map((t) => (
                        <button
                          key={t.tag}
                          type="button"
                          onClick={() => setSaveTag(t.tag)}
                          className={cn(
                            'rounded-full border px-2.5 py-1 text-[13px] cursor-pointer transition-colors',
                            saveTag === t.tag
                              ? 'border-[var(--warn)] bg-[var(--warn-tint)] text-[var(--warn)] font-semibold'
                              : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]',
                          )}
                        >
                          {lang === 'zh' ? t.zh : t.en}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      data-testid="vision-save-btn"
                      disabled={savingCard}
                      onClick={handleSaveToRadar}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-sm font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
                    >
                      {savingCard ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkPlus className="size-3.5" />}
                      <span>{lang === 'zh' ? '确认收入错题雷达并建卡' : 'Save to Radar & Create Card'}</span>
                    </button>
                  </>
                )}
              </div>
              </div>
            </div>
          )}
        </section>
      </div>

      <PrismImageLightbox
        src={lightbox?.src ?? null}
        alt={lightbox?.alt}
        meta={lightbox?.meta}
        onClose={() => setLightbox(null)}
        lang={lang}
      />
    </div>
  );
}
