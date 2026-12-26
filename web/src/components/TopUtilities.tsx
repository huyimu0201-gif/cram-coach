import { useEffect, useRef, useState } from 'react';
import {
  Check, CircleHelp, Headphones, Languages, Maximize2, Minimize2, Moon, Palette,
  Pause, Play, RotateCcw, Sun, Volume2, VolumeX,
} from 'lucide-react';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { THEME_META } from '@/lib/i18n';
import { createFocusAudio, focusTimer, type FocusSound } from '@/lib/focusAudio';
import { formatClock } from '@/lib/utils';
import { usePrismPrefs } from '@/lib/prismMotion';
import type { Lang, ThemeName } from '@/lib/types';

type UtilitiesProps = {
  theme: ThemeName;
  lang: Lang;
  onTheme: (theme: ThemeName) => void;
  onToggleLang: () => void;
};

export function TopUtilities({ theme, lang, onTheme, onToggleLang }: UtilitiesProps) {
  const zh = lang === 'zh';
  const [prefs, update] = usePrismPrefs();
  const [compact, setCompact] = useState(() => document.documentElement.dataset.density === 'compact');
  const { panel } = useWorkspace();
  function density(value: boolean) {
    const key = value ? 'compact' : 'comfortable';
    document.documentElement.dataset.density = key;
    localStorage.setItem('naiwa.density', key);
    setCompact(value);
  }
  return (
    <section className="nw-popover nw-appearance" data-testid="theme-popover">
      <h2><Palette />{zh ? '外观与偏好' : 'Appearance'}</h2>
      <div className="nw-theme-list">
        {(['alabaster', 'obsidian', 'crystal', 'warm'] as const).map(key => {
          const meta = THEME_META[key];
          const Icon = meta.dark ? Moon : Sun;
          return <button key={key} data-testid={'theme-option-' + key}
            onClick={() => onTheme(key)} aria-pressed={theme === key} title={zh ? meta.descZh : meta.descEn}>
            <span className={'nw-swatch ' + key}><Icon /></span>
            <span>{zh ? meta.zh : meta.en}{zh && <small>{meta.en}</small>}</span>
            {theme === key && <Check />}
          </button>;
        })}
      </div>
      <div className="nw-pref-line">
        <span>{zh ? '密度' : 'Density'}</span>
        <div className="nw-segment">
          <button data-testid="density-comfortable" aria-pressed={!compact} onClick={() => density(false)}>{zh ? '舒适' : 'Comfort'}</button>
          <button data-testid="density-compact" aria-pressed={compact} onClick={() => density(true)}>{zh ? '紧凑' : 'Compact'}</button>
        </div>
      </div>
      <div className="nw-pref-line">
        <span>{zh ? '动效' : 'Motion'}</span>
        <div className="nw-segment">
          {([['standard','标准','Full'], ['subtle','轻柔','Subtle'], ['off','关闭','Off']] as const).map(([v, cn, en]) =>
            <button key={v} data-testid={'island-motion-' + v} aria-pressed={prefs.motion === v}
              onClick={() => update({ motion: v })}>{zh ? cn : en}</button>)}
        </div>
      </div>
      <div className="nw-pref-line">
        <button className="nw-btn quiet" data-testid="util-sound-toggle" aria-pressed={prefs.soundEnabled}
          onClick={() => update({ soundEnabled: !prefs.soundEnabled })}>
          {prefs.soundEnabled ? <Volume2 /> : <VolumeX />}
          {zh ? (prefs.soundEnabled ? '音效已开' : '音效已关') : (prefs.soundEnabled ? 'Sound on' : 'Muted')}
        </button>
        <button className="nw-btn quiet" data-testid="util-lang" onClick={onToggleLang}>
          <Languages /> {zh ? 'English' : '简体中文'}</button>
        <button className="nw-icon" data-testid="util-replay-onboarding" onClick={() => panel.set({ kind: 'onboarding' })}
          aria-label={zh ? '打开使用指南' : 'Open guide'}><CircleHelp /></button>
      </div>
    </section>
  );
}

/** Only this component observes the timer. Collapsing the controls keeps an
 * explicitly started soundscape playing until the user stops it. */
export function FocusControl({ lang, open, toggle }: { lang: Lang; open: boolean; toggle: () => void }) {
  const zh = lang === 'zh';
  const { zenMode } = useWorkspace();
  const zen = useStore(zenMode);
  const timer = useStore(focusTimer.store);
  const running = timer.status === 'running';
  const audio = useRef<ReturnType<typeof createFocusAudio> | null>(null);
  const [noise, setNoise] = useState<FocusSound | 'off'>('off');
  const [volume, setVolume] = useState(0.26);
  useEffect(() => () => { audio.current?.stop(); }, []);
  const play = async (mode: typeof noise) => {
    setNoise(mode);
    if (mode === 'off') { audio.current?.stop(); return; }
    audio.current ??= createFocusAudio();
    if (!await audio.current.play(mode, volume)) setNoise('off');
  };
  return <div className="nw-pop-anchor" data-menu="focus">
    <button type="button" data-testid="island-focus-toggle" className="nw-btn quiet nw-focus-trigger"
      aria-expanded={open} onClick={toggle} title={zh ? '专注计时与环境音' : 'Focus timer and sounds'}
      aria-label={zh ? '专注计时' : 'Focus timer'}>
      <Headphones />
      {timer.status !== 'idle' ? <span>{formatClock(timer.remaining)}</span> : <span className="nw-wide">{zh ? '专注' : 'Focus'}</span>}
      {noise !== 'off' && <Volume2 />}
    </button>
    {open && <section className="nw-popover nw-focus" data-testid="island-focus-panel">
      <h2>{zh ? '专注计时' : 'Focus timer'}</h2>
      <div className="nw-pref-line">
        <strong>{formatClock(timer.remaining)}</strong>
        <div className="nw-segment">
          {([25, 50] as const).map(m => <button key={m} aria-pressed={timer.minutes === m} onClick={() => focusTimer.start(m)}>{m} min</button>)}
        </div>
      </div>
      <div className="nw-actions">
        <button className="nw-btn primary" data-testid={running ? 'focus-pause-btn' : 'focus-start-btn'}
          onClick={() => running ? focusTimer.pause() : timer.status === 'paused' ? focusTimer.resume() : focusTimer.start(timer.minutes)}>
          {running ? <Pause /> : <Play />}{running ? (zh ? '暂停' : 'Pause') : timer.status === 'paused' ? (zh ? '继续' : 'Resume') : (zh ? '开始' : 'Start')}
        </button>
        <button className="nw-icon" onClick={() => focusTimer.stop()} aria-label={zh ? '重置' : 'Reset'}><RotateCcw /></button>
        <button className="nw-btn" data-testid="focus-zen-toggle" aria-pressed={zen} onClick={() => { zenMode.set(!zen); toggle(); }}>
          {zen ? <Minimize2 /> : <Maximize2 />}{zen ? (zh ? '退出专注' : 'Show rail') : (zh ? '隐藏侧栏' : 'Hide rail')}
        </button>
      </div>
      <h3>{zh ? '环境音' : 'Ambience'}</h3>
      <div className="nw-segment">
        {([['rain','雨声','Rain'],['brown','棕噪','Brown'],['soft','柔白','Soft'],['off','关闭','Off']] as const).map(([v, cn, en]) =>
          <button key={v} data-testid={'focus-sound-' + v} aria-pressed={v === noise} onClick={() => void play(v)}>{zh ? cn : en}</button>)}
      </div>
      <input type="range" aria-label={zh ? '环境音音量' : 'Ambient volume'} min={0} max={1} step={0.05} value={volume}
        onChange={e => { setVolume(+e.target.value); audio.current?.setVolume(+e.target.value); }} />
    </section>}
  </div>;
}
