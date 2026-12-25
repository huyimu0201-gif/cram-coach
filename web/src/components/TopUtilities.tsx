import { warmLensStudioAssets, warmOverlay } from '@/lib/overlayModules';
import { useEffect, useRef, useState } from 'react';
import {
  Brain,
  FileText,
  FolderSync,
  Palette,
  Search,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { Lang, SettingsConfig, ThemeName } from '@/lib/types';
import { THEME_META } from '@/lib/i18n';
import { cn, isDarkTheme } from '@/lib/utils';
import { getMotionTransition, usePrismPrefs } from '@/lib/prismMotion';
import { useOverlayLayer } from '@/lib/overlayStack';
import { playSound } from '@/lib/prismSound';
import { HelpPopover } from '@/components/ui/HelpPopover';
import { AnimatedThemeToggler } from '@/components/ui/MagicPrimitives';

export interface TopUtilitiesProps {
  theme: ThemeName;
  onChangeTheme: (t: ThemeName) => void;
  lang: Lang;
  onToggleLang: () => void;
  onOpenSearch: () => void;
  onOpenLensStudio: () => void;
  onOpenMemory: () => void;
  onOpenImport: () => void;
  onOpenCheatsheet: () => void;
  onOpenSettings: () => void;
  onReplayOnboarding?: () => void;
  settings: SettingsConfig | null;
  showCourseTools: boolean;
  courseLocked?: boolean;
}

const SWATCH_CLASSES: Record<ThemeName, [string, string, string]> = {
  alabaster: ['cc-swatch-alabaster-0', 'cc-swatch-alabaster-1', 'cc-swatch-alabaster-2'],
  obsidian: ['cc-swatch-obsidian-0', 'cc-swatch-obsidian-1', 'cc-swatch-obsidian-2'],
  crystal: ['cc-swatch-crystal-0', 'cc-swatch-crystal-1', 'cc-swatch-crystal-2'],
  warm: ['cc-swatch-warm-0', 'cc-swatch-warm-1', 'cc-swatch-warm-2'],
};

export function TopUtilities({
  theme,
  onChangeTheme,
  lang,
  onToggleLang,
  onOpenSearch,
  onOpenLensStudio,
  onOpenMemory,
  onOpenImport,
  onOpenCheatsheet,
  onOpenSettings,
  onReplayOnboarding,
  settings,
  showCourseTools,
  courseLocked = false,
}: TopUtilitiesProps) {
  const [themeOpen, setThemeOpen] = useState(false);
  const [prefs, setPrefs] = usePrismPrefs();
  const themeRef = useRef<HTMLDivElement>(null);

  useOverlayLayer('theme-popover', 'popover', themeOpen, () => setThemeOpen(false));

  useEffect(() => {
    if (!themeOpen) return;
    const onDown = (e: MouseEvent) => {
      if (themeRef.current && !themeRef.current.contains(e.target as Node)) {
        setThemeOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
    };
  }, [themeOpen]);

  const btnCls =
    'inline-flex size-7 items-center justify-center rounded-full border border-[var(--line)]/80 bg-[var(--card)]/90 text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer';

  return (
    <div
      className="cc-top-utilities no-print fixed right-3 top-4 z-[60] flex items-center gap-1 max-xl:right-3"
      aria-label={lang === 'zh' ? '快捷工具' : 'Utilities'}
    >
      {showCourseTools ? (
        <>
          <button
            type="button"
            onMouseEnter={() => warmOverlay('command')}
            onClick={onOpenSearch}
            data-testid="util-search"
            title={lang === 'zh' ? '搜索考点与原页 (Ctrl+K)' : 'Search (Ctrl+K)'}
            aria-label={lang === 'zh' ? '搜索' : 'Search'}
            className={btnCls}
          >
            <Search className="size-3.5" />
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
            onClick={onOpenLensStudio}
            data-testid="util-lenses"
            title={lang === 'zh' ? 'Thinking Lenses 认知透镜工坊' : 'Thinking Lenses Studio'}
            aria-label={lang === 'zh' ? '认知透镜工坊' : 'Lens Studio'}
            className={btnCls}
          >
            <Sparkles className="size-3.5" />
          </button>
          <button
            type="button"
            disabled={courseLocked}
            onMouseEnter={() => warmOverlay('memory')}
            onClick={onOpenMemory}
            data-testid="util-memory"
            title={lang === 'zh' ? '三层学情记忆档案' : 'Learning Memory (L1-L3)'}
            aria-label={lang === 'zh' ? '学情记忆' : 'Learning Memory'}
            className={cn(btnCls, courseLocked && 'opacity-40 cursor-not-allowed')}
          >
            <Brain className="size-3.5" />
          </button>
          <button
            type="button"
            disabled={courseLocked}
            onMouseEnter={() => warmOverlay('cheatsheet')}
            onClick={onOpenCheatsheet}
            data-testid="util-cheatsheet"
            title={lang === 'zh' ? 'A4 考前速查表与导出' : 'Cheatsheet & Export'}
            aria-label={lang === 'zh' ? 'A4 考前速查表与导出' : 'Cheatsheet & Export'}
            className={cn(btnCls, courseLocked && 'opacity-40 cursor-not-allowed')}
          >
            <FileText className="size-3.5" />
          </button>
        </>
      ) : null}

      <button
        type="button"
        onMouseEnter={() => warmOverlay('importer')}
        onClick={onOpenImport}
        data-testid="util-import"
        title={lang === 'zh' ? '导入课件、来源与同步' : 'Folders & Sync'}
        aria-label={lang === 'zh' ? '导入与同步' : 'Import & Sync'}
        className={btnCls}
      >
        <FolderSync className="size-3.5" />
      </button>

      {/* One-Click Web Audio Mute Toggle */}
      <button
        type="button"
        data-testid="util-sound-toggle"
        aria-pressed={!prefs.soundEnabled}
        onClick={() => {
          const next = !prefs.soundEnabled;
          setPrefs({ soundEnabled: next });
          if (next) playSound('glint', true);
        }}
        title={
          prefs.soundEnabled
            ? lang === 'zh' ? '静音触感微音效' : 'Mute tactile SFX'
            : lang === 'zh' ? '开启触感微音效' : 'Enable tactile SFX'
        }
        aria-label={prefs.soundEnabled ? (lang === 'zh' ? '静音' : 'Mute') : lang === 'zh' ? '开启音效' : 'Unmute'}
        className={cn(
          btnCls,
          prefs.soundEnabled && 'text-[var(--accent)] border-[var(--accent)]/35',
        )}
      >
        {prefs.soundEnabled ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
      </button>

      {/* Quick Light/Dark Circular Wave Toggle (View Transitions API) */}
      <AnimatedThemeToggler
        isDark={isDarkTheme(theme)}
        onToggle={() => {
          playSound('snap');
          onChangeTheme(isDarkTheme(theme) ? 'alabaster' : 'obsidian');
        }}
        title={lang === 'zh' ? '圆形光波切换明/暗主题' : 'Toggle light/dark theme'}
        ariaLabel={lang === 'zh' ? '切换明暗主题' : 'Toggle dark mode'}
        className={btnCls}
      />

      {/* Theme Switcher Popover (Primary: 书斋暖纸 / 深曜石护眼) */}
      <div ref={themeRef} className="relative">
        <button
          type="button"
          onClick={() => {
            playSound('pebble');
            setThemeOpen((v) => !v);
          }}
          data-testid="util-theme"
          aria-expanded={themeOpen}
          title={lang === 'zh' ? '切换双肤色与主题' : 'Switch Theme'}
          aria-label={lang === 'zh' ? '切换主题' : 'Theme'}
          className={btnCls}
        >
          <Palette className="size-3.5" />
        </button>

        <AnimatePresence>
          {themeOpen ? (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.96 }}
              transition={getMotionTransition('micro', prefs.motion)}
              data-testid="theme-popover"
              className="glass-panel absolute right-0 top-full z-50 mt-2 w-64 rounded-2xl p-3"
            >
              <div className="mb-2 px-1 text-xs font-semibold text-[var(--ink)]">
                {lang === 'zh' ? 'Prism 主题肤色' : 'Prism Themes'}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(Object.keys(THEME_META) as ThemeName[]).map((key) => {
                  const meta = THEME_META[key];
                  const active = theme === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      data-testid={`theme-option-${key}`}
                      aria-pressed={active}
                      onClick={() => {
                        playSound('snap');
                        onChangeTheme(key);
                        setThemeOpen(false);
                      }}
                      className={cn(
                        'flex flex-col items-start rounded-xl border p-2 text-left transition-all cursor-pointer',
                        active
                          ? 'border-[var(--accent)] bg-[var(--tint)]/60 ring-1 ring-[var(--accent)]'
                          : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--line-strong)]',
                      )}
                    >
                      <div className="mb-1.5 flex w-full items-center gap-1">
                        {SWATCH_CLASSES[key].map((cls, i) => (
                          <span
                            key={i}
                            className={cn('h-3.5 flex-1 rounded-sm border border-black/10', cls)}
                          />
                        ))}
                      </div>
                      <span className="text-xs font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? meta.zh : meta.en}
                      </span>
                      <span className="text-[10px] text-[var(--mute)] truncate w-full">
                        {lang === 'zh' ? meta.descZh : meta.descEn}
                      </span>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>

      <button
        type="button"
        onMouseEnter={() => warmOverlay('settings')}
        onClick={onOpenSettings}
        data-testid="util-settings"
        title={lang === 'zh' ? '模型、视觉识图与预算设置' : 'Model & Vision Settings'}
        aria-label={lang === 'zh' ? '模型设置' : 'Settings'}
        className={cn(
          btnCls,
          settings && settings.core !== 'offline' && 'border-[var(--good)]/50 text-[var(--good)]',
        )}
      >
        <SlidersHorizontal className="size-3.5" />
      </button>

      <button
        type="button"
        onClick={() => {
          playSound('pebble');
          onToggleLang();
        }}
        data-testid="util-lang"
        title={lang === 'zh' ? 'Switch to English' : '切换中文'}
        className="inline-flex h-7 items-center justify-center rounded-full border border-[var(--line)]/80 bg-[var(--card)]/90 px-2 text-[10.5px] font-semibold text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
      >
        {lang === 'zh' ? 'EN' : '中'}
      </button>

      <HelpPopover
        size="compact"
        testId="util-help"
        title={lang === 'zh' ? 'v5.0 帮助与快捷键' : 'v5.0 Help & Shortcuts'}
      >
        {(closeHelp) => (
          <div className="space-y-2.5">
            {onReplayOnboarding ? (
              <button
                type="button"
                data-testid="util-replay-onboarding"
                onMouseEnter={() => warmOverlay('onboarding')}
                onClick={() => {
                  closeHelp();
                  onReplayOnboarding();
                }}
                className="w-full rounded-xl border border-[var(--accent)]/45 bg-[var(--tint)]/65 px-3 py-2 text-center text-xs font-semibold text-[var(--accent)] hover:brightness-95 cursor-pointer"
              >
                {lang === 'zh' ? '重看新手教程（6 步完整指南）' : 'Replay 6-Step Tutorial'}
              </button>
            ) : null}
            <div>
              <div className="font-semibold text-[var(--ink)]">
                {lang === 'zh' ? '常用快捷键' : 'Shortcuts'}
              </div>
              <div className="mt-1 space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span>{lang === 'zh' ? '全局命令与原页搜索' : 'Command & page search'}</span>
                  <span className="cc-kbd">Ctrl/⌘ K</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>{lang === 'zh' ? '快速切换 6 大视图' : 'Switch 6 main views'}</span>
                  <span className="cc-kbd">Alt + 1~6</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>{lang === 'zh' ? '识图页粘贴截图解题' : 'Paste screenshot in Vision'}</span>
                  <span className="cc-kbd">Ctrl/⌘ V</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>{lang === 'zh' ? '关闭弹窗 / 跳过教程' : 'Close dialog / skip guide'}</span>
                  <span className="cc-kbd">Esc</span>
                </div>
              </div>
              <p className="mt-1.5 text-[11px]">
                {lang === 'zh' ? '选中原页/私教/解析文本 → 弹出「划词小助教」' : 'Select text in notes/solutions → Little Tutor'}
              </p>
            </div>
            <div className="border-t border-[var(--line)]/70 pt-2">
              <div className="font-semibold text-[var(--ink)]">
                {lang === 'zh' ? '严格 CSP 与离线优先' : 'Strict CSP & Offline-First'}
              </div>
              <p className="mt-0.5 text-[11px]">
                {lang === 'zh'
                  ? `零外链、全本地 SQLite。上下文预算上限 ${settings?.context_limit ?? 12000} 字。`
                  : `Zero CDN, local SQLite. Context budget: ${settings?.context_limit ?? 12000} chars.`}
              </p>
            </div>
          </div>
        )}
      </HelpPopover>
    </div>
  );
}
