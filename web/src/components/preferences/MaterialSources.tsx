import { useEffect, useMemo, useRef, useState } from 'react';
import { FileStack, Folder, FolderSync, Loader2, RefreshCw } from 'lucide-react';
import { apiPost } from '@/lib/api';
import type { CourseIssueItem, FileTier, FolderInfo, Lang, MaterialTier } from '@/lib/types';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import { playSound } from '@/lib/prismSound';
import { toast } from '@/components/ui/sonner';
import { IndexOptions, type MaterialProps } from './MaterialOptions';
import { SectionTitle } from './Panel';
import { canReadScans, indexOptions, type IndexMode } from './modelPrivacy';

const labels = {
  T0: ['必会', 'Essential'], T1: ['强化', 'Practice'], T2: ['参考', 'Reference'],
};
const levels = ['T0', 'T1', 'T2'] as const;

function MaterialTiers({ course, lang, onChange }: { course: string; lang: Lang; onChange?: () => void }) {
  const zh = lang === 'zh';
  const { study } = useWorkspace();
  const allFiles = useStore(study.fileTiers);
  const files = useMemo(() => allFiles.filter(f => f.course === course), [allFiles, course]);
  const [pending, setPending] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? files.filter(f => f.path.toLowerCase().includes(q) || f.tier.toLowerCase().includes(q)) : files;
  }, [files, query]);

  const changeTier = async (file: FileTier, tier: MaterialTier) => {
    if (file.tier === tier || pending !== null) return;
    setPending(file.file_id);
    try {
      await study.setFileTier(course, file.file_id, tier);
      playSound('snap');
      onChange?.();
      toast.success(zh ? `已设为 ${tier} ${labels[tier][0]}` : `Priority set to ${tier}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(null);
    }
  };

  if (!files.length) return null;
  return (
    <section className="nw-form-card" data-testid="file-tiers-panel">
      <SectionTitle icon={FileStack} action={<small>{zh ? `${files.length} 份资料` : `${files.length} files`}</small>}>
        {zh ? '资料优先级' : 'Material priorities'}
      </SectionTitle>
      <p className="nw-form-help">{levels.map(tier => `${tier} ${labels[tier][zh ? 0 : 1]}`).join(' · ')}</p>
      {files.length > 6 && (
        <input type="search" value={query} className="nw-form-input" autoComplete="off"
          aria-label={zh ? '筛选资料' : 'Filter materials'} placeholder={zh ? '文件名或优先级' : 'File name or priority'}
          onChange={e => { setQuery(e.target.value); setLimit(30); }} />
      )}
      <div className="nw-form-list">
        {!filtered.length && <p className="nw-form-help">{zh ? '没有匹配的资料。' : 'No matching files.'}</p>}
        {filtered.slice(0, limit).map(f => (
          <div key={f.file_id} className="nw-form-tier-row">
            <div>
              <strong title={f.path}>{f.path.split(/[\\/]/).pop()}</strong>
              <p className="nw-form-help">
                {f.source === 'manual' ? (zh ? '手动锁定' : 'Manual')
                  : `${f.source === 'ai' ? 'AI' : (zh ? '本地规则' : 'Local rules')} · ${f.reason}`}
              </p>
            </div>
            <div className="nw-form-segment" role="group" aria-label={f.path}>
              {levels.map(tier => (
                <button type="button" key={tier} disabled={pending !== null} aria-pressed={f.tier === tier}
                  title={labels[tier][zh ? 0 : 1]} data-testid={`tier-${f.file_id}-${tier}`}
                  onClick={() => changeTier(f, tier)}>
                  {tier}
                </button>
              ))}
            </div>
          </div>
        ))}
        {filtered.length > limit && (
          <button type="button" className="nw-form-button" onClick={() => setLimit(n => n + 30)}>
            {zh ? '显示更多' : 'Show more'}
          </button>
        )}
      </div>
    </section>
  );
}

export function MaterialSources({
  course, lang, settings, onRun, onImported, busy, runTask, notify, onTiersChanged,
}: MaterialProps & { onTiersChanged?: () => void }) {
  const zh = lang === 'zh';
  const { study } = useWorkspace();
  const [loading, setLoading] = useState(false);
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [issues, setIssues] = useState<CourseIssueItem[]>([]);
  const [error, setError] = useState('');
  const [task, setTask] = useState<'sync' | 'index'>('sync');
  const [mode, setMode] = useState<IndexMode>('auto');
  const [recognize, setRecognize] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const version = useRef(0);
  useEffect(() => {
    const token = ++version.current;
    setError('');
    setLoading(true);
    setRecognize(false);
    void Promise.all([
      apiPost<{ folders: FolderInfo[] }>('folders', { course }),
      apiPost<{ issues: CourseIssueItem[] }>('issues', { course }),
      study.refreshTiers(course),
    ]).then(([sources, issues]) => {
      if (token !== version.current) return;
      setFolders(sources.folders);
      setSelected(old => old.filter(id => sources.folders.some(f => f.id === id)));
      setIssues(issues.issues);
      if (!sources.folders.length) setTask('index');
    }).catch(err => {
      if (token === version.current) setError(err instanceof Error ? err.message : String(err));
    }).finally(() => {
      if (token === version.current) setLoading(false);
    });
    return () => { version.current++; };
  }, [course, study, refresh]);

  function start() {
    if (busy || loading || (task === 'sync' && !folders.length)) return;
    const chosen = selected.filter(id => folders.some(f => f.id === id));
    if (task === 'sync' && chosen.length !== selected.length) {
      setError(zh ? '来源目录已变化，请先刷新再选择。' : 'Folders changed. Refresh the list and select again.');
      return;
    }
    const params = {
      course, ...indexOptions(task, mode, recognize && canReadScans(settings)),
      ...(task === 'sync' && chosen.length ? { folder_ids: chosen } : {}),
    };
    setRecognize(false);
    void runTask(async () => {
      const result = await onRun(task, params, task === 'sync'
        ? (zh ? `同步来源 · ${course}` : `Sync · ${course}`) : (zh ? `重新分章 · ${course}` : `Re-index · ${course}`));
      if (!result) return;
      if (result.error) throw new Error(result.error);
      notify(course, result);
      await onImported(course, result);
      setRefresh(n => n + 1);
    });
  }

  return (
    <fieldset className="nw-form-config" disabled={busy}>
      <section className="nw-form-card">
        <SectionTitle icon={Folder} action={
          <button type="button" disabled={loading} className="nw-form-button plain" onClick={() => setRefresh(n => n + 1)}>
            <RefreshCw size={15} aria-hidden />{zh ? '刷新' : 'Refresh'}
          </button>
        }>{course} · {zh ? '来源目录' : 'Source folders'}</SectionTitle>
        {loading ? <div role="status"><Loader2 size={18} className="animate-spin" /></div>
          : error ? <p role="alert" className="nw-form-note danger">{error}</p>
          : !folders.length ? <p className="nw-form-help">{zh
            ? '暂无绑定目录。可在「导入」中追加资料，或给现有资料重新分章。'
            : 'No folders bound yet. Add a folder under Import, or re-index existing materials.'}</p> : (
            <>
              <div className="nw-form-row">
                <div className="nw-form-segment" role="group" aria-label={zh ? '处理方式' : 'Action'}>
                  <button type="button" data-testid="source-sync" aria-pressed={task === 'sync'}
                    onClick={() => { setTask('sync'); setMode('auto'); setRecognize(false); }}>
                    {zh ? '增量同步' : 'Sync files'}
                  </button>
                  <button type="button" data-testid="source-reindex" aria-pressed={task === 'index'}
                    onClick={() => { setTask('index'); setMode('auto'); setRecognize(false); }}>
                    {zh ? '重新分章' : 'Re-index'}
                  </button>
                </div>
              </div>
              {task === 'sync' ? (
                <>
                  <div className="nw-form-compact-list">
                    {folders.map(f => (
                      <label key={f.id} className="nw-form-option">
                        <input type="checkbox" checked={selected.includes(f.id)}
                          onChange={() => {
                            setSelected(old => old.includes(f.id) ? old.filter(id => id !== f.id) : [...old, f.id]);
                            setMode('auto');
                            setRecognize(false);
                          }} />
                        <strong>{f.name}</strong>
                        <small>{zh ? `${f.files} 个文件` : `${f.files} files`}
                          {f.safe && (zh ? ' · 纯文本' : ' · Text only')}</small>
                      </label>
                    ))}
                  </div>
                  <p className="nw-form-help">{selected.length
                    ? (zh ? `仅更新选中的 ${selected.length} 个目录。` : `Updates ${selected.length} selected folders.`)
                    : (zh ? '未勾选时更新本课所有来源目录。' : 'None selected. All bound folders will be updated.')}
                    {zh ? '同步时自动核对 SHA-256。' : ' SHA-256 is verified on every sync.'}
                  </p>
                </>
              ) : (
                <p className="nw-form-help">{zh ? '只处理已入库资料，不重新读取磁盘目录。'
                  : 'Rebuild from existing materials without scanning source folders.'}</p>
              )}
            </>
          )}
      </section>
      <IndexOptions task={task} lang={lang} settings={settings} mode={mode} setMode={setMode}
        recognize={recognize} setRecognize={setRecognize} />
      <button type="button" className="nw-form-button primary" data-testid={task === 'sync' ? 'sync-start-btn' : 'reindex-start-btn'}
        disabled={loading || !!error || (task === 'sync' && !folders.length)} onClick={start}>
        {task === 'sync' ? <FolderSync size={16} aria-hidden /> : <RefreshCw size={16} aria-hidden />}
        {task === 'sync' ? (zh ? '开始同步' : 'Start sync') : (zh ? '重新分章' : 'Re-index now')}
      </button>
      <MaterialTiers course={course} lang={lang} onChange={onTiersChanged} />
      {!!issues.length && (
        <details className="nw-form-card">
          <summary>{zh ? `导入异常 · ${issues.length}` : `Import issues · ${issues.length}`}</summary>
          <div className="nw-form-compact-list nw-form-list">
            {issues.map((issue, i) => <div className="nw-form-row" key={i}>
              <bdi>{issue.path}</bdi><span className="nw-form-help">{issue.reason}</span>
            </div>)}
          </div>
        </details>
      )}
    </fieldset>
  );
}
