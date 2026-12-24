import { useEffect, useRef, useState } from 'react';
import {
  FileText,
  Palette,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { Lang, SettingsConfig, ThemeName } from '@/lib/types';
import { THEME_META } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { HelpPopover } from '@/components/ui/HelpPopover';

export interface TopUtilitiesProps {
  theme: ThemeName;
  onChangeTheme: (t: ThemeName) => void;
  lang: Lang;
  onToggleLang: () => void;
  onOpenSearch: () => void;
  onOpenImport: () => void;
  onOpenCheatsheet: () => void;
  onOpenSettings: () => void;
  settings: SettingsConfig | null;
  showCourseTools: boolean;
}

export function TopUtilities({
  theme,
  onChangeTheme,
  lang,
  onToggleLang,
  onOpenSearch,
  onOpenImport,
  onOpenCheatsheet,
  onOpenSettings,
  settings,
  showCourseTools,
}: TopUtilitiesProps) {
  const [themeOpen, setThemeOpen] = useState(false);
  const themeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!themeOpen) return;
    const onDown = (e: MouseEvent) => {
      if (themeRef.current && !themeRef.current.contains(e.target as Node)) {
        setThemeOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThemeOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [themeOpen]);

  const btnCls =
    'inline-flex size-8 items-center justify-center rounded-full border border-[var(--line)]/80 bg-[var(--card)]/78 text-[var(--mute)] backdrop-blur-md hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer';

  return (
    <div
      className="fixed right-3 top-3.5 z-[60] flex items-center gap-1.5 max-lg:top-[64px] max-lg:right-3"
      aria-label={lang === 'zh' ? '快捷工具' : 'Utilities'}
    >
      {showCourseTools ? (
        <>
          <button
            type="button"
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
            onClick={onOpenCheatsheet}
            data-testid="util-cheatsheet"
            title={lang === 'zh' ? '考前小抄与 Anki 导出' : 'Cheatsheet & Anki'}
            aria-label={lang === 'zh' ? '考前小抄与 Anki 导出' : 'Cheatsheet & Anki'}
            className={btnCls}
          >
            <FileText className="size-3.5" />
          </button>
        </>
      ) : null}

      <button
        type="button"
        onClick={onOpenImport}
        data-testid="util-import"
        title={lang === 'zh' ? '导入课程或台账' : 'Import Course'}
        aria-label={lang === 'zh' ? '导入课程' : 'Import'}
        className={btnCls}
      >
        <Plus className="size-4" />
      </button>

      {/* Theme Switcher Popover */}
      <div ref={themeRef} className="relative">
        <button
          type="button"
          onClick={() => setThemeOpen((v) => !v)}
          data-testid="util-theme"
          aria-expanded={themeOpen}
          title={lang === 'zh' ? '切换 Prism 主题' : 'Switch Theme'}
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
              transition={{ duration: 0.14 }}
              data-testid="theme-popover"
              className="glass-panel absolute right-0 top-full z-50 mt-2 w-64 rounded-2xl p-3"
            >
              <div className="mb-2 px-1 text-xs font-semibold text-[var(--ink)]">
                {lang === 'zh' ? 'Prism 主题' : 'Prism Themes'}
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
                        {meta.swatch.map((hex, i) => (
                          <span
                            key={i}
                            className="h-3.5 flex-1 rounded-sm border border-black/10"
                            style={{ backgroundColor: hex }}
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
        onClick={onOpenSettings}
        data-testid="util-settings"
        title={lang === 'zh' ? '模型与预算设置' : 'Model Settings'}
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
        onClick={onToggleLang}
        data-testid="util-lang"
        title={lang === 'zh' ? 'Switch to English' : '切换中文'}
        className="inline-flex h-8 items-center justify-center rounded-full border border-[var(--line)]/80 bg-[var(--card)]/78 px-2.5 text-[11px] font-semibold text-[var(--mute)] backdrop-blur-md hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
      >
        {lang === 'zh' ? 'EN' : '中'}
      </button>

      <HelpPopover title={lang === 'zh' ? '工作台说明与快捷键' : 'Guide & Shortcuts'}>
        <div className="space-y-2.5">
          <div>
            <div className="font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '快捷键' : 'Shortcuts'}
            </div>
            <p className="mt-0.5">
              <code>Ctrl/⌘ K</code> — {lang === 'zh' ? '全局搜索考点与原页' : 'Search concepts & pages'}
              <br />
              <code>Esc</code> — {lang === 'zh' ? '关闭当前抽屉或浮层' : 'Close drawer or popover'}
            </p>
          </div>
          <div>
            <div className="font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '离线优先与字符预算' : 'Offline-First & Budget'}
            </div>
            <p className="mt-0.5">
              {lang === 'zh'
                ? `启动、切换课程与本地精讲/刷题/模考绝不自动调用外部模型。上下文预算上限 ${settings?.context_limit ?? 12000} 字（互动私教单次上限 12,000 字）。`
                : `Startup and local study never auto-call remote models. Context budget: ${settings?.context_limit ?? 12000} chars (interactive tutor cap 12,000).`}
            </p>
          </div>
          <div>
            <div className="font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '终端隔离徽章说明' : 'CLI Isolation Badges'}
            </div>
            <p className="mt-0.5">
              {lang === 'zh'
                ? '「只读沙箱」表示支持非交互只读参数（Claude / Codex / AGY）；「仅目录隔离」表示无已验证的禁工具开关（豆包），请留意终端权限提示。'
                : 'Read-only sandbox indicates verified read-only flags (Claude / Codex / AGY); Directory-only isolation (Doubao) lacks a verified tool-off flag.'}
            </p>
          </div>
        </div>
      </HelpPopover>
    </div>
  );
}
