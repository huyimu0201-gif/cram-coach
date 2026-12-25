import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  FileText,
  Loader2,
  Monitor,
  Network,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { ApiError } from '@/lib/api';
import { EMPTY_ASSETS, getLensAsset, MASCOT_ASSETS } from '@/lib/assets';
import { listOfflineCourses, pendingEvents, storageStatus } from '@/lib/offlinePwa';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import type { CourseInfo, Lang } from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { StreamMarkdown } from '@/components/ui/StreamMarkdown';
import { EmptyIllustration, OpticalBadge } from '@/components/ui/OpticalBadge';
import { toast } from '@/components/ui/sonner';

type PocketTab = 't0' | 'cloze' | 'nodes' | 'kit';

export interface MobilePocketShellProps {
  courses: CourseInfo[];
  course: string;
  onSelectCourse: (name: string) => void;
  onExitPocketMode: () => void;
  lang: Lang;
}

/**
 * Zero-AI Mobile / Tablet Pocket Review Mode (< 768px).
 * Reads compact offline snapshots from IndexedDB and appends idempotent review/t0 events.
 */
export function MobilePocketShell({
  courses,
  course,
  onSelectCourse,
  onExitPocketMode,
  lang,
}: MobilePocketShellProps) {
  const { study } = useWorkspace();
  const snapshot = useStore(study.snapshot);
  const [tab, setTab] = useState<PocketTab>('t0');
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [needsPair, setNeedsPair] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pairing, setPairing] = useState(false);
  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [pendingCount, setPendingCount] = useState(0);
  const [cachedCourses, setCachedCourses] = useState<string[]>([]);
  const [dismissIosTip, setDismissIosTip] = useState(false);
  const [pocketNotice, setPocketNotice] = useState<string | null>(null);
  const dockRef = useRef<HTMLElement>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((msg: string) => {
    setPocketNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setPocketNotice(null), 2600);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.pocketMode = '1';
    const syncDockHeight = () => {
      const h = dockRef.current?.getBoundingClientRect().height;
      if (typeof h === 'number' && h > 0) {
        root.style.setProperty('--cc-pocket-dock-h', `${Math.ceil(h + 12)}px`);
      }
    };
    syncDockHeight();
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && dockRef.current) {
      ro = new ResizeObserver(syncDockHeight);
      ro.observe(dockRef.current);
    }
    return () => {
      ro?.disconnect();
      delete root.dataset.pocketMode;
      root.style.removeProperty('--cc-pocket-dock-h');
    };
  }, []);

  // Interactive per-tab state
  const [onlyRed, setOnlyRed] = useState(false);
  const [revealedQids, setRevealedQids] = useState<Record<number, boolean>>({});
  const [clozeRevealed, setClozeRevealed] = useState<Record<number, boolean>>({});
  const [openNodeId, setOpenNodeId] = useState<number | null>(null);

  const storageInfo = useMemo(() => storageStatus(), []);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const refreshQueueMeta = useCallback(async () => {
    try {
      const [evts, cached] = await Promise.all([pendingEvents(), listOfflineCourses()]);
      setPendingCount(evts.length);
      setCachedCourses(cached);
    } catch {
      // IndexedDB can be unavailable in restricted contexts
    }
  }, []);

  const loadSnapshot = useCallback(async (target: string) => {
    if (!target) return;
    setLoading(true);
    setNeedsPair(false);
    try {
      await study.refreshSnapshot(target);
      await refreshQueueMeta();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setNeedsPair(true);
      } else {
        const local = await study.restoreSnapshot(target).catch(() => null);
        if (!local) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      }
    } finally {
      setLoading(false);
    }
  }, [study, refreshQueueMeta]);

  useEffect(() => {
    void loadSnapshot(course);
  }, [course, loadSnapshot]);

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await study.syncEvents();
      await refreshQueueMeta();
      await loadSnapshot(course);
      playSound('crystal');
      const total = res.accepted.length + res.duplicates.length;
      const msg = total > 0
        ? lang === 'zh' ? `已同步 ${res.accepted.length} 条记录（去重 ${res.duplicates.length}）` : `Synced ${res.accepted.length} event(s)`
        : lang === 'zh' ? '当前已是最新状态' : 'Already up to date';
      showNotice(msg);
      toast.success(msg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handlePair = async () => {
    if (pinInput.trim().length !== 6) {
      toast.warning(lang === 'zh' ? '请输入 6 位配对 PIN 码' : 'Enter 6-digit PIN');
      return;
    }
    setPairing(true);
    try {
      await study.pairLan(pinInput.trim());
      setNeedsPair(false);
      setPinInput('');
      playSound('crystal');
      toast.success(lang === 'zh' ? '配对成功，正在拉取离线复习包...' : 'Paired!');
      await loadSnapshot(course);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setPairing(false);
    }
  };

  const recordT0Attempt = async (qid: number, correct: boolean, peeked = false) => {
    try {
      await study.appendEvent({
        course,
        kind: 't0_attempt',
        qid,
        correct,
        closed_book: !peeked,
        peeked_answer: peeked,
      });
      setPendingCount((c) => c + 1);
      playSound(correct && !peeked ? 'checkPass' : 'checkMiss');
      const msg = online
        ? lang === 'zh' ? '已记录，点右上「同步」立即回流' : 'Logged — tap Sync'
        : lang === 'zh' ? '已离线暂存，联网后自动同步' : 'Saved offline';
      showNotice(msg);
      toast.success(msg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const recordCardReview = async (cardId: number, level: 1 | 2 | 3 | 4) => {
    try {
      await study.appendEvent({
        course,
        kind: 'review',
        card_id: cardId,
        mastery_level: level,
        closed_book: true,
      });
      setPendingCount((c) => c + 1);
      playSound(level >= 3 ? 'checkPass' : 'checkMiss');
      toast.success(lang === 'zh' ? '已记录复习评分' : 'Review logged');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const courseOptions = useMemo(() => {
    const names = new Set<string>([...courses.map((c) => c.name), ...cachedCourses]);
    if (course) names.add(course);
    return Array.from(names);
  }, [courses, cachedCourses, course]);

  const activeT0List = useMemo(() => {
    if (!snapshot) return [];
    return onlyRed ? snapshot.red_cards : snapshot.t0_questions;
  }, [snapshot, onlyRed]);

  const dockNode = (
    <nav
      ref={dockRef}
      data-testid="mobile-pocket-dock"
      aria-label={lang === 'zh' ? '口袋复习导航' : 'Pocket Navigation'}
      className="glass-dock no-print fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-[70] grid grid-cols-4 gap-1 rounded-2xl p-1.5"
    >
      {(
        [
          { id: 't0' as PocketTab, zh: '今日 T0', en: 'T0', icon: BookOpen },
          { id: 'cloze' as PocketTab, zh: '挖空速背', en: 'Cloze', icon: Zap },
          { id: 'nodes' as PocketTab, zh: '图谱精华', en: 'Digest', icon: Network },
          { id: 'kit' as PocketTab, zh: '急救表', en: 'Kit', icon: FileText },
        ] as const
      ).map(({ id, zh, en, icon: Icon }) => {
        const active = tab === id;
        return (
          <button
            key={id}
            type="button"
            data-testid={`pocket-tab-${id}`}
            onClick={() => {
              playSound('pebble');
              setTab(id);
            }}
            className={cn(
              'flex flex-col items-center justify-center gap-0.5 rounded-xl py-2 text-[10.5px] font-semibold transition-colors cursor-pointer',
              active
                ? 'bg-[var(--solid)] text-[var(--solid-ink)] shadow-xs'
                : 'text-[var(--mute)] hover:text-[var(--ink)]',
            )}
          >
            <Icon className="size-4" />
            <span>{lang === 'zh' ? zh : en}</span>
          </button>
        );
      })}
    </nav>
  );

  return (
    <div data-testid="mobile-pocket-shell" className="min-h-screen px-3 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] pt-4 space-y-3.5">
      {/* Compact Pocket Header + Offline Sync Bar */}
      <header className="surface-card rounded-2xl px-3 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Smartphone className="size-4 text-[var(--accent)] shrink-0" />
          <select
            aria-label={lang === 'zh' ? '选择口袋课程' : 'Select course'}
            value={course}
            onChange={(e) => onSelectCourse(e.target.value)}
            className="min-h-[44px] py-2 bg-transparent text-sm font-bold text-[var(--ink)] truncate max-w-[126px] focus:outline-none"
          >
            {courseOptions.map((n) => (
              <option key={n} value={n} className="bg-[var(--card)] text-[var(--ink)]">
                {n}
              </option>
            ))}
          </select>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0',
              online ? 'bg-[var(--good-tint)] text-[var(--good)]' : 'bg-[var(--warn-tint)] text-[var(--warn)]',
            )}
          >
            {online ? <Wifi className="size-2.5" /> : <WifiOff className="size-2.5" />}
            <span>{online ? (lang === 'zh' ? '在线' : 'Online') : lang === 'zh' ? '离线' : 'Offline'}</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-xl bg-[var(--tint)] px-3 py-2 text-[11px] font-semibold text-[var(--accent)] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={cn('size-3.5', syncing && 'animate-spin')} />
            <span>{pendingCount > 0 ? `${lang === 'zh' ? '同步' : 'Sync'} (${pendingCount})` : lang === 'zh' ? '同步' : 'Sync'}</span>
          </button>
          <button
            type="button"
            onClick={onExitPocketMode}
            title={lang === 'zh' ? '切换桌面完整版' : 'Desktop view'}
            aria-label={lang === 'zh' ? '切换桌面完整版' : 'Desktop view'}
            className="inline-flex size-11 items-center justify-center rounded-xl border border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
          >
            <Monitor className="size-4" />
          </button>
        </div>
      </header>

      {pocketNotice ? (
        <div
          role="status"
          data-testid="pocket-sync-notice"
          className="rounded-xl border border-[var(--good)]/35 bg-[var(--good-tint)]/55 px-3 py-1.5 text-center text-[11px] font-semibold text-[var(--good)]"
        >
          {pocketNotice}
        </div>
      ) : null}

      {/* iOS 7-day non-standalone eviction soft notice */}
      {storageInfo.sevenDayRisk && !dismissIosTip ? (
        <div
          data-testid="ios-pwa-risk-banner"
          className="rounded-2xl border border-[var(--warn)]/40 bg-[var(--warn-tint)]/45 px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
        >
          <img
            src={MASCOT_ASSETS.alert}
            alt=""
            width={28}
            height={28}
            loading="lazy"
            decoding="async"
            className="size-7 shrink-0 rounded-lg object-contain"
          />
          <p className="flex-1 text-[11px] text-[var(--ink)] leading-relaxed">
            {lang === 'zh'
              ? '检测到 iOS 浏览器访问：连续 7 天未打开可能会清理本地缓存。建议点击「分享 → 添加到主屏幕」获得更稳离线体验。'
              : 'Tip: On iOS, tap Share → Add to Home Screen to keep offline snapshots safer.'}
          </p>
          <button
            type="button"
            onClick={() => setDismissIosTip(true)}
            aria-label={lang === 'zh' ? '关闭提示' : 'Dismiss'}
            className="inline-flex size-11 shrink-0 -mr-2 -my-2 items-center justify-center rounded-xl text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>
      ) : null}

      {/* LAN Pairing PIN Gate */}
      {needsPair ? (
        <section className="surface-card rounded-2xl p-5 space-y-4 text-center">
          <h2 className="text-base font-bold text-[var(--ink)]">
            {lang === 'zh' ? '输入电脑端 6 位配对 PIN' : 'Enter 6-Digit Pairing PIN'}
          </h2>
          <input
            type="text"
            inputMode="numeric"
            maxLength={6}
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="000000"
            className="mx-auto block w-48 rounded-2xl border border-[var(--line-strong)] bg-[var(--paper)] py-3 text-center font-mono text-2xl font-bold tracking-[0.3em] text-[var(--ink)]"
          />
          <button
            type="button"
            disabled={pairing || pinInput.length !== 6}
            onClick={() => void handlePair()}
            className="w-full rounded-2xl bg-[var(--solid)] py-3 text-sm font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
          >
            {pairing ? <Loader2 className="inline size-4 animate-spin mr-1.5" /> : null}
            <span>{lang === 'zh' ? '配对并下载离线复习包' : 'Pair & Download Snapshot'}</span>
          </button>
        </section>
      ) : loading && !snapshot ? (
        <div className="flex items-center justify-center py-20 text-xs text-[var(--mute)]">
          <Loader2 className="size-5 animate-spin mr-2" />
          <span>{lang === 'zh' ? '载入口袋复习包...' : 'Loading snapshot...'}</span>
        </div>
      ) : !snapshot ? (
        <div className="surface-card rounded-2xl p-6 flex flex-col items-center gap-3 text-center text-xs text-[var(--mute)]">
          <EmptyIllustration src={EMPTY_ASSETS.desk} size="sm" />
          <p>{lang === 'zh' ? '暂未拉取离线快照，请点击右上「同步」获取本课复习包。' : 'Tap Sync to fetch this course snapshot.'}</p>
        </div>
      ) : tab === 't0' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[var(--ink)]">
              {lang === 'zh' ? `今日 T0 原题 (${activeT0List.length})` : `T0 Questions (${activeT0List.length})`}
            </span>
            <button
              type="button"
              onClick={() => setOnlyRed((v) => !v)}
              className={cn(
                'inline-flex min-h-[44px] items-center rounded-full border px-3.5 text-[11px] font-semibold cursor-pointer',
                onlyRed ? 'cc-badge-danger border-transparent' : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]',
              )}
            >
              {lang === 'zh' ? `仅看红牌 (${snapshot.red_cards.length})` : `Red (${snapshot.red_cards.length})`}
            </button>
          </div>
          {activeT0List.length === 0 ? (
            <div className="surface-card rounded-2xl p-6 flex flex-col items-center gap-3 text-center text-xs text-[var(--mute)]">
              <EmptyIllustration src={EMPTY_ASSETS.redcardClear} size="sm" />
              <span>{onlyRed ? (lang === 'zh' ? '红牌已清零！' : 'No red cards!') : lang === 'zh' ? '暂无 T0 原题' : 'No T0 questions'}</span>
            </div>
          ) : (
            activeT0List.map((q) => {
              const shown = Boolean(revealedQids[q.qid]);
              return (
                <article key={q.qid} className="surface-card rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="cc-tier-t0 rounded-full px-2 py-0.5 font-mono font-semibold">T0 · Q#{q.qid}</span>
                    {q.red_card ? (
                      <span className="cc-badge-danger inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-semibold">
                        <ShieldAlert className="size-3" />
                        <span>{lang === 'zh' ? '红牌' : 'Red'}</span>
                      </span>
                    ) : null}
                  </div>
                  <div className="text-sm leading-relaxed text-[var(--ink)]">
                    <StreamMarkdown content={q.stem} lang={lang} />
                    {q.options ? <div className="mt-2 text-xs text-[var(--mute)] whitespace-pre-wrap">{q.options}</div> : null}
                  </div>
                  {!shown ? (
                    <button
                      type="button"
                      onClick={() => {
                        setRevealedQids((p) => ({ ...p, [q.qid]: true }));
                        playSound('flip');
                      }}
                      className="w-full rounded-xl bg-[var(--tint)] py-2.5 text-xs font-semibold text-[var(--accent)] cursor-pointer"
                    >
                      {lang === 'zh' ? '先思考再点开参考答案' : 'Tap to reveal answer'}
                    </button>
                  ) : (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-[var(--good)]/35 bg-[var(--good-tint)]/40 p-3 text-xs space-y-1">
                        <div className="font-bold text-[var(--good)]">{q.answer || '—'}</div>
                        {q.analysis ? <div className="text-[var(--ink)] leading-relaxed">{q.analysis}</div> : null}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => void recordT0Attempt(q.qid, false, true)}
                          className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-tint)]/60 py-2.5 text-xs font-semibold text-[var(--danger)] cursor-pointer"
                        >
                          {lang === 'zh' ? '做错/偷看 (红牌)' : 'Missed / Peeked'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void recordT0Attempt(q.qid, true, false)}
                          className="cc-badge-good rounded-xl py-2.5 text-xs font-semibold cursor-pointer inline-flex items-center justify-center gap-1"
                        >
                          <CheckCircle2 className="size-3.5" />
                          <span>{lang === 'zh' ? '闭卷独立做对' : 'Passed Solo'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      ) : tab === 'cloze' ? (
        <div className="space-y-3">
          {snapshot.clozes.length === 0 ? (
            <div className="surface-card rounded-2xl p-6 text-center text-xs text-[var(--mute)]">
              {lang === 'zh' ? '暂无挖空卡片' : 'No cloze cards'}
            </div>
          ) : (
            snapshot.clozes.map((c, idx) => {
              const shown = Boolean(clozeRevealed[idx]);
              return (
                <article key={idx} className="surface-card rounded-2xl p-4 space-y-3">
                  <div className="text-sm font-medium text-[var(--ink)] whitespace-pre-wrap leading-relaxed">
                    {c.front}
                  </div>
                  {!shown ? (
                    <button
                      type="button"
                      onClick={() => {
                        setClozeRevealed((p) => ({ ...p, [idx]: true }));
                        playSound('flip');
                      }}
                      className="cc-cloze-capsule w-full py-2.5"
                    >
                      {lang === 'zh' ? '点击揭晓答案要点' : 'Reveal answer'}
                    </button>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="rounded-xl border border-[var(--good)]/35 bg-[var(--good-tint)]/45 p-3 text-xs text-[var(--ink)] whitespace-pre-wrap">
                        {c.back}
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {c.card_id !== undefined
                          ? ([1, 2, 3, 4] as const).map((lv) => (
                              <button
                                key={lv}
                                type="button"
                                onClick={() => void recordCardReview(c.card_id!, lv)}
                                className={cn(
                                  'rounded-xl py-2 text-[11px] font-semibold cursor-pointer',
                                  lv === 1 ? 'cc-badge-danger' : lv === 2 ? 'cc-badge-warn' : lv === 3 ? 'bg-[var(--tint)] text-[var(--accent)]' : 'cc-badge-good',
                                )}
                              >
                                {lang === 'zh' ? ['', '再来', '猜对', '困难', '秒懂'][lv] : ['', 'Again', 'Guess', 'Hard', 'Good'][lv]}
                              </button>
                            ))
                          : (
                            <>
                              <button
                                type="button"
                                onClick={() => void recordT0Attempt(c.qid!, false, false)}
                                className="col-span-2 rounded-xl cc-badge-danger py-2 text-xs font-semibold cursor-pointer"
                              >
                                {lang === 'zh' ? '没记住' : 'Missed'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void recordT0Attempt(c.qid!, true, false)}
                                className="col-span-2 rounded-xl cc-badge-good py-2 text-xs font-semibold cursor-pointer"
                              >
                                {lang === 'zh' ? '闭卷记住' : 'Remembered'}
                              </button>
                            </>
                          )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      ) : tab === 'nodes' ? (
        <div className="space-y-2.5">
          {snapshot.nodes.map((node) => {
            const open = openNodeId === node.concept_id;
            return (
              <article key={node.concept_id} className="surface-card rounded-2xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setOpenNodeId(open ? null : node.concept_id)}
                  className="flex w-full items-center justify-between gap-2 p-4 text-left cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-[var(--ink)]">{node.title}</div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--mute)]">{node.core}</div>
                  </div>
                  <ChevronDown className={cn('size-4 shrink-0 text-[var(--mute)] transition-transform', open && 'rotate-180')} />
                </button>
                {open ? (
                  <div className="border-t border-[var(--line)] px-4 py-3 space-y-2.5 text-xs">
                    {node.summary.length > 0 ? (
                      <ol className="list-decimal pl-4 space-y-1 text-[var(--ink)]">
                        {node.summary.map((s, i) => <li key={i}>{s}</li>)}
                      </ol>
                    ) : null}
                    {node.note ? (
                      <div className="rounded-xl bg-[var(--paper)] p-2.5 whitespace-pre-wrap text-[var(--ink)]">{node.note}</div>
                    ) : null}
                    {node.lenses.map((l) => (
                      <div key={l.lens_id} className="flex items-start gap-2 rounded-xl bg-[var(--paper)] p-2.5">
                        <OpticalBadge src={getLensAsset(l.lens_id)} assetId={l.lens_id} size="sm" />
                        <span className="text-[11px] text-[var(--ink)] leading-relaxed">{l.summary}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : (
        <div className="space-y-3">
          {snapshot.cheatsheet.formulas.map((f, idx) => (
            <article key={idx} className="surface-card rounded-2xl p-3.5 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--mute)]">
                <span className="font-bold text-[var(--ink)]">{f.title}</span>
                <span className="font-mono">{f.cite}</span>
              </div>
              <StreamMarkdown content={f.formula} lang={lang} className="text-xs" />
            </article>
          ))}
          {snapshot.cheatsheet.pitfalls.map((p, idx) => (
            <article key={`pf-${idx}`} className="rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-tint)]/30 p-3.5 space-y-1 text-xs">
              <div className="font-bold text-[var(--danger)]">{p.stem}</div>
              <div className="text-[var(--ink)]">{p.tip}</div>
            </article>
          ))}
        </div>
      )}

      {typeof document !== 'undefined' ? createPortal(dockNode, document.body) : dockNode}
    </div>
  );
}
