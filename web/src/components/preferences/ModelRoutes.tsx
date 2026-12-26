import { Database, Layers3, Search, SlidersHorizontal } from 'lucide-react';
import type { DoctorResult, Lang, SettingsConfig } from '@/lib/types';
import { MODEL_ROLE_META } from '@/lib/i18n';
import { SectionTitle, Toggle } from './Panel';
import {
  changeEmbedding, validEndpoint, destination, isEmbedding, modelProvider, providerName, PROVIDERS,
  type EmbeddingRoute, type ModelRole,
} from './modelPrivacy';

type RoutesProps = {
  draft: SettingsConfig;
  saved: SettingsConfig;
  report: DoctorResult | null;
  lang: Lang;
  update: (changes: Partial<SettingsConfig>) => void;
};

function ModelFields({ draft, saved, report, lang, update, role, label }: RoutesProps & {
  role: ModelRole; label: string;
}) {
  const zh = lang === 'zh';
  const provider = modelProvider(draft, role);
  const providerKey = role === 'core' || role === 'light' ? role : `${role}_provider` as const;
  const modelKey = `${role}_model` as const;
  const effortKey = `${role}_effort` as const;
  const info = report?.[provider === 'local' ? 'ollama' : provider];
  const inherit = providerKey !== role && provider === draft.core;
  const fallback = (inherit && draft.core_model) || info?.default_model;
  const model = draft[modelKey] || fallback;
  const detail = info?.model_details?.find(item => item.id === model ||
    (model && item.effort_models && Object.values(item.effort_models).includes(model)));
  const variants = detail?.effort_models;
  const savedAgy = provider === 'agy' && !detail && model && model === saved[modelKey]
    ? /^(.*)-(low|medium|high|xhigh)$/.exec(model) : null;
  const displayModel = variants ? detail.id : savedAgy?.[1];
  const savedLevel = variants ? Object.keys(variants).find(level => variants[level] === model) : savedAgy?.[2];
  const inherited = inherit && !draft[modelKey] ? draft.core_effort : '';
  const effort = draft[effortKey] || savedLevel || inherited || '';
  const levels = savedAgy ? [savedAgy[2]] : detail?.effort_levels ?? (provider === 'agy' && info?.models?.length
    ? [] : info?.effort_levels ?? (effort ? [effort] : []));
  const supportsEffort = (detail ?? info)?.supports_effort !== false && levels.length > 0;
  const models = info?.models?.filter(id => !isEmbedding(id)) ?? [];
  return (
    <div className="nw-form-stack">
      <label className="nw-form-field">
        <span>{label}</span>
        <select className="nw-form-input" data-testid={`settings-${providerKey}`} value={draft[providerKey]}
          onChange={e => update({ [providerKey]: e.target.value, [modelKey]: '', [effortKey]: '' })}>
          {providerKey !== role && (
            <option value="">
              {zh ? '沿用主模型' : 'Inherit core'} · {providerName(draft.core, lang)}
            </option>
          )}
          {PROVIDERS.map(p => <option key={p.id} value={p.id}>{p[lang]}</option>)}
        </select>
      </label>
      {provider !== 'offline' && (
        <div className="nw-form-model">
          <label className="nw-form-field">
            <span>{zh ? '模型名称' : 'Model ID'}</span>
            <input type="text" className="nw-form-input nw-form-code" data-testid={`settings-${modelKey}`} list={`models-${role}`}
              value={draft[modelKey] ? displayModel ?? draft[modelKey] : ''}
              onChange={e => update({ [modelKey]: e.target.value, [effortKey]: '' })}
              autoComplete="off" spellCheck={false}
              placeholder={(displayModel ?? fallback) || (zh ? '选择或输入名称' : 'Choose or enter an ID')} />
            <datalist id={`models-${role}`}>
              {models.map(id => <option key={id} value={id} />)}
            </datalist>
          </label>
          {supportsEffort && (
            <label className="nw-form-field">
              <span>{zh ? '思考强度' : 'Effort'}</span>
              <select className="nw-form-input" data-testid={`settings-${effortKey}`} disabled={!!savedAgy}
                value={levels.includes(effort) ? effort : variants ? detail.default_effort : ''}
                onChange={e => update({ ...(variants ? { [modelKey]: detail.id } : {}), [effortKey]: e.target.value })}>
                {!variants && !savedAgy && <option value="">{zh ? '自动' : 'Auto'}</option>}
                {levels.map(level => <option key={level} value={level}>{level}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}

export function PrivacyOptions(props: RoutesProps & { onConnections: () => void; hasKey: boolean }) {
  const { draft, lang, update, report, onConnections, hasKey } = props;
  const zh = lang === 'zh';
  const route = draft.embedding_provider || (draft.embedding_model ? 'local' : '');
  const manual = route === 'local' || route === 'openai';
  const remote = route === 'openai';
  const vision = modelProvider(draft, 'vision');
  const embeddingModels = report?.[remote ? 'openai' : 'ollama']?.models?.filter(isEmbedding) ?? [];
  const routes = new Set(['core', 'light', ...MODEL_ROLE_META.map(r => r.id)]
    .filter(role => role !== 'vision' || draft.vision).map(role => modelProvider(draft, role as ModelRole)));
  const usesApi = routes.has('openai');
  const usesCli = Array.from(routes).some(p => !['local', 'offline', 'openai'].includes(p));
  return (
    <>
      <section className="nw-form-card">
        <SectionTitle icon={Layers3} action={<button type="button" className="nw-form-button plain" onClick={onConnections}>
          {zh ? '管理连接' : 'Manage connections'}
        </button>}>
          {zh ? '对话与教学' : 'Teaching & chat'}
        </SectionTitle>
        <div className="nw-form-grid">
          <ModelFields {...props} role="core" label={zh ? '主模型' : 'Core model'} />
          <ModelFields {...props} role="light" label={zh ? '轻量模型' : 'Light model'} />
        </div>
        <div className={usesApi || usesCli ? 'nw-form-note warn' : 'nw-form-help'}>
          {usesApi && <p>{zh ? '启用 API 的任务会将必要的提问、作答或资料片段发送到 ' :
            'API tasks send relevant prompts, answers or course excerpts to '}{draft.base_url}</p>}
          {usesCli && <p>{zh ? 'CLI 在电脑上运行，也可能将上述内容发送至其登录的服务。' :
            'CLIs run here and may forward prompts, answers or course excerpts to a connected provider.'}</p>}
          {!usesApi && !usesCli && (zh
            ? '本机服务通过回环地址访问。关闭模型后，仍可用本地题库学习。可在「角色」中单独指定各类任务。'
            : 'Local services use loopback. You can study offline with models off. Roles can override the core model.')}
        </div>
      </section>
      <section className="nw-form-card">
        <SectionTitle icon={Search}>{zh ? '语义检索' : 'Semantic search'}</SectionTitle>
        <label className="nw-form-field">
          <span className="sr-only">{zh ? '向量服务' : 'Embedding service'}</span>
          <select data-testid="settings-embedding-provider"
            className="nw-form-input" value={route}
            onChange={e => update(changeEmbedding(draft, e.target.value as EmbeddingRoute))}>
            <option value="">{zh ? '自动发现本机 Ollama' : 'Auto-detect local Ollama'}</option>
            <option value="local">{zh ? '指定本机嵌入模型' : 'Choose a local embedding model'}</option>
            <option value="openai">{zh ? '指定 OpenAI 兼容 API' : 'Choose an OpenAI-compatible API'}</option>
            <option value="offline">{zh ? '仅本地全文检索' : 'Local full-text search only'}</option>
          </select>
        </label>
        {manual && (
          <label className="nw-form-field">
            <span>{zh ? '嵌入模型名称' : 'Embedding model ID'}</span>
            <input type="text" className="nw-form-input nw-form-code" autoComplete="off" spellCheck={false}
              value={draft.embedding_model ?? ''} data-testid="settings-embedding-model" list="embedding-models"
              onChange={e => update({ embedding_model: e.target.value })}
              placeholder={remote ? (zh ? '必填，使用服务商的准确名称' : 'Required, use the exact model ID')
                : (zh ? '留空自动发现' : 'Leave blank for auto-detection')} />
            <datalist id="embedding-models">{embeddingModels.map(id => <option key={id} value={id} />)}</datalist>
          </label>
        )}
        {remote ? (
          <div className="nw-form-note warn" data-testid="settings-embedding-disclosure">
            <p>{zh ? '搜索时会将查询和相关课程片段发往 ' : 'Search sends queries and relevant course excerpts to '}
              <bdi>{draft.base_url}</bdi>
            </p>
            <p>{zh ? '需要显式填写嵌入模型。外部端点缺少绑定密钥时，仍使用本地全文检索。'
              : 'Requires an explicit model ID. Remote endpoints without a bound key fall back to local text search.'}</p>
            {!hasKey && !validEndpoint(draft.base_url, true) && (
              <button type="button" className="nw-form-button plain" onClick={onConnections}>
                {zh ? '前往连接页配置密钥' : 'Set a key in Connections'}
              </button>
            )}
          </div>
        ) : (
          <p className="nw-form-help" data-testid="settings-embedding-disclosure">
            {route === 'offline'
              ? (zh ? '保留本地全文、数字、选项和公式检索。关闭模型自动发现，不向外部发送检索内容。'
                : 'Local text, number, option and formula search only. No embedding discovery or external search requests.')
              : zh ? '只探测回环地址上已安装的 Ollama 模型，不下载模型。仅配置对话服务不会启用外部向量检索。'
                : 'Looks for installed Ollama models on loopback only. No downloads. A chat API never opts you into external embeddings.'}
          </p>
        )}
        <details>
          <summary>{zh ? '本地索引与词表' : 'Local indexes & synonyms'}</summary>
          <p className="nw-form-help">{zh
            ? '向量不可用时，自动改用本地全文检索。可在数据目录的 glossary.tsv 逐行添加同义词，每行用 Tab 分隔 2 至 12 个词。向量缓存仅保存内容哈希和向量。'
            : 'Full-text search works without embeddings. Add 2–12 tab-separated synonyms per line to glossary.tsv in the data folder. The vector cache stores hashes and vectors.'}</p>
        </details>
      </section>
      <section className="nw-form-card nw-form-list">
        <Toggle testId="settings-vision-toggle" title={zh ? '视觉识图' : 'Image recognition'}
          checked={!!draft.vision} onChange={vision => update({ vision })}>
          {zh ? '截图、手写作答和获准识别的扫描页会送到视觉模型。封存试卷须单独授权。'
            : 'Screenshots, handwritten work and approved scans go to the vision model. Sealed papers need separate consent.'}
          {draft.vision && <span className="block mt-1">
            {vision === 'offline'
              ? (zh ? '尚未启用视觉模型，请在「角色」中选择。' : 'Choose a vision model under Roles.')
              : <>{zh ? '发送至 ' : 'Destination '}{destination(draft, 'vision', lang)}</>}
          </span>}
        </Toggle>
        <Toggle testId="settings-cache-toggle" title={zh ? '本机缓存模型回复' : 'Cache model replies locally'}
          checked={draft.cache_enabled !== false} onChange={cache_enabled => update({ cache_enabled })}>
          {zh ? '回复可能含课内资料。最多保留 30 天、2,048 条或 64 MiB。判分和手写作答不缓存，缓存不随备份导出。'
            : 'Replies may include private material. Kept up to 30 days, 2,048 replies or 64 MiB. Grading and handwriting are excluded. Backups omit caches.'}
        </Toggle>
      </section>
    </>
  );
}

export function RoleOptions(props: RoutesProps) {
  const { lang, draft, update } = props;
  const zh = lang === 'zh';
  return (
    <>
      <section className="nw-form-card">
        <SectionTitle icon={SlidersHorizontal}>{zh ? '任务分工' : 'Task routing'}</SectionTitle>
        <p className="nw-form-help">{zh ? '默认沿用主模型。单独关闭某个角色后，这类任务仅使用本地规则。' :
          'Roles inherit the core model by default. Turning a role off keeps its tasks on local rules.'}</p>
        <div className="nw-form-list">
          {MODEL_ROLE_META.map(role => (
            <details key={role.id} className="nw-form-stack">
              <summary>
                {role[lang]} <span className="nw-form-help ml-1">· {providerName(modelProvider(draft, role.id), lang)}</span>
              </summary>
              <p className="nw-form-help">{zh ? role.descZh : role.descEn}</p>
              <ModelFields {...props} role={role.id} label={zh ? '提供方' : 'Provider'} />
              {modelProvider(draft, role.id) !== 'offline' && <p className="nw-form-help">
                {zh ? '任务数据将发送至 ' : 'Task data goes to '}{destination(draft, role.id, lang)}
                {role.id === 'vision' && !draft.vision && (zh ? '（视觉识图已关闭）' : ' (vision disabled)')}
              </p>}
            </details>
          ))}
        </div>
      </section>
      <section className="nw-form-card">
        <SectionTitle icon={Database}>{zh ? '单次请求预算' : 'Request limits'}</SectionTitle>
        <div className="nw-form-grid">
          <label className="nw-form-field">
            <span>{zh ? '字符上限' : 'Character limit'}</span>
            <input className="nw-form-input" type="number" min={1} max={200000} value={draft.context_limit || ''}
              onChange={e => update({ context_limit: Number(e.target.value) })} />
            <small>1 – 200,000</small>
          </label>
          <label className="nw-form-field">
            <span>{zh ? '超时（秒）' : 'Timeout (s)'}</span>
            <input className="nw-form-input" type="number" min={1} max={900} value={draft.timeout || ''}
              onChange={e => update({ timeout: Number(e.target.value) })} />
            <small>1 – 900</small>
          </label>
        </div>
      </section>
    </>
  );
}
