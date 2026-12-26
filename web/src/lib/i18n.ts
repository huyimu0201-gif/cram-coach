import type { CoachMode, DoctorRole, Lang, MasteryLevel, MemoryLayer, MistakeTag, QuestionKind, ThemeName } from './types';

export function pickText(lang: Lang, zh: string, en: string): string {
  return lang === 'zh' ? zh : en;
}

export const THEME_META: Record<
  ThemeName,
  { zh: string; en: string; descZh: string; descEn: string; dark: boolean }
> = {
  alabaster: {
    zh: '白陶',
    en: 'Alabaster',
    descZh: '护眼暖白与松烟青绿',
    descEn: 'Editorial warm paper & teal',
    dark: false,
  },
  obsidian: {
    zh: '深曜石',
    en: 'Obsidian',
    descZh: '低眩光深空暗色护眼',
    descEn: 'Glare-free deep slate',
    dark: true,
  },
  crystal: {
    zh: '水晶',
    en: 'Crystal',
    descZh: '通透冷白光学玻璃',
    descEn: 'Cool translucent glass',
    dark: false,
  },
  warm: {
    zh: '羊皮纸',
    en: 'Parchment',
    descZh: '暖炭夜读与琥珀微光',
    descEn: 'Warm charcoal & amber',
    dark: true,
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

export const COACH_MODE_META: Record<CoachMode, { zh: string; en: string; descZh: string; descEn: string }> = {
  strict: {
    zh: '严师闯关',
    en: 'Strict',
    descZh: '五步闯关 · 先修补课栈 · 到期提醒',
    descEn: '5-step gate, prereq detours, due reminders',
  },
  free: {
    zh: '自由探索',
    en: 'Free',
    descZh: '默认速览全卡 · 随时直达练习',
    descEn: 'Quick card first, direct practice access',
  },
};

export const STAGE_LABELS: Record<string, { zh: string; en: string }> = {
  recognize: { zh: '识别扫描页', en: 'Read scanned pages' },
  scan: { zh: '扫描', en: 'Scan' },
  split: { zh: '拆卷', en: 'Split' },
  pair: { zh: '配图配对', en: 'Pair' },
  map: { zh: '解析', en: 'Map' },
  reduce: { zh: '归并', en: 'Reduce' },
  publish: { zh: '写入', en: 'Publish' },
};

export const LENS_CONTEXT_LABELS: Record<
  'tutor_followup' | 'little_ask' | 'concept' | 'question' | 'mistake' | 'dashboard',
  { zh: string; en: string }
> = {
  tutor_followup: { zh: '教学追问', en: 'Tutor Followup' },
  little_ask: { zh: '划词追问', en: 'Little Tutor' },
  concept: { zh: '考点精讲', en: 'Concept' },
  question: { zh: '真题/例题', en: 'Question' },
  mistake: { zh: '错题剖析', en: 'Mistake' },
  dashboard: { zh: '冲刺驾驶舱', en: 'Dashboard' },
};

export const MODEL_ROLE_META: ReadonlyArray<{
  id: DoctorRole;
  providerKey: `${DoctorRole}_provider`;
  modelKey: `${DoctorRole}_model`;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
}> = [
  {
    id: 'index',
    providerKey: 'index_provider',
    modelKey: 'index_model',
    zh: '索引角色 (Index)',
    en: 'Index Role',
    descZh: '用于显式 AI 分章 Map/Reduce 整合',
    descEn: 'Explicit AI chapter Map/Reduce',
  },
  {
    id: 'reasoning',
    providerKey: 'reasoning_provider',
    modelKey: 'reasoning_model',
    zh: '推理角色 (Reasoning)',
    en: 'Reasoning Role',
    descZh: '用于导师、追问、透镜、补题与主评',
    descEn: 'Tutor, followup, lenses, primary grading',
  },
  {
    id: 'vision',
    providerKey: 'vision_provider',
    modelKey: 'vision_model',
    zh: '视觉角色 (Vision)',
    en: 'Vision Role',
    descZh: '用于手写转录、扫描页 OCR 与截图解题',
    descEn: 'Handwriting, OCR, screenshot solver',
  },
  {
    id: 'auxiliary',
    providerKey: 'auxiliary_provider',
    modelKey: 'auxiliary_model',
    zh: '辅助角色 (Auxiliary)',
    en: 'Auxiliary Role',
    descZh: '用于独立辅助阅卷（双评交叉核分）',
    descEn: 'Independent cross-grading reviewer',
  },
];

export const PAPER_ROLE_META: Record<
  'document' | 'candidate' | 'paper' | 'answer',
  { zh: string; en: string }
> = {
  document: { zh: '普通讲义', en: 'Document' },
  candidate: { zh: '疑似真题', en: 'Candidate Paper' },
  paper: { zh: '已标记试卷', en: 'Paper' },
  answer: { zh: '答案卷', en: 'Answer Key' },
};

export function stageLabel(stage: string, lang: Lang): string {
  const m = STAGE_LABELS[stage];
  return m ? (lang === 'zh' ? m.zh : m.en) : stage;
}

export const RUBRIC_DIM_META: Record<
  'claim' | 'reasoning' | 'boundary' | 'transfer',
  { zh: string; en: string; weight: number }
> = {
  claim: { zh: '核心命题', en: 'Claim', weight: 3 },
  reasoning: { zh: '论证链条', en: 'Reasoning', weight: 3 },
  boundary: { zh: '适用边界', en: 'Boundary', weight: 2 },
  transfer: { zh: '迁移举例', en: 'Transfer', weight: 2 },
};

export const QUESTION_KIND_META: Record<QuestionKind, { zh: string; en: string }> = {
  choice: { zh: '选择题', en: 'Choice' },
  calculation: { zh: '计算题', en: 'Calculation' },
  short: { zh: '简答题', en: 'Short Answer' },
};

export const MEMORY_LAYER_META: Record<
  MemoryLayer,
  { zh: string; en: string; scopeZh: string; scopeEn: string }
> = {
  L1: { zh: 'L1 本课轨迹', en: 'L1 Trace', scopeZh: '仅本课隔离', scopeEn: 'Course-only' },
  L2: { zh: 'L2 活跃弱点', en: 'L2 Weaknesses', scopeZh: '仅本课隔离', scopeEn: 'Course-only' },
  L3: { zh: 'L3 共享偏好', en: 'L3 Preferences', scopeZh: '所有课程可见', scopeEn: 'Global' },
};

export const VISION_ERROR_META: Record<string, { zh: string; en: string }> = {
  vision_unavailable: {
    zh: '视觉能力未就绪：请先在设置中启用「视觉识图」，并确认主模型或 CLI（如 codex / image_args）支持图片输入，也可手动输入题干。',
    en: 'Vision unavailable: Enable the Vision toggle in Settings and verify a multimodal provider or CLI image_args.',
  },
  image_unavailable: {
    zh: '本页没有可用的原图或预览图，请检查原文件或重新上传截图。',
    en: 'No usable image found on this page. Check the source file or upload a screenshot.',
  },
  invalid_vision_result: {
    zh: '未能核验模型返回的文字、步骤或课件出处，请确认图片清晰后重试。',
    en: 'Could not verify the returned text, steps, or citations. Ensure the image is clear and retry.',
  },
};
