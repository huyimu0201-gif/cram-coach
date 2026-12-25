import { useEffect, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bot,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FolderPlus,
  HardDrive,
  Headphones,
  Layers,
  Play,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  WifiOff,
} from 'lucide-react';
import type { Lang } from '@/lib/types';
import { cn } from '@/lib/utils';
import { MASCOT_ASSETS, ONBOARDING_ASSETS } from '@/lib/assets';
import { playSound } from '@/lib/prismSound';
import { DropzoneField } from '@/components/ui/DropzoneField';
import {
  FamilyModalShell,
  TransitionPanel,
} from '@/components/ui/MagicPrimitives';
import { toast } from '@/components/ui/sonner';

export interface OnboardingModalProps {
  open: boolean;
  onSkip: () => void;
  onComplete: () => void;
  onOpenSettings: () => void;
  onStartAtlasDemo: () => Promise<void>;
  onClearAtlasDemo: () => Promise<void>;
  onOpenImport: (prefill?: { name?: string }) => void;
  hasAtlasDemo: boolean;
  loadingDemo: boolean;
  lang: Lang;
}

const TOTAL_STEPS = 6;
const MCP_COMMAND = 'cram-coach mcp';
const MCP_JSON_SNIPPET = '{"mcpServers":{"cram-coach":{"command":"cram-coach","args":["mcp"]}}}';
const CODEX_MCP_ADD_CMD = 'codex mcp add cram-coach -- cram-coach mcp';
const CLAUDE_MCP_ADD_CMD = 'claude mcp add cram-coach -- cram-coach mcp';
const MCP_AGENT_PROMPT_ZH =
  '帮我把本机已安装的 Cram Coach 接入为本地 stdio MCP Server（服务名 cram-coach，命令 cram-coach mcp；如果 cram-coach 不在 PATH 中，请定位本机 cram-coach 目录并用其虚拟环境 python -m cram_coach mcp），同时加载其仓库内的 skills/cram-coach/SKILL.md；配置完成后调用一次 list_courses 验证是否连通。';
const MCP_AGENT_PROMPT_EN =
  'Please register my locally installed Cram Coach as a stdio MCP server named "cram-coach" using command "cram-coach mcp" (if not on PATH, locate my local cram-coach directory and run its venv python -m cram_coach mcp), and load skills/cram-coach/SKILL.md from the repo. After setup, call list_courses once to verify connectivity.';
const SKILL_PATH = 'skills/cram-coach/SKILL.md';
const LAN_COMMAND = 'cram-coach serve --lan';

const LOCAL_AI_INSTALL_LINKS: ReadonlyArray<{
  id: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  href: string;
}> = [
  {
    id: 'ollama',
    nameZh: 'Ollama',
    nameEn: 'Ollama',
    descZh: '纯本地离线开源模型',
    descEn: 'Pure local offline open models',
    href: 'https://ollama.com/download',
  },
  {
    id: 'codex',
    nameZh: 'Codex CLI',
    nameEn: 'Codex CLI',
    descZh: 'OpenAI 终端代理',
    descEn: 'OpenAI terminal agent',
    href: 'https://github.com/openai/codex',
  },
  {
    id: 'claude',
    nameZh: 'Claude Code CLI',
    nameEn: 'Claude Code CLI',
    descZh: 'Anthropic 终端代理',
    descEn: 'Anthropic terminal agent',
    href: 'https://code.claude.com/docs/en/quickstart',
  },
  {
    id: 'agy',
    nameZh: 'Antigravity CLI / agy',
    nameEn: 'Antigravity CLI / agy',
    descZh: 'Google 终端代理',
    descEn: 'Google terminal agent',
    href: 'https://antigravity.google/product/antigravity-cli/',
  },
  {
    id: 'doubao',
    nameZh: '豆包 CLI',
    nameEn: 'Doubao CLI',
    descZh: '字节跳动终端代理',
    descEn: 'ByteDance terminal agent',
    href: 'https://www.doubao.com/work/docs/zh-cn/doubao-cli',
  },
];

const MCP_TOOLS = [
  'list_courses',
  'get_t0_mastery',
  'get_weak_chain',
  'search_evidence',
  'run_lens',
  'generate_drill',
  'log_mistake_or_srs',
  'get_exam_plan',
  'export_exam_kit',
] as const;

type StepMeta = {
  zh: string;
  en: string;
  shortZh: string;
  shortEn: string;
};

const STEP_META: ReadonlyArray<StepMeta> = [
  { zh: '本地隐私', en: 'Local Privacy', shortZh: '隐私', shortEn: 'Local' },
  { zh: '三层资料', en: 'T0/T1/T2 Tiers', shortZh: '资料', shortEn: 'Tiers' },
  { zh: '本机 AI', en: 'Local AI', shortZh: 'AI', shortEn: 'AI' },
  { zh: '刷题与透镜', en: 'Loop & Lenses', shortZh: '闭环', shortEn: 'Loop' },
  { zh: '长青与手机', en: 'Evergreen & LAN', shortZh: '跨端', shortEn: 'Sync' },
  { zh: 'MCP & Skill', en: 'MCP & Skill', shortZh: 'Agent', shortEn: 'Agent' },
];

type LoopTabId = 'loop' | 'lenses' | 'multimodal' | 'themes';

function CopyBlock({
  label,
  code,
  copyKey,
  copiedKey,
  onCopy,
  lang,
}: {
  label: string;
  code: string;
  copyKey: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  lang: Lang;
}) {
  const copied = copiedKey === copyKey;
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/90 px-3 py-2 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-semibold text-[var(--mute)]">{label}</span>
        <button
          type="button"
          data-testid={`onboarding-copy-${copyKey}`}
          onClick={() => onCopy(copyKey, code)}
          className={cn(
            'inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] font-semibold cursor-pointer transition-colors',
            copied
              ? 'border-[var(--good)]/50 bg-[var(--good-tint)] text-[var(--good)]'
              : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)]',
          )}
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          <span>{copied ? (lang === 'zh' ? '已复制' : 'Copied') : lang === 'zh' ? '复制' : 'Copy'}</span>
        </button>
      </div>
      <pre className="m-0 overflow-x-auto font-mono text-[11px] leading-relaxed text-[var(--ink)] whitespace-pre-wrap [overflow-wrap:anywhere]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function OnboardingModal({
  open,
  onSkip,
  onComplete,
  onOpenSettings,
  onStartAtlasDemo,
  onClearAtlasDemo,
  onOpenImport,
  hasAtlasDemo,
  loadingDemo,
  lang,
}: OnboardingModalProps) {
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState(1);
  const [droppedNames, setDroppedNames] = useState<string[]>([]);
  const [suggestedName, setSuggestedName] = useState('');
  const [loopTab, setLoopTab] = useState<LoopTabId>('loop');
  const [clearingDemo, setClearingDemo] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Always start from Step 1 when freshly opened or replayed from Help (?)
  useEffect(() => {
    if (open) {
      setStep(0);
      setDirection(1);
    }
  }, [open]);

  const goStep = (next: number) => {
    const clamped = Math.max(0, Math.min(TOTAL_STEPS - 1, next));
    setDirection(clamped >= step ? 1 : -1);
    setStep(clamped);
    playSound('pebble');
  };

  const handleFinish = () => {
    playSound('crystal', true);
    onComplete();
  };

  const handleClearDemo = async () => {
    setClearingDemo(true);
    try {
      await onClearAtlasDemo();
    } finally {
      setClearingDemo(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.className = 'fixed opacity-0 pointer-events-none';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedKey(key);
      playSound('glint');
      toast.success(lang === 'zh' ? '已复制到剪贴板' : 'Copied to clipboard');
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      toast.error(lang === 'zh' ? '复制失败，请手动选中复制' : 'Copy failed, please select manually');
    }
  };

  const handleDropFiles = (files: File[]) => {
    const names = files.map((f) => f.name).slice(0, 6);
    setDroppedNames(names);
    if (!suggestedName && files[0]) {
      const firstPath = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || files[0].name;
      const inferred = firstPath.split(/[\\/]/)[0].replace(/\.[^.]+$/, '').slice(0, 48);
      setSuggestedName(inferred || 'MyCourse');
    }
    playSound('glint');
    toast.success(
      lang === 'zh'
        ? `已检测到 ${files.length} 个文件，点击「前往完成目录导入」继续`
        : `Detected ${files.length} file(s). Continue to finish folder import.`,
    );
  };

  const zh = lang === 'zh';

  const loopTabs: ReadonlyArray<{
    id: LoopTabId;
    label: string;
    icon: typeof Sparkles;
  }> = [
    { id: 'loop', label: zh ? '以题带课闭环' : 'Problem-First', icon: BookOpen },
    { id: 'lenses', label: zh ? '10 大认知透镜' : '10 Lenses', icon: Sparkles },
    { id: 'multimodal', label: zh ? '多模态与模考' : 'Vision & Mock', icon: Camera },
    { id: 'themes', label: zh ? '主题与专注音' : 'Themes & Audio', icon: Headphones },
  ];

  return (
    <FamilyModalShell
      open={open}
      onClose={onSkip}
      overlayId="onboarding-modal"
      overlayKind="onboarding"
      testId="onboarding-modal"
      scrollResetKey={step}
      className="max-w-3xl"
      title={
        <span className="inline-flex items-center gap-2">
          <span className="cc-mascot-welcome-avatar inline-flex size-7 shrink-0 items-center justify-center ring-1 ring-[var(--line-strong)]">
            <img src={MASCOT_ASSETS.welcome} alt="" loading="lazy" decoding="async" className="cc-mascot-welcome-img h-full w-full" />
          </span>
          <span>{zh ? 'Cram Coach 5.0 完整新手教程' : 'Cram Coach 5.0 Quick Guide'}</span>
        </span>
      }
      subtitle={
        zh
          ? `第 ${step + 1} / ${TOTAL_STEPS} 步 · ${STEP_META[step].zh}（随时按 Esc 跳过，之后可在顶栏 ? 重看）`
          : `Step ${step + 1} of ${TOTAL_STEPS} · ${STEP_META[step].en} (Press Esc to skip, replay anytime from ?)`
      }
      headerRight={
        <button
          type="button"
          data-testid="onboarding-skip-btn"
          onClick={onSkip}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)]/90 px-3 py-1 text-xs font-semibold text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)] cursor-pointer transition-colors"
        >
          <span>{zh ? '跳过教程' : 'Skip Guide'}</span>
          <span className="hidden sm:inline font-mono text-[10px] opacity-70">Esc</span>
        </button>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => goStep(step - 1)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-medium text-[var(--ink)] cursor-pointer transition-colors',
                step === 0 ? 'opacity-35 cursor-not-allowed' : 'hover:border-[var(--accent)]',
              )}
            >
              <ArrowLeft className="size-3.5" />
              <span>{zh ? '上一步' : 'Back'}</span>
            </button>

            <button
              type="button"
              data-testid="onboarding-footer-skip-btn"
              onClick={onSkip}
              className="inline-flex items-center rounded-xl border border-[var(--line)]/80 bg-[var(--side)]/70 px-3 py-2 text-xs font-medium text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)] cursor-pointer transition-colors"
            >
              {zh ? '跳过教程' : 'Skip Guide'}
            </button>
          </div>

          <span className="hidden md:inline font-mono text-[11px] font-semibold text-[var(--mute)] cc-tabular">
            {step + 1} / {TOTAL_STEPS}
          </span>

          {step < TOTAL_STEPS - 1 ? (
            <button
              type="button"
              data-testid="onboarding-next-btn"
              onClick={() => goStep(step + 1)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer hover:brightness-110 transition-all cc-press"
            >
              <span>{zh ? '下一步' : 'Next'}</span>
              <ArrowRight className="size-3.5" />
            </button>
          ) : (
            <button
              type="button"
              data-testid="onboarding-finish-btn"
              onClick={handleFinish}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-5 py-2 text-xs font-semibold text-[var(--solid-ink)] shadow-sm cursor-pointer hover:brightness-110 transition-all cc-press"
            >
              <Sparkles className="size-3.5" />
              <span>{zh ? '完成教程，进入工作台' : 'Finish & Launch Workspace'}</span>
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {/* Compact 6-Step Progress Bar (pure transform/opacity, zero overflow at any width) */}
        <div
          role="tablist"
          aria-label={zh ? '新手教程步骤' : 'Onboarding steps'}
          className="grid grid-cols-6 gap-1.5"
        >
          {STEP_META.map((item, idx) => {
            const active = idx === step;
            const done = idx < step;
            return (
              <button
                key={item.en}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`onboarding-tab-${idx + 1}`}
                onClick={() => goStep(idx)}
                className={cn(
                  'group flex flex-col items-center gap-1 rounded-xl border px-1.5 py-1.5 text-center cursor-pointer transition-colors',
                  active
                    ? 'border-[var(--accent)] bg-[var(--tint)]/75 text-[var(--accent)]'
                    : done
                      ? 'border-[var(--accent)]/35 bg-[var(--card)] text-[var(--ink)]'
                      : 'border-[var(--line)] bg-[var(--card)]/70 text-[var(--mute)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]',
                )}
              >
                <span
                  className={cn(
                    'flex size-5 items-center justify-center rounded-full text-[10px] font-bold cc-tabular',
                    active
                      ? 'bg-[var(--solid)] text-[var(--solid-ink)]'
                      : done
                        ? 'bg-[var(--good-tint)] text-[var(--good)]'
                        : 'bg-[var(--side)] text-[var(--mute)]',
                  )}
                >
                  {done ? <Check className="size-3" /> : idx + 1}
                </span>
                <span className="w-full truncate text-[10.5px] font-semibold leading-tight">
                  <span className="hidden sm:inline">{zh ? item.zh : item.en}</span>
                  <span className="sm:hidden">{zh ? item.shortZh : item.shortEn}</span>
                </span>
              </button>
            );
          })}
        </div>

        <TransitionPanel activeIndex={step} direction={direction}>
          {[
            /* Step 1: Local-First & Zero-Friction Privacy */
            <div key="step-1" data-testid="onboarding-step-1" className="space-y-3.5 py-0.5">
              <div className="cc-onboarding-stage relative w-full h-[156px] sm:h-[188px] overflow-hidden rounded-2xl border border-[var(--line)]">
                <img
                  src={ONBOARDING_ASSETS[0]}
                  alt={zh ? '本地优先与隐私保护示意图' : 'Local-first privacy illustration'}
                  loading="lazy"
                  decoding="async"
                  className="cc-stage-blend-x h-full w-full object-contain object-[50%_55%]"
                />
              </div>

              <div className="rounded-2xl border border-[var(--accent)]/30 bg-[var(--tint)]/35 px-4 py-3 text-xs sm:text-sm font-medium leading-relaxed text-[var(--ink)]">
                {zh
                  ? '零账号注册、全本地 SQLite 存储、默认零外发。所有讲义、原页截图、错题本与 FSRS 复习记录都只留在你的电脑上。'
                  : 'Zero account required, 100% local SQLite storage, and zero outbound traffic by default. All notes, page captures, mistakes, and FSRS logs stay on your device.'}
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3">
                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1">
                  <div className="flex size-7 items-center justify-center rounded-lg bg-[var(--good-tint)] text-[var(--good)]">
                    <HardDrive className="size-4" />
                  </div>
                  <div className="text-xs font-bold text-[var(--ink)]">
                    {zh ? '全本地 SQLite 资产' : '100% Local SQLite'}
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh ? '课件文本、高清原页图与做题记录都在本机数据目录，随时可整包备份。' : 'Notes, high-res page images, and study history stay in your local data folder.'}
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1">
                  <div className="flex size-7 items-center justify-center rounded-lg bg-[var(--tint)] text-[var(--accent)]">
                    <WifiOff className="size-4" />
                  </div>
                  <div className="text-xs font-bold text-[var(--ink)]">
                    {zh ? '默认零外发 · 离线即用' : 'Zero Telemetry & Offline'}
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh ? '严苛 CSP 零外部 CDN；不配任何 API Key 也能完整使用刷题、FSRS 与模考。' : 'Strict CSP with zero external CDN. Drill, FSRS, and mocks work fully offline.'}
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1">
                  <div className="flex size-7 items-center justify-center rounded-lg bg-[var(--warn-tint)] text-[var(--warn)]">
                    <ShieldCheck className="size-4" />
                  </div>
                  <div className="text-xs font-bold text-[var(--ink)]">
                    {zh ? '零门槛安全体验' : 'Safe Sandbox Demo'}
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh ? '先载入 1 门轻量 Atlas 示例课逛一圈，随时一键无痕清理，不污染真实课表。' : 'Explore with 1 lightweight Atlas demo course—clean it up anytime in one click.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--accent)]/35 bg-[var(--card)] p-3.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-bold text-[var(--ink)]">
                    {zh ? '立刻体验，或先看完后面 5 步' : 'Jump right in, or browse the remaining 5 steps'}
                  </div>
                  <div className="text-[11px] text-[var(--mute)]">
                    {zh ? 'Atlas 带图示例课含原页证据、T0 红牌与模拟考样例' : 'Atlas demo includes cited source pages, T0 pool & sample mock exam'}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid="onboarding-atlas-btn"
                    disabled={loadingDemo}
                    onClick={async () => {
                      playSound('uplink');
                      await onStartAtlasDemo();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer hover:brightness-110 disabled:opacity-60 cc-press"
                  >
                    <Sparkles className="size-3.5" />
                    <span>
                      {loadingDemo
                        ? zh ? '正在载入...' : 'Loading...'
                        : hasAtlasDemo
                          ? zh ? '打开 Atlas 示例课' : 'Open Atlas Demo'
                          : zh ? '加载 Atlas 示例课体验' : 'Load Atlas Demo'}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="onboarding-start-now-btn"
                    onClick={handleFinish}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer transition-colors"
                  >
                    <Play className="size-3.5 text-[var(--accent)]" />
                    <span>{zh ? '直接开始' : 'Start Now'}</span>
                  </button>
                  {hasAtlasDemo ? (
                    <button
                      type="button"
                      data-testid="onboarding-clear-atlas-btn"
                      disabled={clearingDemo}
                      onClick={handleClearDemo}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-tint)]/60 px-2.5 py-2 text-xs font-semibold text-[var(--danger)] cursor-pointer hover:brightness-95 disabled:opacity-60"
                    >
                      <Trash2 className="size-3.5" />
                      <span>{zh ? '清理示例' : 'Clean'}</span>
                    </button>
                  ) : null}
                </div>
              </div>
            </div>,

            /* Step 2: Import Course & T0 / T1 / T2 Three-Tier Materials */
            <div key="step-2" data-testid="onboarding-step-2" className="space-y-3.5 py-0.5">
              <div className="cc-onboarding-stage relative w-full h-[144px] sm:h-[168px] overflow-hidden rounded-2xl border border-[var(--line)]">
                <img
                  src={ONBOARDING_ASSETS[1]}
                  alt={zh ? 'T0 / T1 / T2 三层资料分级示意图' : 'T0 / T1 / T2 material tiers'}
                  loading="lazy"
                  decoding="async"
                  className="cc-stage-blend-x h-full w-full object-contain object-[50%_58%]"
                />
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="cc-tier-t0 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold">T0</span>
                    <span className="text-xs font-bold text-[var(--ink)]">{zh ? '必考母题' : 'Must-Pass Originals'}</span>
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh ? '期末复习卷、历年真题与重点母题；优先级最高，自动进入 T0 红牌清零池。' : 'Final review sheets & past exams. Highest priority, tracked in the T0 Red-Card pool.'}
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="cc-tier-t1 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold">T1</span>
                    <span className="text-xs font-bold text-[var(--ink)]">{zh ? '作业实验' : 'Homework & Labs'}</span>
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh ? '平时作业、实验报告与章节测验；用于巩固高频题型与步骤推导。' : 'Assignments, lab guides & quizzes used to sharpen step-by-step problem solving.'}
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="cc-tier-t2 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold">T2</span>
                    <span className="text-xs font-bold text-[var(--ink)]">{zh ? '参考讲义' : 'Lectures & Textbooks'}</span>
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh ? '教材 PDF、PPTX、DOCX 与课堂笔记；保留高清原页作为每道题的溯源证据。' : 'PDF/PPTX/DOCX slides & notes kept as clickable source-page evidence.'}
                  </p>
                </div>
              </div>

              <DropzoneField
                testId="onboarding-dropzone"
                accept={{
                  'application/pdf': ['.pdf'],
                  'text/markdown': ['.md'],
                  'text/plain': ['.txt'],
                  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'],
                  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
                  'application/zip': ['.zip'],
                }}
                multiple
                onFiles={handleDropFiles}
                onReject={(msg) => toast.error(msg)}
                className="flex flex-col items-center justify-center p-4 text-center space-y-1.5"
              >
                <div className="flex size-9 items-center justify-center rounded-xl bg-[var(--tint)] text-[var(--accent)]">
                  <Upload className="size-4" />
                </div>
                <div className="text-xs sm:text-sm font-semibold text-[var(--ink)]">
                  {zh ? '把课件文件夹 / 真题拖到这里，自动区分 T0 / T1 / T2' : 'Drop lecture or exam files here — auto-classified into T0 / T1 / T2'}
                </div>
                <p className="text-[11px] text-[var(--mute)]">
                  {zh ? '支持 PDF / PPTX / DOCX / Markdown / TXT / .cram.zip 增量同步' : 'Supports PDF / PPTX / DOCX / MD / TXT / .cram.zip incremental sync'}
                </p>
                {droppedNames.length > 0 ? (
                  <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                    {droppedNames.map((n) => (
                      <span
                        key={n}
                        className="rounded-full border border-[var(--accent)]/35 bg-[var(--tint)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent)]"
                      >
                        {n}
                      </span>
                    ))}
                  </div>
                ) : null}
              </DropzoneField>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)]/75 px-3.5 py-2.5 text-xs">
                <span className="text-[var(--mute)]">
                  {droppedNames.length > 0
                    ? zh ? `推荐课程名：${suggestedName}` : `Suggested course: ${suggestedName}`
                    : zh ? '也可直接打开导入抽屉，绑定本机多目录实时同步' : 'Or open the Import drawer directly to link local folders'}
                </span>
                <button
                  type="button"
                  data-testid="onboarding-open-import-btn"
                  onClick={() => {
                    playSound('glint');
                    onSkip();
                    onOpenImport(suggestedName ? { name: suggestedName } : undefined);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--solid)] px-3 py-1.5 text-[11px] font-semibold text-[var(--solid-ink)] cursor-pointer hover:brightness-110"
                >
                  <FolderPlus className="size-3.5" />
                  <span>{droppedNames.length > 0 ? (zh ? '前往完成目录导入' : 'Continue Import') : zh ? '前往导入课程' : 'Open Importer'}</span>
                </button>
              </div>
            </div>,

            /* Step 3: Connect Local AI (Optional) */
            <div key="step-3" data-testid="onboarding-step-3" className="space-y-2.5 py-0.5">
              <div className="cc-onboarding-stage relative w-full h-[108px] sm:h-[124px] overflow-hidden rounded-2xl border border-[var(--line)]">
                <img
                  src={ONBOARDING_ASSETS[2]}
                  alt={zh ? '本机 CLI 与大模型一键检测示意图' : 'Local AI & CLI discovery'}
                  loading="lazy"
                  decoding="async"
                  className="cc-stage-blend-x h-full w-full object-contain object-[50%_59%]"
                />
              </div>

              <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
                    <Cpu className="size-4 text-[var(--accent)]" />
                    <span>{zh ? '设置抽屉「一键检测本机 CLI / Ollama 与 API」' : 'One-Click Probe: Local CLI / Ollama & API'}</span>
                  </div>
                  <span className="cc-badge-good rounded-full px-2 py-0.5 text-[10px] font-semibold">
                    {zh ? '可选 · 不配也能纯离线用' : 'Optional · Offline works too'}
                  </span>
                </div>

                <div className="grid gap-1.5 sm:grid-cols-3 text-[11px]">
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/85 p-2 space-y-1">
                    <div className="font-semibold text-[var(--ink)]">{zh ? '本机 CLI 沙箱' : 'Local CLI Sandboxes'}</div>
                    <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                      {['codex', 'claude', 'agy', 'doubao'].map((cli) => (
                        <span key={cli} className="rounded-md bg-[var(--tint)] px-1.5 py-0.5 text-[var(--accent)] font-semibold">
                          {cli}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/85 p-2 space-y-1">
                    <div className="font-semibold text-[var(--ink)]">{zh ? '本机 Ollama' : 'Local Ollama'}</div>
                    <p className="text-[var(--mute)] leading-snug">
                      {zh ? '自动探测本地服务并拉取已下载模型列表，全程零出网。' : 'Auto-detects local Ollama & fetches installed models offline.'}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/85 p-2 space-y-1">
                    <div className="font-semibold text-[var(--ink)]">{zh ? 'OpenAI 及兼容 API' : 'OpenAI & Compatible API'}</div>
                    <p className="text-[var(--mute)] leading-snug">
                      {zh
                        ? 'OpenAI 及兼容 API（支持 OpenAI / DeepSeek / OpenRouter 等），自动拉取已配 Key 模型清单。'
                        : 'OpenAI & compatible APIs (OpenAI / DeepSeek / OpenRouter, etc.); auto-fetches models when keyed.'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/80 p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold text-[var(--ink)]">
                  <span className="inline-flex items-center gap-1.5">
                    <Layers className="size-3.5 text-[var(--accent)]" />
                    <span>{zh ? '四角色独立分配模型与思考强度（Effort）' : '4-Role Model & Thinking Effort Routing'}</span>
                  </span>
                  <span className="font-mono text-[10px] font-medium text-[var(--mute)]">
                    {zh ? '顶层保留 Core / Light 回退' : 'Core / Light top-level fallback'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
                  {(zh
                    ? [
                        ['索引 Index', '分章 Map/Reduce'],
                        ['推理 Reasoning', '导师 / 透镜 / 主评'],
                        ['视觉 Vision', '手写 / OCR / 截图'],
                        ['辅助阅卷 Auxiliary', '双评交叉核分'],
                      ]
                    : [
                        ['Index', 'Chapter Map/Reduce'],
                        ['Reasoning', 'Tutor, lenses & grade'],
                        ['Vision', 'Handwriting & OCR'],
                        ['Auxiliary', 'Cross-grade review'],
                      ]
                  ).map(([role, desc]) => (
                    <div key={role} className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 min-w-0">
                      <div className="font-semibold text-[var(--ink)] truncate">{role}</div>
                      <div className="text-[10px] text-[var(--mute)] truncate">{desc}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--ink)]">
                  <span>{zh ? '5 大本机 AI 工具官网安装直达' : 'Official Install Links for 5 Local AI Tools'}</span>
                  <span className="text-[10px] font-normal text-[var(--mute)]">
                    {zh ? '点击直达官网 · 不自动外连' : 'Direct official links · No auto-fetch'}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {LOCAL_AI_INSTALL_LINKS.map((tool) => (
                    <a
                      key={tool.id}
                      href={tool.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid={`onboarding-install-${tool.id}`}
                      className="group flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)]/85 px-2.5 py-1.5 text-[11px] hover:border-[var(--accent)] transition-colors min-w-0"
                    >
                      <span className="min-w-0 truncate">
                        <span className="font-semibold text-[var(--ink)] group-hover:text-[var(--accent)]">
                          {zh ? tool.nameZh : tool.nameEn}
                        </span>
                        <span className="mx-1 text-[var(--mute)]">·</span>
                        <span className="text-[10.5px] text-[var(--mute)]">
                          {zh ? tool.descZh : tool.descEn}
                        </span>
                      </span>
                      <ExternalLink className="size-3 shrink-0 text-[var(--mute)] group-hover:text-[var(--accent)]" />
                    </a>
                  ))}
                </div>
                <p className="rounded-xl border border-[var(--line)]/80 bg-[var(--paper)]/65 px-2.5 py-1.5 text-[10.5px] leading-relaxed text-[var(--mute)]">
                  {zh
                    ? '提示：已安装但未扫到可在设置抽屉「自定义本机 CLI 路径」填入可执行文件路径（Windows 查 where <cli>，macOS/Linux 查 which <cli>）直接检测；未登录时检测卡片会给出对应终端登录命令，登录完重测即可。'
                    : 'Tip: Installed but not detected? Enter the executable path under "Custom local CLI paths" in Settings (Windows: where <cli>, macOS/Linux: which <cli>) to probe directly. If signed out, the probe card shows the exact login command—sign in and re-test.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="onboarding-open-settings-btn"
                  onClick={() => {
                    playSound('glint');
                    onOpenSettings();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent)]/45 bg-[var(--tint)]/60 px-3.5 py-2 text-xs font-semibold text-[var(--accent)] hover:brightness-95 cursor-pointer transition-colors"
                >
                  <SlidersHorizontal className="size-3.5" />
                  <span>{zh ? '打开设置 · 一键检测本机 AI' : 'Open Settings · Probe Local AI'}</span>
                </button>
                <span className="text-[11px] text-[var(--mute)]">
                  {zh ? '不配 AI 也能先离线学，随时在右上角设置切换' : 'Skip AI setup for now and configure anytime in Settings'}
                </span>
              </div>
            </div>,

            /* Step 4: Core Practice Loop, 10 Lenses & Multimodal */
            <div key="step-4" data-testid="onboarding-step-4" className="space-y-3.5 py-0.5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 rounded-2xl border border-[var(--line)] bg-[var(--side)]/75 p-1">
                {loopTabs.map((tab) => {
                  const Icon = tab.icon;
                  const active = loopTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        playSound('pebble');
                        setLoopTab(tab.id);
                      }}
                      className={cn(
                        'inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold cursor-pointer transition-colors',
                        active
                          ? 'bg-[var(--card)] text-[var(--accent)] shadow-xs border border-[var(--line)]/80'
                          : 'text-[var(--mute)] hover:text-[var(--ink)]',
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      <span className="truncate">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {loopTab === 'loop' ? (
                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="cc-badge-accent rounded-full px-2.5 py-0.5 text-[10px] font-semibold">
                      {zh ? '以题带课四步闭环' : '4-Stage Problem-First Loop'}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--mute)]">
                      intuition → source → grade → variant
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    {(zh
                      ? [
                          ['1. 先猜直觉', '不急着看答案，先写出切入思路'],
                          ['2. 原页溯源', '点击 Source #N 直达高清讲义原页'],
                          ['3. 逐行批改', '按步骤核分，精准定位卡壳行'],
                          ['4. 单条件变式', '改一处条件复测，杜绝背答案'],
                        ]
                      : [
                          ['1. Intuition First', 'Predict the entry move before peeking'],
                          ['2. Source Proof', 'Click Source #N to inspect original slide'],
                          ['3. Line Grading', 'Pinpoint the exact step that broke'],
                          ['4. Single Variant', 'Change one condition to verify mastery'],
                        ]
                    ).map(([title, desc]) => (
                      <div key={title} className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/85 p-2.5 space-y-1">
                        <div className="font-bold text-[var(--ink)]">{title}</div>
                        <p className="text-[11px] text-[var(--mute)] leading-snug">{desc}</p>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-tint)]/60 px-2.5 py-1 font-semibold text-[var(--danger)]">
                      {zh ? 'T0 红牌清零池：考前死磕必考母题' : 'T0 Red-Card Pool'}
                    </span>
                    <span className="rounded-lg border border-[var(--warn)]/35 bg-[var(--warn-tint)]/60 px-2.5 py-1 font-semibold text-[var(--warn)]">
                      {zh ? 'FSRS 复习队列：按遗忘曲线自动回流' : 'FSRS Spaced Queue'}
                    </span>
                  </div>
                </div>
              ) : loopTab === 'lenses' ? (
                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="cc-badge-warn rounded-full px-2.5 py-0.5 text-[10px] font-semibold">
                      {zh ? '10 大学科认知透镜（可自定义扩展）' : '10 Built-in Thinking Lenses'}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--mute)]">Thinking Lenses Studio</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[11px]">
                    {(zh
                      ? [
                          '考前尸检 Premortem',
                          '今日盲区微课 ZPD',
                          '苏格拉底追问',
                          '钢人对比 Steelman',
                          '费曼双讲',
                          '出题人视角',
                          '第一性原理',
                          '逆向工程',
                          '红队反驳',
                          '类比迁移',
                        ]
                      : [
                          'Exam Premortem',
                          'Daily ZPD Lesson',
                          'Socratic Probe',
                          'Steelman Compare',
                          'Feynman Twice',
                          'Exam Setter',
                          'First Principles',
                          'Reverse Engineer',
                          'Red-Team Debate',
                          'Analogical Borrow',
                        ]
                    ).map((name) => (
                      <div
                        key={name}
                        className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/85 px-2 py-1.5 text-center font-medium text-[var(--ink)]"
                      >
                        {name}
                      </div>
                    ))}
                  </div>
                </div>
              ) : loopTab === 'multimodal' ? (
                <div className="grid gap-2.5 sm:grid-cols-3 text-xs">
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                    <div className="font-bold text-[var(--ink)]">{zh ? '划词小助教' : 'Selection Little Tutor'}</div>
                    <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                      {zh ? '在原页、精讲或解析里框选任意一句话，立刻弹出独立追问，不打断主线进度。' : 'Highlight any sentence in notes or solutions to ask follow-ups without derailing your flow.'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                    <div className="font-bold text-[var(--ink)]">{zh ? '手写拍照 & 截图 OCR' : 'Handwriting & Ctrl+V OCR'}</div>
                    <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                      {zh ? '支持纸面草稿拍照或 Ctrl+V 直接贴图，异步视觉识图批改并定位错误行。' : 'Snap handwritten work or paste screenshots with Ctrl+V for async OCR line grading.'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                    <div className="inline-flex items-center gap-1 font-bold text-[var(--ink)]">
                      <ClipboardCheck className="size-3.5 text-[var(--danger)]" />
                      <span>{zh ? '闭卷模考 + 双评仲裁' : 'Closed Mock & Dual-Grade'}</span>
                    </div>
                    <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                      {zh ? '自定义蓝图组卷与 423 闭卷锁；交卷后主/辅双模型交叉核分并生成冲刺包。' : 'Blueprint exams with closed-book lock, dual-model diff review & sprint pack report.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2 text-xs">
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                    <div className="font-bold text-[var(--ink)]">{zh ? '四套护眼主题随时切换' : '4 Eye-Friendly Themes'}</div>
                    <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                      {zh
                        ? '深曜石（Obsidian）、书斋暖纸（Alabaster）、冷晶玻璃（Crystal）与暖炭夜读（Charcoal），原生下拉与滚动条自动对齐。'
                        : 'Obsidian, Warm Paper, Crystal, and Charcoal—with native selects and scrollbars matched automatically.'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                    <div className="font-bold text-[var(--ink)]">{zh ? '纯本地 Web Audio 专注仪' : 'Zero-Dep Web Audio Focus'}</div>
                    <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                      {zh
                        ? '灵动岛内置 25/50m 番茄钟与双层粉红/布朗合成柔和雨声、棕噪、柔白与 Zen 全屏专注模式。'
                        : 'Built-in 25/50m Pomodoro timer in the Dynamic Island with warm synthesized rain, brown/soft noise & Zen mode.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                {(zh
                  ? [
                      ['T0 红牌清零', '逐题复测转绿'],
                      ['FSRS 复习队', '科学间隔记忆'],
                      ['模拟考双评', '主辅模型仲裁'],
                      ['Zen + 雨声', '沉浸无打扰'],
                    ]
                  : [
                      ['T0 Red Cards', 'Clear to green'],
                      ['FSRS Queue', 'Spaced recall'],
                      ['Dual Grading', 'Cross-model diff'],
                      ['Zen + Rain', 'Deep focus'],
                    ]
                ).map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/75 px-3 py-2">
                    <div className="font-semibold text-[var(--ink)]">{k}</div>
                    <div className="text-[10px] text-[var(--mute)]">{v}</div>
                  </div>
                ))}
              </div>
            </div>,

            /* Step 5: Cross-Semester Evergreen, LAN Pocket PWA & Portable Backup */
            <div key="step-5" data-testid="onboarding-step-5" className="space-y-3.5 py-0.5">
              <div className="grid gap-2.5 sm:grid-cols-3">
                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                  <div className="flex size-8 items-center justify-center rounded-xl bg-[var(--good-tint)] text-[var(--good)]">
                    <Archive className="size-4" />
                  </div>
                  <div className="text-xs font-bold text-[var(--ink)]">
                    {zh ? '跨学期归档与长青知识' : 'Cross-Term Evergreen'}
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh
                      ? '考完把旧课一键归档，星标核心概念进入长青（Evergreen）池持续复习，跨学期随时回查原页证据。'
                      : 'Archive finished terms and star Evergreen concepts for long-term recall with cross-term evidence search.'}
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                  <div className="flex size-8 items-center justify-center rounded-xl bg-[var(--tint)] text-[var(--accent)]">
                    <Smartphone className="size-4" />
                  </div>
                  <div className="text-xs font-bold text-[var(--ink)]">
                    {zh ? '局域网手机 PWA 刷题' : 'LAN Mobile Pocket PWA'}
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh
                      ? '无需下载额外 App 或浏览器：手机与电脑同 Wi-Fi 下，直接用系统自带相机扫码并输入 6 位 PIN 即可刷题同步；若用微信扫码，建议点右上角「在默认浏览器中打开」。'
                      : 'No extra app or browser needed: on the same Wi-Fi, scan the QR code with your phone’s built-in camera and enter the 6-digit PIN to drill and sync. If scanned in WeChat, tap the top-right menu and choose "Open in Default Browser".'}
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-1.5">
                  <div className="flex size-8 items-center justify-center rounded-xl bg-[var(--warn-tint)] text-[var(--warn)]">
                    <Download className="size-4" />
                  </div>
                  <div className="text-xs font-bold text-[var(--ink)]">
                    {zh ? '.cram.zip 备份 & Anki 导出' : '.cram.zip & Anki Export'}
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {zh
                      ? '支持 .cram.zip 整课迁移/分享（含讲义与进度），以及带高清插图的 Anki (.apkg) 与 Obsidian 双链导出。'
                      : 'Export full portable .cram.zip course packages, illustrated Anki (.apkg) decks, and Obsidian vaults.'}
                  </p>
                </div>
              </div>

              <CopyBlock
                label={
                  zh
                    ? '局域网手机配对启动命令（无需下载 App，同 Wi-Fi 系统相机扫码 + 6 位 PIN 即用）'
                    : 'Start LAN server (no extra app — scan with built-in phone camera on same Wi-Fi + 6-digit PIN)'
                }
                code={LAN_COMMAND}
                copyKey="lan"
                copiedKey={copiedKey}
                onCopy={handleCopy}
                lang={lang}
              />

              <div className="flex items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)]/75 px-3.5 py-2.5 text-[11.5px] text-[var(--mute)]">
                <CheckCircle2 className="size-4 text-[var(--good)] shrink-0" />
                <span>
                  {zh
                    ? '提示：在导入抽屉可随时导入/导出 .cram.zip 整课包；在速查表抽屉或 Ctrl+K 可一键导出 Anki 与 A4 打印版。'
                    : 'Tip: Import/export .cram.zip in the Importer drawer; export Anki decks & A4 sheets from Cheatsheet or Ctrl+K.'}
                </span>
              </div>
            </div>,

            /* Step 6: Agent Ecosystem (MCP Server + Skill) */
            <div key="step-6" data-testid="onboarding-step-6" className="space-y-2.5 py-0.5">
              {/* MCP Server Card */}
              <div className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--card)] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2">
                    <div className="flex size-7 items-center justify-center rounded-lg bg-[var(--tint)] text-[var(--accent)]">
                      <Bot className="size-4" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-[var(--ink)]">
                        {zh ? '本地 MCP Server（stdio 协议 · 内置 9 工具）' : 'Local MCP Server (stdio · 9 Built-in Tools)'}
                      </div>
                      <div className="text-[10.5px] text-[var(--mute)]">
                        {zh
                          ? '接入 Claude Desktop / Codex / Claude Code / Cursor，直接读取原页证据、错题本与进度'
                          : 'Connect Claude Desktop / Codex / Claude Code / Cursor to read cited pages, mistakes & mastery'}
                      </div>
                    </div>
                  </div>
                </div>

                <CopyBlock
                  label={
                    zh
                      ? '首推 · 一句话发给你的 AI Agent 自动接入 MCP + Skill'
                      : 'Recommended · One-sentence prompt for your AI Agent (auto-setup MCP + Skill)'
                  }
                  code={zh ? MCP_AGENT_PROMPT_ZH : MCP_AGENT_PROMPT_EN}
                  copyKey="mcp-agent-prompt"
                  copiedKey={copiedKey}
                  onCopy={handleCopy}
                  lang={lang}
                />

                <div className="grid gap-1.5 sm:grid-cols-2">
                  <CopyBlock
                    label={zh ? 'Codex CLI 一行快捷接入' : 'Codex CLI One-Liner'}
                    code={CODEX_MCP_ADD_CMD}
                    copyKey="mcp-codex-add"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                    lang={lang}
                  />
                  <CopyBlock
                    label={zh ? 'Claude Code CLI 一行快捷接入' : 'Claude Code CLI One-Liner'}
                    code={CLAUDE_MCP_ADD_CMD}
                    copyKey="mcp-claude-add"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                    lang={lang}
                  />
                </div>

                <div className="grid gap-1.5 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.6fr)]">
                  <CopyBlock
                    label={zh ? '启动命令' : 'CLI Command'}
                    code={MCP_COMMAND}
                    copyKey="mcp-cmd"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                    lang={lang}
                  />
                  <CopyBlock
                    label={zh ? 'MCP JSON 配置（一键复制到客户端）' : 'MCP JSON Config'}
                    code={MCP_JSON_SNIPPET}
                    copyKey="mcp-json"
                    copiedKey={copiedKey}
                    onCopy={handleCopy}
                    lang={lang}
                  />
                </div>

                <div className="flex flex-wrap gap-1 pt-0.5">
                  {MCP_TOOLS.map((tool) => (
                    <span
                      key={tool}
                      className="rounded-md border border-[var(--line)] bg-[var(--paper)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--mute)]"
                    >
                      {tool}
                    </span>
                  ))}
                </div>
              </div>

              {/* Agent Skill Card */}
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--good-tint)] text-[var(--good)]">
                    <Terminal className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--ink)]">
                      {zh ? '仓库内置 Agent Skill（终端直接按方法论带练）' : 'Bundled Agent Skill (Terminal Exam Coaching)'}
                    </div>
                    <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                      {zh
                        ? '将仓库内置 Skill 装入支持 Skill 的终端 Agent，即可直接在终端里按 Cram Coach 考前方法论清 T0 红牌、查弱链、回查原页并回流错题。'
                        : 'Install the repo skill into any Skill-capable terminal agent to run Cram Coach workflows (T0 red cards, weak chains, evidence lookup & SRS logging) directly from your terminal.'}
                    </p>
                  </div>
                </div>

                <CopyBlock
                  label={zh ? 'Agent Skill 路径' : 'Agent Skill Path'}
                  code={SKILL_PATH}
                  copyKey="skill-path"
                  copiedKey={copiedKey}
                  onCopy={handleCopy}
                  lang={lang}
                />
              </div>

              <div className="flex items-center gap-2 rounded-xl bg-[var(--good-tint)]/55 border border-[var(--good)]/30 px-3 py-2 text-xs text-[var(--ink)]">
                <CheckCircle2 className="size-4 text-[var(--good)] shrink-0" />
                <span>
                  {zh
                    ? '准备就绪！之后随时可点击顶部导航栏「?」帮助按钮重看本教程或查看快捷键。'
                    : 'All set! Click the "?" help button in the top bar anytime to replay this guide or check shortcuts.'}
                </span>
              </div>
            </div>,
          ]}
        </TransitionPanel>
      </div>
    </FamilyModalShell>
  );
}
