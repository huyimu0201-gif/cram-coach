import { ArrowRight, BookOpen, CircleHelp, FolderPlus, HardDrive, LibraryBig, ShieldCheck } from 'lucide-react';
import { getHeroAssetForTheme } from '@/lib/assets';
import type { Lang, ThemeName } from '@/lib/types';
import '@/styles/welcome.css';

type WelcomeProps = {
  theme: ThemeName;
  lang: Lang;
  loadingDemo: boolean;
  hasAtlasDemo: boolean;
  onStartDemo: () => void;
  onStartSentinel: () => void;
  onOpenImport: () => void;
  onReplayOnboarding: () => void;
  onLibrary: () => void;
  onContinue?: () => void;
};

export function WelcomeView({
  theme, lang, loadingDemo, hasAtlasDemo, onStartDemo, onStartSentinel, onOpenImport,
  onReplayOnboarding, onLibrary, onContinue,
}: WelcomeProps) {
  const zh = lang === 'zh';
  return <div className="nw-page nw-welcome fluted-backdrop">
    <section className="nw-welcome-hero nw-sheet">
      <img className="nw-welcome-art" src={getHeroAssetForTheme(theme)} fetchPriority="high" alt="" />
      <div className="cc-fluted" aria-hidden="true" />
      <div className="nw-welcome-copy">
        <span><HardDrive />{zh ? '本机学习空间' : 'Your local study space'}</span>
        <h1>NaiWa <em>Coach</em></h1>
        <h2>{zh ? '今天，从一道题开始。' : 'Start with one question.'}</h2>
        <p>{zh ? '把讲义和真题放在一起。跟着考期挑出今天要练的题，卡住时翻回原页，一步步想清楚。'
          : 'Bring your notes and past papers together. Pick a set for today, work through it step by step, and jump back to the source whenever you need it.'}</p>
        <div className="nw-actions">
          {onContinue && <button type="button" className="nw-btn primary" data-testid="welcome-continue" onClick={onContinue}>
            {zh ? '继续学习' : 'Continue studying'} <ArrowRight />
          </button>}
          <button type="button" className={'nw-btn ' + (onContinue ? '' : 'primary')} data-testid="welcome-import-btn" onClick={onOpenImport}>
            <FolderPlus />{zh ? '导入资料' : 'Import materials'}
          </button>
          {!onContinue && <button type="button" className="nw-btn" disabled={loadingDemo} data-testid="welcome-demo-btn" onClick={onStartDemo}>
            {loadingDemo ? (zh ? '正在准备…' : 'Opening…') : zh ? '先试示例课' : 'Try a sample'} <ArrowRight />
          </button>}
        </div>
      </div>
    </section>
    <section className="nw-welcome-more" aria-label={zh ? '更多入口' : 'Explore'}>
      <button onClick={onLibrary}><LibraryBig /><span><strong>{zh ? '课程与数据' : 'Library'}</strong>
        <small>{zh ? '查看课程、找回备份' : 'Courses, backups and recovery'}</small></span><ArrowRight /></button>
      <button onClick={onStartDemo} disabled={loadingDemo} data-testid={onContinue ? 'welcome-demo-btn' : undefined}>
        <BookOpen /><span><strong>Atlas</strong><small>{zh ? (hasAtlasDemo ? '继续数学示例课' : '数学示例课') : 'Math sample course'}</small></span><ArrowRight /></button>
      <button onClick={onStartSentinel} disabled={loadingDemo} data-testid="welcome-sentinel-btn"><ShieldCheck />
        <span><strong>Sentinel</strong><small>{zh ? '信息安全示例课' : 'Security sample course'}</small></span><ArrowRight /></button>
      <button onClick={onReplayOnboarding} data-testid="welcome-onboarding-btn"><CircleHelp />
        <span><strong>{zh ? '使用指南' : 'Quick tour'}</strong><small>{zh ? '学习流程与数据去向' : 'Study flow and privacy'}</small></span><ArrowRight /></button>
    </section>
    <p className="nw-welcome-note">{zh ? '学习记录保存在本机。使用外部模型前，请在设置中查看会发送的内容。'
      : 'Your study records stay on this computer. Review what each provider receives in Settings before using an external model.'}</p>
  </div>;
}
