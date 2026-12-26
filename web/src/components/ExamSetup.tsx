import { useMemo, useState } from 'react';
import { ArrowRight, ClipboardCheck, Clock, FileText, Loader2, Lock, Play, Plus, Trash2 } from 'lucide-react';
import { QUESTION_KIND_META } from '@/lib/i18n';
import { validateBlueprintDraft, type BlueprintDraftRow } from '@/lib/v5Helpers';
import type { Lang, QuestionKind, SubmittedExamSummary } from '@/lib/types';
import '@/styles/exam.css';

type OptionsProps = {
  course: string; lang: Lang; creating: boolean; modelAvailable: boolean; dualAvailable: boolean;
  recent: SubmittedExamSummary[]; onOpen: (id: number) => void; onDisputes: () => void;
  onCreate: (payload: Record<string, unknown>, supplement: boolean) => void;
};
const defaults: BlueprintDraftRow[] = [
  { type: 'choice', count: '1', points: '20' },
  { type: 'calculation', count: '1', points: '35' },
  { type: 'short', count: '1', points: '45' },
];

function Blueprint({ rows, change, zh }: {
  rows: BlueprintDraftRow[]; change: (rows: BlueprintDraftRow[]) => void; zh: boolean;
}) {
  function modify(index: number, patch: Partial<BlueprintDraftRow>) {
    change(rows.map((r, i) => index === i ? { ...r, ...patch } : r));
  }
  return <div className="nw-blueprint" data-testid="mock-blueprint-editor">
    <div className="nw-blueprint-row">
      <span>{zh ? '题型' : 'Type'}</span><span>{zh ? '数量' : 'Count'}</span><span>{zh ? '每题分值' : 'Points'}</span>
    </div>
    {rows.map((group, i) => <div key={i} className="nw-blueprint-row">
      <select className="nw-input" aria-label={(zh ? '题型 ' : 'Type ') + (i + 1)} value={group.type}
        onChange={e => modify(i, { type: e.target.value as QuestionKind })}>
        {(['choice', 'calculation', 'short'] as const).map(type =>
          <option key={type} value={type}>{zh ? QUESTION_KIND_META[type].zh : QUESTION_KIND_META[type].en}</option>)}
      </select>
      <input className="nw-input" inputMode="numeric" value={group.count} aria-label={(zh ? '数量 ' : 'Count ') + (i + 1)}
        onChange={e => modify(i, { count: e.target.value })} />
      <input className="nw-input" inputMode="numeric" value={group.points} aria-label={(zh ? '每题分值 ' : 'Points ') + (i + 1)}
        onChange={e => modify(i, { points: e.target.value })} />
      <button type="button" className="nw-icon danger" aria-label={(zh ? '删除题组 ' : 'Remove group ') + (i + 1)}
        disabled={rows.length === 1} onClick={() => change(rows.filter((_, n) => n !== i))}><Trash2 /></button>
    </div>)}
    <button type="button" className="nw-btn" disabled={rows.length >= 100} onClick={() => change([...rows, { type: 'short', count: '1', points: '10' }])}>
      <Plus />{zh ? '添加题组' : 'Add group'}</button>
  </div>;
}

export function ExamSetup({ course, lang, creating, modelAvailable, dualAvailable, recent, onCreate, onOpen, onDisputes }: OptionsProps) {
  const zh = lang === 'zh';
  const [mode, setMode] = useState<'open' | 'closed'>('open');
  const [minutes, setMinutes] = useState(90);
  const [count, setCount] = useState('10');
  const [custom, setCustom] = useState(false);
  const [rows, setRows] = useState(defaults);
  const [dual, setDual] = useState(false);
  const [fill, setFill] = useState(false);
  const blueprint = useMemo(() => validateBlueprintDraft(rows), [rows]);
  const questions = custom ? blueprint.totalCount : Number(count);
  const valid = custom ? blueprint.valid : /^[1-9]\d{0,2}$/.test(count) && questions <= 100;
  const points = custom ? blueprint.totalPoints : 100;
  const closed = mode === 'closed';
  return <div className="nw-page nw-exam" data-testid="mock-setup">
    <header className="nw-heading">
      <h1>{zh ? '模拟考试' : 'Mock exam'}</h1>
      <button type="button" className="nw-btn" onClick={onDisputes} data-testid="mock-tab-disputes">
        {zh ? '复核争议题' : 'Grading disputes'}<ArrowRight /></button>
    </header>
    <form className="nw-exam-grid" onSubmit={e => {
      e.preventDefault();
      if (creating || !valid) return;
      onCreate({
        course, mode, duration_min: minutes, count: questions, total_points: points,
        dual_grade: dualAvailable && dual, ...(custom && { blueprint: blueprint.groups }),
      }, modelAvailable && fill);
    }}>
      <fieldset className="nw-sheet nw-exam-options" disabled={creating}>
        <h2>{zh ? '组一份试卷' : 'Set up your paper'}</h2>
        <div className="nw-exam-line">
          <b id="exam-mode">{zh ? '考试方式' : 'Mode'}</b>
          <div className="nw-segment" role="group" aria-labelledby="exam-mode">
            {(['open', 'closed'] as const).map(m => <button key={m} type="button" data-testid={'mock-mode-' + m}
              aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === 'closed' && <Lock />}{m === 'open' ? (zh ? '开卷' : 'Open book') : (zh ? '闭卷' : 'Closed book')}
            </button>)}
          </div>
        </div>
        <div className="nw-exam-line"><b id="exam-time">{zh ? '时长' : 'Time'}</b>
          <div className="nw-segment" role="group" aria-labelledby="exam-time">
            {[60, 90, 120].map(m => <button key={m} type="button" data-testid={'mock-dur-' + m} aria-pressed={minutes === m}
              onClick={() => setMinutes(m)}>{m} min</button>)}
          </div>
        </div>
        <div className="nw-exam-line"><b id="exam-plan">{zh ? '选题方式' : 'Question mix'}</b>
          <div className="nw-segment" role="group" aria-labelledby="exam-plan">
            <button type="button" aria-pressed={!custom} onClick={() => setCustom(false)}>{zh ? '自动选题' : 'Automatic'}</button>
            <button type="button" data-testid="mock-blueprint-toggle" aria-pressed={custom} onClick={() => setCustom(true)}>
              {zh ? '指定题型与分值' : 'Custom blueprint'}</button>
          </div>
        </div>
        {custom ? <Blueprint rows={rows} change={setRows} zh={zh} /> : <label className="nw-exam-line">
          <b>{zh ? '题数上限' : 'Question limit'}</b>
          <input className="nw-input" inputMode="numeric" value={count} onChange={e => setCount(e.target.value)} />
        </label>}
        {!valid && <p className="nw-error" role="alert">{zh ? '请输入正整数。题量为 1–100 道，总分不超过 10,000。'
          : 'Use positive whole numbers. Choose 1–100 questions and at most 10,000 points.'}</p>}
        {modelAvailable || dualAvailable ? <div className="nw-exam-ai">
          {modelAvailable && <label><input type="checkbox" checked={fill} onChange={e => setFill(e.target.checked)} />
            {zh ? '题库不足时，用推理模型补题' : 'Let the reasoning model fill gaps'}</label>}
          {dualAvailable && <label><input type="checkbox" checked={dual} onChange={e => setDual(e.target.checked)} />
            {zh ? '交卷时启用模型双评，分差超过 20% 时标记复核' : 'Use two graders and flag discrepancies above 20%'}</label>}
          <p className="nw-help">{zh ? '补题会发送相关课件片段，核分会发送试题、评分依据与作答。数据由你在设置中选择的服务处理。'
            : 'Question generation shares relevant excerpts. Grading shares questions, keys and answers with the providers you selected.'}</p>
        </div> : <p className="nw-help">{zh ? '将使用本机题库组卷。需要模型补题或双评时，可到设置中配置。'
          : 'Using local questions. Configure providers in Settings for generated questions or dual grading.'}</p>}
      </fieldset>
      <div className="nw-exam-summary">
        <section className="nw-sheet">
          <h2><ClipboardCheck />{course}</h2>
          <p className="nw-exam-time"><Clock /> {minutes} min</p>
          <p>{custom ? (zh ? '共 ' : '') : (zh ? '最多 ' : 'Up to ')}
            {valid ? questions : '—'} {zh ? '题' : 'questions'} · {valid ? points : '—'} {zh ? '分' : 'points'}</p>
          <p className={'nw-help' + (closed ? ' warning' : '')} role="status">
            {closed ? (zh ? '交卷前将锁定本课的讲义、提示、复习卡、透镜和导出。' : 'Course materials, hints, review, lenses and exports are locked until submission.')
              : (zh ? '可以查阅本课资料。答题时自动保存，到时自动交卷。' : 'Use your course materials. Answers autosave and the timer triggers submission.')}
          </p>
          <button type="submit" data-testid="mock-create-btn" className="nw-btn primary" disabled={creating || !valid}>
            {creating ? <Loader2 className="animate-spin" /> : <Play />}{creating ? (zh ? '正在组卷…' : 'Preparing…') : zh ? '开始模拟考试' : 'Start exam'}
          </button>
        </section>
        {recent.length > 0 && <section className="nw-sheet" data-testid="mock-recent-reports">
          <h2>{zh ? '最近的报告' : 'Recent reports'}</h2>
          {recent.map(item => <button type="button" key={item.exam_id} className="nw-report-link"
            data-testid="mock-reopen-report-btn" disabled={creating} onClick={() => onOpen(item.exam_id)}>
            <FileText /><span>{item.title}
              <small>{item.mode === 'closed' ? (zh ? '闭卷' : 'Closed') : (zh ? '开卷' : 'Open')}
              {item.submitted_at && ' · ' + new Date(item.submitted_at).toLocaleDateString(zh ? 'zh-CN' : 'en')}
              {!!item.dispute_count && (zh ? ' · 待复核 ' : ' · Disputed ') + item.dispute_count}</small>
            </span>
            <b>{item.score ?? '—'} / {item.total_points}</b>
          </button>)}
        </section>}
      </div>
    </form>
  </div>;
}
