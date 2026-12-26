import { FileScan, ListTree, Loader2 } from 'lucide-react';
import type { IngestStats, Lang, PaperSplitResult, SettingsConfig } from '@/lib/types';
import { TraceCapsule } from '@/components/ui/TraceCapsule';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { STAGE_LABELS } from '@/lib/i18n';
import { toast } from '@/components/ui/sonner';
import { SectionTitle } from './Panel';
import {
  canReadScans, destination, modelProvider, type ImportTask, type IndexMode,
} from './modelPrivacy';

export interface MaterialProps {
  lang: Lang;
  settings?: SettingsConfig | null;
  course: string;
  busy: boolean;
  onRun: (
    task: ImportTask,
    params: Record<string, unknown>,
    label: string,
    onDone?: (result: IngestStats & PaperSplitResult) => void,
  ) => Promise<(IngestStats & PaperSplitResult) | null>;
  onImported: (course: string, stats?: IngestStats) => Promise<void>;
  runTask: (work: () => Promise<void>) => Promise<void>;
  notify: (course: string, result: IngestStats & PaperSplitResult, batch?: boolean) => void;
}

export function ScanConsent({ task, permitted, onChange, lang, settings, marked = false }: {
  task: ImportTask;
  permitted: boolean;
  onChange: (value: boolean) => void;
  lang: Lang;
  settings?: SettingsConfig | null;
  marked?: boolean;
}) {
  const zh = lang === 'zh';
  const available = canReadScans(settings);
  const scope = task === 'paper_split'
    ? (zh ? '允许识别本次所拆试卷和配对答案的扫描页' : 'Allow scans from the selected papers and their answer keys')
    : task === 'sync'
      ? (zh ? '本次同步允许识别本课扫描页，包括已标记的试卷和答案' : 'Allow course scans on this sync, including marked papers and answer keys')
      : (zh ? '本次允许识别课程中未封存的扫描页' : 'Allow unsealed course scans this time');
  if (marked) return (
    <p className="nw-form-help">
      {zh ? '本次不发送扫描图像。若需识别封存试卷，请在「拆卷」中单独授权。'
        : 'No scan images will be sent. Authorize sealed paper images separately under Papers.'}
    </p>
  );
  return (
    <div>
      <label className="nw-form-option">
        <input type="checkbox" disabled={!available}
          data-testid={`${task}-recognize-scans`} checked={available && permitted}
          onChange={e => onChange(e.target.checked)} />
        <span>{scope}</span>
      </label>
      {settings && available ? (
        <p className={permitted ? 'nw-form-note warn' : 'nw-form-help'}>
          {zh ? '勾选后，符合条件的页面图像会逐页发送至 ' : 'If allowed, eligible page images go to '}
          <bdi>{destination(settings, 'vision', lang)}</bdi>
          {task === 'sync' && (zh ? '。只需普通资料时，请改用「重新分章」。'
            : '. Choose Re-index to scan unsealed materials only.')}
        </p>
      ) : (
        <p className="nw-form-help">{zh ? '如需识别图像，请先在设置中选择视觉模型并启用视觉识图。'
          : 'Choose a vision provider and enable image recognition in Settings to read scans.'}</p>
      )}
    </div>
  );
}

export function IndexOptions({ mode, setMode, task, recognize, setRecognize, lang, settings, marked, safe }: {
  mode: IndexMode;
  setMode: (next: IndexMode) => void;
  task: Exclude<ImportTask, 'paper_split'>;
  recognize: boolean;
  setRecognize: (value: boolean) => void;
  lang: Lang;
  settings?: SettingsConfig | null;
  marked?: boolean;
  safe?: boolean;
}) {
  const zh = lang === 'zh';
  return (
    <section className="nw-form-card">
      <SectionTitle icon={ListTree}>{zh ? '分章与识别' : 'Index & scan'}</SectionTitle>
      <div className="nw-form-radio-row" role="group" aria-label={zh ? '分章方式' : 'Index mode'}>
        {([
          ['auto', '本地自动', 'Local rules'],
          ['directory', '按目录', 'By folder'],
          ['ai', 'AI 分章', 'AI index'],
        ] as const).map(([value, cn, en]) => (
          <button key={value} type="button" aria-pressed={mode === value} className="nw-form-button"
            data-testid={`${task}-index-${value}`} onClick={() => setMode(value)}>
            {zh ? cn : en}
          </button>
        ))}
      </div>
      {mode === 'ai' ? (
        settings && modelProvider(settings, 'index') !== 'offline'
          ? <p className="nw-form-note warn">
            {zh ? 'AI 分章会将资料文件名、相对路径、抽样内容、页面摘要和已有目录发送至 '
              : 'AI indexing sends file names, relative paths, samples, page summaries and the existing outline to '}
            <bdi>{destination(settings, 'index', lang)}</bdi>
          </p>
          : <p className="nw-form-help">{zh ? '索引模型尚未启用，若没有可复用结果，将使用本地规则。'
            : 'The indexing model is off. Local rules apply if no previous results can be reused.'}</p>
      ) : <p className="nw-form-help">
        {mode === 'auto' ? (zh ? '根据资料内容在本机分章。' : 'Build the outline from local content.')
          : (zh ? '用文件夹结构快速建立目录。' : 'Create a quick outline from folders.')}
        {!recognize && (zh ? '本次不调用模型。' : ' No model calls for this job.')}
      </p>}
      {!safe && <ScanConsent task={task} lang={lang} settings={settings} permitted={recognize}
        onChange={setRecognize} marked={marked} />}
    </section>
  );
}

export function ImportProgress({ lang }: { lang: Lang }) {
  const jobs = useStore(useWorkspace().jobs);
  const current = Object.values(jobs).find(job => job.isIndexJob);
  const progress = current?.progress;
  const zh = lang === 'zh';
  return (
    <div className="nw-form-note nw-form-actions" role="status">
      <Loader2 size={17} className="animate-spin" />
      <span>{progress ? `${STAGE_LABELS[progress.stage]?.[lang] ?? progress.stage} ${progress.current} / ${progress.total}`
        : (zh ? '正在处理资料…' : 'Processing materials…')}</span>
      {current && <span>{zh ? '关闭面板后仍会继续。' : 'You can close this panel.'}</span>}
    </div>
  );
}

type Stats = IngestStats & PaperSplitResult;
function paperStats(stats: Stats) {
  return stats.paper_split ?? (stats.papers !== undefined ? stats : undefined);
}

export function announceResult(stats: Stats, lang: Lang) {
  const zh = lang === 'zh';
  const scans = stats.scan_recognition;
  const paper = paperStats(stats);
  const summary: string[] = [];
  if (stats.pages !== undefined) summary.push(zh ? `${stats.pages} 页` : `${stats.pages} pages`);
  if (stats.questions !== undefined) summary.push(zh ? `${stats.questions} 题` : `${stats.questions} questions`);
  if (scans) summary.push(scans.code === 'vision_unavailable'
    ? (zh ? '视觉模型不可用' : 'Vision unavailable')
    : zh ? `识别 ${scans.recognized}，缓存 ${scans.cached}，待处理 ${scans.pending}，失败 ${scans.failed}，新增 ${scans.questions} 题`
      : `Scanned ${scans.recognized}, cached ${scans.cached}, pending ${scans.pending}, failed ${scans.failed}, added ${scans.questions} questions`);
  if (paper) summary.push(zh ? `试卷识别 ${paper.recognized_pages ?? 0} 页，缓存 ${paper.cached_scans ?? 0}，未读 ${paper.unreadable_pages ?? 0}`
    : `Paper scans ${paper.recognized_pages ?? 0}, cached ${paper.cached_scans ?? 0}, unreadable ${paper.unreadable_pages ?? 0}`);
  if (stats.missing_folders) summary.push(zh ? `${stats.missing_folders} 个目录离线，保留原内容` : `${stats.missing_folders} folders offline, contents kept`);
  const message = [zh ? '处理完成' : 'Completed', ...summary].join(' · ');
  if (scans?.code || scans?.failed || paper?.unreadable_pages || stats.missing_folders || stats.warning) {
    toast.warning([message, stats.warning].filter(Boolean).join('\n'));
  } else toast.success(message);
}

export function MaterialResult({ course, stats, lang, onPapers }: {
  course: string;
  stats: Stats;
  lang: Lang;
  onPapers?: () => void;
}) {
  const zh = lang === 'zh';
  const scans = stats.scan_recognition;
  const paper = paperStats(stats);
  const candidates = stats.paper_candidates?.filter(s => s.role === 'candidate').length ?? 0;
  const counters = [
    [zh ? '文件' : 'Files', stats.files], [zh ? '页面' : 'Pages', stats.pages],
    [zh ? '题目' : 'Questions', stats.questions], [zh ? '考点' : 'Topics', stats.index?.concepts],
    [zh ? '已更新' : 'Updated', stats.updated], [zh ? '无变化' : 'Unchanged', stats.unchanged],
    [zh ? '图像页' : 'Scans', stats.ocr || undefined], [zh ? '已跳过' : 'Skipped', stats.skipped_noise || undefined],
    [zh ? '复用批次' : 'Reused', stats.index?.reused_batches || undefined],
  ] as const;
  return (
    <section className="nw-form-card" role="status" data-testid="material-result">
      <SectionTitle icon={FileScan}>{course} · {zh ? '处理结果' : 'Results'}</SectionTitle>
      <dl className="nw-form-kpis">
        {counters.map(([label, value]) => value != null && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {scans && (
        <div data-testid="scan-recognition" className={scans.code || scans.failed ? 'nw-form-note warn' : 'nw-form-note good'}>
          <strong>{zh ? '普通资料识别' : 'Unsealed scans'}</strong>
          {scans.code === 'vision_unavailable' && <p>{zh ? '视觉模型不可用，检查视觉开关与提供方后再试。'
            : 'Vision unavailable. Check your vision settings before retrying.'}</p>}
          <p>{zh ? `已识别 ${scans.recognized} 页，命中缓存 ${scans.cached} 页，待处理 ${scans.pending} 页，失败 ${scans.failed} 页，新增 ${scans.questions} 题。`
            : `Scanned ${scans.recognized}, cached ${scans.cached}, pending ${scans.pending}, failed ${scans.failed}, added ${scans.questions} questions.`}</p>
        </div>
      )}
      {paper && (
        <div data-testid="paper-recognition" className={paper.unreadable_pages ? 'nw-form-note warn' : 'nw-form-note good'}>
          <strong>{zh ? '试卷与答案' : 'Papers & answer keys'}</strong>
          <p>{zh ? `已识别 ${paper.recognized_pages ?? 0} 页，命中缓存 ${paper.cached_scans ?? 0} 页，未读取 ${paper.unreadable_pages ?? 0} 页，新增 ${paper.new_questions ?? 0} 题。`
            : `Scanned ${paper.recognized_pages ?? 0}, cached ${paper.cached_scans ?? 0}, unreadable ${paper.unreadable_pages ?? 0}, added ${paper.new_questions ?? 0} questions.`}</p>
        </div>
      )}
      {!!stats.missing_folders && <p className="nw-form-note warn">{zh ? `${stats.missing_folders} 个目录离线，已保留上次有效内容。`
        : `${stats.missing_folders} folders offline. Last valid content kept.`}</p>}
      {!!stats.missing_adapter && <p className="nw-form-note warn">{zh ? `${stats.missing_adapter} 份资料缺少转换器，请尝试先转成 DOCX 或 PPTX。`
        : `${stats.missing_adapter} documents need a reader. Try DOCX or PPTX.`}</p>}
      {stats.new_t0_detected && <p className="nw-form-note">{zh ? '已发现新的 T0 必会资料。' : 'New T0 priority material detected.'}</p>}
      {(stats.warning || stats.index?.warning) && <p className="nw-form-note warn">{stats.warning || stats.index?.warning}</p>}
      {candidates > 0 && onPapers && (
        <button type="button" className="nw-form-button" onClick={onPapers}>
          {zh ? `确认 ${candidates} 份候选试卷` : `Review ${candidates} candidate papers`}
        </button>
      )}
      <TraceCapsule trace={stats.trace} lang={lang} />
    </section>
  );
}
