import { useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, Download, Monitor, ShieldCheck, Smartphone } from 'lucide-react';
import { studyApi } from '@/lib/api';
import { heldEvents, storageStatus } from '@/lib/offlinePwa';
import type { Lang, MobileSnapshot, ThemeName } from '@/lib/types';
import { StreamMarkdown } from './ui/StreamMarkdown';
import { isLan } from './PocketLibrary';

export function PocketPairing({ lang, onPaired }: { lang: Lang; onPaired: () => void }) {
  const zh = lang === 'zh';
  const [pin, setPin] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  async function pair() {
    if (pin.length !== 6 || writing.current) return;
    writing.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await studyApi.pairLan(pin);
      onPaired();
    } catch {
      setFailed(true);
    } finally {
      writing.current = false;
      setPin('');
      setBusy(false);
    }
  }
  return <form className="pocket-sheet pocket-pair" onSubmit={event => { event.preventDefault(); void pair(); }}>
    <Smartphone size={30} />
    <h1>{zh ? '与电脑配对' : 'Pair with your computer'}</h1>
    <p>{zh ? '连接同一局域网，在电脑端打开手机配对，输入 6 位一次性 PIN。' :
      'Connect to the same network. Open phone pairing on your computer and enter its six-digit PIN.'}</p>
    <input type="text" value={pin} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
      aria-label={zh ? '配对 PIN' : 'Pairing PIN'} placeholder="000000" data-testid="pocket-pin"
      onChange={event => setPin(event.currentTarget.value.replace(/\D/g, '').slice(0, 6))} />
    {failed && <p role="alert">{zh ? '配对失败。检查网络或 PIN，过期后请在电脑上重启服务。' :
      'Check your network or PIN. If the code expired, restart the desktop server.'}</p>}
    <button type="submit" className="pocket-primary" disabled={pin.length !== 6 || busy} data-testid="pocket-pair">
      {zh ? '配对并下载复习包' : 'Pair and download'} <ArrowRight size={18} />
    </button>
    <button type="button" className="pocket-secondary" disabled={busy} data-testid="pocket-reconnect"
      onClick={onPaired}>{zh ? '已配对，重新连接' : 'Already paired? Reconnect'}</button>
    {!window.isSecureContext && <p className="pocket-warning">
      {zh ? 'HTTP 连接未加密。仅在可信网络使用，离线重开需受信任的 HTTPS。' :
        'Unencrypted HTTP. Use a trusted network. Offline launch needs trusted HTTPS.'}
    </p>}
  </form>;
}

async function downloadEvents() {
  const rows = await heldEvents();
  const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'naiwa-coach-held-reviews.json';
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function PocketDevice({ lang, theme, onTheme, onToggleLang, onExit, ready, snapshot, pending, held, paused }: {
  lang: Lang;
  theme?: ThemeName;
  onTheme?: (theme: ThemeName) => void;
  onToggleLang?: () => void;
  onExit: () => void;
  ready: boolean;
  snapshot?: MobileSnapshot;
  pending: number;
  held: number;
  paused: number;
}) {
  const zh = lang === 'zh';
  const info = storageStatus();
  return <div className="pocket-tools">
    <section className="pocket-sheet">
      <h2><ShieldCheck size={19} /> {zh ? '设备与同步' : 'Device & sync'}</h2>
      <p>{zh ? '原始作答仅留在此设备。与电脑同步题号、评分、辅助标记、把握程度、时间与时区。' :
        'Your text stays here. Only item IDs, ratings, assistance, confidence, timing and time zone are synced.'}</p>
      <p>{zh ? '回到同一局域网，打开本页即可补交。手动同步会立即提交，已发送的评分无法在手机上撤销。' :
        'Open this page on the same network to resume sync. Manual sync sends immediately. Sent ratings cannot be undone here.'}</p>
      <p className="pocket-detail">{zh ? '待同步' : 'Pending'} <strong>{pending}</strong></p>
      {snapshot && <p className="pocket-detail">
        {zh ? '复习包更新时间' : 'Saved'} <strong>{new Date(snapshot.generated_at).toLocaleString(zh ? 'zh-CN' : 'en', {
          dateStyle: 'medium', timeStyle: 'short',
        })}</strong>
      </p>}
      {ready && snapshot ? <p className="pocket-good"><Check size={17} />
        {zh ? '复习包与应用已缓存，可离线重开。' : 'App and study pack saved for offline launch.'}</p>
        : !info.secure ? <p className="pocket-warning">{zh ? '当前为明文 HTTP。仅支持本次页面临时断网，离线重开需使用受信任的 HTTPS。' :
          'Unencrypted HTTP. This open page can continue briefly offline. Offline launch requires trusted HTTPS.'}</p>
        : <p className="pocket-warning">{zh ? '应用或复习包尚未缓存，请联网打开课程。' : 'Waiting for the app and a study pack to be cached.'}</p>}
      {info.sevenDayRisk && <p data-testid="ios-pwa-risk-banner" className="pocket-warning">
        {zh ? 'iOS 可能清理七天未使用的网站数据。建议先“分享 → 添加到主屏幕”，再从主屏幕打开并配对。' :
          'iOS may evict inactive website data after seven days. Add to Home Screen before pairing.'}
      </p>}
      <p>{zh ? '离线时无法获知新考试锁。清除浏览器数据可能丢失未同步记录。' :
        'New exam locks cannot reach an offline device. Clearing site data may lose unsynced records.'}</p>
      {held > 0 && <div className="pocket-held">
        {paused > 0 && <p>{zh ? paused + ' 条评分等待课程恢复。仅在原课程重新出现时继续同步。'
          : paused + ' ratings are waiting for the original course to become available again.'}</p>}
        {held > paused && <p>{zh ? (held - paused) + ' 条评分未能核对课程或题目，已隔离，不再自动提交。'
          : (held - paused) + ' ratings could not be matched to a course or task. They will not be sent automatically.'}</p>}
        <button type="button" onClick={() => void downloadEvents()} className="pocket-secondary">
          <Download size={17} /> {zh ? '导出隔离评分' : 'Export isolated scores'}
        </button>
      </div>}
    </section>
    <section className="pocket-sheet">
      {onTheme && <label className="pocket-detail">{zh ? '阅读主题' : 'Reading theme'}
        <select value={theme} onChange={e => onTheme(e.target.value as ThemeName)}>
          <option value="alabaster">Alabaster</option><option value="obsidian">Obsidian</option>
          <option value="crystal">Crystal</option><option value="warm">Parchment</option>
        </select>
      </label>}
      {onToggleLang && <button type="button" className="pocket-detail" onClick={onToggleLang}>
        {zh ? '界面语言' : 'Language'} <strong>{zh ? 'English' : '简体中文'}</strong>
      </button>}
      {!isLan && <button type="button" className="pocket-secondary" data-testid="pocket-desktop" onClick={onExit}>
        <Monitor size={17} /> {zh ? '切换桌面完整版' : 'Open desktop workspace'}
      </button>}
    </section>
  </div>;
}

export function PocketNotes({ snapshot, lang, kit }: { snapshot: MobileSnapshot; lang: Lang; kit: boolean }) {
  const zh = lang === 'zh';
  const { nodes, cheatsheet: sheet } = snapshot;
  const empty = kit ? !sheet.formulas.length && !sheet.pitfalls.length && !sheet.confusion_matrix.length : !nodes.length;
  return <div className="pocket-tools">
    <h1>{kit ? (zh ? '考前急救表' : 'Exam kit') : (zh ? '图谱精华' : 'Key concepts')}</h1>
    {empty && <p className="pocket-hint">{zh ? '暂无内容。请在电脑上完善资料后同步。' : 'No entries. Add materials on your computer and sync.'}</p>}
    {kit ? <>
      {sheet.formulas.map((f, index) => <article key={index} className="pocket-sheet">
        <h2>{f.title}</h2>
        <StreamMarkdown content={f.formula} lang={lang} />
        <p>{f.cite}</p>
      </article>)}
      {sheet.confusion_matrix.map((row, index) => <article key={index} className="pocket-sheet">
        <h2>{row.left.title} · {row.right.title}</h2>
        <p>{row.shared.join(' · ')}</p>
        <StreamMarkdown content={[row.left.anchor, row.right.anchor].filter(Boolean).join('\n')} lang={lang} />
      </article>)}
      {sheet.pitfalls.map((p, index) => <article key={index} className="pocket-sheet">
        <h2 className="pocket-red">{p.stem}</h2>
        <StreamMarkdown content={p.correction || p.tip} lang={lang} />
      </article>)}
    </> : nodes.map(node => (
      <details key={node.concept_id} className="pocket-sheet">
        <summary>{node.title}<ChevronDown size={17} /></summary>
        <StreamMarkdown content={node.core} lang={lang} />
        {!!node.summary.length && <ol>{node.summary.map((line, index) => <li key={index}>{line}</li>)}</ol>}
        {node.note && <StreamMarkdown content={node.note} lang={lang} className="pocket-note" />}
        {node.lenses.map(lens => <StreamMarkdown key={lens.lens_id} content={lens.summary} lang={lang} className="pocket-note" />)}
      </details>
    ))}
  </div>;
}
