import { useEffect, useState } from 'react';
import { Check, Copy, Globe2, Loader2, Monitor, Stethoscope, Zap } from 'lucide-react';
import type { DoctorEntry, DoctorResult, DoctorValues, Lang, SettingsConfig } from '@/lib/types';
import { MODEL_ROLE_META } from '@/lib/i18n';
import { toast } from '@/components/ui/sonner';
import { SectionTitle } from './Panel';
import { CLI_NAMES, isEmbedding, providerName, sameEndpoint, validEndpoint } from './modelPrivacy';

const INSTALL_URLS: Record<string, string> = {
  ollama: 'https://ollama.com/download',
  codex: 'https://github.com/openai/codex',
  claude: 'https://code.claude.com/docs/en/quickstart',
  agy: 'https://antigravity.google/product/antigravity-cli/',
  doubao: 'https://www.doubao.com/work/docs/zh-cn/doubao-cli',
};

export async function copyCommand(command: string, success: string, lang: Lang) {
  try {
    await navigator.clipboard.writeText(command);
    toast.success(success);
  } catch {
    toast.error(lang === 'zh' ? '请手动复制命令。' : 'Select and copy the command manually.');
  }
}

function ProviderResult({ name, info, lang, update }: {
  name: string;
  info: DoctorEntry;
  lang: Lang;
  update: (changes: Partial<SettingsConfig>) => void;
}) {
  const zh = lang === 'zh';
  const models = info.model_details?.length ? info.model_details : info.models?.map(id => ({ id, source: 'detected' }));
  const login = info.available && info.auth_status === 'unauthenticated';
  const status = login ? (zh ? '需登录' : 'Sign in')
    : info.available ? (zh ? '可用' : 'Ready')
      : info.skipped ? (zh ? '已跳过' : 'Skipped') : (zh ? '未找到' : 'Unavailable');
  return (
    <details className="nw-form-stack" open={login || undefined}>
      <summary>{name === 'ollama' ? 'Ollama' : providerName(name, lang)}
        <span className="nw-form-help ml-1">· {status}{models?.length ? ` · ${models.length}` : ''}</span>
      </summary>
      {login && (
        <div>
          <p className="nw-form-help">{zh ? '在终端登录后，回到这里重新检测。' : 'Sign in from your terminal, then run detection again.'}</p>
          {info.login_command && (
            <button type="button" className="nw-form-button"
              aria-label={(zh ? '复制登录命令 ' : 'Copy sign-in command ') + info.login_command}
              onClick={() => copyCommand(info.login_command!, zh ? '已复制登录命令' : 'Sign-in command copied', lang)}>
              <code className="select-all">{info.login_command}</code><Copy size={14} aria-hidden />
            </button>
          )}
        </div>
      )}
      <p className="nw-form-help">{info.security}{info.effort_levels?.length ? ` · ${info.effort_levels.join(' / ')}` : ''}</p>
      {!info.available && !info.skipped && INSTALL_URLS[name] && (
        <a href={INSTALL_URLS[name]} target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] underline">
          {zh ? '前往官网安装 ↗' : 'Visit official site ↗'}
        </a>
      )}
      {info.available && (info.models_timeout || !models?.length) && (
        <p className="nw-form-help">
          {info.models_timeout ? (zh ? '获取模型列表超时。' : 'Model list timed out. ') : ''}
          {zh ? '可在「模型与隐私」中输入模型名称。' : 'Enter a model ID under Models & privacy.'}
        </p>
      )}
      {info.available && models?.length ? (
        <>
          <p className="nw-form-help">{zh ? '点选为主模型，保存后生效。嵌入模型请在「模型与隐私」指定。'
            : 'Pick a core model, then save. Set embedding models separately under Models & privacy.'}</p>
          <div className="nw-form-compact-list nw-form-actions">
            {models.map(({ id, source }) => isEmbedding(id) ? (
              <span key={id} className="nw-form-help">{id} · {zh ? '嵌入模型' : 'Embedding'}</span>
            ) : (
              <button key={id} type="button" className="nw-form-button"
                onClick={() => {
                  update({ core: name === 'ollama' ? 'local' : name, core_model: id, core_effort: '' });
                  toast.info(zh ? `已选择主模型 ${id}，请保存。` : `Core model ${id} selected. Save to apply.`);
                }}>
                {id}{source === 'preset' && <span className="nw-form-help">{zh ? '预设' : 'Preset'}</span>}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </details>
  );
}

export type ProbeScope = 'local' | 'all' | 'openai';

type Props = {
  lang: Lang;
  draft: SettingsConfig;
  saved: SettingsConfig;
  update: (changes: Partial<SettingsConfig>) => void;
  apiKey: string;
  hasKey: boolean;
  clearKey: boolean;
  setKey: (value: string, clear?: boolean) => void;
  dirty: boolean;
  report: DoctorResult | null;
  probing: ProbeScope | null;
  disabled: boolean;
  onProbe: (scope: ProbeScope) => void;
  onBind: (values: DoctorValues) => void;
  onTest: (tier: 'test' | 'test_light') => void;
};

export function ConnectionOptions({
  lang, draft, saved, update, apiKey, hasKey, clearKey, setKey, dirty, report,
  probing, disabled, onProbe, onBind, onTest,
}: Props) {
  const zh = lang === 'zh';
  const [includeApi, setIncludeApi] = useState(false);
  useEffect(() => { setIncludeApi(false); }, [apiKey, draft.base_url, clearKey]);
  const recommendation = report?.recommendation;
  const hasReport = report && Object.keys(report).some(name => name !== 'recommendation');
  const endpointChanged = !sameEndpoint(draft.base_url, saved.base_url);
  const localChanged = !sameEndpoint(draft.local_url, saved.local_url);
  const apiReady = hasKey && validEndpoint(draft.base_url);
  return (
    <>
      <section className="nw-form-card">
        <SectionTitle icon={Monitor}>{zh ? '本机连接' : 'Local services'}</SectionTitle>
        <label className="nw-form-field">
          <span>{zh ? 'Ollama 回环地址' : 'Ollama loopback URL'}</span>
          <input className="nw-form-input nw-form-code" type="url" value={draft.local_url} data-testid="settings-local-url"
            autoComplete="off" spellCheck={false} onChange={e => update({ local_url: e.target.value })} />
        </label>
        <p className="nw-form-help">
          {localChanged ? (zh ? '请先保存新的本机地址，再检测模型。' : 'Save the new loopback URL before detection.')
            : (zh ? '只接受 localhost、127.0.0.1 或 [::1] 上的本机服务。'
              : 'Accepts services on localhost, 127.0.0.1 or [::1] only.')}
        </p>
        <details className="nw-form-stack">
          <summary>{zh ? '自定义 CLI 路径' : 'Custom CLI paths'}</summary>
          <p className="nw-form-help">
            {zh ? '留空自动查找，也可填写信任的本机可执行文件绝对路径。检测可使用尚未保存的路径。'
              : 'Leave blank to auto-detect, or enter a trusted local executable’s absolute path. You can test paths before saving.'}
          </p>
          {CLI_NAMES.map(name => (
            <label key={name} className="nw-form-field">
              <span>{providerName(name, lang)}</span>
              <input className="nw-form-input nw-form-code" type="text" autoComplete="off" spellCheck={false}
                value={draft[`${name}_path`] ?? ''} onChange={e => update({ [`${name}_path`]: e.target.value })}
                placeholder={zh ? '自动查找' : 'Auto-detect'} />
            </label>
          ))}
        </details>
      </section>
      <section className="nw-form-card">
        <SectionTitle icon={Globe2}>{zh ? '外部服务' : 'External services'}</SectionTitle>
        <p className="nw-form-help">{zh
          ? '对话、视觉或向量服务选择兼容 API 后，才会向此地址提交对应任务的数据。密钥绑定当前端点，更换地址需重新输入。'
          : 'Chat, vision and embeddings use this endpoint only when selected. Keys are bound to this URL. Enter a new key if you change it.'}</p>
        <label className="nw-form-field">
          <span>{zh ? '兼容 API 地址' : 'API endpoint'}</span>
          <input type="url" autoComplete="off" spellCheck={false} data-testid="settings-base-url" value={draft.base_url}
            className="nw-form-input nw-form-code" onChange={e => update({ base_url: e.target.value })} />
        </label>
        <div className="nw-form-field">
          <div className="nw-form-row">
            <label htmlFor="nw-form-api-key">API Key
              <span className="nw-form-help ml-1">
                {clearKey ? (zh ? '保存后清除' : 'Will clear on save') : endpointChanged ? (zh ? '地址已更改' : 'New endpoint')
                  : draft.has_api_key ? (zh ? '已配置' : 'Configured') : (zh ? '未设置' : 'Not configured')}
              </span>
            </label>
            {draft.has_api_key && !endpointChanged && (
              <button type="button" className="nw-form-button plain" onClick={() => setKey('', !clearKey)}>
                {clearKey ? (zh ? '取消清除' : 'Undo removal') : (zh ? '清除密钥' : 'Clear key')}
              </button>
            )}
          </div>
          <input type="password" id="nw-form-api-key" data-testid="settings-api-key" className="nw-form-input nw-form-code"
            autoComplete="new-password" spellCheck={false} value={apiKey}
            placeholder={draft.has_api_key && !endpointChanged && !clearKey
              ? (zh ? '留空保持已有密钥' : 'Leave blank to keep current key')
              : (zh ? '仅在需要 API 时填写' : 'Optional for local study')}
            onChange={e => setKey(e.target.value)} />
        </div>
        <div className="nw-form-row">
          <small>{zh ? '仅查询模型列表，临时密钥不会随检测保存。' : 'Queries model IDs. Temporary keys are not saved by detection.'}</small>
          <button type="button" className="nw-form-button" data-testid="settings-probe-api"
            disabled={!apiReady || disabled} onClick={() => onProbe('openai')}>
            {probing === 'openai' && <Loader2 size={15} className="animate-spin" />}
            {zh ? '刷新 API 模型' : 'Refresh API models'}
          </button>
        </div>
      </section>
      <section className="nw-form-card">
        <SectionTitle icon={Stethoscope}>{zh ? '检测与测试' : 'Diagnostics'}</SectionTitle>
        <p className="nw-form-help">{zh
          ? '检测本机 Ollama 与 CLI，部分 CLI 可能联网查询账号和模型列表。连通测试按已保存配置发送简短测试指令。'
          : 'Checks Ollama and local CLIs. A CLI may go online to check sign-in or models. Tests send a short prompt using saved settings.'}</p>
        {apiReady && (
          <label className="nw-form-option">
            <input type="checkbox" data-testid="settings-include-api" checked={includeApi} onChange={e => setIncludeApi(e.target.checked)} />
            <span>{zh ? '本次检测也查询 API 模型列表' : 'Include API models in this check'}</span>
          </label>
        )}
        <div className="nw-form-actions">
          <button type="button" className="nw-form-button" disabled={disabled || localChanged}
            data-testid="settings-doctor" onClick={() => {
              onProbe(includeApi && apiReady ? 'all' : 'local');
              setIncludeApi(false);
            }}>
            {probing && probing !== 'openai' && <Loader2 size={16} className="animate-spin" />}
            {(includeApi && apiReady) ? (zh ? '检测本机与 API' : 'Detect local & API') : (zh ? '检测本机服务' : 'Detect locally')}
          </button>
          <button type="button" className="nw-form-button" data-testid="settings-test-core"
            disabled={disabled || dirty} onClick={() => onTest('test')}>
            <Zap aria-hidden size={15} />{zh ? '测试主模型' : 'Test core'}
          </button>
          <button type="button" className="nw-form-button" disabled={disabled || dirty} onClick={() => onTest('test_light')}>
            <Zap aria-hidden size={15} />{zh ? '测试轻量模型' : 'Test light'}
          </button>
        </div>
        {dirty && <p className="nw-form-help">{zh ? '保存改动后可测试连接或应用推荐。' : 'Save changes before testing or applying recommendations.'}</p>}
        {hasReport && (
          <div className="nw-form-list" data-testid="settings-probe-result">
            {Object.entries(report).filter(([name]) => name !== 'recommendation').map(([name, info]) => (
              <ProviderResult key={name} name={name} info={info} lang={lang} update={update} />
            ))}
          </div>
        )}
        {recommendation?.available && (
          <div className="nw-form-note nw-form-stack">
            <strong>{zh ? '推荐配置' : 'Recommended routes'}</strong>
            {MODEL_ROLE_META.map(role => {
              const values = recommendation.values;
              return <div key={role.id} className="nw-form-row">
                <span>{role[lang]}</span>
                <strong>{[providerName(values[role.providerKey], lang), values[role.modelKey],
                  values[`${role.id}_effort`]].filter(Boolean).join(' · ')}</strong>
              </div>;
            })}
            <p>{zh ? '同时保存主模型，保留视觉开关和向量检索配置。CLI 可能联网。'
              : 'Saves the core model too. Vision consent and embeddings stay unchanged. CLIs may go online.'}</p>
            <button type="button" disabled={dirty || disabled} data-testid="doctor-bind"
              className="nw-form-button primary" onClick={() => onBind(recommendation.values)}>
              <Check size={16} aria-hidden />{zh ? '应用并保存四个角色' : 'Apply & save roles'}
            </button>
          </div>
        )}
      </section>
    </>
  );
}
