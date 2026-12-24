import { ArrowRight, FolderPlus, Sparkles } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { Lang, ThemeName } from '@/lib/types';
import { getHeroAsset } from '@/lib/utils';
import { Spotlight } from '@/components/ui/MotionPrimitives';

const DISCIPLINE_CARDS = [
  {
    img: '/assets/cover-stem.webp',
    zh: '理工与公式推导',
    en: 'STEM & Formulas',
    subZh: '直觉拆解 · 分步推导 · 变式核验',
    subEn: 'Intuition · Derivation · Variants',
  },
  {
    img: '/assets/cover-humanities.webp',
    zh: '人文与规则条款',
    en: 'Humanities & Rules',
    subZh: '原页锚点 · 案例辨析 · 开卷索引',
    subEn: 'Page anchors · Case contrast',
  },
  {
    img: '/assets/cover-cs.webp',
    zh: '计算机与算法',
    en: 'Computer Science',
    subZh: '先修图谱 · 代码块 · 易错坑点',
    subEn: 'Prereq graph · Code & Pitfalls',
  },
  {
    img: '/assets/cover-sprint.webp',
    zh: '考前冲刺与模考',
    en: 'Sprint & Mock Exam',
    subZh: '定时考场 · 采分点核分 · FSRS 回炉',
    subEn: 'Timed exam · Rubric · FSRS',
  },
] as const;

export function WelcomeView({
  theme,
  lang,
  loadingDemo,
  onStartDemo,
  onOpenImport,
}: {
  theme: ThemeName;
  lang: Lang;
  loadingDemo: boolean;
  onStartDemo: () => void;
  onOpenImport: () => void;
}) {
  const reduced = useReducedMotion();
  const heroSrc = getHeroAsset(theme);

  return (
    <div className="fluted-backdrop min-h-screen px-4 pb-16 pt-20 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-10">
        {/* Hero Stage: 16:9 Custom WebP with Left-Aligned Copy */}
        <motion.section
          initial={reduced ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          className="relative overflow-hidden rounded-[28px] border border-[var(--line)] shadow-xl"
        >
          <div className="relative aspect-[16/9] min-h-[380px] w-full">
            <img
              src={heroSrc}
              alt="Cram Coach Studio"
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(95deg, color-mix(in srgb, var(--paper) 94%, transparent) 0%, color-mix(in srgb, var(--paper) 78%, transparent) 44%, color-mix(in srgb, var(--paper) 15%, transparent) 100%)',
              }}
            />

            <div className="relative z-10 flex h-full max-w-xl flex-col justify-center p-7 sm:p-12 lg:p-16">
              <div className="mb-5 inline-flex w-fit items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--card)]/85 px-3 py-1 text-xs font-medium text-[var(--accent)] backdrop-blur-md">
                <img src="/prism.svg" alt="" className="size-4" />
                <span>Cram Coach 3.0</span>
              </div>

              <h1 className="text-3xl font-bold tracking-tight text-[var(--ink)] sm:text-5xl leading-[1.15]">
                {lang === 'zh' ? '从一道题开始，把整门课讲透。' : 'Master the exam, one page at a time.'}
              </h1>

              <p className="mt-4 max-w-md text-sm sm:text-base leading-relaxed text-[var(--mute)]">
                {lang === 'zh'
                  ? '五步互动私教、FSRS 抗遗忘队列、先修图谱与定时模拟考场。每一条结论都可一键回溯讲义原页。'
                  : '5-step interactive tutor, FSRS spaced review, prerequisite graph, and timed mock exams — grounded in your original pages.'}
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-testid="welcome-demo-btn"
                  disabled={loadingDemo}
                  onClick={onStartDemo}
                  className="inline-flex items-center gap-2 rounded-2xl bg-[var(--solid)] px-5 py-3 text-sm font-semibold text-[var(--solid-ink)] shadow-md hover:brightness-110 transition-all cursor-pointer disabled:opacity-60"
                >
                  <Sparkles className="size-4" />
                  <span>
                    {loadingDemo
                      ? lang === 'zh'
                        ? '正在准备示例课程...'
                        : 'Preparing demo...'
                      : lang === 'zh'
                        ? '体验示例课程'
                        : 'Try Demo Courses'}
                  </span>
                  <ArrowRight className="size-4" />
                </button>

                <button
                  type="button"
                  data-testid="welcome-import-btn"
                  onClick={onOpenImport}
                  className="glass-panel inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-medium text-[var(--ink)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                >
                  <FolderPlus className="size-4 text-[var(--accent)]" />
                  <span>{lang === 'zh' ? '导入本地课件' : 'Import Local Folder'}</span>
                </button>
              </div>
            </div>
          </div>
        </motion.section>

        {/* 4-Discipline Cover Showcase */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {DISCIPLINE_CARDS.map((card) => (
            <div
              key={card.img}
              className="surface-card group relative overflow-hidden rounded-2xl"
            >
              <Spotlight size={180} />
              <div className="relative aspect-[16/9] w-full overflow-hidden">
                <img
                  src={card.img}
                  alt={lang === 'zh' ? card.zh : card.en}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                />
                <div
                  className="absolute inset-0"
                  style={{
                    background:
                      'linear-gradient(90deg, color-mix(in srgb, var(--card) 82%, transparent) 0%, transparent 72%)',
                  }}
                />
                <div className="absolute inset-y-0 left-0 flex flex-col justify-end p-3.5">
                  <div className="text-sm font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? card.zh : card.en}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                    {lang === 'zh' ? card.subZh : card.subEn}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
