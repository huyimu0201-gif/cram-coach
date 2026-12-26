import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen, Check, CheckCircle2, ChevronDown, CloudOff, FileText,
  Layers, LockKeyhole, MoreHorizontal, Network, RefreshCw, Undo2, X,
} from 'lucide-react';
import type { CourseInfo, Lang, MobileEventInput, ThemeName } from '@/lib/types';
import {
  networkFailure, pocketQueueInfo, readPocketProgress, recordPocketRating, restartPocketRound,
  snapshotDay, undoPocketRating, watchPocket, type PocketDraft, type PocketProgress,
} from '@/lib/offlinePwa';
import { buildDeck, type PocketDeck } from './PocketCards';
import { isLan, usePocketLibrary } from './PocketLibrary';
import { PocketRecall } from './PocketRecall';
import { PocketDevice, PocketNotes, PocketPairing } from './PocketTools';
import '../styles/pocket.css';

type Tab = 't0' | 'cloze' | 'nodes' | 'kit';
const tabs = [
  { id: 't0', zh: '快刷', en: 'Review', icon: Layers },
  { id: 'cloze', zh: '挖空', en: 'Cloze', icon: BookOpen },
  { id: 'nodes', zh: '精华', en: 'Digest', icon: Network },
  { id: 'kit', zh: '急救表', en: 'Exam kit', icon: FileText },
] as const;

export interface MobilePocketShellProps {
  courses: CourseInfo[];
  course: string;
  onSelectCourse: (name: string) => void;
  onExitPocketMode: () => void;
  lang: Lang;
  theme?: ThemeName;
  onTheme?: (theme: ThemeName) => void;
  onToggleLang?: () => void;
}

export function MobilePocketShell({
  course, onSelectCourse, onExitPocketMode, lang, theme, onTheme, onToggleLang,
}: MobilePocketShellProps) {
  const zh = lang === 'zh';
  const { status, directory, snapshot, online, refresh, sync, pairingComplete } = usePocketLibrary(course, onSelectCourse);
  const [tab, setTab] = useState<Tab>('t0');
  const [filter, setFilter] = useState<Exclude<PocketDeck, 'cloze'>>('today');
  const [device, setDevice] = useState(false);
  const [shellReady, setShellReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [pinned, setPinned] = useState<string | null>(null);
  const [queue, setQueue] = useState<Awaited<ReturnType<typeof pocketQueueInfo>>>({ count: 0, held: 0, paused: 0, undo: null });
  const [progress, setProgress] = useState<PocketProgress | null>(null);
  const generation = useRef(0);
  const scroll = useRef<HTMLDivElement>(null);
  const date = snapshot ? snapshotDay(snapshot) : '';
  const cachedDay = date && date !== new Date().toLocaleDateString('sv-SE');
  const deck = tab === 'cloze' ? 'cloze' : filter;
  const cards = useMemo(() => snapshot ? buildDeck(snapshot, deck, lang) : [], [snapshot, deck, lang]);
  const state = progress?.course === course && progress.date === date
    && progress.scope_id === snapshot?.scope_id ? progress : null;
  const completed = state ? cards.filter(card => state.completed[card.key]).length : 0;
  const current = state && (cards.find(card => card.key === pinned)
    ?? cards.find(card => state.drafts[card.key]) ?? cards.find(card => !state.completed[card.key]));

  useEffect(() => {
    let live = true;
    document.documentElement.dataset.pocketMode = '1';
    if (window.isSecureContext && navigator.serviceWorker) {
      void navigator.serviceWorker.ready.then(() => { if (live) setShellReady(true); }).catch(() => {});
    }
    return () => {
      live = false;
      delete document.documentElement.dataset.pocketMode;
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const loadState = useCallback(async () => {
    const id = ++generation.current;
    const [info, local] = await Promise.all([
      pocketQueueInfo(course, date),
      date ? readPocketProgress(course, date) : Promise.resolve(null),
    ]);
    if (id !== generation.current) return;
    setQueue(info);
    setProgress(local);
  }, [course, date]);

  const report = useCallback(() => {
    setNotice(zh ? '本机记录已变化或空间不足，请同步后重试。' : 'Local data changed or storage is full. Refresh and retry.');
    void loadState().catch(() => {});
  }, [lang, loadState]);

  useEffect(() => {
    if (!snapshot) setProgress(null);
    void loadState().catch(report);
    return watchPocket(() => { void loadState().catch(report); });
  }, [loadState, report, snapshot]);

  useEffect(() => { setPinned(null); }, [course, date, tab, filter]);
  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [course, device, tab, filter, current?.key]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDevice(false);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z'
        && !event.shiftKey && !device && queue.undo
        && !(event.target as Element)?.closest?.('input, textarea, [contenteditable]')) {
        event.preventDefault();
        void undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function rate(event: MobileEventInput, missed?: PocketDraft) {
    if (!current) return;
    if (missed) setPinned(current.key);
    await recordPocketRating({ ...event, scope_id: snapshot?.scope_id }, current.key, date, missed);
    await loadState();
    if (!missed) setPinned(null);
  }

  async function undo() {
    if (!queue.undo) return;
    const { id, key } = queue.undo;
    try {
      if (await undoPocketRating(id)) {
        await loadState();
        if (!cards.some(card => card.key === key)) {
          if (key.startsWith('cloze:')) setTab('cloze');
          else {
            setTab('t0');
            setFilter(snapshot?.t0_questions.some(q => 'q:' + q.qid === key) ? 't0' : 'today');
          }
        }
        setPinned(key);
        setNotice(zh ? '评分已撤销，已揭晓的答案仍会保留。' : 'Rating undone. Your checked answer stays locked.');
      } else {
        setNotice(zh ? '已发给电脑，无法撤销。' : 'Already sent. Undo is unavailable.');
      }
    } catch { report(); }
  }

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await sync();
      const count = result.accepted.length + result.duplicates.length;
      const { count: remaining, held } = await pocketQueueInfo(course, date);
      setNotice(held > queue.held ? (zh ? '部分评分已暂存，请在设备设置中查看。' : 'Some ratings set aside. See device settings.')
        : remaining ? (zh ? '仍有 ' + remaining + ' 条待同步，请检查课程状态。' : remaining + ' pending. Check course access.')
          : count ? (zh ? '已同步 ' + count + ' 条评分' : count + ' ratings synced')
            : (zh ? '暂无待同步评分' : 'No ratings awaiting sync'));
    } catch (error) {
      setNotice(networkFailure(error) ? (zh ? '暂时连不上电脑，评分已保存在本机。' : 'Computer unreachable. Ratings saved locally.')
        : (zh ? '同步未完成，未确认记录仍保留在本机。' : 'Sync incomplete. Unconfirmed ratings remain here.'));
    } finally {
      setSyncing(false);
    }
  }

  const canReview = status === 'ready' && snapshot;
  const empty = {
    loading: zh ? '正在打开复习包…' : 'Opening your study pack…',
    offline: zh ? '没有可用的离线复习包。请连接电脑后同步。' : 'No offline pack saved. Reconnect to your computer and sync.',
    locked: zh ? '电脑正在进行闭卷考试，交卷后才能继续复习。' : 'A closed-book exam is in progress. Submit it on your computer to continue.',
    empty: zh ? '没有可刷的课程，请在电脑导入或恢复课程。' : 'Import or reactivate a course on your computer first.',
    error: zh ? '无法打开复习包，请检查电脑服务和浏览器存储空间。' : 'Unable to open the pack. Check your computer and available storage.',
    pair: '', ready: '',
  }[status];
  const syncText = online ? (zh ? '同步' : 'Sync') : (zh ? '离线' : 'Offline');
  return (
    <main className="pocket-shell" data-testid="mobile-pocket-shell">
      <header className="pocket-head">
        <img src="/assets/app-icon-192.png" width={36} height={36} alt="" />
        <div className="pocket-brand">
          <span>NaiWa Coach</span>
          {directory.length ? <label className="pocket-course">
            <select aria-label={zh ? '选择口袋课程' : 'Select course'} data-testid="pocket-course"
              value={course} onChange={event => { setFilter('today'); setTab('t0'); onSelectCourse(event.target.value); }}>
              {directory.map(row => <option key={row.name} value={row.name}>
                {row.name}{row.locked ? (zh ? ' · 考试锁定' : ' · Locked') : ''}
              </option>)}
            </select>
            <ChevronDown size={16} />
          </label> : <strong>{zh ? '口袋复习' : 'Pocket review'}</strong>}
        </div>
        {status !== 'pair' && <button type="button" className="pocket-sync" data-testid="pocket-sync"
          data-online={online} disabled={syncing} onClick={() => void handleSync()}
          aria-label={zh ? '立即同步，待同步 ' + queue.count + ' 条' : 'Sync now, ' + queue.count + ' pending'}>
          {online ? <RefreshCw size={16} className={syncing ? 'animate-spin' : ''} /> : <CloudOff size={17} />}
          {syncText}{queue.count > 0 && <strong data-testid="pocket-pending">{queue.count}</strong>}
        </button>}
        <button type="button" className="pocket-more" data-testid="pocket-device" aria-expanded={device}
          data-held={queue.held > 0 && !device}
          aria-label={device ? (zh ? '关闭设备设置' : 'Close device settings') : (zh ? '设备与同步' : 'Device and sync')
            + (queue.held ? (zh ? '，暂存评分 ' + queue.held + ' 条' : ', ' + queue.held + ' ratings set aside') : '')}
          onClick={() => setDevice(open => !open)}>
          {device ? <X size={20} /> : <MoreHorizontal size={21} />}
        </button>
      </header>
      {notice && <div data-testid="pocket-sync-notice" className="pocket-notice" role="status">{notice}</div>}
      <div className="pocket-scroll" ref={scroll}>
        {device ? (
          <PocketDevice {...{ lang, theme, onTheme, onToggleLang, snapshot }} onExit={onExitPocketMode}
            ready={shellReady} pending={queue.count} held={queue.held} paused={queue.paused} />
        ) : status === 'pair' ? (
          <PocketPairing lang={lang} onPaired={pairingComplete} />
        ) : !canReview || !snapshot ? (
          <section className="pocket-empty" role="status">
            {status === 'locked' && <LockKeyhole size={26} />}
            <p>{empty}</p>
            {status !== 'loading' && <button type="button" className="pocket-secondary" onClick={refresh}>{zh ? '重新连接' : 'Reconnect'}</button>}
            {!isLan && status !== 'loading' && <button type="button" className="pocket-primary" onClick={onExitPocketMode}>
              {zh ? '打开桌面完整版' : 'Open desktop workspace'}
            </button>}
          </section>
        ) : tab === 'nodes' || tab === 'kit' ? (
          <PocketNotes snapshot={snapshot} lang={lang} kit={tab === 'kit'} />
        ) : <>
          {tab === 't0' && <div className="pocket-filter" role="group" aria-label={zh ? '复习范围' : 'Review queue'}>
            {([
              ['today', cachedDay ? (zh ? '缓存 ' : 'Saved ') + date.slice(5) : zh ? '今日任务' : 'Today'],
              ['t0', zh ? 'T0 原题' : 'All T0'],
              ['red', (zh ? '红牌 ' : 'Red ') + snapshot.red_cards.length],
            ] as const).map(([id, title]) =>
              <button type="button" key={id} onClick={() => setFilter(id)} data-testid={'pocket-filter-' + id}
                aria-pressed={filter === id}>{title}</button>)}
          </div>}
          {state && <div className="pocket-progress">
            <span aria-live="polite" data-testid="pocket-progress">{completed} / {cards.length}</span>
            <progress aria-label={zh ? '本轮完成' : 'Completed'} max={Math.max(1, cards.length)} value={completed} />
            {queue.undo ? <button type="button" className="pocket-undo" data-testid="pocket-undo" onClick={() => void undo()}>
              <Undo2 size={16} />{zh ? '撤销' : 'Undo'}
            </button> : <span className="pocket-saved" data-testid="pocket-saved">
              {shellReady ? <><Check size={15} />{zh ? '离线可用' : 'Offline ready'}</> :
                !window.isSecureContext ? (zh ? '仅限本页' : 'Online only') : (zh ? '本机已存' : 'Saved')}
            </span>}
          </div>}
          {current && state ? (
            <PocketRecall key={JSON.stringify([course, snapshot.scope_id, date, current.key])} course={course} scope={snapshot.scope_id}
              date={date} lang={lang} card={current}
              closed={snapshot.mode === 'closed'} initial={state.drafts[current.key]} recorded={Boolean(state.completed[current.key])}
              onAdvance={() => setPinned(null)} onRate={rate} onError={report} />
          ) : state && (
            <section className="pocket-empty" data-testid="pocket-finish">
              {cards.length || deck === 'red' ? <CheckCircle2 size={38} /> : <Layers size={34} />}
              <h2>{cards.length ? (zh ? '这一轮完成了' : 'Round complete') :
                deck === 'red' ? (zh ? '当前没有红牌' : 'No red cards') : (zh ? '暂无可刷题目' : 'No tasks here')}</h2>
              <p>{queue.count ? (zh ? queue.count + ' 条评分等候同步' : queue.count + ' ratings awaiting sync')
                : deck === 'today' && snapshot.daily?.postponed_count ?
                  (zh ? '另有 ' + snapshot.daily.postponed_count + ' 项已按计划顺延。' : snapshot.daily.postponed_count + ' tasks scheduled later.')
                  : zh ? '可以稍作休息，也可以换个复习范围。' : 'Take a break or try another deck.'}</p>
              {!!cards.length && <button type="button" className="pocket-secondary" data-testid="pocket-restart"
                onClick={() => void restartPocketRound(course, date, cards.map(card => card.key)).catch(report)}>
                {zh ? '再来一轮' : 'Repeat round'}
              </button>}
            </section>
          )}
        </>}
      </div>
      {canReview && !device && <nav data-testid="mobile-pocket-dock" className="pocket-dock"
        aria-label={zh ? '口袋复习导航' : 'Pocket navigation'}>
        {tabs.map(({ id, icon: Icon, ...label }) => <button type="button" key={id}
          data-testid={'pocket-tab-' + id} aria-current={id === tab ? 'page' : undefined} onClick={() => setTab(id)}>
          <Icon size={20} strokeWidth={tab === id ? 2.3 : 1.75} /><span>{label[lang]}</span>
        </button>)}
      </nav>}
    </main>
  );
}
