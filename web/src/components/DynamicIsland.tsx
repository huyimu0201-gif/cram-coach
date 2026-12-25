import { prefetchRouteData } from '@/lib/queryCache';
import { warmLensStudioAssets, warmOverlay } from '@/lib/overlayModules';
import { useStore, useWorkspace } from '@/lib/workspaceStore';


import { memo, useMemo, useSyncExternalStore, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BookOpen,
  Brain,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Command,
  FileText,
  FolderSync,
  Headphones,
  ImagePlus,
  LayoutDashboard,
  Loader2,
  Lock,
  Maximize2,
  Network,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Stethoscope,
  Unplug,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import type {
  CoachMode,
  CourseInfo,
  DoctorResult,
  Lang,
  MainView,
  MotionTier,
  SettingsConfig,
  T0Mastery,
} from '@/lib/types';
import { MASCOT_ASSETS } from '@/lib/assets';
import { createFocusAudio, focusTimer, type FocusMinutes, type FocusSound } from '@/lib/focusAudio';
import { COACH_MODE_META, stageLabel } from '@/lib/i18n';
import { cn, formatClock } from '@/lib/utils';
import { usePrismPrefs } from '@/lib/prismMotion';
import { triggerPrismSweep, usePrismRim } from '@/lib/prismOptics';
import { useOverlayLayer } from '@/lib/overlayStack';
import { playSound } from '@/lib/prismSound';
import { TextShimmer } from '@/components/ui/PromptKit';
import { PrismOrb, PrismProgressBar, PrismTicker } from '@/components/ui/PrismPrimitives';
import { ThinkingOrbCanvas } from '@/components/ui/ThinkingOrbCanvas';
import { PulsingBorderGlow } from '@/components/ui/ShaderEffects';
import { TextShimmerWave } from '@/components/ui/MagicPrimitives';

const FOCUS_SOUNDS: ReadonlyArray<{ id: FocusSound | 'off'; zh: string; en: string }> = [
  { id: 'rain', zh: '雨声', en: 'Rain' },
  { id: 'brown', zh: '棕噪', en: 'Brown' },
  { id: 'soft', zh: '柔白', en: 'Soft' },
  { id: 'off', zh: '关闭', en: 'Off' },
];

/** Isolated pill indicator: subscribes ONLY to focusTimer.store (0 main-view re-renders). */
const FocusTimerPillButton = memo(function FocusTimerPillButton({
  active,
  onToggle,
  lang,
}: {
  active: boolean;
  onToggle: () => void;
  lang: Lang;
}) {
  const timer = useStore(focusTimer.store);
  const busy = timer.status === 'running' || timer.status === 'paused';
  return (
    <button
      type="button"
      data-testid="island-focus-toggle"
      aria-expanded={active}
      title={lang === 'zh' ? '心流专注仪（番茄钟 + 白噪）' : 'Focus Flow Timer & Ambient Audio'}
      onClick={() => {
        playSound(active ? 'pebble' : 'glint');
        onToggle();
      }}
      className={cn(
        'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-semibold cc-tabular transition-colors cursor-pointer',
        active || busy
          ? 'border-[var(--accent)]/55 bg-[var(--tint)] text-[var(--accent)]'
          : 'border-[var(--line)]/70 bg-[var(--card)]/65 text-[var(--mute)] hover:text-[var(--ink)]',
      )}
    >
      <Headphones className="size-3 shrink-0" aria-hidden="true" />
      {busy ? <PrismTicker value={formatClock(timer.remaining)} /> : null}
    </button>
  );
});

/** Isolated focus panel: owns Web Audio instance and ticks independently of AppShell. */
const FocusFlowPanel = memo(function FocusFlowPanel({
  lang,
  onToggleZen,
  zenActive,
}: {
  lang: Lang;
  onToggleZen: () => void;
  zenActive: boolean;
}) {
  const timer = useStore(focusTimer.store);
  const audioRef = useRef<ReturnType<typeof createFocusAudio> | null>(null);
  const [soundMode, setSoundMode] = useState<FocusSound | 'off'>('off');
  const [volume, setVolume] = useState(0.28);

  useEffect(() => () => {
    audioRef.current?.stop();
    audioRef.current = null;
  }, []);

  const selectSound = async (mode: FocusSound | 'off') => {
    setSoundMode(mode);
    if (mode === 'off') {
      audioRef.current?.stop();
      return;
    }
    if (!audioRef.current) audioRef.current = createFocusAudio();
    const ok = await audioRef.current.play(mode, volume);
    if (!ok) setSoundMode('off');
  };

  const handleVolume = (val: number) => {
    setVolume(val);
    audioRef.current?.setVolume(val);
  };

  return (
    <div
      data-testid="island-focus-panel"
      className="grid gap-3 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] w-full sm:min-w-[480px] text-xs"
    >
      <div className="flex items-center gap-3 rounded-2xl border border-[var(--line)]/70 bg-[var(--paper)]/95 p-3">
        <img
          src={MASCOT_ASSETS.focus}
          alt=""
          width={36}
          height={36}
          loading="lazy"
          decoding="async"
          className="size-9 shrink-0 rounded-xl object-contain"
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '专注番茄钟' : 'Focus Timer'}
            </span>
            <div className="inline-flex rounded-lg border border-[var(--line)] bg-[var(--card)] p-0.5 text-[10px]">
              {([25, 50] as FocusMinutes[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    playSound('snap');
                    focusTimer.start(m);
                  }}
                  className={cn(
                    'rounded-md px-1.5 py-0.5 font-mono font-semibold cursor-pointer',
                    timer.minutes === m && timer.status !== 'idle'
                      ? 'bg-[var(--tint)] text-[var(--accent)]'
                      : 'text-[var(--mute)] hover:text-[var(--ink)]',
                  )}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-2xl font-bold text-[var(--ink)] cc-tabular">
              <PrismTicker value={formatClock(timer.remaining)} />
            </span>
            <div className="flex items-center gap-1">
              {timer.status === 'running' ? (
                <button
                  type="button"
                  data-testid="focus-pause-btn"
                  onClick={() => {
                    playSound('pebble');
                    focusTimer.pause();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--warn-tint)] px-2.5 py-1 text-[11px] font-semibold text-[var(--warn)] cursor-pointer"
                >
                  <Pause className="size-3" />
                  <span>{lang === 'zh' ? '暂停' : 'Pause'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="focus-start-btn"
                  onClick={() => {
                    playSound('uplink');
                    if (timer.status === 'paused') focusTimer.resume();
                    else focusTimer.start(timer.minutes);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--solid)] px-2.5 py-1 text-[11px] font-semibold text-[var(--solid-ink)] cursor-pointer"
                >
                  <Play className="size-3 fill-current" />
                  <span>{timer.status === 'paused' ? (lang === 'zh' ? '继续' : 'Resume') : lang === 'zh' ? '开始' : 'Start'}</span>
                </button>
              )}
              <button
                type="button"
                aria-label={lang === 'zh' ? '重置番茄钟' : 'Reset timer'}
                onClick={() => {
                  playSound('pebble');
                  focusTimer.stop();
                }}
                className="inline-flex size-7 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <RotateCcw className="size-3" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-col justify-between gap-2 rounded-2xl border border-[var(--line)]/70 bg-[var(--paper)]/95 p-3">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '纯 Web Audio 白噪' : 'Ambient Noise'}
            </span>
            <span className="font-mono text-[10px] text-[var(--mute)] cc-tabular">
              {Math.round(volume * 100)}%
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {FOCUS_SOUNDS.map((s) => (
              <button
                key={s.id}
                type="button"
                data-testid={`focus-sound-${s.id}`}
                onClick={() => {
                  playSound('snap');
                  void selectSound(s.id);
                }}
                className={cn(
                  'rounded-lg border py-1 text-[10px] font-semibold cursor-pointer transition-colors',
                  soundMode === s.id
                    ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                    : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]',
                )}
              >
                {lang === 'zh' ? s.zh : s.en}
              </button>
            ))}
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            aria-label={lang === 'zh' ? '白噪音音量' : 'Noise volume'}
            value={volume}
            onChange={(e) => handleVolume(Number(e.target.value))}
            className="w-full cursor-pointer"
          />
        </div>
        <button
          type="button"
          data-testid="focus-zen-toggle"
          onClick={() => {
            playSound('glint');
            onToggleZen();
          }}
          className={cn(
            'inline-flex w-full items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer',
            zenActive
              ? 'border-[var(--good)]/50 bg-[var(--good-tint)] text-[var(--good)]'
              : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--accent)]',
          )}
        >
          <Maximize2 className="size-3" />
          <span>{zenActive ? (lang === 'zh' ? '退出 Zen 专注模式' : 'Exit Zen Mode') : lang === 'zh' ? '进入 Zen 专注模式' : 'Enter Zen Mode'}</span>
        </button>
      </div>
    </div>
  );
});

const JobTail = memo(function JobTail({ id }: { id: string }) {
  const { jobs } = useWorkspace();
  const text = useSyncExternalStore(jobs.subscribe, () => jobs.get()[id]?.deltaText.slice(-72));
  return text ? (
    <div className="truncate max-w-[200px] sm:max-w-[320px] text-[11px] text-[var(--mute)]">
      {text}
    </div>
  ) : null;
});

// Retain the previous snapshot when a chunk only extended the output text.
function useJobHeaders() {
  const { jobs } = useWorkspace();
  const snapshot = useMemo(() => {
    let last = Object.values(jobs.get());
    return () => {
      const next = Object.values(jobs.get());
      if (next.length !== last.length || next.some((job, i) => {
        const prev = last[i];
        return job !== prev && (Object.keys({ ...prev, ...job }) as (keyof typeof job)[])
          .some(key => key !== 'deltaText' && job[key] !== prev[key]);
      })) last = next;
      return last;
    };
  }, [jobs]);
  return useSyncExternalStore(jobs.subscribe, snapshot);
}

const NAV_ITEMS: ReadonlyArray<{
  id: MainView;
  zh: string;
  en: string;
  shortZh: string;
  shortEn: string;
  icon: typeof BookOpen;
}> = [
  { id: 'dashboard', zh: '驾驶舱', en: 'Cockpit', shortZh: '舱', shortEn: 'Hub', icon: LayoutDashboard },
  { id: 'tutor', zh: '精讲', en: 'Tutor', shortZh: '讲', shortEn: 'Tut', icon: BookOpen },
  { id: 'practice', zh: '刷题', en: 'Practice', shortZh: '题', shortEn: 'Pr', icon: Sparkles },
  { id: 'vision', zh: '识图', en: 'Vision', shortZh: '图', shortEn: 'Vis', icon: ImagePlus },
  { id: 'graph', zh: '图谱', en: 'Graph', shortZh: '谱', shortEn: 'DAG', icon: Network },
  { id: 'mock', zh: '模考', en: 'Mock', shortZh: '考', shortEn: 'Ex', icon: ClipboardCheck },
];

export interface DynamicIslandProps {
  courses: CourseInfo[];
  course: string;
  onSelectCourse: (name: string) => void;
  view: MainView;
  onSelectView: (v: MainView) => void;
  daysLeft: number | null;
  dueCount: number;
  courseLocked?: boolean;
  onJumpToFsrs: () => void;
  onChangeCoachMode: (mode: CoachMode) => void;
  settings: SettingsConfig | null;
  doctor: DoctorResult | null;
  doctorRunning: boolean;
  onRunDoctor: () => void;
  onPauseJob: (jobId: string) => void;
  onResumeJob: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  onOfflineBridge?: (jobId: string) => void;
  onOpenMemory: () => void;
  onOpenLensStudio: () => void;
  onOpenFolders: () => void;
  onOpenSettings: () => void;
  onOpenCommand?: () => void;
  onOpenCheatsheet?: () => void;
  onOpenLanPairing?: () => void;
  t0Mastery?: T0Mastery | null;
  /** Render only active/paused background jobs (e.g. on WelcomeView during import, P1-12) */
  compactJobOnly?: boolean;
  demoCourses?: string[];
  onClearDemoCourse?: (name: string) => void;
  lang: Lang;
}

const MODEL_ROWS = [
  ['core', '主模型', 'Core'],
  ['reasoning', '推理', 'Reason'],
  ['index', '索引', 'Index'],
  ['auxiliary', '辅助', 'Aux'],
  ['light', '轻量', 'Light'],
  ['vision', '视觉', 'Vision'],
] as const;

const ModelProbeCard = memo(function ModelProbeCard({
  settings, doctor, doctorRunning, onRunDoctor, lang,
}: Pick<DynamicIslandProps, 'settings' | 'doctor' | 'doctorRunning' | 'onRunDoctor' | 'lang'>) {
  const zh = lang === 'zh';
  return (
    <div className="min-w-0 space-y-2 rounded-2xl border border-[var(--line)]/70 bg-[var(--paper)]/95 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-[var(--ink)]">
          {zh ? '模型绑定与探测' : 'Model bindings'}
        </span>
        <button
          type="button"
          data-testid="island-doctor-btn"
          disabled={doctorRunning}
          onClick={onRunDoctor}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-60"
        >
          {doctorRunning ? <Loader2 className="size-3 animate-spin" /> : <Stethoscope className="size-3" />}
          {zh ? '检测模型' : 'Probe'}
        </button>
      </div>
      <p className="text-[11px] text-[var(--mute)]">
        {zh ? '本机 CLI、Ollama 与已配置的 API' : 'Local CLIs, Ollama and configured APIs'}
      </p>
      {settings && (
        <dl className="space-y-1.5 text-[11px]" data-testid="island-model-bindings">
          {MODEL_ROWS.map(([role, label, english]) => {
            // Match providers._route. A different provider cannot inherit the core model.
            const tier = role === 'core' || role === 'light';
            const provider = tier ? settings[role] : settings[`${role}_provider`] || settings.core;
            const info = doctor?.[provider === 'local' ? 'ollama' : provider];
            const model = settings[`${role}_model`] || (!tier && provider === settings.core ? settings.core_model : '') || info?.default_model;
            const effort = settings[`${role}_effort`] || (!tier ? settings.core_effort : '');
            const unsupported = (info?.model_details?.find(item => item.id === model) ?? info)?.supports_effort === false;
            const offline = provider === 'offline';
            const name = provider === 'local' ? 'Ollama' : provider;
            const binding = offline ? (zh ? '离线' : 'Offline') : [name, model || (zh ? '默认模型' : 'Default')].join(' · ');
            return (
              <div key={role} className="flex min-w-0 items-center gap-1.5">
                <dt className="shrink-0 text-[var(--mute)]">
                  {zh ? label : english}
                  {role === 'vision' && (settings.vision ? (zh ? '开' : ' on') : (zh ? '关' : ' off'))}
                </dt>
                <dd className="min-w-0 flex-1 truncate font-mono text-[var(--ink)]" title={binding}>{binding}</dd>
                {!offline && (
                  <dd className="shrink-0 rounded-md bg-[var(--tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                    {zh ? '思考' : 'Effort'} {unsupported ? (zh ? '不支持' : 'N/A') : effort || (zh ? '自动' : 'Auto')}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
      )}
      {doctor && (
        <div className="grid grid-cols-2 gap-1.5 pt-1">
          {Object.entries(doctor).filter(([name]) => name !== 'recommendation').map(([name, info]) => {
            const unverified = info.available && info.verified === false;
            const sandbox = info.security === '只读沙箱';
            return (
              <div
                key={name}
                title={info.security}
                className="flex min-w-0 items-center gap-1 rounded-xl border border-[var(--line)]/80 bg-[var(--card)] px-2 py-1 text-[10px]"
              >
                <PrismOrb state={info.skipped || unverified ? 'warn' : info.available ? 'ready' : 'blocked'} size="xs" />
                <span className="flex-1 truncate font-semibold uppercase text-[var(--ink)]">{name}</span>
                {info.skipped ? (zh ? '跳过' : 'Skipped') : unverified ? (zh ? '未验证' : 'Unverified')
                  : sandbox ? <ShieldCheck className="size-3 text-[var(--good)]" />
                  : <ShieldAlert className="size-3 text-[var(--warn)]" />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export function DynamicIsland({
  courses,
  course,
  onSelectCourse,
  view,
  onSelectView,
  daysLeft,
  dueCount,
  courseLocked = false,
  onJumpToFsrs,
  onChangeCoachMode,
  settings,
  doctor,
  doctorRunning,
  onRunDoctor,
  onPauseJob,
  onResumeJob,
  onCancelJob,
  onOfflineBridge,
  onOpenMemory,
  onOpenLensStudio,
  onOpenFolders,
  onOpenSettings,
  onOpenCommand,
  onOpenCheatsheet,
  onOpenLanPairing,
  t0Mastery = null,
  compactJobOnly = false,
  demoCourses = [],
  onClearDemoCourse,
  lang,
}: DynamicIslandProps) {
  const ui = useWorkspace();
  const coachMode = useStore(ui.coachModes.forCourse(course));
  const jobs = useJobHeaders();
  const lastCompletedJob = useStore(ui.completion);
  const mockRemainingSec = useStore(ui.clock.remaining);
  const lensModalOpen = Boolean(useStore(ui.lens));
  const zenMode = useStore(ui.zenMode);
  const cram24h = useStore(ui.study.cram24h);
  const reduced = useReducedMotion();
  const [prefs, setPrefs] = usePrismPrefs();
  const [islandMode, setIslandMode] = useState<'pill' | 'focus' | 'hub'>('pill');
  const hubOpen = islandMode === 'hub';
  const focusOpen = islandMode === 'focus';
  const setHubOpen = (next: boolean) => setIslandMode(next ? 'hub' : 'pill');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const islandRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);

  useOverlayLayer('island-hub', 'island-hub', (hubOpen || focusOpen) && !compactJobOnly, () => {
    setIslandMode('pill');
    playSound('pebble');
  });

  useEffect(() => {
    if (!lastCompletedJob) return;
    triggerPrismSweep(shellRef.current, lastCompletedJob.tone === 'warn' ? 'warn' : 'good');
  }, [lastCompletedJob?.id]);

  const visibleJobs = jobs.filter(
    (j) =>
      (j.phase === 'running' || j.phase === 'streaming' || j.phase === 'paused') &&
      !(lensModalOpen && j.task === 'lens_run'),
  );
  const hasRunning = visibleJobs.some((j) => j.phase === 'running' || j.phase === 'streaming');
  const hasPaused = visibleJobs.some((j) => j.phase === 'paused');
  const hasJob = visibleJobs.length > 0;
  const showCompletionPill = Boolean(lastCompletedJob && !hasJob);
  const expanded = hasJob || showCompletionPill || ((hubOpen || focusOpen) && !compactJobOnly);

  usePrismRim(shellRef, prefs.glassRefraction && !expanded && !compactJobOnly);
  const panelTransition = { duration: reduced || prefs.motion === 'off' ? 0 : 0.14 };

  useEffect(() => {
    if (!hasRunning) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasRunning]);

  useEffect(() => {
    if (islandMode === 'pill') return;
    const onDown = (e: MouseEvent) => {
      if (islandRef.current && !islandRef.current.contains(e.target as Node)) {
        setIslandMode('pill');
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
    };
  }, [islandMode]);

  // Only narrow screens position utilities below the island. Do not invalidate
  // inherited styles on the entire document during panel changes.
  const showShell = !compactJobOnly || hasJob || showCompletionPill;
  useEffect(() => {
    const el = shellRef.current;
    const utilities = document.querySelector<HTMLElement>('.cc-top-utilities');
    if (!showShell || !el || !utilities || typeof ResizeObserver === 'undefined') return;
    const narrow = matchMedia('(max-width: 1339.98px)');
    const observer = new ResizeObserver(([entry]) => {
      if (!narrow.matches || !entry) return;
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      utilities.style.setProperty('--cc-island-h', `${Math.max(44, Math.ceil(height))}px`);
    });
    const sync = () => {
      if (narrow.matches) observer.observe(el, { box: 'border-box' });
      else observer.disconnect();
    };
    sync();
    narrow.addEventListener('change', sync);
    return () => {
      observer.disconnect();
      narrow.removeEventListener('change', sync);
      utilities.style.removeProperty('--cc-island-h');
    };
  }, [showShell]);

  if (!showShell) {
    return null;
  }

  const isCurrentDemo = demoCourses.includes(course);

  const orbState = courseLocked
    ? 'blocked'
    : hasPaused && !hasRunning
      ? 'paused'
      : hasRunning
        ? 'active'
        : mockRemainingSec !== null && mockRemainingSec <= 300
          ? 'blocked'
          : dueCount > 0 && coachMode === 'strict'
            ? 'warn'
            : 'ready';

  const hostState = hasRunning ? 'running' : hasPaused ? 'paused' : 'idle';
  const mockUrgent = mockRemainingSec !== null && mockRemainingSec <= 300;

  return (
    <>
      {(hubOpen || focusOpen) && !compactJobOnly ? (
        <div
          aria-hidden="true"
          onClick={() => setIslandMode('pill')}
          className="no-print fixed inset-0 z-[69] bg-black/28"
        />
      ) : null}
      <header
        className="cc-z-island no-print pointer-events-none fixed inset-x-0 top-3 flex justify-center px-1.5 sm:px-4"
        aria-label={lang === 'zh' ? '主导航灵动岛' : 'Primary Dynamic Island'}
      >
        <div ref={islandRef} className="pointer-events-auto w-fit max-w-[calc(100vw-12px)]">
          <div
            ref={shellRef}
            data-testid="dynamic-island"
            data-prism-refract={expanded ? undefined : "1"}
            data-state={hostState}
            data-locked={courseLocked ? 'true' : 'false'}
            data-expanded={expanded ? 'true' : 'false'}
            className={cn(
              'glass-island cc-island-shell relative overflow-hidden max-w-[calc(100vw-12px)]',
              expanded ? 'rounded-[24px] px-2.5 py-2 sm:px-4' : 'rounded-full px-1.5 py-1 sm:px-2.5 sm:py-1.5',
            )}
          >
            <div className="prism-border-beam" aria-hidden="true" />
            <PulsingBorderGlow active={hasRunning} tone="accent" roundness={0.85} className="opacity-55" />

          {/* Core Navigation Row (hidden when compactJobOnly on WelcomeView) */}
          {!compactJobOnly ? (
            <nav className="relative z-10 flex w-full min-w-0 items-center justify-between gap-1 sm:gap-2">
              {/* 1. Orb + Course Switcher */}
              <div className="relative flex min-w-0 shrink items-center pl-1 pr-3.5 sm:pr-4">
                <PrismOrb state={orbState} size="sm" className="mr-1 shrink-0" />
                <select
                  aria-label={lang === 'zh' ? '切换课程' : 'Switch course'}
                  value={course}
                  onChange={(e) => {
                    playSound('snap');
                    onSelectCourse(e.target.value);
                  }}
                  className="appearance-none bg-transparent py-1 text-[11px] sm:text-[13px] font-semibold text-[var(--ink)] max-w-[58px] sm:max-w-[120px] truncate cursor-pointer focus:outline-none"
                >
                  {courses.map((c) => (
                    <option
                      key={c.name}
                      value={c.name}
                      onMouseEnter={() => prefetchRouteData('outline', c.name)}
                      className="bg-[var(--card)] text-[var(--ink)]"
                    >
                      {c.name}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-0.5 size-3 text-[var(--mute)]"
                  aria-hidden="true"
                />
              </div>

              {/* 2. 6-View Segmented Control (P1-13: compact on 390px narrow screens) */}
              <div
                role="tablist"
                aria-label={lang === 'zh' ? '功能视图' : 'Views'}
                className="flex min-w-0 shrink items-center rounded-full bg-[var(--side)]/90 p-0.5 border border-[var(--line)]/70"
              >
                {NAV_ITEMS.map((item) => {
                  const active = view === item.id;
                  const disabled = courseLocked && item.id !== 'mock' && item.id !== 'dashboard';
                  const Icon = item.icon;
                  const prefetch = () => {
                    if (disabled || active) return;
                    void prefetchRouteData(item.id, course);
                  };
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      disabled={disabled}
                      title={
                        disabled
                          ? lang === 'zh'
                            ? '闭卷考试锁定中，请先交卷'
                            : 'Locked during closed exam'
                          : lang === 'zh'
                            ? item.zh
                            : item.en
                      }
                      data-testid={`nav-${item.id}`}
                      onMouseEnter={prefetch}
                      onFocus={prefetch}
                      onClick={() => {
                        if (disabled) return;
                        playSound('pebble');
                        onSelectView(item.id);
                      }}
                      className={cn(
                        'relative z-10 inline-flex items-center gap-1 rounded-full px-1.5 py-1 sm:px-2 sm:py-1.5 2xl:px-2.5 text-[11px] sm:text-[12px] font-medium whitespace-nowrap transition-colors',
                        disabled
                          ? 'opacity-35 cursor-not-allowed text-[var(--mute)]'
                          : 'cursor-pointer',
                        active
                          ? 'text-[var(--accent)] font-semibold'
                          : !disabled && 'text-[var(--mute)] hover:text-[var(--ink)]',
                      )}
                    >
                      {active ? (
                        <span
                          className="absolute inset-0 -z-10 rounded-full bg-[var(--card)] shadow-xs border border-[var(--line)]/80"
                        />
                      ) : null}
                      <Icon className="hidden 2xl:inline size-3.5 shrink-0" aria-hidden="true" />
                      <span className="hidden sm:inline">{lang === 'zh' ? item.zh : item.en}</span>
                      <span className="sm:hidden">{lang === 'zh' ? item.shortZh : item.shortEn}</span>
                    </button>
                  );
                })}
              </div>

              {/* 3. Live Mock Timer OR Due Counter OR Countdown + Hub Toggle */}
              <div className="flex shrink-0 items-center gap-1">
                {courseLocked ? (
                  <span
                    data-testid="island-locked-pill"
                    className="cc-badge-danger hidden md:inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  >
                    <Lock className="size-2.5" />
                    <span>{lang === 'zh' ? '闭卷' : 'Lock'}</span>
                  </span>
                ) : null}

                {mockRemainingSec !== null ? (
                  <button
                    type="button"
                    onClick={() => onSelectView('mock')}
                    data-testid="island-mock-timer"
                    title={lang === 'zh' ? '模拟考剩余时间' : 'Mock exam time remaining'}
                    className={cn(
                      'inline-flex items-center gap-0.5 sm:gap-1 rounded-full px-1.5 sm:px-2 py-1 text-[10px] sm:text-[11px] font-mono font-bold tabular-nums cursor-pointer transition-colors',
                      mockUrgent
                        ? 'cc-badge-danger'
                        : 'bg-[var(--tint)] text-[var(--accent)]',
                    )}
                  >
                    <Clock className="hidden sm:inline size-3 shrink-0" />
                    <PrismTicker value={formatClock(mockRemainingSec)} />
                  </button>
                ) : dueCount > 0 && !courseLocked ? (
                  <button
                    type="button"
                    onClick={() => {
                      playSound('pebble');
                      onJumpToFsrs();
                    }}
                    data-testid="island-due-pill"
                    title={lang === 'zh' ? `今日待复习 ${dueCount} 张卡` : `${dueCount} due cards`}
                    className="hidden sm:inline-flex items-center gap-1 rounded-full bg-[var(--warn-tint)] px-2 py-1 text-[11px] font-semibold text-[var(--warn)] hover:brightness-95 transition-all cursor-pointer"
                  >
                    <span>{lang === 'zh' ? '待审' : 'Due'}</span>
                    <PrismTicker value={dueCount} />
                  </button>
                ) : null}

                <div
                  title={
                    daysLeft !== null
                      ? lang === 'zh'
                        ? `距离考试还有 ${daysLeft} 天`
                        : `${daysLeft} days until exam`
                      : lang === 'zh'
                        ? '未设置考试日期'
                        : 'No exam date set'
                  }
                  className={cn(
                    'hidden md:inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold tabular-nums',
                    daysLeft !== null && daysLeft <= 3
                      ? 'bg-[var(--danger-tint)] text-[var(--danger)]'
                      : 'bg-[var(--tint)] text-[var(--accent)]',
                  )}
                >
                  <CalendarClock className="size-3 shrink-0" aria-hidden="true" />
                  {daysLeft !== null ? <PrismTicker value={`${daysLeft}d`} /> : <span>—</span>}
                </div>

                {!courseLocked && t0Mastery && t0Mastery.total > 0 ? (
                  <span
                    data-testid="island-t0-pill"
                    title={lang === 'zh'
                      ? `T0 期末必会通关率 ${t0Mastery.green}/${t0Mastery.total}`
                      : `T0 pass rate ${t0Mastery.green}/${t0Mastery.total}`}
                    className="cc-tier-t0 hidden xl:inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold cc-tabular"
                  >
                    <span>T0</span>
                    <PrismTicker value={`${Math.round(t0Mastery.pass_rate * 100)}%`} />
                  </span>
                ) : null}

                <FocusTimerPillButton
                  active={focusOpen}
                  onToggle={() => setIslandMode((m) => (m === 'focus' ? 'pill' : 'focus'))}
                  lang={lang}
                />

                {/* Control Hub Toggle */}
                <button
                  type="button"
                  data-testid="island-hub-toggle"
                  aria-expanded={hubOpen}
                  aria-label={lang === 'zh' ? '展开灵动岛控制中心' : 'Toggle Island Control Hub'}
                  onClick={() => {
                    const next = !hubOpen;
                    playSound(next ? 'glint' : 'pebble');
                    setIslandMode(next ? 'hub' : 'pill');
                  }}
                  className={cn(
                    'inline-flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors cursor-pointer',
                    hubOpen
                      ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                      : 'border-[var(--line)]/70 bg-[var(--card)]/70 text-[var(--mute)] hover:text-[var(--ink)]',
                  )}
                >
                  <ChevronDown
                    className={cn(
                      'size-3.5 transition-transform duration-200',
                      hubOpen && 'rotate-180',
                    )}
                  />
                </button>
              </div>
            </nav>
          ) : null}

          {/* Multi-Job Live Execution Panel (P1-12 + P1-18) */}
          <AnimatePresence initial={false}>
            {hasJob ? (
              <motion.div
                key="island-live"
                data-testid="island-live-panel"
                initial={reduced || prefs.motion === 'off' ? { opacity: 1 } : { opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                style={{ marginTop: compactJobOnly ? 0 : 10 }}
                exit={reduced || prefs.motion === 'off' ? { opacity: 0 } : { opacity: 0, y: -5 }}
                transition={panelTransition}
                className={cn(
                  'relative z-10 overflow-hidden space-y-2.5',
                  !compactJobOnly && 'border-t border-[var(--line)]/70 pt-2.5',
                )}
              >
                {visibleJobs.map((job) => {
                  const isPaused = job.phase === 'paused';
                  const elapsedSec = Math.max(0, Math.floor((nowMs - job.startedAt) / 1000));
                  const mins = Math.floor(elapsedSec / 60);
                  const secs = elapsedSec % 60;
                  const progress = job.progress;
                  const indeterminate = Boolean(job.isIndexJob && (!progress || progress.total === 0));

                  if (job.isIndexJob) {
                    return (
                      <div key={job.jobId} className="space-y-1.5 w-full sm:min-w-[440px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <PrismOrb state={isPaused ? 'paused' : 'active'} size="sm" />
                            <span className="rounded-md bg-[var(--tint)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--accent)]">
                              {progress ? stageLabel(progress.stage, lang) : lang === 'zh' ? '准备' : 'Init'}
                            </span>
                            <span className="truncate text-xs font-semibold text-[var(--ink)]">
                              {job.label}
                            </span>
                            {progress ? (
                              <span className="font-mono text-[11px] text-[var(--mute)] shrink-0">
                                <PrismTicker value={progress.current} />
                                {progress.total > 0 ? (
                                  <>
                                    <span>/</span>
                                    <PrismTicker value={progress.total} />
                                  </>
                                ) : null}
                              </span>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {isPaused ? (
                              <button
                                type="button"
                                data-testid="island-resume-btn"
                                onClick={() => {
                                  playSound('snap');
                                  onResumeJob(job.jobId);
                                }}
                                className="cc-badge-good inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                              >
                                <Play className="size-3 fill-current" />
                                <span>{lang === 'zh' ? '继续' : 'Resume'}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                data-testid="island-pause-btn"
                                onClick={() => {
                                  playSound('snap');
                                  onPauseJob(job.jobId);
                                }}
                                className="cc-badge-warn inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                              >
                                <Pause className="size-3 fill-current" />
                                <span>{lang === 'zh' ? '暂停' : 'Pause'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid="island-cancel-btn"
                              onClick={() => onCancelJob(job.jobId)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium text-[var(--danger)] hover:bg-[var(--danger-tint)] cursor-pointer"
                            >
                              <Square className="size-2.5 fill-current" />
                              <span>{lang === 'zh' ? '取消' : 'Cancel'}</span>
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <PrismProgressBar
                            value={progress?.current ?? 0}
                            max={progress?.total ?? 1}
                            indeterminate={indeterminate}
                            tone={isPaused ? 'warn' : 'accent'}
                            thin
                            className="flex-1"
                          />
                          {progress?.file ? (
                            <span className="max-w-[160px] truncate font-mono text-[10px] text-[var(--mute)]">
                              {progress.file}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={job.jobId}
                      className="flex flex-wrap items-center justify-between gap-2.5 w-full sm:min-w-[400px]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ThinkingOrbCanvas size="sm" paused={false} ariaLabel={job.label} />
                        <div className="min-w-0">
                          <TextShimmerWave className="block truncate text-xs sm:text-[13px] text-[var(--ink)]">
                            {job.label}
                          </TextShimmerWave>
                          <JobTail id={job.jobId} />
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="inline-flex items-center rounded-full bg-[var(--side)] px-2 py-0.5 font-mono text-[11px] text-[var(--mute)]">
                          <PrismTicker value={mins} padStart={2} />
                          <span className="mx-0.5">:</span>
                          <PrismTicker value={secs} padStart={2} />
                        </span>
                        <button
                          type="button"
                          data-testid="island-cancel-btn"
                          onClick={() => onCancelJob(job.jobId)}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium text-[var(--danger)] hover:bg-[var(--danger-tint)] cursor-pointer"
                        >
                          <Square className="size-2.5 fill-current" />
                          <span>{lang === 'zh' ? '取消' : 'Cancel'}</span>
                        </button>
                        {onOfflineBridge && job.hasBridge ? (
                          <button
                            type="button"
                            data-testid="island-bridge-btn"
                            onMouseEnter={() => warmOverlay('bridge')}
                            onClick={() => onOfflineBridge(job.jobId)}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium text-[var(--mute)] hover:text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                          >
                            <Unplug className="size-3" />
                            <span className="hidden sm:inline">
                              {lang === 'zh' ? '转离线' : 'Offline'}
                            </span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Brief Completion Morph Pill (with 4-layer SVG perimeter sweep) */}
          <AnimatePresence initial={false}>
            {showCompletionPill && lastCompletedJob ? (
              <motion.div
                key={`done-${lastCompletedJob.id}`}
                data-testid="island-done-pill"
                initial={reduced || prefs.motion === 'off' ? { opacity: 1 } : { opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                style={{ marginTop: compactJobOnly ? 0 : 8 }}
                exit={reduced || prefs.motion === 'off' ? { opacity: 0 } : { opacity: 0, y: -5 }}
                transition={panelTransition}
                className={cn(
                  'relative z-10 overflow-hidden',
                  !compactJobOnly && 'border-t border-[var(--line)]/60 pt-2',
                )}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--good)]">
                  <CheckCircle2 className="size-4 shrink-0" />
                  <span className="truncate">{lastCompletedJob.label}</span>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Focus Flow State Panel */}
          <AnimatePresence initial={false}>
            {focusOpen && !compactJobOnly ? (
              <motion.div
                key="island-focus-panel"
                initial={reduced || prefs.motion === 'off' ? { opacity: 1 } : { opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                style={{ marginTop: 10 }}
                exit={reduced || prefs.motion === 'off' ? { opacity: 0 } : { opacity: 0, y: -5 }}
                transition={panelTransition}
                className="cc-island-panel relative z-10 overflow-y-auto border-t border-[var(--line)]/70 pt-3"
              >
                <FocusFlowPanel
                  lang={lang}
                  zenActive={zenMode}
                  onToggleZen={() => ui.zenMode.set((v) => !v)}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Expandable Control Center Hub */}
          <AnimatePresence initial={false}>
            {hubOpen && !compactJobOnly ? (
              <motion.div
                key="island-hub-panel"
                data-testid="island-hub-panel"
                initial={reduced || prefs.motion === 'off' ? { opacity: 1 } : { opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                style={{ marginTop: 10 }}
                exit={reduced || prefs.motion === 'off' ? { opacity: 0 } : { opacity: 0, y: -5 }}
                transition={panelTransition}
                className="cc-island-panel relative z-10 overflow-y-auto border-t border-[var(--line)]/70 pt-3"
              >
                <div className="grid gap-3 sm:grid-cols-2 w-full sm:min-w-[520px] text-xs">
                  <div className="space-y-2.5 rounded-2xl border border-[var(--line)]/70 bg-[var(--paper)]/95 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '私教模式 (coach_mode)' : 'Coach Mode'}
                      </span>
                      <span className="text-[10px] text-[var(--mute)] truncate max-w-[160px]">
                        {lang === 'zh' ? COACH_MODE_META[coachMode].descZh : COACH_MODE_META[coachMode].descEn}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['strict', 'free'] as const).map((m) => {
                        const active = coachMode === m;
                        return (
                          <button
                            key={m}
                            type="button"
                            aria-pressed={active}
                            data-testid={`island-coach-${m}`}
                            onClick={() => {
                              if (active) return;
                              onChangeCoachMode(m);
                              playSound('snap');
                            }}
                            className={cn(
                              'rounded-xl border px-2.5 py-1.5 text-xs font-semibold cursor-pointer',
                              active
                                ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)]'
                                : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]',
                            )}
                          >
                            {lang === 'zh' ? COACH_MODE_META[m].zh : COACH_MODE_META[m].en}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--line)]/60">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="island-sound-toggle"
                          onClick={() => {
                            const next = !prefs.soundEnabled;
                            setPrefs({ soundEnabled: next });
                            if (next) playSound('glint', true);
                          }}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-medium cursor-pointer',
                            prefs.soundEnabled
                              ? 'border-[var(--accent)]/40 bg-[var(--tint)]/60 text-[var(--accent)]'
                              : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]',
                          )}
                        >
                          {prefs.soundEnabled ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
                          <span>{prefs.soundEnabled ? (lang === 'zh' ? '音效' : 'SFX') : lang === 'zh' ? '静音' : 'Muted'}</span>
                        </button>

                        <button
                          type="button"
                          data-testid="island-glass-toggle"
                          onClick={() => {
                            const next = !prefs.glassRefraction;
                            setPrefs({ glassRefraction: next });
                            playSound('snap');
                          }}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-medium cursor-pointer',
                            prefs.glassRefraction
                              ? 'border-[var(--accent)]/40 bg-[var(--tint)]/60 text-[var(--accent)]'
                              : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]',
                          )}
                        >
                          <Sparkles className="size-3" />
                          <span>{lang === 'zh' ? '折射' : 'Glass'}</span>
                        </button>
                      </div>

                      <div className="inline-flex rounded-xl border border-[var(--line)] bg-[var(--card)] p-0.5 text-[10px]">
                        {(
                          [
                            ['standard', '标准', 'Std'],
                            ['subtle', '轻盈', 'Subtle'],
                            ['off', '关闭', 'Off'],
                          ] as ReadonlyArray<[MotionTier, string, string]>
                        ).map(([tier, zh, en]) => (
                          <button
                            key={tier}
                            type="button"
                            data-testid={`island-motion-${tier}`}
                            onClick={() => {
                              setPrefs({ motion: tier });
                              playSound('pebble');
                            }}
                            className={cn(
                              'rounded-lg px-2 py-0.5 font-medium cursor-pointer transition-colors',
                              prefs.motion === tier
                                ? 'bg-[var(--tint)] text-[var(--accent)] font-semibold'
                                : 'text-[var(--mute)] hover:text-[var(--ink)]',
                            )}
                          >
                            {lang === 'zh' ? zh : en}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {onOpenCommand ? (
                        <button
                          type="button"
                          onMouseEnter={() => warmOverlay('command')}
                          onClick={() => {
                            setHubOpen(false);
                            onOpenCommand();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                        >
                          <Command className="size-3 text-[var(--accent)]" />
                          <span>{lang === 'zh' ? '命令面板' : 'Palette'}</span>
                        </button>
                      ) : null}
                      {onOpenLanPairing ? (
                        <button
                          type="button"
                          data-testid="island-lan-pair-btn"
                          onMouseEnter={() => warmOverlay('lanPairing')}
                          onClick={() => {
                            setHubOpen(false);
                            onOpenLanPairing();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--tint)]/55 px-2 py-1 text-[11px] font-semibold text-[var(--accent)] hover:brightness-95 cursor-pointer"
                        >
                          <Smartphone className="size-3" />
                          <span>{lang === 'zh' ? '手机配对' : 'LAN Pair'}</span>
                        </button>
                      ) : null}
                      {onOpenCheatsheet && !courseLocked ? (
                        <button
                          type="button"
                          onMouseEnter={() => warmOverlay('cheatsheet')}
                          onClick={() => {
                            setHubOpen(false);
                            onOpenCheatsheet();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                        >
                          <FileText className="size-3 text-[var(--accent)]" />
                          <span>{lang === 'zh' ? '急救包' : 'Exam Kit'}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          playSound('snap');
                          ui.study.setCram24h(!cram24h);
                        }}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold cursor-pointer',
                          cram24h
                            ? 'cc-tier-t0'
                            : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]',
                        )}
                      >
                        <Zap className="size-3" />
                        <span>{lang === 'zh' ? '24h 极速' : '24h Cram'}</span>
                      </button>
                      <button
                        type="button"
                        onMouseEnter={() => {
                          warmOverlay('lensStudio');
                          warmLensStudioAssets();
                        }}
                        onFocus={() => {
                          warmOverlay('lensStudio');
                          warmLensStudioAssets();
                        }}
                        onClick={() => {
                          setHubOpen(false);
                          onOpenLensStudio();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        <Sparkles className="size-3 text-[var(--accent)]" />
                        <span>{lang === 'zh' ? '透镜工坊' : 'Lenses'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={courseLocked}
                        onMouseEnter={() => warmOverlay('memory')}
                        onClick={() => {
                          setHubOpen(false);
                          onOpenMemory();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-40"
                      >
                        <Brain className="size-3 text-[var(--accent)]" />
                        <span>{lang === 'zh' ? '学情记忆' : 'Memory'}</span>
                      </button>
                      <button
                        type="button"
                        onMouseEnter={() => warmOverlay('importer')}
                        onClick={() => {
                          setHubOpen(false);
                          onOpenFolders();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        <FolderSync className="size-3 text-[var(--accent)]" />
                        <span>{lang === 'zh' ? '来源/拆卷' : 'Sync'}</span>
                      </button>
                      <button
                        type="button"
                        onMouseEnter={() => warmOverlay('settings')}
                        onClick={() => {
                          setHubOpen(false);
                          onOpenSettings();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        <SlidersHorizontal className="size-3 text-[var(--accent)]" />
                        <span>{lang === 'zh' ? '设置' : 'Settings'}</span>
                      </button>
                      {isCurrentDemo && onClearDemoCourse ? (
                        <button
                          type="button"
                          onClick={() => {
                            setHubOpen(false);
                            onClearDemoCourse(course);
                          }}
                          className="cc-badge-danger inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer"
                        >
                          <span>{lang === 'zh' ? '清理示例课' : 'Clean Demo'}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <ModelProbeCard
                    settings={settings}
                    doctor={doctor}
                    doctorRunning={doctorRunning}
                    onRunDoctor={onRunDoctor}
                    lang={lang}
                  />
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </header>
    </>
  );
}
