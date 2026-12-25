import { warmOverlay } from '@/lib/overlayModules';
import { ArrowRight, FolderPlus, Sparkles, Trash2 } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { Lang, ThemeName } from '@/lib/types';
import { getHeroAsset } from '@/lib/utils';
import { PrismOrb, PrismSpotlightCard } from '@/components/ui/PrismPrimitives';
import { FlutedGlassBackdrop } from '@/components/ui/ShaderEffects';
import {
  AnimatedGroup,
  BorderBeamButton,
  GlareHover,
  Magnetic,
} from '@/components/ui/MagicPrimitives';
import { cn } from '@/lib/utils';
import { COVER_ASSETS, MASCOT_ASSETS } from '@/lib/assets';
import { playSound } from '@/lib/prismSound';

const DISCIPLINE_CARDS = [
  {
    img: COVER_ASSETS.cybersec,
    pos: 'object-[50%_45%]',
    zh: '网安与取证攻防',
    en: 'Cybersec & Forensics',
    subZh: '报文高亮 · 证据链 · Sentinel 实务',
    subEn: 'Packet cards · Chain of custody',
  },
  {
    img: COVER_ASSETS.mathPhys,
    pos: 'object-[57%_50%]',
    zh: '数理与公式推导',
    en: 'Math & Physics',
    subZh: '先修补课栈 · 四维费曼 · 逐步推导',
    subEn: 'Detour stack · 4-dim rubric',
  },
  {
    img: COVER_ASSETS.lawEcon,
    pos: 'object-[50%_58%]',
    zh: '法政与经管论述',
    en: 'Law & Economics',
    subZh: '要点采分自检 · 钢人对比 · 案例拆解',
    subEn: 'Rubric checklist · Steelman compare',
  },
  {
    img: COVER_ASSETS.medBio,
    pos: 'object-[50%_55%]',
    zh: '医学与生命科学',
    en: 'Medicine & Biology',
    subZh: '48h 挖空速背 · FSRS 防遗忘排程',
    subEn: '48h cloze recall · FSRS pacing',
  },
  {
    img: COVER_ASSETS.stem,
    pos: 'object-[50%_45%]',
    zh: '理工与以题带课',
    en: 'STEM & Problem-First',
    subZh: '原页溯源 · 单条件变式 · 防背位置洗牌',
    subEn: 'Source-cited · Shuffled retests',
  },
  {
    img: COVER_ASSETS.cs,
    pos: 'object-[50%_50%]',
    zh: '识图解题与小助教',
    en: 'Vision & Little Tutor',
    subZh: '截图秒解 · 划词独立追问 · 扫描页 OCR',
    subEn: 'Ctrl+V solver · Selection chat · OCR',
  },
  {
    img: COVER_ASSETS.humanities,
    pos: 'object-[50%_48%]',
    zh: '多目录与长期归档',
    en: 'Multi-Folder & Archive',
    subZh: 'SHA-256 核验 · 跨学期检索 · 常青星标',
    subEn: 'SHA-256 sync · Cross-term search',
  },
  {
    img: COVER_ASSETS.sprint,
    pos: 'object-[50%_54%]',
    zh: '蓝图模考与口袋 PWA',
    en: 'Blueprint & Pocket PWA',
    subZh: 'T0 通关环 · 24h 极速 · 局域网配对',
    subEn: 'T0 ring · 24h cram · LAN QR pair',
  },
] as const;

export function WelcomeView({
  theme,
  lang,
  loadingDemo,
  hasAtlasDemo = false,
  onStartDemo,
  onStartSentinel,
  onClearSentinel,
  onClearAtlasDemo,
  onOpenImport,
  onReplayOnboarding,
}: {
  theme: ThemeName;
  lang: Lang;
  loadingDemo: boolean;
  hasAtlasDemo?: boolean;
  onStartDemo: () => void;
  onStartSentinel: () => void;
  onClearSentinel?: () => void;
  onClearAtlasDemo?: () => void;
  onOpenImport: () => void;
  onReplayOnboarding?: () => void;
}) {
  const reduced = useReducedMotion();
  const heroSrc = getHeroAsset(theme);

  return (
    <div className="fluted-backdrop min-h-screen px-4 pb-16 pt-20 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-10">
        {/* Hero Stage: Split card on <640px mobile (zero crop / zero overlap), 16:9 art backdrop on sm+ */}
        <motion.section
          initial={reduced ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          className="relative overflow-hidden rounded-[28px] border border-[var(--line)] bg-[var(--card)] shadow-xl"
        >
          <div className="relative flex flex-col sm:block sm:min-h-[460px] lg:aspect-[16/9] w-full">
            <div className="relative aspect-[16/9] w-full shrink-0 overflow-hidden bg-[var(--paper)] sm:absolute sm:inset-0 sm:aspect-auto sm:h-full">
              <img
                src={heroSrc}
                alt="Cram Coach Studio"
                loading="lazy"
                decoding="async"
                className="h-full w-full object-contain object-right sm:object-cover sm:object-[right_center]"
              />
            </div>
            <FlutedGlassBackdrop className="hidden sm:block opacity-45" />
            <div className="cc-hero-scrim hidden sm:block absolute inset-0" />

            <div className="relative z-10 flex max-w-xl flex-col justify-center bg-[var(--card)] sm:bg-transparent p-5 sm:min-h-[460px] sm:p-12 lg:p-16">
              <div className="mb-4 sm:mb-5 inline-flex w-fit items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--card)]/92 px-3 py-1 text-xs font-semibold text-[var(--accent)] shadow-xs">
                <PrismOrb state="ready" size="xs" />
                <span className="cc-mascot-welcome-avatar inline-flex size-5 shrink-0 items-center justify-center ring-1 ring-[var(--line-strong)]">
                  <img src={MASCOT_ASSETS.welcome} alt="" loading="lazy" decoding="async" className="cc-mascot-welcome-img h-full w-full" />
                </span>
                <span>Cram Coach 5.0</span>
              </div>

              <h1 className="text-3xl font-bold tracking-tight text-[var(--ink)] sm:text-5xl leading-[1.15]">
                {lang === 'zh' ? '从一道题开始，把整门课讲透。' : 'Master the exam, one page at a time.'}
              </h1>

              <p className="mt-4 max-w-md text-sm sm:text-base leading-relaxed text-[var(--mute)]">
                {lang === 'zh'
                  ? '以题带课主舞台、10 大认知透镜、双模型交叉核分、真题拆卷隔离与带图 Anki 导出。离线体验 Atlas 图解课或 Sentinel 网安实务课。'
                  : 'Problem-first tutoring, 10 Thinking Lenses, dual-model cross-grading, isolated past-paper splitting, and illustrated Anki export.'}
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <Magnetic>
                  <BorderBeamButton
                    type="button"
                    data-testid="welcome-demo-btn"
                    disabled={loadingDemo}
                    onClick={() => {
                      playSound('uplink');
                      onStartDemo();
                    }}
                    className="bg-[var(--solid)] px-5 py-3 text-sm font-semibold text-[var(--solid-ink)] shadow-md hover:brightness-110 transition-all cursor-pointer disabled:opacity-60"
                  >
                    <Sparkles className="size-4" />
                    <span>
                      {loadingDemo
                        ? lang === 'zh'
                          ? '正在准备演示课…'
                          : 'Preparing demo…'
                        : lang === 'zh'
                          ? '体验 Atlas 带图演示课'
                          : 'Try Atlas Illustrated Demo'}
                    </span>
                    <ArrowRight className="size-4" />
                  </BorderBeamButton>
                </Magnetic>

                <button
                  type="button"
                  data-testid="welcome-import-btn"
                  data-prism-refract="1"
                  onMouseEnter={() => warmOverlay('importer')}
                  onClick={() => {
                    playSound('glint');
                    onOpenImport();
                  }}
                  className="glass-panel cc-press inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-medium text-[var(--ink)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                >
                  <FolderPlus className="size-4 text-[var(--accent)]" />
                  <span>{lang === 'zh' ? '导入本地课件' : 'Import Local Folder'}</span>
                </button>

                <button
                  type="button" data-testid="welcome-sentinel-btn" data-prism-refract="1"
                  disabled={loadingDemo} onClick={onStartSentinel}
                  className="glass-panel cc-press inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-medium text-[var(--ink)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                >
                  <Sparkles className="size-4 text-[var(--accent)]" />
                  {lang === 'zh' ? '体验 Sentinel 网安实务' : 'Try Sentinel · CS & Security'}
                </button>
                {onClearSentinel ? (
                  <button type="button" data-testid="welcome-clear-sentinel-btn" onClick={onClearSentinel}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-[var(--danger)]/40 px-3 py-2.5 text-xs font-semibold text-[var(--danger)] cursor-pointer">
                    <Trash2 className="size-3.5" />
                    {lang === 'zh' ? '清理 Sentinel 示例课' : 'Clean Sentinel demo'}
                  </button>
                ) : null}

                {hasAtlasDemo && onClearAtlasDemo ? (
                  <button
                    type="button"
                    data-testid="welcome-clear-atlas-btn"
                    onClick={onClearAtlasDemo}
                    className="inline-flex items-center gap-1.5 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger-tint)]/75 px-3.5 py-2.5 text-xs font-semibold text-[var(--danger)] hover:brightness-95 cursor-pointer"
                  >
                    <Trash2 className="size-3.5" />
                    <span>{lang === 'zh' ? '清理 Atlas 示例课' : 'Clean Atlas Demo'}</span>
                  </button>
                ) : null}
              </div>

              {onReplayOnboarding ? (
                <button
                  type="button"
                  data-testid="welcome-onboarding-btn"
                  onMouseEnter={() => warmOverlay('onboarding')}
                  onClick={onReplayOnboarding}
                  className="mt-4 w-fit text-xs font-medium text-[var(--accent)] hover:underline underline-offset-4 cursor-pointer"
                >
                  {lang === 'zh' ? '✨ 打开 6 步交互式新手教程' : '✨ Open 6-Step Onboarding Guide'}
                </button>
              ) : null}
            </div>
          </div>
        </motion.section>

        {/* 4-Card Capability Showcase with Prism Spotlight, GlareHover & Subtle 3D Tilt */}
        <AnimatedGroup preset="blur-slide" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {DISCIPLINE_CARDS.map((card) => (
            <PrismSpotlightCard
              key={card.img}
              tilt
              maxTilt={3.5}
              className="surface-card group overflow-hidden rounded-2xl"
            >
              <GlareHover className="rounded-2xl">
                <div className="relative aspect-[16/10] w-full overflow-hidden border-b border-[var(--line)]/60 bg-[#0c0f16]">
                  <img
                    src={card.img}
                    alt={lang === 'zh' ? card.zh : card.en}
                    loading="lazy"
                    decoding="async"
                    className={cn(
                      'h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]',
                      card.pos,
                    )}
                  />
                </div>
                <div className="bg-[var(--card)] px-3.5 py-3 space-y-0.5">
                  <div className="text-sm font-bold text-[var(--ink)] leading-snug">
                    {lang === 'zh' ? card.zh : card.en}
                  </div>
                  <div className="text-xs text-[var(--mute)] leading-relaxed">
                    {lang === 'zh' ? card.subZh : card.subEn}
                  </div>
                </div>
              </GlareHover>
            </PrismSpotlightCard>
          ))}
        </AnimatedGroup>
      </div>
    </div>
  );
}
