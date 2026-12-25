import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  Wifi,
  X,
} from 'lucide-react';
import { extractQrPath } from '@/lib/assets';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import type { Lang } from '@/lib/types';
import { cn, formatClock } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { toast } from '@/components/ui/sonner';

export interface LanPairingDrawerProps {
  open: boolean;
  onClose: () => void;
  lang: Lang;
}

/**
 * Desktop LAN Pairing Secondary Drawer (GET /api/lan/info).
 * Renders QR code as pure React SVG via validated path extraction (zero innerHTML / CSP-safe).
 */
export function LanPairingDrawer({ open, onClose, lang }: LanPairingDrawerProps) {
  const { study } = useWorkspace();
  const lanInfo = useStore(study.lanInfo);
  const home = useStore(study.home);
  const [loading, setLoading] = useState(false);
  const [disabledLan, setDisabledLan] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [pinDeadline, setPinDeadline] = useState<number | null>(null);
  const [pinRemaining, setPinRemaining] = useState<number>(600);

  const loadInfo = async (forceFetch = false) => {
    setDisabledLan(false);
    if (!forceFetch && home?.lan_enabled === false) {
      setDisabledLan(true);
      setPinDeadline(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const info = await study.refreshLanInfo();
      if (info.enabled === false || !info.urls || info.urls.length === 0) {
        setDisabledLan(true);
        setPinDeadline(null);
        return;
      }
      if (info.pin) {
        setPinDeadline(Date.now() + 600_000);
        setPinRemaining(600);
      } else {
        setPinDeadline(null);
      }
    } catch {
      setDisabledLan(true);
      setPinDeadline(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void loadInfo(false);
    else setPinDeadline(null);
  }, [open, home?.lan_enabled]);

  useEffect(() => {
    if (!open || !pinDeadline) return;
    const tick = () => {
      setPinRemaining(Math.max(0, Math.ceil((pinDeadline - Date.now()) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [open, pinDeadline]);

  const qrPath = useMemo(() => extractQrPath(lanInfo?.qr_svg ?? ''), [lanInfo?.qr_svg]);
  const primaryUrl = lanInfo?.urls?.[0] ?? '';
  const isHttps = primaryUrl.startsWith('https://');

  const handleCopy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      playSound('snap');
      toast.success(lang === 'zh' ? '已复制局域网访问地址' : 'Copied LAN URL');
      window.setTimeout(() => setCopiedUrl(null), 1600);
    } catch {
      toast.error(lang === 'zh' ? '复制失败，请手动选中' : 'Copy failed');
    }
  };

  return (
    <VaulDrawerShell
      open={open}
      onClose={onClose}
      overlayId="lan-pairing-drawer"
      testId="lan-pairing-drawer"
      maxWidthClass="max-w-lg"
      panelClassName="pt-20 sm:pt-24"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-5 py-3.5">
        <div className="flex items-center gap-2 min-w-0">
          <Smartphone className="size-4 text-[var(--accent)] shrink-0" />
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold text-[var(--ink)]">
              {lang === 'zh' ? '手机 / 平板口袋配对' : 'Phone / Tablet Pairing'}
            </h2>
            <p className="text-[11px] text-[var(--mute)]">
              {lang === 'zh' ? '零 AI 局域网复习终端 · 仅回环端可见 PIN' : 'Zero-AI pocket review terminal'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={lang === 'zh' ? '关闭配对抽屉' : 'Close'}
          className="inline-flex size-8 items-center justify-center rounded-xl text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-[var(--mute)]">
            <Loader2 className="size-5 animate-spin mr-2" />
            <span>{lang === 'zh' ? '正在读取局域网配对状态...' : 'Loading pairing info...'}</span>
          </div>
        ) : disabledLan || !lanInfo || lanInfo.urls.length === 0 ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/80 p-4 space-y-2">
              <div className="flex items-center gap-2 font-bold text-[var(--ink)]">
                <Terminal className="size-4 text-[var(--accent)]" />
                <span>{lang === 'zh' ? '当前服务未开启局域网监听 (--lan)' : 'LAN mode not enabled'}</span>
              </div>
              <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                {lang === 'zh'
                  ? '默认出于隐私保护仅监听本机回环地址。请在终端使用以下任一命令启动后，再打开本页扫码配对：'
                  : 'For privacy, serve listens on loopback only. Restart with one of these commands:'}
              </p>
              <div className="space-y-2 font-mono text-[11px]">
                <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5 text-[var(--ink)]">
                  <div className="text-[9.5px] font-sans text-[var(--mute)] mb-1">
                    {lang === 'zh' ? '局域网在线直连（HTTP）：' : 'LAN Online Direct (HTTP):'}
                  </div>
                  <code>python -m cram_coach serve --lan</code>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5 text-[var(--ink)]">
                  <div className="text-[9.5px] font-sans text-[var(--mute)] mb-1">
                    {lang === 'zh' ? '完全离线 PWA 安装（受信任 HTTPS 证书）：' : 'Offline PWA (Trusted HTTPS):'}
                  </div>
                  <code>python -m cram_coach serve --lan --cert chain.pem --key key.pem</code>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadInfo(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 font-semibold text-[var(--solid-ink)] cursor-pointer"
            >
              <RefreshCw className="size-3.5" />
              <span>{lang === 'zh' ? '重新检测' : 'Retry'}</span>
            </button>
          </div>
        ) : (
          <>
            {/* Honest Protocol Status Card */}
            <div
              className={cn(
                'rounded-2xl border p-3.5 flex items-start gap-2.5',
                isHttps
                  ? 'border-[var(--good)]/40 bg-[var(--good-tint)]/35'
                  : 'border-[var(--warn)]/40 bg-[var(--warn-tint)]/35',
              )}
            >
              {isHttps ? (
                <ShieldCheck className="size-4 shrink-0 text-[var(--good)] mt-0.5" />
              ) : (
                <Wifi className="size-4 shrink-0 text-[var(--warn)] mt-0.5" />
              )}
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-bold text-[var(--ink)]">
                  {isHttps
                    ? lang === 'zh' ? 'HTTPS 安全离线 PWA 模式' : 'HTTPS Offline-Capable PWA'
                    : lang === 'zh' ? '局域网 HTTP 在线直连模式' : 'LAN HTTP Online Direct'}
                </div>
                <p className="text-[11px] text-[var(--mute)]">
                  {isHttps
                    ? lang === 'zh'
                      ? '手机浏览器可注册 Service Worker，支持添加到主屏幕后断网离线刷题与回流同步。'
                      : 'Supports Service Worker offline caching and home-screen install.'
                    : lang === 'zh'
                      ? '当前为明文 HTTP，仅支持同 Wi-Fi 在线直连与临时配对，无法注册手机离线 Service Worker。若需断网离线使用，请使用 --cert / --key 启动 HTTPS。'
                      : 'Plain HTTP cannot register a mobile Service Worker. Configure HTTPS with --cert / --key for offline PWA.'}
                </p>
              </div>
            </div>

            {/* Step 1: QR Code */}
            <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 flex flex-col items-center gap-3 text-center">
              <div className="text-[11px] font-bold text-[var(--ink)]">
                {lang === 'zh' ? '第 1 步 · 手机/平板扫码打开' : 'Step 1 · Scan QR on Phone/Tablet'}
              </div>
              {qrPath ? (
                <div className="rounded-2xl bg-white p-3 shadow-sm border border-black/10">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 33 33"
                    width={168}
                    height={168}
                    shapeRendering="crispEdges"
                    role="img"
                    aria-label="LAN Pairing QR Code"
                  >
                    <rect width="33" height="33" fill="#ffffff" />
                    <path d={qrPath} fill="#090b10" />
                  </svg>
                </div>
              ) : null}

              <div className="w-full space-y-1.5">
                {lanInfo.urls.map((url) => (
                  <div
                    key={url}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-[11px]"
                  >
                    <span className="truncate text-[var(--ink)]">{url}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(url)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--tint)] px-2 py-1 text-[10px] font-sans font-semibold text-[var(--accent)] cursor-pointer"
                    >
                      {copiedUrl === url ? <Check className="size-3" /> : <Copy className="size-3" />}
                      <span>{copiedUrl === url ? (lang === 'zh' ? '已复制' : 'Copied') : lang === 'zh' ? '复制' : 'Copy'}</span>
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* Step 2: 6-digit PIN */}
            <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-3 text-center">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '第 2 步 · 输入 6 位一次性配对 PIN' : 'Step 2 · Enter 6-Digit PIN'}
                </span>
                {lanInfo.pin ? (
                  <span className="font-mono text-[var(--accent)] font-semibold cc-tabular">
                    {formatClock(pinRemaining)}
                  </span>
                ) : null}
              </div>

              {lanInfo.pin && pinRemaining > 0 ? (
                <div className="flex justify-center gap-2" data-testid="lan-pin-digits">
                  {lanInfo.pin.split('').map((digit, i) => (
                    <span
                      key={i}
                      className="flex h-12 w-10 items-center justify-center rounded-xl border border-[var(--accent)]/40 bg-[var(--tint)]/55 font-mono text-2xl font-bold text-[var(--ink)] cc-tabular"
                    >
                      {digit}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--warn)]/40 bg-[var(--warn-tint)]/40 p-3 text-[11px] text-[var(--warn)]">
                  {lang === 'zh'
                    ? 'PIN 已过期或已完成单次配对（限 5 次尝试）。如需重新配对请重启服务。'
                    : 'PIN expired or already used. Restart server to issue a new PIN.'}
                </div>
              )}

              <p className="text-[10.5px] text-[var(--mute)]">
                {lang === 'zh'
                  ? '设备端零 AI、零 API Key，仅同步 T0 原题、挖空卡、图谱精华与急救表。'
                  : 'Mobile device runs zero AI and syncs compact snapshots only.'}
              </p>
            </section>
          </>
        )}
      </div>
    </VaulDrawerShell>
  );
}
