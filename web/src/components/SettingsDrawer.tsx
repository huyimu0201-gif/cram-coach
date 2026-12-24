import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  Stethoscope,
  Zap,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost, startDoctorJob } from '@/lib/api';
import type { DoctorResult, Lang, ModelJobResult, SettingsConfig } from '@/lib/types';
import { AIContextMeter } from '@/components/ui/AIContextMeter';
import { HelpPopover } from '@/components/ui/HelpPopover';
import { toast } from '@/components/ui/sonner';

const PROVIDERS = [
  { id: 'offline', zh: '离线本地（不外发）', en: 'Offline (Local Only)' },
  { id: 'local', zh: '本机兼容接口 (Ollama)', en: 'Local OpenAI-Compatible (Ollama)' },
  { id: 'openai', zh: 'OpenAI / 兼容 API', en: 'OpenAI / Compatible API' },
  { id: 'claude', zh: 'Claude Code CLI', en: 'Claude Code CLI' },
  { id: 'codex', zh: 'Codex CLI', en: 'Codex CLI' },
  { id: 'agy', zh: 'Antigravity (agy) CLI', en: 'Antigravity (agy) CLI' },
  { id: 'doubao', zh: '豆包 CLI', en: 'Doubao CLI' },
] as const;

export function SettingsDrawer({
  open,
  onClose,
  settings,
  onSettingsUpdated,
  onRunAsyncJob,
  lang,
}: {
  open: boolean;
  onClose: () => void;
  settings: SettingsConfig | null;
  onSettingsUpdated: (s: SettingsConfig) => void;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone: (result: T) => void,
  ) => Promise<void>;
  lang: Lang;
}) {
  const [draft, setDraft] = useState<SettingsConfig | null>(settings);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [doctor, setDoctor] = useState<DoctorResult | null>(null);
  const [doctorRunning, setDoctorRunning] = useState(false);

  useEffect(() => {
    if (open && settings) {
      setDraft({ ...settings });
      setApiKeyInput('');
    }
  }, [open, settings]);

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        values: {
          core: draft.core,
          light: draft.light,
          core_model: draft.core_model,
          light_model: draft.light_model,
          base_url: draft.base_url,
          local_url: draft.local_url,
          timeout: draft.timeout,
          context_limit: draft.context_limit,
        },
      };
      if (apiKeyInput !== '') {
        payload.api_key = apiKeyInput;
      }
      const updated = await apiPost<SettingsConfig>('save', payload);
      onSettingsUpdated(updated);
      setApiKeyInput('');
      toast.success(lang === 'zh' ? '模型配置已保存' : 'Settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    try {
      const updated = await apiPost<SettingsConfig>('save', { values: {}, api_key: '' });
      onSettingsUpdated(updated);
      setDraft(updated);
      toast.success(lang === 'zh' ? '已清除保存的 API Key' : 'Cleared saved API key');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRunDoctor = async () => {
    setDoctorRunning(true);
    try {
      await startDoctorJob<DoctorResult>({
        onDone: (res) => {
          setDoctor(res);
          setDoctorRunning(false);
        },
        onCancelled: () => setDoctorRunning(false),
        onError: (err) => {
          toast.error(err.message);
          setDoctorRunning(false);
        },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setDoctorRunning(false);
    }
  };

  const handleTestProvider = (tier: 'test' | 'test_light') => {
    onRunAsyncJob<ModelJobResult>(
      tier,
      {},
      tier === 'test'
        ? lang === 'zh'
          ? '正在测试主模型连通性...'
          : 'Testing core model...'
        : lang === 'zh'
          ? '正在测试轻量模型连通性...'
          : 'Testing light model...',
      (res) => {
        if (res.error) toast.error(res.error);
        else if (res.provider === 'offline')
          toast.info(lang === 'zh' ? '当前为离线模式（未发往远端）' : 'Offline mode active');
        else toast.success(`${res.provider}: ${res.text || 'OK'}`);
      },
    );
  };

  return (
    <AnimatePresence>
      {open && draft ? (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-xs" onClick={onClose} />
          <motion.div
            data-testid="settings-drawer"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            className="glass-panel relative z-10 flex h-full w-full max-w-lg flex-col pt-24 sm:pt-28"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '模型与上下文预算' : 'Models & Context Budget'}
                </h2>
                <HelpPopover
                  size="xs"
                  title={lang === 'zh' ? '隔离徽章与字符预算说明' : 'Isolation & Budget'}
                >
                  <p>
                    {lang === 'zh'
                      ? '仅在您手动点击 AI 操作或测试按钮时发起请求。互动私教上下文单次最高 12,000 字符。'
                      : 'Requests only fire on explicit AI actions. Interactive tutor caps context at 12,000 chars.'}
                  </p>
                </HelpPopover>
              </div>
              <button
                type="button"
                data-testid="settings-close-btn"
                aria-label={lang === 'zh' ? '关闭设置' : 'Close settings'}
                onClick={onClose}
                className="inline-flex size-8 items-center justify-center rounded-xl text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Providers */}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '主模型提供方 (Core)' : 'Core Provider'}
                  </span>
                  <select
                    value={draft.core}
                    onChange={(e) => setDraft({ ...draft, core: e.target.value })}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {lang === 'zh' ? p.zh : p.en}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '轻量模型 (Light)' : 'Light Provider'}
                  </span>
                  <select
                    value={draft.light}
                    onChange={(e) => setDraft({ ...draft, light: e.target.value })}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {lang === 'zh' ? p.zh : p.en}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[var(--mute)]">{lang === 'zh' ? '主模型名称' : 'Core Model ID'}</span>
                  <input
                    type="text"
                    value={draft.core_model}
                    onChange={(e) => setDraft({ ...draft, core_model: e.target.value })}
                    placeholder="gpt-4.1-mini / qwen3:8b"
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[var(--mute)]">{lang === 'zh' ? '轻量模型名称' : 'Light Model ID'}</span>
                  <input
                    type="text"
                    value={draft.light_model}
                    onChange={(e) => setDraft({ ...draft, light_model: e.target.value })}
                    placeholder="optional"
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                  />
                </label>
              </div>

              {/* Endpoints & API Key */}
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-[var(--mute)]">OpenAI Base URL</span>
                  <input
                    type="text"
                    value={draft.base_url}
                    onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[var(--mute)]">Local / Ollama URL</span>
                  <input
                    type="text"
                    value={draft.local_url}
                    onChange={(e) => setDraft({ ...draft, local_url: e.target.value })}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                  />
                </label>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--mute)]">
                      API Key ({draft.has_api_key ? (lang === 'zh' ? '已保存' : 'Saved') : lang === 'zh' ? '未设置' : 'Not set'})
                    </span>
                    {draft.has_api_key ? (
                      <button
                        type="button"
                        onClick={handleClearKey}
                        className="text-[11px] text-[var(--danger)] hover:underline cursor-pointer"
                      >
                        {lang === 'zh' ? '清除密钥' : 'Clear key'}
                      </button>
                    ) : null}
                  </div>
                  <input
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={lang === 'zh' ? '留空保持不变（前端不缓存密钥）' : 'Leave blank to keep existing'}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                  />
                </div>
              </div>

              {/* Context Limit & Timeout */}
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '单次字符预算' : 'Context Char Budget'}
                  </span>
                  <AIContextMeter
                    used={Math.min(draft.context_limit, 12000)}
                    limit={Math.max(draft.context_limit, 12000)}
                    breakdown={[
                      { label: lang === 'zh' ? '互动私教上限' : 'Tutor cap', chars: 12000 },
                      { label: lang === 'zh' ? '当前配置上限' : 'Configured cap', chars: draft.context_limit },
                    ]}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[var(--mute)]">{lang === 'zh' ? '字符上限 (1-200000)' : 'Chars (1-200000)'}</span>
                    <input
                      type="number"
                      min={1}
                      max={200000}
                      value={draft.context_limit}
                      onChange={(e) =>
                        setDraft({ ...draft, context_limit: Number(e.target.value) || 12000 })
                      }
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 font-mono text-xs text-[var(--ink)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[var(--mute)]">{lang === 'zh' ? '超时（秒）' : 'Timeout (s)'}</span>
                    <input
                      type="number"
                      min={1}
                      max={900}
                      value={draft.timeout}
                      onChange={(e) => setDraft({ ...draft, timeout: Number(e.target.value) || 180 })}
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 font-mono text-xs text-[var(--ink)]"
                    />
                  </label>
                </div>
              </div>

              {/* CLI Doctor & Manual Test */}
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '本机 CLI 体检与连通测试' : 'CLI Doctor & Manual Test'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={doctorRunning}
                      onClick={handleRunDoctor}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      {doctorRunning ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Stethoscope className="size-3.5 text-[var(--accent)]" />
                      )}
                      <span>{lang === 'zh' ? '检测 CLI' : 'Run Doctor'}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="settings-test-core"
                      onClick={() => handleTestProvider('test')}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--accent)] bg-[var(--tint)] px-2.5 py-1.5 font-semibold text-[var(--accent)] cursor-pointer"
                    >
                      <Zap className="size-3.5" />
                      <span>{lang === 'zh' ? '测主模型' : 'Test Core'}</span>
                    </button>
                  </div>
                </div>

                {doctor ? (
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(doctor).map(([name, info]) => {
                      const sandbox = info.security === '只读沙箱';
                      return (
                        <div
                          key={name}
                          className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5 space-y-1"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold uppercase text-[var(--ink)]">{name}</span>
                            <span
                              className={
                                info.available
                                  ? 'text-[var(--good)] font-semibold'
                                  : 'text-[var(--mute)]'
                              }
                            >
                              {info.available ? '● Ready' : '○ N/A'}
                            </span>
                          </div>
                          <div className="inline-flex items-center gap-1 text-[11px] text-[var(--mute)]">
                            {sandbox ? (
                              <ShieldCheck className="size-3 text-[var(--good)]" />
                            ) : (
                              <ShieldAlert className="size-3 text-[var(--warn)]" />
                            )}
                            <span>{info.security}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] px-5 py-3.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
              >
                {lang === 'zh' ? '关闭' : 'Close'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
              >
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                <span>{lang === 'zh' ? '保存设置' : 'Save'}</span>
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
