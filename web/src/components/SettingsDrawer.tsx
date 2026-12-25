import { useEffect, useRef, useState } from 'react';
import {
  Copy,
  Eye,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  Stethoscope,
  Zap,
  X,
} from 'lucide-react';
import { apiPost, startDoctorJob } from '@/lib/api';
import { MODEL_ROLE_META } from '@/lib/i18n';
import type { DoctorResult, DoctorRole, Lang, ModelJobResult, SettingsConfig } from '@/lib/types';
import { cn } from '@/lib/utils';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { playSound } from '@/lib/prismSound';
import { AIContextMeter } from '@/components/ui/AIContextMeter';
import { HelpPopover } from '@/components/ui/HelpPopover';
import { toast } from '@/components/ui/sonner';

const PROVIDERS = [
  { id: 'offline', zh: '离线本地（不外发）', en: 'Offline (Local Only)' },
  { id: 'local', zh: '本机兼容接口 (Ollama)', en: 'Local OpenAI-Compatible (Ollama)' },
  { id: 'openai', zh: 'OpenAI / 兼容 API', en: 'OpenAI / Compatible API' },
  { id: 'doubao', zh: '豆包 CLI', en: 'Doubao CLI' },
  { id: 'claude', zh: 'Claude Code CLI', en: 'Claude Code CLI' },
  { id: 'codex', zh: 'Codex CLI', en: 'Codex CLI' },
  { id: 'agy', zh: 'Antigravity (agy) CLI', en: 'Antigravity (agy) CLI' },
  { id: 'cli', zh: '自定义 CLI', en: 'Custom CLI' },
] as const;

const CLI_NAMES = ['codex', 'claude', 'agy', 'doubao'] as const;
const INSTALL_URLS: Record<string, string> = {
  ollama: 'https://ollama.com/download',
  codex: 'https://github.com/openai/codex',
  claude: 'https://code.claude.com/docs/en/quickstart',
  agy: 'https://antigravity.google/product/antigravity-cli/',
  doubao: 'https://www.doubao.com/work/docs/zh-cn/doubao-cli',
};

const isEmbedding = (id: string) => /embed|rerank|^bge-/i.test(id);

async function copyCommand(command: string, success: string, lang: Lang) {
  try {
    await navigator.clipboard.writeText(command);
    toast.success(success);
  } catch {
    toast.error(lang === 'zh' ? '无法访问剪贴板，请手动复制命令。' : 'Select and copy the command manually.');
  }
}

function LoginHint({ command, lang }: { command?: string; lang: Lang }) {
  const zh = lang === 'zh';
  const label = zh ? '复制登录命令' : 'Copy sign-in command';
  return (
    <p className="text-[11px] leading-relaxed text-[var(--mute)]">
      {command ? (
        <>
          {zh ? '请先在终端运行 ' : 'Run '}
          <button
            type="button"
            title={label}
            aria-label={`${label} ${command}`}
            onClick={() => copyCommand(command, zh ? '已复制登录命令' : 'Sign-in command copied', lang)}
            className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--paper)] px-1.5 py-0.5 align-middle text-[var(--ink)] hover:border-[var(--accent)]"
          >
            <code className="select-all break-all">{command}</code>
            <Copy className="size-3 shrink-0" aria-hidden="true" />
          </button>
          {zh ? ' 登录，完成后重新检测。' : ' in your terminal to sign in, then run detection again.'}
        </>
      ) : zh ? '请先在终端登录，完成后重新检测。' : 'Sign in from your terminal, then run detection again.'}
    </p>
  );
}

interface UpdateResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_url: string;
  upgrade_cmd: string;
  message?: string;
}

function VersionSection({ version, lang }: { version: string; lang: Lang }) {
  const zh = lang === 'zh';
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<UpdateResult | null>(null);
  const [error, setError] = useState('');

  async function checkUpdate() {
    setChecking(true);
    setResult(null);
    setError('');
    try {
      setResult(await apiPost<UpdateResult>('check_update'));
    } catch {
      setError(zh ? '暂时无法检查新版本，请稍后再试。' : 'Update check unavailable. Try again later.');
    } finally {
      setChecking(false);
    }
  }

  const button = 'rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] hover:border-[var(--accent)] disabled:opacity-60';
  return (
    <section className="space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3.5 text-[var(--ink)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          {zh ? '版本与更新' : 'Version & updates'}
          <span className="ml-2 font-mono font-normal text-[var(--mute)]">{version}</span>
        </h3>
        <button type="button" disabled={checking} onClick={checkUpdate} className={button}>
          {checking ? (zh ? '正在检查…' : 'Checking…') : (zh ? '检查新版本' : 'Check for updates')}
        </button>
      </div>
      <div role="status" className="text-[11px] text-[var(--mute)]">
        {error || result?.message || (result?.has_update ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-[var(--ink)]">{zh ? '发现新版本' : 'Update available'} {result.latest_version}</strong>
              <a href={result.release_url} target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] hover:underline">
                {zh ? '前往 GitHub Releases ↗' : 'View GitHub Releases ↗'}
              </a>
              <button type="button" className={button}
                onClick={() => copyCommand(result.upgrade_cmd, zh ? '已复制升级命令' : 'Upgrade command copied', lang)}>
                {zh ? '复制升级命令' : 'Copy upgrade command'}
              </button>
            </div>
            <code className="block select-all break-all">{result.upgrade_cmd}</code>
          </div>
        ) : result ? (zh ? '已是最新版本' : 'You’re up to date')
          : (zh ? '仅在点击检查时连接 GitHub。' : 'Contacts GitHub only when you check.'))}
      </div>
    </section>
  );
}

export function SettingsDrawer({
  open,
  onClose,
  settings,
  doctor: savedDoctor,
  onDoctorUpdate,
  onSettingsUpdated,
  onRunAsyncJob,
  onReplayOnboarding,
  onOpenLanPairing,
  lang,
}: {
  open: boolean;
  onClose: () => void;
  settings: SettingsConfig | null;
  doctor: DoctorResult | null;
  onDoctorUpdate: (res: DoctorResult) => void;
  onSettingsUpdated: (s: SettingsConfig) => void;
  onRunAsyncJob: <T>(
    task: string,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onReplayOnboarding?: () => void;
  onOpenLanPairing?: () => void;
  lang: Lang;
}) {
  const [draft, setDraft] = useState<SettingsConfig | null>(settings);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [doctorRunning, setDoctorRunning] = useState(false);

  // Keep results for unsaved endpoints scoped to this drawer session.
  const [pendingReport, setPendingReport] = useState<DoctorResult | null>(null);
  const session = useRef(0);
  const doctor = pendingReport ?? savedDoctor;
  const recommendation = doctor?.recommendation;
  const pathsChanged = CLI_NAMES.some(name => draft?.[`${name}_path`] !== settings?.[`${name}_path`]);
  const apiChanged = Boolean(apiKeyInput || draft?.base_url !== settings?.base_url);
  const needsSave = pathsChanged || (apiChanged && recommendation?.available && (
    recommendation.values.core === 'openai' ||
    MODEL_ROLE_META.some(({ providerKey }) => recommendation.values[providerKey] === 'openai')
  ));

  const invalidateProvider = (provider: string) => {
    const next = { ...doctor };
    delete next[provider];
    delete next.recommendation;
    setPendingReport(next);
  };

  useEffect(() => {
    session.current++;
    setDoctorRunning(false);
    setPendingReport(null);
    setApiKeyInput('');
    if (open && settings) {
      setDraft(settings);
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
          core_effort: draft.core_effort ?? '',
          core_model: draft.core_model,
          light_effort: draft.light_effort ?? '',
          light_model: draft.light_model,
          index_provider: draft.index_provider ?? '',
          index_effort: draft.index_effort ?? '',
          index_model: draft.index_model ?? '',
          reasoning_provider: draft.reasoning_provider ?? '',
          reasoning_effort: draft.reasoning_effort ?? '',
          reasoning_model: draft.reasoning_model ?? '',
          vision_provider: draft.vision_provider ?? '',
          vision_effort: draft.vision_effort ?? '',
          vision_model: draft.vision_model ?? '',
          auxiliary_provider: draft.auxiliary_provider ?? '',
          auxiliary_effort: draft.auxiliary_effort ?? '',
          auxiliary_model: draft.auxiliary_model ?? '',
          base_url: draft.base_url,
          local_url: draft.local_url,
          codex_path: draft.codex_path,
          claude_path: draft.claude_path,
          agy_path: draft.agy_path,
          doubao_path: draft.doubao_path,
          timeout: draft.timeout,
          context_limit: draft.context_limit,
          vision: Boolean(draft.vision),
        },
      };
      if (apiKeyInput !== '') {
        payload.api_key = apiKeyInput;
      }
      const updated = await apiPost<SettingsConfig>('save', payload);
      if (pendingReport) onDoctorUpdate(pendingReport);
      setDraft(updated);
      onSettingsUpdated(updated);
      setApiKeyInput('');
      playSound('snap');
      toast.success(lang === 'zh' ? '模型与视觉配置已保存' : 'Settings saved');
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
      const next = { ...savedDoctor };
      delete next.openai;
      delete next.recommendation;
      onDoctorUpdate(next);
      onSettingsUpdated(updated);
      setDraft(updated);
      toast.success(lang === 'zh' ? '已清除保存的 API Key' : 'Cleared saved API key');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRunDoctor = async (scope: 'all' | 'openai') => {
    if (!draft) return;
    const current = session.current;
    setDoctorRunning(true);
    try {
      await startDoctorJob<DoctorResult>({
        onDone: (res) => {
          if (session.current !== current) return;
          const report = scope === 'all' ? res : { ...doctor, openai: res.openai };
          if (scope === 'openai') delete report.recommendation;
          if (apiChanged || pathsChanged) setPendingReport(report);
          else {
            setPendingReport(null);
            onDoctorUpdate(report);
          }
          setDoctorRunning(false);
          playSound('glint');
        },
        onCancelled: () => { if (session.current === current) setDoctorRunning(false); },
        onError: (err) => {
          if (session.current !== current) return;
          toast.error(err.message);
          setDoctorRunning(false);
        },
      }, undefined, {
        scope,
        base_url: draft.base_url,
        cli_paths: scope === 'all'
          ? Object.fromEntries(CLI_NAMES.map(name => [name, draft[`${name}_path`]]))
          : undefined,
        ...(apiKeyInput ? { api_key: apiKeyInput } : {}),
      });
    } catch (err) {
      if (session.current !== current) return;
      toast.error(err instanceof Error ? err.message : String(err));
      setDoctorRunning(false);
    }
  };

  const handleTestProvider = (tier: 'test' | 'test_light') => {
    onRunAsyncJob<ModelJobResult>(
      tier,
      {},
      tier === 'test'
        ? lang === 'zh' ? '正在测试主模型连通性...' : 'Testing core model...'
        : lang === 'zh' ? '正在测试轻量模型连通性...' : 'Testing light model...',
      (res) => {
        if (res.error) toast.error(res.error);
        else if (res.provider === 'offline')
          toast.info(lang === 'zh' ? '当前为离线模式（未发往远端）' : 'Offline mode active');
        else toast.success(`${res.provider}: ${res.text || 'OK'}`);
      },
    );
  };

  const modelFields = (role: 'core' | 'light' | DoctorRole, label: string) => {
    if (!draft) return null;
    const tier = role === 'core' || role === 'light';
    const provider = tier ? draft[role] : draft[`${role}_provider`] || draft.core;
    const info = doctor?.[provider === 'local' ? 'ollama' : provider];
    const modelKey = `${role}_model` as const;
    const effortKey = `${role}_effort` as const;
    const fallback = (!tier && provider === draft.core && draft.core_model) || info?.default_model;
    const model = draft[modelKey] || fallback;
    const detail = info?.model_details?.find((item) => item.id === model ||
      (model && item.effort_models && Object.values(item.effort_models).includes(model)));
    const variants = detail?.effort_models;
    const saved = provider === 'agy' && !detail && model && model === settings?.[modelKey]
      ? /^(.*)-(low|medium|high|xhigh)$/.exec(model) : null;
    const displayModel = variants ? detail.id : saved?.[1];
    const savedLevel = variants ? Object.keys(variants).find(level => variants[level] === model) : saved?.[2];
    const inherited = !tier && !draft[modelKey] && provider === draft.core ? draft.core_effort : '';
    const effort = draft[effortKey] || savedLevel || inherited || '';
    const levels = saved ? [saved[2]] : detail?.effort_levels ?? (provider === 'agy' && info?.models?.length
      ? [] : info?.effort_levels ?? (effort ? [effort] : []));
    const unsupported = provider === 'offline' || (detail ?? info)?.supports_effort === false;
    const field = 'w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1.5 text-[11px] text-[var(--ink)] disabled:opacity-60';
    return (
      <div className="min-w-0 space-y-1.5">
        <label className="block space-y-1">
          {tier && <span className="text-[var(--mute)]">{label}</span>}
          <input
            aria-label={modelKey}
            type="text"
            list={`models-${role}`}
            value={draft[modelKey] ? displayModel ?? draft[modelKey] : ''}
            onChange={(e) => setDraft({ ...draft, [modelKey]: e.target.value, [effortKey]: '' })}
            placeholder={(displayModel ?? fallback) || (lang === 'zh' ? '选择或输入模型名' : 'Choose or enter model ID')}
            className={cn(field, 'font-mono')}
          />
        </label>
        <datalist id={`models-${role}`}>
          {info?.models?.filter(id => provider !== 'local' || !isEmbedding(id)).map((id) => <option key={id} value={id} />)}
        </datalist>
        <label className="flex items-center gap-1.5">
          <span className="shrink-0 text-[10px] text-[var(--mute)]">{lang === 'zh' ? '思考强度' : 'Effort'}</span>
          <select
            aria-label={effortKey}
            className={field}
            disabled={unsupported || !levels.length || !!saved}
            value={!unsupported && levels.includes(effort) ? effort : variants ? detail.default_effort : ''}
            onChange={(e) => setDraft({ ...draft,
              ...(variants ? { [modelKey]: detail.id } : {}),
              [effortKey]: e.target.value })}
          >
            {!variants && !saved && <option value="">
              {unsupported ? (lang === 'zh' ? '不支持' : 'N/A')
                : lang === 'zh' ? '自动 / 继承' : 'Auto / inherit'}
            </option>}
            {!unsupported && levels.map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
        </label>
      </div>
    );
  };

  return (
    <VaulDrawerShell
      open={Boolean(open && draft)}
      onClose={onClose}
      overlayId="settings-drawer"
      testId="settings-drawer"
      maxWidthClass="max-w-lg"
      panelClassName="pt-20 sm:pt-24"
    >
      {draft ? (
        <>
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '模型、视觉识图与预算' : 'Models, Vision & Budget'}
                </h2>
                <HelpPopover
                  size="xs"
                  title={lang === 'zh' ? '隔离徽章与字符预算说明' : 'Isolation & Budget'}
                >
                  <p>
                    {lang === 'zh'
                      ? '仅在您手动点击 AI 操作或测试按钮时发起请求。图片仅在显式开启视觉识图并触发 start 任务时提交。'
                      : 'Requests only fire on explicit actions. Images send only when vision is enabled.'}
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

            <div className="cc-settings-body flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* v4 Vision Toggle Card */}
              <div className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--tint)]/35 p-3.5 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                    <Eye className="size-4 text-[var(--accent)]" />
                    <span>{lang === 'zh' ? '启用视觉识图与扫描页 OCR (settings.vision)' : 'Enable Vision & Page OCR'}</span>
                  </div>
                  <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                    {lang === 'zh'
                      ? '仅在手动发起截图解题或扫描页识别时，将图片提交给已配置的多模态模型（local / openai / codex / 配有 image_args 的 cli）。导入不会自动调用视觉请求。'
                      : 'Only sends images on explicit screenshot solve or page OCR actions. Never triggers during import.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(draft.vision)}
                  data-testid="settings-vision-toggle"
                  onClick={() => {
                    playSound('snap');
                    setDraft({ ...draft, vision: !draft.vision });
                  }}
                  className={cn(
                    'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer mt-0.5',
                    draft.vision ? 'bg-[var(--accent)]' : 'bg-[var(--line-strong)]',
                  )}
                >
                  <span
                    className={cn(
                      'inline-block size-4 transform rounded-full bg-white shadow-xs transition-transform',
                      draft.vision ? 'translate-x-6' : 'translate-x-1',
                    )}
                  />
                </button>
              </div>

              {/* Providers */}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '主模型提供方 (Core)' : 'Core Provider'}
                  </span>
                  <select
                    value={draft.core}
                    onChange={(e) => setDraft({ ...draft, core: e.target.value, core_effort: '' })}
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
                    onChange={(e) => setDraft({ ...draft, light: e.target.value, light_effort: '' })}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {lang === 'zh' ? p.zh : p.en}
                      </option>
                    ))}
                  </select>
                </label>

                {modelFields('core', lang === 'zh' ? '主模型名称' : 'Core Model ID')}
                {modelFields('light', lang === 'zh' ? '轻量模型名称' : 'Light Model ID')}
              </div>

              {/* v5 4-Role Model Configuration */}
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '四角色模型分工 (v5)' : '4-Role Model Routing (v5)'}
                  </span>
                  <span className="text-[10px] text-[var(--mute)]">
                    {lang === 'zh' ? '留空继承 Core · offline 单独关闭' : 'Blank inherits core'}
                  </span>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {MODEL_ROLE_META.map((role) => (
                    <div
                      key={role.providerKey}
                      className="rounded-xl border border-[var(--line)]/80 bg-[var(--card)] p-2.5 space-y-1.5"
                    >
                      <div className="font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? role.zh : role.en}
                      </div>
                      <div className="text-[10px] text-[var(--mute)]">
                        {lang === 'zh' ? role.descZh : role.descEn}
                      </div>
                      <select
                        aria-label={role.providerKey}
                        value={draft[role.providerKey] ?? ''}
                        onChange={(e) =>
                          setDraft({ ...draft, [role.providerKey]: e.target.value, [`${role.id}_effort`]: '' })
                        }
                        className="w-full rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-[11px] text-[var(--ink)]"
                      >
                        <option value="">
                          {lang === 'zh' ? `继承 Core (${draft.core})` : `Inherit Core (${draft.core})`}
                        </option>
                        {PROVIDERS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {lang === 'zh' ? p.zh : p.en}
                          </option>
                        ))}
                      </select>
                      {modelFields(role.id, role.modelKey)}
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-[var(--mute)] leading-relaxed">
                  {lang === 'zh'
                    ? '离线降级提示：当任意通道设为 offline 或外部模型不可用时，教学、透镜、分章与阅卷会自动回退到本地结构并显示警告，不会虚构双评意见或外发数据。'
                    : 'Offline fallback: unavailable or offline roles gracefully fall back locally with a warning banner.'}
                </p>
              </div>

              {/* Endpoints & API Key */}
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-[var(--mute)]">OpenAI Base URL</span>
                  <input
                    type="text"
                    value={draft.base_url}
                    disabled={doctorRunning || saving}
                    onChange={(e) => {
                      invalidateProvider('openai');
                      setDraft({ ...draft, base_url: e.target.value });
                    }}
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
                        disabled={doctorRunning || saving}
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
                    disabled={doctorRunning || saving}
                    onChange={(e) => {
                      invalidateProvider('openai');
                      setApiKeyInput(e.target.value);
                    }}
                    placeholder={lang === 'zh' ? '留空保持不变（前端不缓存密钥）' : 'Leave blank to keep existing'}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-xs text-[var(--ink)]"
                  />
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[10px] text-[var(--mute)]">
                      {lang === 'zh' ? '检测仅请求模型列表，临时密钥仅在保存配置时写入。' : 'Probes request only model IDs and metadata. Save settings to store the key.'}
                    </span>
                    <button
                      type="button"
                      disabled={doctorRunning || saving}
                      onClick={() => handleRunDoctor('openai')}
                      className="shrink-0 rounded-lg border border-[var(--line)] px-2 py-1 text-[11px] hover:border-[var(--accent)] disabled:opacity-60"
                    >
                      {lang === 'zh' ? '刷新 API 模型' : 'Refresh API models'}
                    </button>
                  </div>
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
                      { label: lang === 'zh' ? '互动私教默认参考' : 'Tutor ref', chars: 12000 },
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

              {/* Model Detection & Manual Test */}
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '模型检测与连通测试' : 'Model Detection & Manual Test'}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={doctorRunning || saving}
                      onClick={() => handleRunDoctor('all')}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      {doctorRunning ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Stethoscope className="size-3.5 text-[var(--accent)]" />
                      )}
                      <span>{lang === 'zh' ? '一键检测本机 CLI / Ollama 与 API' : 'Detect Local CLIs, Ollama & API'}</span>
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
                    <button
                      type="button"
                      onClick={() => handleTestProvider('test_light')}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      <Zap className="size-3.5 text-[var(--mute)]" />
                      <span>{lang === 'zh' ? '测轻量' : 'Test Light'}</span>
                    </button>
                  </div>
                </div>

                <details className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5">
                  <summary className="cursor-pointer font-medium text-[var(--ink)]">
                    {lang === 'zh' ? '自定义本机 CLI 路径（可选）' : 'Custom local CLI paths (optional)'}
                  </summary>
                  <p className="my-2 text-[11px] leading-relaxed text-[var(--mute)]">
                    {lang === 'zh'
                      ? '填写可信可执行文件的本机绝对路径，留空自动查找。无需保存，直接点击上方「一键检测」即可试用。'
                      : 'Enter the absolute path to a trusted executable or leave blank for automatic discovery. Run detection above before saving.'}
                  </p>
                  <div className="space-y-2">
                    {CLI_NAMES.map(name => (
                      <label key={name} className="flex items-center gap-2">
                        <span className="w-14 shrink-0 uppercase text-[11px] text-[var(--mute)]">{name}</span>
                        <input
                          type="text" spellCheck={false} autoComplete="off"
                          disabled={doctorRunning || saving}
                          value={draft[`${name}_path`] ?? ''}
                          onChange={e => {
                            invalidateProvider(name);
                            setDraft({ ...draft, [`${name}_path`]: e.target.value });
                          }}
                          placeholder={lang === 'zh' ? '自动查找' : 'Auto-detect'}
                          className="min-w-0 flex-1 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1.5 font-mono text-[11px] text-[var(--ink)]"
                        />
                      </label>
                    ))}
                  </div>
                </details>

                {doctor ? (
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(doctor).filter(([name]) => name !== 'recommendation').map(([name, info]) => {
                      const models = info.model_details?.length ? info.model_details : info.models?.map((id) => ({ id, source: 'detected' }));
                      const sandbox = info.security === '只读沙箱';
                      const needsLogin = info.available && info.auth_status === 'unauthenticated';
                      return (
                        <div
                          key={name}
                          className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5 space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold uppercase text-[var(--ink)]">{name}</span>
                            <span
                              className={
                                needsLogin ? 'text-[var(--warn)] font-semibold'
                                : info.available
                                  ? 'text-[var(--good)] font-semibold'
                                  : 'text-[var(--mute)]'
                              }
                            >
                              {needsLogin ? (lang === 'zh' ? '● 需登录' : '● Sign in required')
                                : info.available ? (lang === 'zh' ? '● 就绪' : '● Ready')
                                : info.skipped ? (lang === 'zh' ? '○ 跳过' : '○ Skipped') : '○ N/A'}
                            </span>
                          </div>
                          {needsLogin && <LoginHint command={info.login_command} lang={lang} />}
                          <div className="inline-flex items-center gap-1 text-[11px] text-[var(--mute)]">
                            {sandbox ? (
                              <ShieldCheck className="size-3 text-[var(--good)]" />
                            ) : (
                              <ShieldAlert className="size-3 text-[var(--warn)]" />
                            )}
                            <span>{info.security}</span>
                          </div>
                          {info.effort_levels?.length && !(name === 'agy' && models?.length) ? (
                            <span className="block rounded-md bg-[var(--tint)] px-1.5 py-1 text-[10px] text-[var(--accent)]">
                              {info.effort_levels.join(' · ')}
                            </span>
                          ) : null}
                          {!info.available && !info.skipped && INSTALL_URLS[name] && (
                            <a href={INSTALL_URLS[name]} target="_blank" rel="noopener noreferrer"
                              className="block text-[11px] text-[var(--accent)] hover:underline">
                              {lang === 'zh' ? '前往官网安装 ↗' : 'Install from official site ↗'}
                            </a>
                          )}
                          {info.available && info.models_timeout && (
                            <p role="status" className="text-[11px] leading-relaxed text-[var(--mute)]">
                              {lang === 'zh'
                                ? '网络较慢，暂未获取到模型列表。可留空沿用终端默认模型，或手动填写模型名。'
                                : 'The model list timed out. Leave the field blank to use the CLI default, or enter a model ID.'}
                            </p>
                          )}
                          {info.available && !info.models_timeout && !models?.length && (
                            <p className="text-[11px] leading-relaxed text-[var(--mute)]">
                              {lang === 'zh' ? '暂未获取到模型列表，可在上方手动填写模型名。' : 'No models listed. You can enter a model ID above.'}
                            </p>
                          )}
                          {info.available && models?.length ? (
                            <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
                              {models.map(({ id, source }) => name === 'ollama' && isEmbedding(id) ? (
                                <button key={id} type="button" disabled
                                  className="max-w-full cursor-not-allowed break-all rounded-md border border-[var(--line)] px-1.5 py-1 text-left text-[11px] text-[var(--mute)]">
                                  {id} · {lang === 'zh' ? '嵌入模型' : 'Embedding model'}
                                </button>
                              ) : (
                                <button
                                  key={id}
                                  type="button"
                                  title={lang === 'zh' ? '设为主模型' : 'Use for Core'}
                                  className="max-w-full break-all rounded-md border border-[var(--line)] px-1.5 py-1 text-left text-[11px] hover:border-[var(--accent)]"
                                  onClick={() => setDraft({
                                    ...draft, core: name === 'ollama' ? 'local' : name, core_model: id, core_effort: '',
                                  })}
                                >
                                  {id} {source === 'preset' && <span className="text-[var(--mute)]">{lang === 'zh' ? '预设' : 'Preset'}</span>}
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                    {recommendation?.available ? (
                      <div className="col-span-2 space-y-2 rounded-xl border border-[var(--accent)] bg-[var(--tint)] p-3">
                        {(['index', 'reasoning', 'vision', 'auxiliary'] as const).map((role, i) => {
                          const values = recommendation.values;
                          return (
                            <div key={role} className="flex justify-between gap-3 text-xs">
                              <span>{lang === 'zh' ? ['索引', '推理', '视觉', '辅助阅卷'][i] : role}</span>
                              <strong className="break-all text-right">
                                {[values[`${role}_provider`], values[`${role}_model`] || '—',
                                  values[`${role}_effort`] || (lang === 'zh' ? '自动' : 'Auto')].join(' · ')}
                              </strong>
                            </div>
                          );
                        })}
                        <p className="text-[11px] text-[var(--mute)]">
                          {lang === 'zh' ? '将同步设置主模型，保留视觉开关。CLI 可能联网。' : 'Updates the core model, keeps vision consent. CLIs may go online.'}
                        </p>
                        {needsSave && (
                          <p className="text-[11px] text-[var(--warn)]">
                            {lang === 'zh' ? '请先保存临时配置再绑定。' : 'Save the temporary settings before binding these roles.'}
                          </p>
                        )}
                        <button
                          type="button" disabled={saving || doctorRunning || needsSave} data-testid="doctor-bind"
                          className="rounded-xl bg-[var(--solid)] px-3 py-2 font-semibold text-[var(--solid-ink)] cursor-pointer"
                          onClick={async () => {
                            setSaving(true);
                            try {
                              const updated = await apiPost<SettingsConfig>('save', { values: recommendation.values });
                              setDraft(updated);
                              onSettingsUpdated(updated);
                              toast.success(lang === 'zh' ? '四角色配置已保存' : 'Role assignments saved');
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : String(err));
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          {lang === 'zh' ? '一键绑定四角色' : 'Bind all four roles'}
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <VersionSection version={draft.current_version} lang={lang} />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                {onReplayOnboarding ? (
                  <button
                    type="button"
                    data-testid="settings-replay-onboarding-btn"
                    onClick={() => {
                      onClose();
                      onReplayOnboarding();
                    }}
                    className="rounded-xl border border-[var(--accent)]/40 bg-[var(--tint)]/55 px-3 py-2 text-xs font-semibold text-[var(--accent)] hover:brightness-95 cursor-pointer"
                  >
                    {lang === 'zh' ? '重新查看新手引导' : 'Replay Onboarding'}
                  </button>
                ) : null}
                {onOpenLanPairing ? (
                  <button
                    type="button"
                    data-testid="settings-lan-pair-btn"
                    onClick={() => {
                      onClose();
                      onOpenLanPairing();
                    }}
                    className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    {lang === 'zh' ? '手机/平板配对' : 'LAN Pair'}
                  </button>
                ) : null}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
                >
                  {lang === 'zh' ? '关闭' : 'Close'}
                </button>
                <button
                  type="button"
                  data-testid="settings-save-btn"
                  disabled={doctorRunning || saving}
                  onClick={handleSave}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
                >
                  {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  <span>{lang === 'zh' ? '保存配置' : 'Save Settings'}</span>
                </button>
              </div>
            </div>
        </>
      ) : null}
    </VaulDrawerShell>
  );
}
