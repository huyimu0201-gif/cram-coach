import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  FileText,
  HelpCircle,
  Lightbulb,
  ListTree,
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeftOpen,
  RefreshCw,
  Send,
  Sparkles,
  Star,
  Wand2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, ApiError } from '@/lib/api';
import { MASTERY_LEVELS, MISTAKE_TAGS, TUTOR_STEPS } from '@/lib/i18n';
import type {
  ConceptCard,
  ConceptDetail,
  ConceptSummary,
  Lang,
  MasteryLevel,
  MistakeTag,
  OutlineResponse,
  PageRecord,
  SettingsConfig,
  TutorResponse,
  TutorTurn,
} from '@/lib/types';
import { cn, getLocalTimezone } from '@/lib/utils';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { SourcePill } from '@/components/ui/PromptKit';
import { SourcePane } from '@/components/SourcePane';
import { toast } from '@/components/ui/sonner';

export interface TutorViewProps {
  course: string;
  outline: OutlineResponse | null;
  selectedConceptId: number | null;
  onSelectConcept: (id: number) => void;
  onRefreshOutline: () => Promise<void>;
  onStartPracticeForConcept: (conceptId: number) => void;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone: (result: T) => void,
    onOfflineBridge?: () => void,
  ) => Promise<void>;
  onOpenBridge: (prompt: string, title: string) => void;
  settings: SettingsConfig | null;
  lang: Lang;
}

function getMasteryDotColor(c: ConceptSummary): string {
  const lv = c.mastery_level;
  if (lv !== null && lv !== undefined) {
    if (lv >= 4) return 'bg-[var(--good)]';
    if (lv <= 2) return 'bg-[var(--danger)]';
    return 'bg-[var(--warn)]';
  }
  if (c.mastery >= 3) return 'bg-[var(--good)]';
  if (c.mastery >= 1) return 'bg-[var(--warn)]';
  return 'bg-[var(--line-strong)]';
}

function dedupeTurns(turns: TutorTurn[]): TutorTurn[] {
  const seen = new Set<number>();
  const out: TutorTurn[] = [];
  for (const t of turns) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

export function TutorView({
  course,
  outline,
  selectedConceptId,
  onSelectConcept,
  onRefreshOutline,
  onStartPracticeForConcept,
  onRunAsyncJob,
  onOpenBridge,
  settings,
  lang,
}: TutorViewProps) {
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [tutor, setTutor] = useState<TutorResponse | null>(null);
  const [loadingTutor, setLoadingTutor] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [followupOpen, setFollowupOpen] = useState(false);
  const [followupText, setFollowupText] = useState('');
  const [step2Mastery, setStep2Mastery] = useState<MasteryLevel | null>(null);
  const [step2Tag, setStep2Tag] = useState<MistakeTag | ''>('');
  const [stepStartedAt, setStepStartedAt] = useState(() => Date.now());

  // Layout panels
  const [outlineMobileOpen, setOutlineMobileOpen] = useState(false);
  const [collapsedChapters, setCollapsedChapters] = useState<Record<string, boolean>>({});
  const [sourcePaneOpen, setSourcePaneOpen] = useState(true);
  const [activePageId, setActivePageId] = useState<number | null>(null);
  const [highlightCite, setHighlightCite] = useState<string | null>(null);
  const [mobileSourceOpen, setMobileSourceOpen] = useState(false);

  // Overflow menu & sub-drawers
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archivedConcepts, setArchivedConcepts] = useState<ConceptSummary[]>([]);
  const [quickChecksState, setQuickChecksState] = useState<Record<number, { hint: boolean; answer: boolean }>>({});

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const isOnlineModel = Boolean(settings && settings.core !== 'offline');

  // Group concepts by chapter
  const chapters = useMemo(() => {
    const groups = new Map<string, ConceptSummary[]>();
    for (const c of outline?.concepts ?? []) {
      const arr = groups.get(c.chapter) ?? [];
      arr.push(c);
      groups.set(c.chapter, arr);
    }
    return Array.from(groups.entries());
  }, [outline]);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const applyTutorResponse = useCallback(
    (res: TutorResponse) => {
      if (res.error) {
        toast.error(res.error);
        return;
      }
      if (res.warning) {
        toast.warning(res.warning);
      }
      setTutor({ ...res, turns: dedupeTurns(res.turns ?? []) });
      setStepStartedAt(Date.now());
      if (res.pages?.length && activePageId === null) {
        setActivePageId(res.pages[0]);
      }
      setTimeout(() => {
        if (scrollBoxRef.current) {
          scrollBoxRef.current.scrollTo({
            top: scrollBoxRef.current.scrollHeight,
            behavior: 'smooth',
          });
        }
      }, 60);
    },
    [activePageId],
  );

  // Load concept detail & restore latest interactive session (or start local interactive tutor)
  useEffect(() => {
    if (!course || selectedConceptId === null) {
      setDetail(null);
      setTutor(null);
      return;
    }

    let cancelled = false;
    setLoadingTutor(true);
    setReplyText('');
    setFollowupText('');
    setFollowupOpen(false);
    setStep2Mastery(null);
    setStep2Tag('');
    setHighlightCite(null);
    setQuickChecksState({});

    (async () => {
      try {
        const conceptData = await apiPost<ConceptDetail>('concept', {
          course,
          id: selectedConceptId,
        });
        if (cancelled) return;
        setDetail(conceptData);
        setNoteDraft(conceptData.note ?? '');
        if (conceptData.pages.length > 0) {
          setActivePageId(conceptData.pages[0].id);
        } else {
          setActivePageId(null);
        }

        // Check graph tutor_step first so we restore via tutor_state when a session exists
        // and start directly via tutor_start when tutor_step === 0 (avoiding noisy 404 console logs).
        let hasExistingSession = false;
        try {
          const g = await apiPost<{ nodes: Array<{ id: number; tutor_step: number; tutor_completed: boolean }> }>(
            'graph',
            { course },
          );
          const node = g.nodes?.find((n) => n.id === selectedConceptId);
          hasExistingSession = Boolean(node && (node.tutor_step > 0 || node.tutor_completed));
        } catch {
          hasExistingSession = false;
        }

        if (hasExistingSession) {
          try {
            const restored = await apiPost<TutorResponse>('tutor_state', {
              course,
              id: selectedConceptId,
            });
            if (!cancelled) applyTutorResponse(restored);
          } catch (err) {
            if (err instanceof ApiError && err.status === 404) {
              const started = await apiPost<TutorResponse>('tutor_start', {
                course,
                id: selectedConceptId,
                mode: 'interactive',
              });
              if (!cancelled) applyTutorResponse(started);
            } else {
              throw err;
            }
          }
        } else {
          const started = await apiPost<TutorResponse>('tutor_start', {
            course,
            id: selectedConceptId,
            mode: 'interactive',
          });
          if (!cancelled) applyTutorResponse(started);
        }
      } catch (err) {
        if (!cancelled) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoadingTutor(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [course, selectedConceptId]);

  const lastTurnId = tutor?.turns.length ? tutor.turns[tutor.turns.length - 1].id : undefined;

  const handleOpenCitation = (pageId: number, cite?: string) => {
    setActivePageId(pageId);
    setHighlightCite(cite ?? null);
    setSourcePaneOpen(true);
    if (window.innerWidth < 1024) {
      setMobileSourceOpen(true);
    }
  };

  const runTutorWrite = async (
    action: string,
    extra: Record<string, unknown>,
    useAsyncIfOnline = false,
  ) => {
    if (!tutor) return;
    const payload = {
      course,
      session_id: tutor.session.id,
      ...(lastTurnId !== undefined ? { last_turn_id: lastTurnId } : {}),
      ...extra,
    };

    if (useAsyncIfOnline && isOnlineModel) {
      await onRunAsyncJob<TutorResponse>(
        action,
        payload,
        lang === 'zh' ? '私教正在分析并回应...' : 'Tutor is analyzing...',
        (res) => {
          applyTutorResponse(res);
          onRefreshOutline().catch(() => {});
        },
        async () => {
          const offlineRes = await apiPost<TutorResponse>(action, { ...payload, offline: true });
          if (offlineRes.prompt) {
            onOpenBridge(offlineRes.prompt, lang === 'zh' ? '互动私教离线桥接' : 'Tutor Offline Bridge');
          }
          applyTutorResponse(offlineRes);
        },
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiPost<TutorResponse>(action, payload);
      applyTutorResponse(res);
      if (action === 'tutor_reply' && tutor.session.current_step === 5) {
        await onRefreshOutline();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitReply = async () => {
    const msg = replyText.trim();
    if (!msg || !tutor) return;
    const extra: Record<string, unknown> = { message: msg };
    if (tutor.session.current_step === 2) {
      extra.timezone = getLocalTimezone();
      extra.duration_ms = Math.max(0, Date.now() - stepStartedAt);
      if (step2Mastery !== null) extra.mastery_level = step2Mastery;
      if (step2Tag) extra.mistake_tag = step2Tag;
    }
    setReplyText('');
    setStep2Mastery(null);
    setStep2Tag('');
    await runTutorWrite('tutor_reply', extra, isOnlineModel);
  };

  const handleHint = () => runTutorWrite('tutor_hint', {}, false);
  const handleReveal = () => runTutorWrite('tutor_reveal', {}, false);
  const handleNextStep = () => runTutorWrite('tutor_next', {}, isOnlineModel);

  const handleFollowup = async () => {
    const msg = followupText.trim();
    if (!msg) return;
    setFollowupText('');
    await runTutorWrite('tutor_followup', { message: msg }, isOnlineModel);
  };

  const handleSwitchMode = async (mode: 'interactive' | 'quick_card') => {
    if (selectedConceptId === null) return;
    setMenuOpen(false);
    setLoadingTutor(true);
    try {
      const res = await apiPost<TutorResponse>('tutor_start', {
        course,
        id: selectedConceptId,
        mode,
      });
      applyTutorResponse(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingTutor(false);
    }
  };

  const handleRegenerateWithAI = async () => {
    if (selectedConceptId === null) return;
    setMenuOpen(false);
    if (!isOnlineModel) {
      toast.info(
        lang === 'zh'
          ? '当前为离线模式，请在右上角模型设置中接入模型或使用「复制离线提示词」'
          : 'Currently offline. Connect a model in Settings or copy the offline prompt.',
      );
      return;
    }
    await onRunAsyncJob<TutorResponse>(
      'tutor_start',
      { course, id: selectedConceptId, mode: 'interactive' },
      lang === 'zh' ? '正在用核心模型重新生成互动精讲...' : 'Regenerating interactive lesson...',
      (res) => {
        applyTutorResponse(res);
        toast.success(lang === 'zh' ? '已刷新互动讲解' : 'Interactive lesson updated');
      },
      async () => {
        const offlineRes = await apiPost<TutorResponse>('tutor_start', {
          course,
          id: selectedConceptId,
          mode: 'interactive',
          offline: true,
        });
        if (offlineRes.prompt) {
          onOpenBridge(offlineRes.prompt, lang === 'zh' ? '精讲离线提示词' : 'Tutor Offline Prompt');
        }
      },
    );
  };

  const handleCopyOfflinePrompt = async () => {
    if (selectedConceptId === null) return;
    setMenuOpen(false);
    try {
      const res = await apiPost<TutorResponse>('tutor_start', {
        course,
        id: selectedConceptId,
        mode: 'interactive',
        offline: true,
      });
      if (res.prompt) {
        onOpenBridge(res.prompt, lang === 'zh' ? '互动私教离线提示词' : 'Offline Tutor Prompt');
      } else {
        toast.info(lang === 'zh' ? '当前为本地模板，无外发提示词' : 'Local template prompt unavailable');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMergeOutline = async () => {
    if (!isOnlineModel) {
      toast.info(
        lang === 'zh'
          ? 'AI 归并需要接入核心模型（可在右上角模型设置配置）'
          : 'AI merge requires a configured model in Settings',
      );
      return;
    }
    await onRunAsyncJob<{ provider?: string; error?: string; warning?: string }>(
      'merge',
      { course },
      lang === 'zh' ? 'AI 正在按先修关系归并考点大纲...' : 'Merging course concepts...',
      async (res) => {
        if (res.error) {
          toast.error(res.error);
          return;
        }
        await onRefreshOutline();
        toast.success(lang === 'zh' ? '考点大纲已归并更新' : 'Outline merged');
      },
    );
  };

  const handleSaveNote = async () => {
    if (selectedConceptId === null) return;
    setSavingNote(true);
    try {
      const updated = await apiPost<ConceptDetail>('note', {
        course,
        id: selectedConceptId,
        note: noteDraft,
      });
      setDetail(updated);
      setNoteOpen(false);
      toast.success(lang === 'zh' ? '笔记已保存至本地' : 'Note saved locally');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingNote(false);
    }
  };

  const handleOpenArchive = async () => {
    setMenuOpen(false);
    setArchiveOpen(true);
    try {
      const res = await apiPost<{ concepts: ConceptSummary[] }>('archive', { course });
      setArchivedConcepts(res.concepts ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const currentStep = tutor?.session.current_step ?? 1;
  const isQuickCard = tutor?.session.mode === 'quick_card';
  const isCompleted = tutor?.session.status === 'completed';
  const quickCard: ConceptCard | null = useMemo(() => {
    if (!tutor) return null;
    for (const turn of tutor.turns) {
      if (turn.kind === 'teach' && turn.meta?.card) {
        return turn.meta.card;
      }
    }
    return detail?.card ?? null;
  }, [tutor, detail]);

  const pagesForMd: PageRecord[] = detail?.pages ?? [];

  // Primary CTA label & handler (strictly 1 primary button at top!)
  const renderPrimaryAction = () => {
    if (!selectedConceptId) return null;
    if (tutor?.practice_unlocked || isQuickCard) {
      return (
        <button
          type="button"
          data-testid="tutor-primary-practice"
          onClick={() => onStartPracticeForConcept(selectedConceptId)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer"
        >
          <Sparkles className="size-3.5" />
          <span>{lang === 'zh' ? '练本节配套题' : 'Practice Section'}</span>
        </button>
      );
    }
    if (currentStep === 4 && !isCompleted) {
      return (
        <button
          type="button"
          data-testid="tutor-primary-next"
          disabled={submitting}
          onClick={handleNextStep}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer disabled:opacity-60"
        >
          <CheckCircle2 className="size-3.5" />
          <span>{lang === 'zh' ? '进入费曼复述' : 'Go to Feynman Gate'}</span>
        </button>
      );
    }
    return (
      <button
        type="button"
        data-testid="tutor-primary-focus"
        onClick={() => {
          const el = document.querySelector<HTMLTextAreaElement>('[data-testid="tutor-reply-input"]');
          el?.focus();
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }}
        className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[var(--solid-ink)] shadow-sm hover:brightness-110 transition-all cursor-pointer"
      >
        <BookOpen className="size-3.5" />
        <span>
          {lang === 'zh'
            ? `继续第 ${currentStep} 步`
            : `Continue Step ${currentStep}`}
        </span>
      </button>
    );
  };

  const renderOutlineContent = () => (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5">
        <span className="text-xs font-semibold text-[var(--ink)]">
          {lang === 'zh' ? '考点大纲' : 'Concepts'}
        </span>
        <span className="text-[11px] tabular-nums text-[var(--mute)]">
          {outline?.concepts.length ?? 0}
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {chapters.map(([chapter, items]) => {
          const collapsed = Boolean(collapsedChapters[chapter]);
          return (
            <div key={chapter}>
              <button
                type="button"
                onClick={() =>
                  setCollapsedChapters((prev) => ({ ...prev, [chapter]: !prev[chapter] }))
                }
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] font-semibold text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                {collapsed ? (
                  <ChevronRight className="size-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="size-3.5 shrink-0" />
                )}
                <span className="truncate">{chapter}</span>
              </button>
              {!collapsed ? (
                <div className="mt-0.5 space-y-0.5 pl-1">
                  {items.map((c) => {
                    const active = c.id === selectedConceptId;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        data-testid={`outline-concept-${c.id}`}
                        onClick={() => {
                          onSelectConcept(c.id);
                          setOutlineMobileOpen(false);
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors cursor-pointer',
                          active
                            ? 'bg-[var(--tint)] text-[var(--accent)] font-semibold'
                            : 'text-[var(--ink)] hover:bg-[var(--side)]/70',
                        )}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className={cn('size-2 shrink-0 rounded-full', getMasteryDotColor(c))}
                            aria-hidden="true"
                          />
                          <span className="truncate">{c.title}</span>
                        </span>
                        <span
                          className="shrink-0 text-[10px] tracking-tight text-[var(--warn)]"
                          aria-label={`${c.stars} stars`}
                        >
                          {'★'.repeat(Math.max(1, Math.min(3, c.stars)))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="border-t border-[var(--line)] p-2">
        <button
          type="button"
          onClick={handleMergeOutline}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          <Wand2 className="size-3.5" />
          <span>{lang === 'zh' ? 'AI 归并' : 'AI Merge'}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="mx-auto flex max-w-[1480px] gap-4 px-3 pb-10 pt-20 max-lg:pt-28 sm:px-5">
      {/* Desktop Slim Concept Outline Sidebar */}
      <aside className="hidden xl:block w-60 shrink-0">
        <div className="surface-card sticky top-20 h-[calc(100vh-96px)] overflow-hidden rounded-2xl">
          {renderOutlineContent()}
        </div>
      </aside>

      {/* Main Dual-Pane Workspace */}
      <div className="flex-1 min-w-0">
        {/* Mobile/Tablet Quick Bar for Outline + Source toggle */}
        <div className="mb-3 flex items-center gap-2 xl:hidden">
          <button
            type="button"
            onClick={() => setOutlineMobileOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] cursor-pointer"
          >
            <ListTree className="size-3.5 text-[var(--accent)]" />
            <span>{lang === 'zh' ? '考点大纲' : 'Outline'}</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileSourceOpen(true)}
            className="lg:hidden inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] cursor-pointer"
          >
            <FileText className="size-3.5 text-[var(--accent)]" />
            <span>{lang === 'zh' ? '查看原页' : 'Source Page'}</span>
          </button>
        </div>

        <div
          className={cn(
            'grid gap-4 items-start',
            sourcePaneOpen ? 'lg:grid-cols-[minmax(300px,0.88fr)_minmax(0,1.35fr)]' : 'grid-cols-1',
          )}
        >
          {/* Desktop Left Column: Original Page Source Preview */}
          {sourcePaneOpen ? (
            <div className="hidden lg:block sticky top-20 h-[calc(100vh-96px)]">
              <SourcePane
                course={course}
                pageId={activePageId}
                highlightCite={highlightCite}
                onClose={() => setSourcePaneOpen(false)}
                lang={lang}
                className="h-full"
              />
            </div>
          ) : null}

          {/* Right Column: Interactive Tutor Stream */}
          <section className="surface-card flex flex-col overflow-hidden rounded-2xl lg:h-[calc(100vh-96px)]">
            {/* Minimalist Top Bar: Title + 1 Primary Button + 1 ··· Menu */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3.5 sm:px-6">
              <div className="flex items-center gap-2.5 min-w-0">
                {!sourcePaneOpen ? (
                  <button
                    type="button"
                    onClick={() => setSourcePaneOpen(true)}
                    title={lang === 'zh' ? '展开左栏原页' : 'Show source pane'}
                    className="hidden lg:inline-flex size-8 items-center justify-center rounded-xl border border-[var(--line)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <PanelLeftOpen className="size-4" />
                  </button>
                ) : null}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="truncate text-base sm:text-lg font-bold tracking-tight text-[var(--ink)]">
                      {detail?.concept.title || (lang === 'zh' ? '请选择考点' : 'Select a concept')}
                    </h1>
                    {detail?.concept.stars ? (
                      <span className="inline-flex items-center gap-0.5 text-xs text-[var(--warn)]">
                        <Star className="size-3.5 fill-current" />
                        {detail.concept.stars}
                      </span>
                    ) : null}
                  </div>
                  {pagesForMd.length > 0 ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {pagesForMd.map((p) => (
                        <SourcePill
                          key={p.id}
                          active={activePageId === p.id}
                          label={`${p.filename} p.${p.num}`}
                          onClick={() => handleOpenCitation(p.id, `(${p.filename} p.${p.num})`)}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {renderPrimaryAction()}

                {/* Overflow Menu ··· */}
                <div ref={menuRef} className="relative">
                  <button
                    type="button"
                    data-testid="tutor-overflow-btn"
                    onClick={() => setMenuOpen((v) => !v)}
                    aria-label={lang === 'zh' ? '更多操作' : 'More actions'}
                    className="inline-flex size-9 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)] transition-colors cursor-pointer"
                  >
                    <MoreHorizontal className="size-4" />
                  </button>

                  <AnimatePresence>
                    {menuOpen ? (
                      <motion.div
                        initial={{ opacity: 0, y: 6, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 6, scale: 0.96 }}
                        transition={{ duration: 0.14 }}
                        className="glass-panel absolute right-0 top-full z-40 mt-2 w-56 rounded-2xl p-1.5 text-xs"
                      >
                        <button
                          type="button"
                          data-testid="tutor-toggle-mode"
                          onClick={() => handleSwitchMode(isQuickCard ? 'interactive' : 'quick_card')}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Eye className="size-3.5 text-[var(--accent)]" />
                          <span>
                            {isQuickCard
                              ? lang === 'zh'
                                ? '切换回 5 步互动私教'
                                : 'Switch to Interactive Tutor'
                              : lang === 'zh'
                                ? '切换为速览全卡'
                                : 'Switch to Quick Card'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={handleRegenerateWithAI}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <RefreshCw className="size-3.5 text-[var(--accent)]" />
                          <span>{lang === 'zh' ? '重新生成讲解 (AI)' : 'Regenerate (AI)'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleCopyOfflinePrompt}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Copy className="size-3.5 text-[var(--mute)]" />
                          <span>{lang === 'zh' ? '复制离线提示词' : 'Copy Offline Prompt'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setNoteOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Edit3 className="size-3.5 text-[var(--mute)]" />
                          <span>{lang === 'zh' ? '个人笔记（本地）' : 'Local Note'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenArchive}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--side)] cursor-pointer"
                        >
                          <Archive className="size-3.5 text-[var(--mute)]" />
                          <span>{lang === 'zh' ? '查看归档考点' : 'View Archived'}</span>
                        </button>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>
              </div>
            </div>

            {/* Lightweight 5-Step Progress Strip (Interactive mode) */}
            {!isQuickCard && tutor ? (
              <div
                data-testid="tutor-step-strip"
                className="flex items-center gap-1 overflow-x-auto border-b border-[var(--line)] bg-[var(--side)]/40 px-4 py-2.5 sm:px-6"
              >
                {TUTOR_STEPS.map((s, idx) => {
                  const done = isCompleted || currentStep > s.step;
                  const active = !isCompleted && currentStep === s.step;
                  return (
                    <div key={s.step} className="flex items-center gap-1 shrink-0">
                      <span
                        data-step={s.step}
                        data-active={active ? 'true' : 'false'}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                          active
                            ? 'bg-[var(--accent)] text-[var(--solid-ink)] font-semibold'
                            : done
                              ? 'bg-[var(--good-tint)] text-[var(--good)]'
                              : 'text-[var(--mute)]',
                        )}
                      >
                        <span className="font-mono text-[11px]">{s.step}</span>
                        <span>{lang === 'zh' ? s.zh : s.en}</span>
                      </span>
                      {idx < TUTOR_STEPS.length - 1 ? (
                        <ChevronRight className="size-3.5 text-[var(--line-strong)]" />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {/* Body Content */}
            <div ref={scrollBoxRef} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
              {loadingTutor ? (
                <div className="flex items-center justify-center py-16 text-[var(--mute)]">
                  <Loader2 className="size-5 animate-spin mr-2" />
                  <span className="text-sm">{lang === 'zh' ? '正在载入私教进度...' : 'Loading tutor session...'}</span>
                </div>
              ) : isQuickCard && quickCard ? (
                /* Quick Card View */
                <div data-testid="quick-card-view" className="space-y-4">
                  {[
                    { title: lang === 'zh' ? '直觉引入' : 'Intuition', text: quickCard.intuition },
                    { title: lang === 'zh' ? '定义与原页依据' : 'Definition & Source', text: quickCard.definition },
                    { title: lang === 'zh' ? '核心推导' : 'Reasoning', text: quickCard.reasoning },
                    { title: lang === 'zh' ? '典型例题' : 'Worked Example', text: quickCard.example },
                    { title: lang === 'zh' ? '高频坑点' : 'Common Pitfalls', text: quickCard.mistakes },
                  ].map((sec) => (
                    <div
                      key={sec.title}
                      className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/55 p-4"
                    >
                      <div className="mb-1.5 text-xs font-semibold text-[var(--accent)]">
                        {sec.title}
                      </div>
                      <StreamMarkdown
                        content={sec.text}
                        pages={pagesForMd}
                        onOpenPage={handleOpenCitation}
                        lang={lang}
                      />
                    </div>
                  ))}
                  {quickCard.checks?.length ? (
                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '快速自检' : 'Quick Recall Checks'}
                      </div>
                      {quickCard.checks.map((chk, i) => {
                        const st = quickChecksState[i] ?? { hint: false, answer: false };
                        return (
                          <div
                            key={i}
                            className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-2"
                          >
                            <StreamMarkdown
                              content={chk.question}
                              pages={pagesForMd}
                              onOpenPage={handleOpenCitation}
                              lang={lang}
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setQuickChecksState((prev) => ({
                                    ...prev,
                                    [i]: { ...st, hint: !st.hint },
                                  }))
                                }
                                className="rounded-lg border border-[var(--line)] px-2.5 py-1 text-xs text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                              >
                                {lang === 'zh' ? '提示' : 'Hint'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setQuickChecksState((prev) => ({
                                    ...prev,
                                    [i]: { ...st, answer: !st.answer },
                                  }))
                                }
                                className="rounded-lg border border-[var(--accent)]/40 bg-[var(--tint)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] cursor-pointer"
                              >
                                {lang === 'zh' ? '查看参考答案' : 'Reveal Answer'}
                              </button>
                            </div>
                            {st.hint ? (
                              <div className="rounded-xl bg-[var(--warn-tint)] p-2.5 text-xs text-[var(--warn)]">
                                {chk.hint}
                              </div>
                            ) : null}
                            {st.answer ? (
                              <div className="rounded-xl bg-[var(--good-tint)] p-2.5 text-xs text-[var(--good)]">
                                <StreamMarkdown
                                  content={chk.answer}
                                  pages={pagesForMd}
                                  onOpenPage={handleOpenCitation}
                                  lang={lang}
                                />
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : tutor ? (
                /* 5-Step Interactive Tutor Conversation Stream */
                <div className="space-y-3.5" data-testid="tutor-stream">
                  {tutor.turns.map((turn) => {
                    const isUser = turn.role === 'user';
                    const isHint = turn.kind === 'hint';
                    const isEval = turn.kind === 'feynman_eval';
                    const evalScore = typeof turn.meta?.score === 'number' ? turn.meta.score : null;
                    const evalPassed = Boolean(turn.meta?.passed);
                    const evalGaps = Array.isArray(turn.meta?.gaps)
                      ? (turn.meta.gaps as string[])
                      : [];
                    const evalReteach =
                      typeof turn.meta?.reteach === 'string' ? turn.meta.reteach : '';

                    return (
                      <div
                        key={turn.id}
                        data-testid={`tutor-turn-${turn.kind}`}
                        className={cn('flex', isUser ? 'justify-end' : 'justify-start')}
                      >
                        <div
                          className={cn(
                            'max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3',
                            isUser
                              ? 'bg-[var(--solid)] text-[var(--solid-ink)] rounded-br-md'
                              : isHint
                                ? 'border border-[var(--warn)]/40 bg-[var(--warn-tint)]/75 text-[var(--ink)] rounded-bl-md'
                                : isEval
                                  ? evalPassed
                                    ? 'border border-[var(--good)]/50 bg-[var(--good-tint)]/65 text-[var(--ink)] rounded-bl-md w-full'
                                    : 'border border-[var(--danger)]/40 bg-[var(--danger-tint)]/55 text-[var(--ink)] rounded-bl-md w-full'
                                  : 'border border-[var(--line)] bg-[var(--paper)]/75 text-[var(--ink)] rounded-bl-md',
                          )}
                        >
                          {!isUser ? (
                            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--mute)]">
                              <span className="flex items-center gap-1.5">
                                {isHint ? (
                                  <>
                                    <Lightbulb className="size-3.5 text-[var(--warn)]" />
                                    <span className="text-[var(--warn)]">
                                      {lang === 'zh'
                                        ? `梯度提示 · Tier ${turn.meta?.tier ?? 1}`
                                        : `Hint · Tier ${turn.meta?.tier ?? 1}`}
                                    </span>
                                  </>
                                ) : isEval ? (
                                  <>
                                    <CheckCircle2
                                      className={cn(
                                        'size-3.5',
                                        evalPassed ? 'text-[var(--good)]' : 'text-[var(--danger)]',
                                      )}
                                    />
                                    <span>
                                      {lang === 'zh' ? '费曼复述评估' : 'Feynman Evaluation'}
                                    </span>
                                  </>
                                ) : turn.kind === 'check_prompt' ? (
                                  <span className="text-[var(--accent)]">
                                    {lang === 'zh' ? `第 ${turn.step} 步 · 互动检验` : `Step ${turn.step} · Check`}
                                  </span>
                                ) : turn.kind === 'reveal' ? (
                                  <span className="text-[var(--warn)]">
                                    {lang === 'zh' ? '参考答案揭晓' : 'Answer Revealed'}
                                  </span>
                                ) : turn.kind === 'followup' ? (
                                  <span className="text-[var(--accent)]">
                                    {lang === 'zh' ? '本步追问解答' : 'Follow-up Answer'}
                                  </span>
                                ) : (
                                  <span>
                                    {lang === 'zh' ? `第 ${turn.step} 步 · 私教精讲` : `Step ${turn.step} · Tutor`}
                                  </span>
                                )}
                              </span>
                              {evalScore !== null ? (
                                <span
                                  data-testid="feynman-score-badge"
                                  className={cn(
                                    'rounded-full px-2 py-0.5 font-mono text-xs font-bold',
                                    evalPassed
                                      ? 'bg-[var(--good)] text-white'
                                      : 'bg-[var(--danger)] text-white',
                                  )}
                                >
                                  {evalScore}/10
                                </span>
                              ) : null}
                            </div>
                          ) : null}

                          {isUser ? (
                            <div className="whitespace-pre-wrap text-sm leading-relaxed">
                              {turn.content}
                            </div>
                          ) : (
                            <StreamMarkdown
                              content={turn.content}
                              pages={pagesForMd}
                              onOpenPage={handleOpenCitation}
                              lang={lang}
                            />
                          )}

                          {/* Feynman gaps & reteach */}
                          {isEval && (evalGaps.length > 0 || evalReteach) ? (
                            <div className="mt-3 space-y-2 border-t border-[var(--line)]/60 pt-2.5">
                              {evalGaps.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {evalGaps.map((gap, gi) => (
                                    <span
                                      key={gi}
                                      className="inline-flex items-center rounded-full bg-[var(--danger-tint)] border border-[var(--danger)]/35 px-2.5 py-0.5 text-xs font-medium text-[var(--danger)]"
                                    >
                                      {gap}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                              {evalReteach ? (
                                <div className="rounded-xl bg-[var(--card)]/80 px-3 py-2 text-xs text-[var(--ink)]">
                                  <span className="font-semibold text-[var(--accent)] mr-1.5">
                                    {lang === 'zh' ? '补漏：' : 'Reteach:'}
                                  </span>
                                  {evalReteach}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}

                  <div ref={endRef} />

                  {/* Step-Specific Interactive Controls */}
                  {!isCompleted ? (
                    <div className="mt-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3">
                      {currentStep === 4 ? (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="text-xs font-medium text-[var(--mute)]">
                            {lang === 'zh'
                              ? '确认易错点对比后，进入第 5 步费曼过关。'
                              : 'Review the pitfalls, then advance to the Feynman Gate.'}
                          </span>
                          <button
                            type="button"
                            data-testid="tutor-step4-next"
                            disabled={submitting}
                            onClick={handleNextStep}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 transition-all cursor-pointer disabled:opacity-60"
                          >
                            {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
                            <span>{lang === 'zh' ? '进入费曼复述' : 'Enter Feynman Gate'}</span>
                          </button>
                        </div>
                      ) : (
                        <>
                          {/* Step 2 optional mastery + mistake tag metadata */}
                          {currentStep === 2 ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  data-testid="tutor-hint-btn"
                                  disabled={submitting}
                                  onClick={handleHint}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--warn)]/40 bg-[var(--warn-tint)] px-3 py-1.5 text-xs font-semibold text-[var(--warn)] hover:brightness-95 transition-all cursor-pointer disabled:opacity-60"
                                >
                                  <Lightbulb className="size-3.5" />
                                  <span>
                                    {lang === 'zh'
                                      ? `要提示 (${Math.min(2, (tutor.session.hint_tier ?? 0) + 1)}/2)`
                                      : `Hint (${Math.min(2, (tutor.session.hint_tier ?? 0) + 1)}/2)`}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  data-testid="tutor-reveal-btn"
                                  disabled={submitting}
                                  onClick={handleReveal}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--side)] px-3 py-1.5 text-xs font-medium text-[var(--mute)] hover:text-[var(--ink)] transition-colors cursor-pointer disabled:opacity-60"
                                >
                                  <Eye className="size-3.5" />
                                  <span>{lang === 'zh' ? '直接看答案' : 'Reveal Answer'}</span>
                                </button>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <select
                                  aria-label={lang === 'zh' ? '自评掌握度' : 'Mastery level'}
                                  value={step2Mastery === null ? '' : String(step2Mastery)}
                                  onChange={(e) =>
                                    setStep2Mastery(
                                      e.target.value === ''
                                        ? null
                                        : (Number(e.target.value) as MasteryLevel),
                                    )
                                  }
                                  className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-xs text-[var(--ink)]"
                                >
                                  <option value="">
                                    {lang === 'zh' ? '掌握度（自动）' : 'Mastery (Auto)'}
                                  </option>
                                  {MASTERY_LEVELS.map((m) => (
                                    <option key={m.level} value={m.level}>
                                      {lang === 'zh' ? m.zh : m.en}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  aria-label={lang === 'zh' ? '错因标签' : 'Mistake tag'}
                                  value={step2Tag}
                                  onChange={(e) => setStep2Tag(e.target.value as MistakeTag | '')}
                                  className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-xs text-[var(--ink)]"
                                >
                                  <option value="">
                                    {lang === 'zh' ? '错因标签（可选）' : 'Mistake tag'}
                                  </option>
                                  {MISTAKE_TAGS.map((t) => (
                                    <option key={t.tag} value={t.tag}>
                                      {lang === 'zh' ? t.zh : t.en}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          ) : null}

                          <div className="flex flex-col sm:flex-row gap-2">
                            <textarea
                              data-testid="tutor-reply-input"
                              rows={currentStep === 5 ? 3 : 2}
                              value={replyText}
                              onChange={(e) => setReplyText(e.target.value)}
                              onKeyDown={(e) => {
                                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSubmitReply();
                                }
                              }}
                              placeholder={
                                currentStep === 1
                                  ? lang === 'zh'
                                    ? '写下你的第一眼直觉猜想...'
                                    : 'Share your first intuition...'
                                  : currentStep === 2
                                    ? lang === 'zh'
                                      ? '输入微测作答...'
                                      : 'Type your micro-check answer...'
                                    : currentStep === 3
                                      ? lang === 'zh'
                                        ? '用文字写出你的第一眼思路...'
                                        : 'Describe your approach in words...'
                                      : lang === 'zh'
                                        ? '用自己的话费曼复述：条件、因果原理与一个例子...'
                                        : 'Explain in your own words: conditions, why it works, and an example...'
                              }
                              className="flex-1 resize-none rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2.5 text-sm text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--accent)] focus:outline-none"
                            />
                            <button
                              type="button"
                              data-testid="tutor-submit-btn"
                              disabled={submitting || !replyText.trim()}
                              onClick={handleSubmitReply}
                              className="inline-flex items-center justify-center gap-1.5 self-end sm:self-stretch rounded-xl bg-[var(--solid)] px-4 py-2.5 text-sm font-semibold text-[var(--solid-ink)] hover:brightness-110 transition-all cursor-pointer disabled:opacity-50"
                            >
                              {submitting ? (
                                <Loader2 className="size-4 animate-spin" />
                              ) : (
                                <Send className="size-4" />
                              )}
                              <span>{lang === 'zh' ? '提交' : 'Send'}</span>
                            </button>
                          </div>
                        </>
                      )}

                      {/* Any active step: bottom inline follow-up */}
                      <div className="border-t border-[var(--line)]/70 pt-2.5">
                        {!followupOpen ? (
                          <button
                            type="button"
                            data-testid="tutor-followup-toggle"
                            onClick={() => setFollowupOpen(true)}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--mute)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            <MessageSquarePlus className="size-3.5" />
                            <span>
                              {lang === 'zh'
                                ? '本步追问（不推进步骤、不消耗提示）'
                                : 'Ask a follow-up on this step'}
                            </span>
                          </button>
                        ) : (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              data-testid="tutor-followup-input"
                              value={followupText}
                              onChange={(e) => setFollowupText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleFollowup();
                                }
                              }}
                              placeholder={
                                lang === 'zh'
                                  ? '针对本步内容追问一句...'
                                  : 'Ask about this step...'
                              }
                              className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-1.5 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                            />
                            <button
                              type="button"
                              data-testid="tutor-followup-send"
                              disabled={submitting || !followupText.trim()}
                              onClick={handleFollowup}
                              className="rounded-xl border border-[var(--accent)] bg-[var(--tint)] px-3 py-1.5 text-xs font-semibold text-[var(--accent)] cursor-pointer disabled:opacity-50"
                            >
                              {lang === 'zh' ? '追问' : 'Ask'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setFollowupOpen(false)}
                              className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <X className="size-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    /* Completed Banner */
                    <div
                      data-testid="tutor-completed-banner"
                      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--good)]/40 bg-[var(--good-tint)]/75 p-4"
                    >
                      <div className="flex items-center gap-2.5">
                        <CheckCircle2 className="size-5 text-[var(--good)]" />
                        <div>
                          <div className="text-sm font-semibold text-[var(--ink)]">
                            {lang === 'zh' ? '费曼过关已完成！' : 'Feynman Gate Passed!'}
                          </div>
                          <div className="text-xs text-[var(--mute)]">
                            {lang === 'zh'
                              ? `掌握度已写入，本节配套刷题已解锁。`
                              : `Mastery recorded. Section practice is unlocked.`}
                          </div>
                        </div>
                      </div>
                      {selectedConceptId ? (
                        <button
                          type="button"
                          data-testid="tutor-unlock-practice-btn"
                          onClick={() => onStartPracticeForConcept(selectedConceptId)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--good)] px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:brightness-110 cursor-pointer"
                        >
                          <Sparkles className="size-4" />
                          <span>{lang === 'zh' ? '练本节配套题' : 'Practice Now'}</span>
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-16 text-center text-sm text-[var(--mute)]">
                  <HelpCircle className="mb-2 size-6 opacity-50" />
                  <span>{lang === 'zh' ? '从左侧选择一个考点开始学习' : 'Select a concept from the outline'}</span>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Mobile Outline Drawer */}
      <AnimatePresence>
        {outlineMobileOpen ? (
          <div className="fixed inset-0 z-50 flex xl:hidden">
            <div
              className="fixed inset-0 bg-black/40 backdrop-blur-xs"
              onClick={() => setOutlineMobileOpen(false)}
            />
            <motion.div
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="glass-panel relative z-10 h-full w-72 max-w-[82vw]"
            >
              {renderOutlineContent()}
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>

      {/* Mobile Source Bottom Drawer */}
      <AnimatePresence>
        {mobileSourceOpen ? (
          <div className="fixed inset-0 z-50 flex items-end lg:hidden">
            <div
              className="fixed inset-0 bg-black/40 backdrop-blur-xs"
              onClick={() => setMobileSourceOpen(false)}
            />
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="relative z-10 w-full p-2"
            >
              <SourcePane
                course={course}
                pageId={activePageId}
                highlightCite={highlightCite}
                onClose={() => setMobileSourceOpen(false)}
                lang={lang}
                mode="drawer"
              />
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>

      {/* Local Note Drawer */}
      <AnimatePresence>
        {noteOpen ? (
          <div className="fixed inset-0 z-50 flex justify-end">
            <div
              className="fixed inset-0 bg-black/35 backdrop-blur-xs"
              onClick={() => setNoteOpen(false)}
            />
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="glass-panel relative z-10 flex h-full w-full max-w-md flex-col p-5 pt-20"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '个人笔记（仅存本地）' : 'Personal Note (Local Only)'}
                </h2>
                <button
                  type="button"
                  onClick={() => setNoteOpen(false)}
                  className="p-1.5 rounded-lg text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>
              <textarea
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                rows={12}
                placeholder={lang === 'zh' ? '记录易混点、口诀或复习备注...' : 'Write local study notes...'}
                className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
              />
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNoteOpen(false)}
                  className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
                >
                  {lang === 'zh' ? '取消' : 'Cancel'}
                </button>
                <button
                  type="button"
                  disabled={savingNote}
                  onClick={handleSaveNote}
                  className="rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
                >
                  {savingNote ? (lang === 'zh' ? '保存中...' : 'Saving...') : lang === 'zh' ? '保存笔记' : 'Save'}
                </button>
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>

      {/* Archive Modal */}
      <AnimatePresence>
        {archiveOpen ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="fixed inset-0 bg-black/35 backdrop-blur-xs"
              onClick={() => setArchiveOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              className="glass-panel relative z-10 w-full max-w-lg rounded-2xl p-5"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '归档考点' : 'Archived Concepts'}
                </h2>
                <button
                  type="button"
                  onClick={() => setArchiveOpen(false)}
                  className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>
              {archivedConcepts.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--mute)]">
                  {lang === 'zh' ? '暂无已归档的历史考点' : 'No archived concepts yet'}
                </p>
              ) : (
                <div className="max-h-72 overflow-y-auto space-y-2">
                  {archivedConcepts.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs"
                    >
                      <div className="font-semibold text-[var(--ink)]">{c.title}</div>
                      <div className="text-[var(--mute)]">{c.chapter}</div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
