import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, Database, Loader2, Smartphone } from 'lucide-react';
import { apiPost, startDoctorJob } from '@/lib/api';
import type { DoctorResult, Lang, ModelJobResult, SettingsConfig } from '@/lib/types';
import { playSound } from '@/lib/prismSound';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { toast } from '@/components/ui/sonner';
import { ConnectionOptions, copyCommand, type ProbeScope } from './preferences/ConnectionOptions';
import { PrivacyOptions, RoleOptions } from './preferences/ModelRoutes';
import { changedSettings, CLI_NAMES, sameEndpoint, validEndpoint } from './preferences/modelPrivacy';
import { Panel, SectionTitle } from './preferences/Panel';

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

  return (
    <section className="nw-form-card">
      <SectionTitle action={
        <button type="button" disabled={checking} onClick={checkUpdate} className="nw-form-button">
          {checking ? (zh ? '正在检查…' : 'Checking…') : (zh ? '检查新版本' : 'Check for updates')}
        </button>
      }>
        NaiWa Coach {version}
      </SectionTitle>
      <div role="status" className="nw-form-help">
        {error || (result?.message && (zh ? result.message : 'Could not get release information from GitHub.')) || (result?.has_update ? (
          <div className="nw-form-stack">
            <div className="nw-form-actions">
              <strong>{zh ? '发现新版本' : 'Update available'} {result.latest_version}</strong>
              <a href={result.release_url} target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] underline">
                GitHub Releases ↗
              </a>
              <button type="button" className="nw-form-button"
                onClick={() => copyCommand(result.upgrade_cmd, zh ? '已复制升级命令' : 'Upgrade command copied', lang)}>
                {zh ? '复制升级命令' : 'Copy upgrade command'}
              </button>
            </div>
            <code className="block select-all">{result.upgrade_cmd}</code>
          </div>
        ) : result ? (zh ? '已是最新版本' : 'You’re up to date')
          : (zh ? '仅在点击检查时连接 GitHub。' : 'Contacts GitHub only when you check.'))}
      </div>
    </section>
  );
}

type SettingsTab = 'privacy' | 'roles' | 'connections' | 'general';

export function SettingsDrawer({
  open, onClose, settings, doctor, onDoctorUpdate, onSettingsUpdated, onRunAsyncJob,
  onReplayOnboarding, onOpenLanPairing, onOpenLibrary, lang,
}: {
  open: boolean;
  onClose: () => void;
  settings: SettingsConfig | null;
  doctor: DoctorResult | null;
  onDoctorUpdate: (res: DoctorResult) => void;
  onSettingsUpdated: (s: SettingsConfig) => void;
  onRunAsyncJob: <T>(
    task: string, params: Record<string, unknown>, label: string, onDone?: (result: T) => void,
  ) => Promise<T | null>;
  onReplayOnboarding?: () => void;
  onOpenLanPairing?: () => void;
  onOpenLibrary?: () => void;
  lang: Lang;
}) {
  const zh = lang === 'zh';
  const [tab, setTab] = useState<SettingsTab>('privacy');
  const [draft, setDraft] = useState<SettingsConfig | null>(settings);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [probing, setProbing] = useState<ProbeScope | null>(null);
  const [pendingReport, setPendingReport] = useState<DoctorResult | null>(null);
  const [error, setError] = useState('');
  const probeController = useRef<AbortController | null>(null);

  useEffect(() => {
    setTab('privacy');
    setError('');
    return () => { probeController.current?.abort(); };
  }, [open]);

  useEffect(() => {
    setDraft(settings);
    setApiKey('');
    setClearKey(false);
    setProbing(null);
    setPendingReport(null);
    return () => { probeController.current?.abort(); };
  }, [open, settings]);

  if (!draft || !settings) return null;

  const report = pendingReport ?? doctor;
  const hasKey = !clearKey && (!!apiKey || (settings.has_api_key && sameEndpoint(draft.base_url, settings.base_url)));
  const dirty = !!apiKey || clearKey || !!Object.keys(changedSettings(settings, draft)).length;
  const disabled = !!probing || saving || testing;

  const invalidate = (provider: string) => {
    const next = { ...report };
    delete next[provider];
    delete next.recommendation;
    setPendingReport(next);
  };

  const update = (changes: Partial<SettingsConfig>) => {
    setError('');
    if (changes.base_url !== undefined && !sameEndpoint(changes.base_url, draft.base_url)) {
      // Unsaved keys are scoped to the endpoint shown when they were entered.
      setApiKey('');
      setClearKey(false);
      invalidate('openai');
    }
    if (changes.local_url !== undefined && !sameEndpoint(changes.local_url, draft.local_url)) invalidate('ollama');
    for (const name of CLI_NAMES) {
      const key = `${name}_path` as const;
      if (changes[key] !== undefined && changes[key] !== draft[key]) invalidate(name);
    }
    setDraft({ ...draft, ...changes });
  };

  const save = async (next: SettingsConfig) => {
    if (disabled) return;
    const fail = (page: SettingsTab, message: string) => { setTab(page); setError(message); };
    if (next.embedding_provider === 'openai' && !next.embedding_model?.trim()) {
      return fail('privacy', zh ? '请填写外部嵌入模型名称，或选择本机检索。' : 'Enter the embedding model ID or select local search.');
    }
    if (!validEndpoint(next.local_url, true) || !validEndpoint(next.base_url)) {
      return fail('connections', zh ? '请检查地址。本机服务只允许回环地址，远程服务需要 HTTPS。'
        : 'Check both URLs. Local services require loopback. Remote services require HTTPS.');
    }
    if (!Number.isInteger(next.timeout) || next.timeout < 1 || next.timeout > 900 ||
        !Number.isInteger(next.context_limit) || next.context_limit < 1 || next.context_limit > 200000) {
      return fail('roles', zh ? '字符上限和超时需填写范围内的整数。' : 'Enter whole numbers within the request limits.');
    }
    setSaving(true);
    setError('');
    try {
      const values = changedSettings(settings, next);
      const updated = await apiPost<SettingsConfig>('save', {
        values,
        ...(clearKey || apiKey ? { api_key: clearKey ? '' : apiKey, api_key_url: next.base_url } : {}),
      });
      if (pendingReport) onDoctorUpdate(pendingReport);
      setDraft(updated);
      setApiKey('');
      setClearKey(false);
      onSettingsUpdated(updated);
      playSound('snap');
      const override = Object.entries(values).some(([k, v]) => updated[k as keyof SettingsConfig] !== v);
      if (override || (clearKey && updated.has_api_key) || (apiKey && !updated.has_api_key)) {
        toast.warning(zh ? '部分设置受环境变量或模型命名规则影响，页面已显示实际生效值。'
          : 'The environment or model naming rules changed some settings. Effective values are shown.');
      } else {
        toast.success(zh ? '设置已保存' : 'Settings saved');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('API endpoint changed.')) {
        setApiKey('');
        fail('connections', zh ? '服务地址已被其他窗口或环境变量更改。密钥未保存，请刷新页面后核对地址。' : message);
      } else setError(message);
    } finally {
      setSaving(false);
    }
  };

  const probe = async (scope: ProbeScope) => {
    if (disabled) return;
    const controller = new AbortController();
    probeController.current = controller;
    setProbing(scope);
    setError('');
    const complete = (message?: string) => {
      if (controller.signal.aborted) return;
      setProbing(null);
      if (message) setError(message);
      probeController.current = null;
    };
    try {
      await startDoctorJob<DoctorResult>({
        onDone: res => {
          if (controller.signal.aborted) return;
          const merged = scope === 'openai' ? { ...report, openai: res.openai } : res;
          if (scope === 'openai') delete merged.recommendation;
          if (dirty) setPendingReport(merged);
          else {
            setPendingReport(null);
            onDoctorUpdate(merged);
          }
          complete();
          toast.info(zh ? '已更新检测结果' : 'Detection results updated');
        },
        onCancelled: () => complete(),
        onError: err => complete(err.message),
      }, { signal: controller.signal }, {
        scope: scope === 'openai' ? 'openai' : 'all',
        base_url: scope === 'local' ? settings.base_url : draft.base_url,
        cli_paths: scope === 'openai' ? undefined : Object.fromEntries(CLI_NAMES.map(name => [name, draft[`${name}_path`]])),
        ...(scope === 'local' ? { api_key: '' } : apiKey ? { api_key: apiKey } : {}),
      });
    } catch (err) {
      complete(err instanceof Error ? err.message : String(err));
    }
  };

  const testProvider = async (tier: 'test' | 'test_light') => {
    if (disabled || dirty) return;
    setTesting(true);
    try {
      const res = await onRunAsyncJob<ModelJobResult>(tier, {}, tier === 'test'
        ? (zh ? '测试主模型' : 'Testing core model') : (zh ? '测试轻量模型' : 'Testing light model'));
      if (!res) return;
      if (res.error || res.warning) toast.warning(res.error || res.warning || '');
      else if (res.provider === 'offline') toast.info(zh ? '当前模型已关闭，未发起模型请求。' : 'This model is off. No request sent.');
      else toast.success(zh ? `${res.provider} 连接成功` : `Connected to ${res.provider}`);
    } finally {
      setTesting(false);
    }
  };

  const common = { draft, saved: settings, report, update, lang };
  const close = () => { if (!saving) onClose(); };
  const actions = [
    { id: 'library', label: zh ? '课程与时间机器' : 'Courses & backups', open: onOpenLibrary, Icon: Database },
    { id: 'lan-pair', label: zh ? '手机和平板配对' : 'Pair a phone or tablet', open: onOpenLanPairing, Icon: Smartphone },
    { id: 'replay-onboarding', label: zh ? '重新查看使用引导' : 'Replay onboarding', open: onReplayOnboarding, Icon: BookOpen },
  ];
  return (
    <VaulDrawerShell open={open} onClose={close} overlayId="settings-drawer" testId="settings-drawer"
      maxWidthClass="max-w-[640px]" panelClassName="nw-form">
      <Panel<SettingsTab> name="settings" title={zh ? '设置' : 'Settings'} lang={lang}
        tabs={[
          { id: 'privacy', label: zh ? '模型与隐私' : 'Models & privacy', compact: 'Models' },
          { id: 'roles', label: zh ? '角色与预算' : 'Roles & limits', compact: 'Roles' },
          { id: 'connections', label: zh ? '连接' : 'Connections', compact: 'Connect' },
          { id: 'general', label: zh ? '通用' : 'General' },
        ]}
        active={tab} onTab={setTab} onClose={close} locked={saving}
        footer={<>
          {error && <div role="alert" className="nw-form-note danger w-full">{error}</div>}
          <span role="status" className="nw-form-change">
            {probing ? (zh ? '检测中…' : 'Detecting…') : testing ? (zh ? '测试中…' : 'Testing…')
              : dirty ? (zh ? '尚未保存' : 'Unsaved changes') : ''}
          </span>
          <button type="button" className="nw-form-button" disabled={saving} onClick={close}>
            {dirty ? (zh ? '放弃修改' : 'Discard') : (zh ? '关闭' : 'Close')}
          </button>
          <button type="button" className="nw-form-button primary" data-testid="settings-save-btn"
            disabled={disabled || !dirty} onClick={() => save(draft)}>
            {saving && <Loader2 size={16} className="animate-spin" />}{zh ? '保存设置' : 'Save'}
          </button>
        </>}>
        <fieldset disabled={disabled} className="nw-form-config">
          {tab === 'privacy' && <PrivacyOptions {...common} hasKey={hasKey} onConnections={() => setTab('connections')} />}
          {tab === 'roles' && <RoleOptions {...common} />}
          {tab === 'connections' && <ConnectionOptions {...common}
            disabled={disabled} probing={probing} dirty={dirty} apiKey={apiKey} hasKey={hasKey} clearKey={clearKey}
            setKey={(key, clear) => {
              setApiKey(key);
              setClearKey(!!clear);
              invalidate('openai');
              setError('');
            }}
            onProbe={probe} onBind={values => save({ ...draft, ...values })} onTest={testProvider} />}
          {tab === 'general' && (
            <>
              <section className="nw-form-card nw-form-list">
                {actions.map(({ id, label, open: go, Icon }) => go && (
                  <div className="nw-form-row" key={id}>
                    <h3><Icon aria-hidden size={17} />{label}</h3>
                    <button type="button" className="nw-form-button" data-testid={`settings-${id}-btn`}
                      aria-label={label} disabled={dirty} onClick={() => { close(); go(); }}>
                      {zh ? '打开' : 'Open'}<ArrowUpRight size={15} aria-hidden />
                    </button>
                  </div>
                ))}
                {dirty && <p className="nw-form-help">{zh ? '请先保存改动。' : 'Save your changes first.'}</p>}
              </section>
              <VersionSection version={draft.current_version} lang={lang} />
            </>
          )}
        </fieldset>
      </Panel>
    </VaulDrawerShell>
  );
}
