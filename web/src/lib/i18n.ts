import type { Lang, MasteryLevel, MistakeTag, ThemeName } from './types';

export function pickText(lang: Lang, zh: string, en: string): string {
  return lang === 'zh' ? zh : en;
}

export const THEME_META: Record<
  ThemeName,
  { zh: string; en: string; descZh: string; descEn: string; dark: boolean; swatch: [string, string, string] }
> = {
  crystal: {
    zh: '冷晶',
    en: 'Crystal',
    descZh: '通透冷白光学玻璃',
    descEn: 'Cool translucent glass',
    dark: false,
    swatch: ['#F4F7FB', '#FFFFFF', '#2C6AC6'],
  },
  alabaster: {
    zh: '暖白',
    en: 'Alabaster',
    descZh: '温润书页与青绿墨韵',
    descEn: 'Warm paper & teal ink',
    dark: false,
    swatch: ['#F6F4EE', '#FFFEFA', '#1E645C'],
  },
  obsidian: {
    zh: '黑曜',
    en: 'Obsidian',
    descZh: '深空暗幕与冰蓝高光',
    descEn: 'Deep slate & cobalt rim',
    dark: true,
    swatch: ['#0E0E12', '#16171E', '#7CC0F2'],
  },
  warm: {
    zh: '暖炭',
    en: 'Charcoal',
    descZh: '暖炭夜读与琥珀微光',
    descEn: 'Warm charcoal & amber',
    dark: true,
    swatch: ['#141311', '#1D1B19', '#EAB67A'],
  },
};

export const MASTERY_LEVELS: ReadonlyArray<{
  level: MasteryLevel;
  zh: string;
  en: string;
  shortZh: string;
  shortEn: string;
  tone: 'danger' | 'warn' | 'accent' | 'good';
}> = [
  { level: 0, zh: '0 不会', en: '0 No idea', shortZh: '不会', shortEn: 'None', tone: 'danger' },
  { level: 1, zh: '1 做错', en: '1 Wrong', shortZh: '做错', shortEn: 'Wrong', tone: 'danger' },
  { level: 2, zh: '2 蒙对', en: '2 Guessed', shortZh: '蒙对', shortEn: 'Guess', tone: 'warn' },
  { level: 3, zh: '3 不确定', en: '3 Unsure', shortZh: '不确定', shortEn: 'Unsure', tone: 'warn' },
  { level: 4, zh: '4 基本掌握', en: '4 Good', shortZh: '基本掌握', shortEn: 'Good', tone: 'accent' },
  { level: 5, zh: '5 熟练', en: '5 Mastered', shortZh: '熟练', shortEn: 'Easy', tone: 'good' },
];

export const MISTAKE_TAGS: ReadonlyArray<{
  tag: MistakeTag;
  zh: string;
  en: string;
}> = [
  { tag: 'no_idea', zh: '无从下手', en: 'No idea' },
  { tag: 'forgot_formula', zh: '公式遗忘', en: 'Forgot formula' },
  { tag: 'wrong_method', zh: '方法选错', en: 'Wrong method' },
  { tag: 'calc_error', zh: '计算粗心', en: 'Calc error' },
  { tag: 'misread', zh: '审题漏条件', en: 'Misread' },
  { tag: 'too_slow', zh: '会做但太慢', en: 'Too slow' },
  { tag: 'guessed', zh: '蒙对回炉', en: 'Guessed' },
];

export function mistakeTagLabel(tag: string, lang: Lang): string {
  const found = MISTAKE_TAGS.find((m) => m.tag === tag);
  if (found) return lang === 'zh' ? found.zh : found.en;
  return tag;
}

export const TUTOR_STEPS = [
  { step: 1, key: 'intuition', zh: '直觉', en: 'Intuition' },
  { step: 2, key: 'derivation', zh: '拆解', en: 'Derivation' },
  { step: 3, key: 'worked_example', zh: '例题', en: 'Example' },
  { step: 4, key: 'pitfalls', zh: '坑点', en: 'Pitfalls' },
  { step: 5, key: 'feynman_gate', zh: '费曼过关', en: 'Feynman' },
] as const;

export const PRACTICE_STEPS = [
  { step: 1, zh: '读题与已知', en: 'Read & Given' },
  { step: 2, zh: '关键词映射', en: 'Keywords' },
  { step: 3, zh: '第一眼预判', en: 'Intuition' },
  { step: 4, zh: '逐步推导', en: 'Derivation' },
  { step: 5, zh: '批改与回验', en: 'Grade' },
  { step: 6, zh: '考场表述', en: 'Exam Wording' },
] as const;
