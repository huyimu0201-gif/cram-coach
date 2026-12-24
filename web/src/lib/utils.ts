import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { CourseInfo, ThemeName } from './types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const DARK_THEMES: ReadonlySet<ThemeName> = new Set(['obsidian', 'warm']);

export function isDarkTheme(theme: ThemeName): boolean {
  return DARK_THEMES.has(theme);
}

export function getHeroAsset(theme: ThemeName): string {
  return isDarkTheme(theme) ? '/assets/hero-dark.webp' : '/assets/hero-light.webp';
}

export function getCourseCover(course?: Pick<CourseInfo, 'name' | 'template'> | null, sprint = false): string {
  if (sprint) return '/assets/cover-sprint.webp';
  if (!course) return '/assets/cover-stem.webp';
  const name = course.name.toLowerCase();
  if (/(cs|code|algo|os|net|computer|算法|计组|操作系统|网络|程序|数据)/.test(name)) {
    return '/assets/cover-cs.webp';
  }
  if (course.template === 'domain_anchor' || /(harbor|law|hist|rule|法|史|政|文|管理|规)/.test(name)) {
    return '/assets/cover-humanities.webp';
  }
  return '/assets/cover-stem.webp';
}

export function getLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function formatDueRelative(iso: string | null | undefined, lang: 'zh' | 'en'): string {
  if (!iso) return lang === 'zh' ? '立即' : 'Now';
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return iso;
  const diffSec = Math.round((target - Date.now()) / 1000);
  if (diffSec <= 60) return lang === 'zh' ? '即将到期' : 'Due now';
  if (diffSec < 3600) {
    const m = Math.round(diffSec / 60);
    return lang === 'zh' ? `${m} 分钟后` : `in ${m}m`;
  }
  if (diffSec < 86400) {
    const h = Math.round(diffSec / 3600);
    return lang === 'zh' ? `${h} 小时后` : `in ${h}h`;
  }
  const d = Math.round(diffSec / 86400);
  return lang === 'zh' ? `${d} 天后` : `in ${d}d`;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function formatTimeMs(ms: number): string {
  try {
    const d = new Date(ms);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}
