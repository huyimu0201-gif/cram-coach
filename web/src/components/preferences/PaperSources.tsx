import { useEffect, useState } from 'react';
import { FileSearch, Loader2, RefreshCw, Scissors } from 'lucide-react';
import { apiPost } from '@/lib/api';
import { PAPER_ROLE_META } from '@/lib/i18n';
import type { Lang, PaperSourceItem, PaperSplitItem } from '@/lib/types';
import { SectionTitle } from './Panel';
import { ScanConsent, type MaterialProps } from './MaterialOptions';
import { canReadScans, indexOptions } from './modelPrivacy';

export function SplitItems({ items, lang }: { items: PaperSplitItem[]; lang: Lang }) {
  const zh = lang === 'zh';
  const [limit, setLimit] = useState(40);
  if (!items.length) return null;
  return (
    <details className="nw-form-card" data-testid="paper-detail">
      <summary>{zh ? `拆卷明细 · ${items.length} 题` : `Split details · ${items.length} questions`}</summary>
      <div className="nw-form-compact-list">
        <table className="nw-form-split-table">
          <thead><tr>
            <th>{zh ? '题号' : 'No.'}</th><th>{zh ? '分值' : 'Points'}</th>
            <th>{zh ? '答案' : 'Key'}</th><th>{zh ? '页 ID' : 'Page ID'}</th>
          </tr></thead>
          <tbody>
            {items.slice(0, limit).map(row => <tr key={row.question_id}>
              <td>{row.number}</td><td>{row.points ?? '—'}</td>
              <td>{row.has_answer ? (zh ? '已配对' : 'Paired') : (zh ? '缺失' : 'Missing')}</td>
              <td>{row.page_id}</td>
            </tr>)}
          </tbody>
        </table>
        {limit < items.length && <button type="button" className="nw-form-button" onClick={() => setLimit(n => n + 40)}>
          {zh ? '显示更多' : 'Show more'}
        </button>}
      </div>
    </details>
  );
}

type Selection = { paper: number | 'all'; answer?: number };

export function PaperSources({
  course, lang, settings, onRun, onImported, busy, runTask, notify,
}: MaterialProps) {
  const zh = lang === 'zh';
  const [sources, setSources] = useState<PaperSourceItem[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [recognize, setRecognize] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(24);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setSelection(null);
    setRecognize(false);
    void apiPost<{ sources: PaperSourceItem[] }>('paper_sources', { course })
      .then(res => { if (active) setSources(res.sources); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [course, refresh]);

  const marked = sources.filter(s => s.role === 'paper');
  const candidates = sources.filter(s => s.role === 'candidate');
  const rest = sources.filter(s => s.role === 'document' || s.role === 'answer');
  const filtered = [...candidates, ...marked, ...rest].filter(s => s.filename.toLowerCase().includes(filter.trim().toLowerCase()));

  const choose = (next: Selection) => {
    setSelection(prev => prev?.paper === next.paper ? null : next);
    setRecognize(false);
  };

  function split(selected: Selection) {
    if (busy) return;
    const all = selected.paper === 'all';
    const payload = {
      course, ...indexOptions('paper_split', 'auto', recognize && canReadScans(settings)),
      ...(!all ? { file_id: selected.paper } : {}),
      ...(!all && selected.answer ? { answer_file_id: selected.answer } : {}),
    };
    setRecognize(false);
    void runTask(async () => {
      const result = await onRun('paper_split', payload, (zh ? '拆卷 · ' : 'Split · ') + course);
      if (!result) return;
      if (result.error) throw new Error(result.error);
      notify(course, result);
      await onImported(course, result);
      setRefresh(n => n + 1);
    });
  }

  function confirm(selected: Selection) {
    const all = selected.paper === 'all';
    const answers = all ? [] : sources.filter(s => s.file_id !== selected.paper && s.role !== 'paper');
    return (
      <div className="nw-form-stack">
        {all ? (
          <p className="nw-form-help">
            {zh ? `仅处理已标记的 ${marked.length} 份试卷及其配对答案。`
              : `Only the ${marked.length} marked papers and their answer keys are included.`}
          </p>
        ) : (
          <label className="nw-form-field">
            <span>{zh ? '配对同目录的答案卷' : 'Pair an answer key from the same folder'}</span>
            <select className="nw-form-input" value={selected.answer ?? ''} data-testid="paper-answer-file"
              onChange={e => {
                setSelection({ paper: selected.paper, answer: e.target.value ? Number(e.target.value) : undefined });
                setRecognize(false);
              }}>
              <option value="">{zh ? '自动匹配同目录或卷尾答案' : 'Auto-match a nearby or appended key'}</option>
              {answers.map(a => <option key={a.file_id} value={a.file_id}>#{a.file_id} {a.filename}</option>)}
            </select>
          </label>
        )}
        <ScanConsent task="paper_split" lang={lang} settings={settings} permitted={recognize} onChange={setRecognize} />
        <p className="nw-form-help">{zh ? '拆卷后会隔离原页与答案，保留题目用于学习。未勾选识别时，仅读取已有文字。'
          : 'The original pages and keys will be sealed. Questions stay available for study. Without permission only existing text is used.'}</p>
        <button type="button" data-testid="paper-split-confirm" className="nw-form-button primary"
          onClick={() => split(selected)}>
          <Scissors size={16} aria-hidden />{all ? (zh ? '确认批量拆卷' : 'Confirm batch split') : (zh ? '确认拆卷' : 'Confirm split')}
        </button>
      </div>
    );
  }

  return (
    <fieldset className="nw-form-config" disabled={busy}>
      <section className="nw-form-card">
        <SectionTitle icon={FileSearch} action={
          <button type="button" className="nw-form-button plain" disabled={loading} onClick={() => setRefresh(n => n + 1)}>
            <RefreshCw size={15} aria-hidden />{zh ? '刷新' : 'Refresh'}
          </button>
        }>{course} · {zh ? '试卷与答案' : 'Papers & keys'}</SectionTitle>
        <p className="nw-form-help">{zh ? '疑似试卷默认封存。选择试卷、核对答案卷，再确认拆分。'
          : 'Candidates stay sealed. Select a paper and review the answer key before splitting.'}</p>
        {loading ? <div role="status"><Loader2 className="animate-spin" size={18} /></div>
          : error ? <p role="alert" className="nw-form-note danger">{error}</p>
          : !sources.length ? <p className="nw-form-note">{zh ? '这门课还没有可用的 PDF。' : 'No eligible PDFs in this course.'}</p>
          : (
            <>
              <div className="nw-form-row">
                <small>{zh ? `${candidates.length} 份待确认 · ${marked.length} 份已标记`
                  : `${candidates.length} candidates · ${marked.length} marked`}</small>
                {!!marked.length && <button type="button" data-testid="paper-split-all" className="nw-form-button"
                  aria-expanded={selection?.paper === 'all'} onClick={() => choose({ paper: 'all' })}>
                  {zh ? '拆全部已标记卷' : 'Split all marked papers'}
                </button>}
              </div>
              {selection?.paper === 'all' && confirm(selection)}
              {sources.length > 6 && <input type="search" className="nw-form-input" value={filter}
                aria-label={zh ? '筛选 PDF' : 'Filter PDFs'} placeholder={zh ? '搜索文件名' : 'Search file names'}
                onChange={e => { setFilter(e.target.value); setLimit(24); setSelection(null); setRecognize(false); }} />}
            </>
          )}
      </section>
      {!loading && !error && filtered.slice(0, limit).map(src => {
        const active = selection?.paper === src.file_id;
        return (
          <section className="nw-form-card" key={src.file_id}>
            <div className="nw-form-row">
              <strong>{src.filename}</strong>
              <span className={src.role === 'candidate' ? 'text-[var(--warn)]' : 'nw-form-help'}>{PAPER_ROLE_META[src.role][lang]}</span>
            </div>
            <div className="nw-form-row">
              <small>{zh ? `${src.pages} 页 · 已处理 ${src.completed_pages} 页 · ${src.questions} 题`
                : `${src.completed_pages} / ${src.pages} pages processed · ${src.questions} questions`}</small>
              {src.role !== 'answer' && (
                <button type="button" aria-expanded={active} data-testid={`paper-select-${src.file_id}`} className="nw-form-button"
                  onClick={() => choose({ paper: src.file_id, answer: src.answer_file_id ?? undefined })}>
                  {active ? (zh ? '收起' : 'Collapse') : (zh ? '配对与拆卷' : 'Pair & split')}
                </button>
              )}
            </div>
            {active && selection && confirm(selection)}
          </section>
        );
      })}
      {!loading && !error && filtered.length > limit && (
        <button type="button" className="nw-form-button" onClick={() => setLimit(n => n + 24)}>
          {zh ? '显示更多 PDF' : 'Show more PDFs'}
        </button>
      )}
    </fieldset>
  );
}
