import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, CalendarDays, FileSearch, FolderPlus, Loader2, Plus, Trash2 } from 'lucide-react';
import { apiPost } from '@/lib/api';
import type { CourseInfo, IngestPreview, Lang } from '@/lib/types';
import { toast } from '@/components/ui/sonner';
import { SectionTitle } from './Panel';
import { IndexOptions, type MaterialProps } from './MaterialOptions';
import { canReadScans, indexOptions, type IndexMode } from './modelPrivacy';

const roleLabels = {
  lecture: ['讲义', 'Lecture'], question_bank: ['题库', 'Question bank'],
  review: ['复习', 'Revision'], lab: ['实训', 'Lab'], other: ['其他', 'Other'],
};

type Setup = Pick<CourseInfo, 'template' | 'mode' | 'coach_mode' | 'daily_hours' | 'exam'>;
const defaults: Setup = { template: 'stem_formula', mode: 'closed', coach_mode: 'strict', daily_hours: 2, exam: null };

function CourseSettings({ setup, change, lang }: {
  setup: Setup; change: (s: Setup) => void; lang: Lang;
}) {
  const zh = lang === 'zh';
  function setDate(days: number) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    const exam = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map(n => String(n).padStart(2, '0')).join('-');
    change({ ...setup, exam });
  }
  return (
    <section className="nw-form-card">
      <SectionTitle icon={CalendarDays}>{zh ? '备考安排' : 'Study plan'}</SectionTitle>
      <div className="nw-form-grid">
        <label className="nw-form-field">
          <span>{zh ? '考试日期（可选）' : 'Exam date (optional)'}</span>
          <input type="date" className="nw-form-input" value={setup.exam ?? ''} data-testid="import-exam-date"
            onChange={e => change({ ...setup, exam: e.target.value || null })} />
        </label>
        <label className="nw-form-field">
          <span>{zh ? '每天学习几小时' : 'Hours per day'}</span>
          <input type="number" className="nw-form-input" min={0.01} max={24} step="any" required
            value={setup.daily_hours || ''} data-testid="import-daily-hours"
            onChange={e => change({ ...setup, daily_hours: Number(e.target.value) })} />
        </label>
      </div>
      <div className="nw-form-actions">
        {[3, 7, 14, 30].map(days => (
          <button type="button" key={days} className="nw-form-button plain" onClick={() => setDate(days)}>
            +{days}{zh ? ' 天' : 'd'}
          </button>
        ))}
        {setup.exam && <button type="button" className="nw-form-button plain"
          onClick={() => change({ ...setup, exam: null })}>{zh ? '清除日期' : 'Clear date'}</button>}
      </div>
      <div className="nw-form-grid">
        <label className="nw-form-field">
          <span>{zh ? '考试形式' : 'Exam mode'}</span>
          <select className="nw-form-input" value={setup.mode} data-testid="import-exam-mode"
            onChange={e => change({ ...setup, mode: e.target.value as CourseInfo['mode'] })}>
            <option value="closed">{zh ? '闭卷' : 'Closed book'}</option>
            <option value="open">{zh ? '开卷' : 'Open book'}</option>
          </select>
        </label>
        <label className="nw-form-field">
          <span>{zh ? '引导方式' : 'Coach mode'}</span>
          <select className="nw-form-input" value={setup.coach_mode} data-testid="import-coach-mode"
            onChange={e => change({ ...setup, coach_mode: e.target.value as CourseInfo['coach_mode'] })}>
            <option value="strict">{zh ? '逐步引导' : 'Step by step'}</option>
            <option value="free">{zh ? '自由探索' : 'Free exploration'}</option>
          </select>
        </label>
      </div>
      <label className="nw-form-field">
        <span>{zh ? '学科模板' : 'Subject template'}</span>
        <select className="nw-form-input" value={setup.template} data-testid="import-template"
          onChange={e => change({ ...setup, template: e.target.value as CourseInfo['template'] })}>
          <option value="stem_formula">{zh ? '理工公式' : 'STEM & formulas'}</option>
          <option value="domain_anchor">{zh ? '人文规则' : 'Humanities & rules'}</option>
          <option value="cybersec_ops">{zh ? '网安与计算机实务' : 'Cybersecurity & CS'}</option>
        </select>
      </label>
    </section>
  );
}

type Props = MaterialProps & {
  courses?: CourseInfo[];
  courseNames: string[];
  onClose: () => void;
  active: boolean;
};

export function MaterialIntake({
  lang, settings, course, courses, courseNames, busy, active, onClose, runTask, notify,
  onImported, onRun,
}: Props) {
  const zh = lang === 'zh';
  const [name, setName] = useState('');
  const [dirs, setDirs] = useState(['']);
  const [safe, setSafe] = useState(false);
  const [marked, setMarked] = useState(false);
  const [recognize, setRecognize] = useState(false);
  const [mode, setMode] = useState<IndexMode>('auto');
  const [setup, setSetup] = useState<Setup>(defaults);
  const [editing, setEditing] = useState(false);
  const [preview, setPreview] = useState<IngestPreview | null>(null);
  const [scanning, setScanning] = useState(false);
  const previewVersion = useRef(0);
  const paths = Array.from(new Set(dirs.flatMap(path => path.split(/\r?\n/))
    .map(p => p.trim().replace(/^"(.+)"$/, '$1')).filter(Boolean)));
  const target = name.trim();
  const existing = !preview && courseNames.includes(target);
  const targetInfo = courses?.find(c => c.name === target);
  const selected = preview?.courses.filter(c => c.selected && c.documents > 0 && !courseNames.includes(c.course)) ?? [];
  const showSettings = !existing || editing;

  useEffect(() => {
    previewVersion.current++;
    setPreview(null);
    setScanning(false);
    setRecognize(false);
    setMode('auto');
  }, [dirs, safe]);

  useEffect(() => {
    if (!active) {
      setRecognize(false);
      setMode('auto');
    }
  }, [active]);

  function setCourseName(value: string) {
    if (editing) setSetup(defaults);
    setEditing(false);
    setRecognize(false);
    setMode('auto');
    setName(value);
  }

  async function previewSemester() {
    if (scanning || paths.length !== 1) return;
    setRecognize(false);
    setMode('auto');
    if (preview) {
      setPreview(null);
      return;
    }
    const version = ++previewVersion.current;
    setScanning(true);
    try {
      const result = await apiPost<IngestPreview>('ingest_preview', { path: paths[0], safe });
      if (version !== previewVersion.current) return;
      setMarked(false);
      setEditing(false);
      setSetup(defaults);
      setPreview({
        ...result,
        courses: result.courses.map(c => ({ ...c, selected: c.selected && !courseNames.includes(c.course) })),
      });
    } catch (err) {
      if (version === previewVersion.current) toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      if (version === previewVersion.current) setScanning(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || scanning || (preview ? !selected.length : !target)) return;
    const fields = showSettings ? {
      template: setup.template, mode: setup.mode, coach_mode: setup.coach_mode,
      daily_hours: setup.daily_hours, ...(setup.exam || editing ? { exam_date: setup.exam } : {}),
    } : {};
    const flags = indexOptions('ingest', mode, recognize && !safe && canReadScans(settings), marked);
    setRecognize(false);
    void runTask(async () => {
      if (!paths.length) {
        await apiPost('setup', { course: target, ...fields });
        await onImported(target);
        toast.success(zh ? '课程已保存' : 'Course saved');
        onClose();
        return;
      }
      const targets = preview ? selected.map(c => c.course) : [target];
      const completed = [];
      for (const candidate of targets) {
        const source = preview ? { path: paths[0] + '/' + candidate } : paths.length === 1 ? { path: paths[0] } : { paths };
        const result = await onRun('ingest', {
          course: candidate, ...source, ...fields, ...flags, safe, paper_source: !safe && marked,
          ...(!existing ? { new_only: true } : {}),
        }, (zh ? '导入 · ' : 'Import · ') + candidate);
        if (!result) break;
        if (result.error) {
          toast.error(candidate + ' · ' + result.error);
          continue;
        }
        notify(candidate, result, !!preview);
        completed.push({ name: candidate, result });
      }
      if (preview) toast.info(zh ? `已导入 ${completed.length} / ${targets.length} 门课`
        : `Imported ${completed.length} / ${targets.length} courses`);
      if (completed.length) {
        await onImported(completed[0].name, completed[0].result);
        setDirs(['']);
        setName('');
        setMarked(false);
        setSafe(false);
        setEditing(false);
        setSetup(defaults);
      }
    });
  }

  const ready = !busy && !scanning && (preview ? !!selected.length : !!target && (!existing || editing || !!paths.length));
  return (
    <form onSubmit={submit} className="nw-form-config">
      <fieldset className="nw-form-config" disabled={busy}>
        {!preview && (
          <section className="nw-form-card">
            <SectionTitle icon={BookOpen} action={course && courseNames.includes(course) && (
              <button type="button" className="nw-form-button plain truncated" data-testid="import-append"
                title={course} onClick={() => setCourseName(course)}>
                <span className="nw-form-ellipsis">{zh ? `追加到 ${course}` : `Add to ${course}`}</span>
              </button>
            )}>{zh ? '课程名称' : 'Course name'}</SectionTitle>
            <input className="nw-form-input" type="text" autoComplete="off" aria-label={zh ? '课程名称' : 'Course name'}
              placeholder={zh ? '例如，线性代数' : 'e.g. Linear Algebra'} data-testid="import-name" required
              value={name} list="material-courses" onChange={e => setCourseName(e.target.value)} />
            <datalist id="material-courses">{courseNames.map(c => <option key={c} value={c} />)}</datalist>
            {existing && (
              <label className="nw-form-option">
                <input type="checkbox" checked={editing} data-testid="import-edit-config"
                  onChange={e => {
                    setEditing(e.target.checked);
                    setSetup(e.target.checked && targetInfo ? targetInfo : defaults);
                  }} />
                <span>{zh ? '同时修改这门课的备考安排' : 'Also change this course’s study plan'}</span>
              </label>
            )}
            {existing && !editing && <p className="nw-form-help">
              {zh ? '仅追加资料，保留原有备考安排。' : 'Adds material and preserves the study plan.'}
            </p>}
          </section>
        )}
        <section className="nw-form-card">
          <SectionTitle icon={FolderPlus} action={
            <button type="button" className="nw-form-button plain" onClick={() => setDirs(old => [...old, ''])}>
              <Plus size={15} aria-hidden />{zh ? '添加目录' : 'Add folder'}
            </button>
          }>{zh ? '电脑上的资料目录' : 'Local folders'}</SectionTitle>
          {dirs.map((dir, index) => (
            <div className="nw-form-inline" key={index}>
              <input type="text" autoComplete="off" spellCheck={false} className="nw-form-input nw-form-code" value={dir}
                aria-label={(zh ? '资料目录 ' : 'Folder ') + (index + 1)} data-testid={`import-folder-${index}`}
                placeholder={zh ? '粘贴本地文件夹路径' : 'Paste a folder path'}
                onChange={e => {
                  const value = e.target.value;
                  setDirs(old => old.map((p, i) => index === i ? value : p));
                }}
                onPaste={e => {
                  const lines = e.clipboardData.getData('text/plain').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
                  if (lines.length < 2) return;
                  e.preventDefault();
                  setDirs(old => old.flatMap((p, i) => index === i ? lines : [p]));
                }} />
              {dirs.length > 1 && (
                <button type="button" className="nw-form-button plain icon" aria-label={(zh ? '移除目录 ' : 'Remove folder ') + (index + 1)}
                  onClick={() => setDirs(old => old.filter((_, i) => i !== index))}>
                  <Trash2 size={16} aria-hidden />
                </button>
              )}
            </div>
          ))}
          {!paths.length ? <p className="nw-form-help">{zh
            ? '支持一次粘贴多行路径。新建课程可留空，稍后再补资料。' : 'Paste multiple paths, one per line. You can add material after creating a course.'}</p> : (
            <div className="nw-form-actions">
              <label className="nw-form-option">
                <input type="checkbox" checked={safe} onChange={e => { setSafe(e.target.checked); if (e.target.checked) setMarked(false); }} />
                <span>{zh ? '仅导入 MD / TXT 文本' : 'MD / TXT files only'}</span>
              </label>
              {!preview && !safe && <label className="nw-form-option">
                <input type="checkbox" checked={marked} data-testid="import-paper-source"
                  onChange={e => { setMarked(e.target.checked); setRecognize(false); }} />
                <span>{zh ? '标记为真题目录并拆卷' : 'Mark as past papers and split'}</span>
              </label>}
            </div>
          )}
          {paths.length === 1 && (
            <button type="button" className="nw-form-button" data-testid="semester-preview" disabled={scanning}
              onClick={previewSemester}>
              {scanning ? <Loader2 size={16} className="animate-spin" /> : <FileSearch size={16} aria-hidden />}
              {preview ? (zh ? '返回单课导入' : 'Back to one course')
                : (zh ? '预览学期目录，批量建课' : 'Preview semester folder')}
            </button>
          )}
          {preview && (
            <div data-testid="semester-courses" className="nw-form-stack">
              <p className="nw-form-help">{zh ? `${preview.courses.length} 门候选课，${preview.documents} 份文档。跳过 ${preview.skipped_noise} 项，超限 ${preview.oversize} 项。`
                : `${preview.courses.length} courses, ${preview.documents} files, ${preview.skipped_noise} skipped, ${preview.oversize} oversized.`}</p>
              <div className="nw-form-list nw-form-compact-list">
                {preview.courses.map((item, idx) => {
                  const duplicate = courseNames.includes(item.course);
                  return <div key={item.course}>
                    <label className="nw-form-option">
                      <input type="checkbox" checked={!duplicate && item.selected}
                        disabled={duplicate || !item.documents}
                        onChange={() => {
                          setRecognize(false);
                          setMode('auto');
                          setPreview({ ...preview, courses: preview.courses.map((v, i) =>
                            idx === i ? { ...v, selected: !v.selected } : v) });
                        }} />
                      <strong>{item.course}</strong>
                      <small>{duplicate ? (zh ? '已存在' : 'Already exists')
                        : (zh ? `${item.documents} 份资料` : `${item.documents} files`)}</small>
                    </label>
                    {item.roles.map(r => <p className="nw-form-help" key={r.name}>
                      {roleLabels[r.role][zh ? 0 : 1]} · {r.name} ({r.documents})
                    </p>)}
                    {!!item.files?.length && (
                      <details><summary>{zh ? '预估资料优先级' : 'Estimated priorities'}</summary>
                        {item.files.map(f => <p className="nw-form-help" key={f.path}>
                          <strong>{f.tier}</strong> · {f.path} · {f.reason}
                        </p>)}
                      </details>
                    )}
                  </div>;
                })}
              </div>
            </div>
          )}
        </section>
        {!!paths.length && (
          <IndexOptions task="ingest" lang={lang} settings={settings} mode={mode} setMode={setMode}
            recognize={recognize} setRecognize={setRecognize} marked={marked} safe={safe} />
        )}
        {showSettings && <CourseSettings setup={setup} change={setSetup} lang={lang} />}
      </fieldset>
      <div className="nw-form-sticky-submit">
        <button type="button" className="nw-form-button" onClick={onClose}>
          {busy ? (zh ? '后台运行' : 'Run in background') : (zh ? '取消' : 'Cancel')}
        </button>
        <button type="submit" className="nw-form-button primary" data-testid="import-submit-btn" disabled={!ready}>
          {busy && <Loader2 size={16} className="animate-spin" />}
          {preview ? (zh ? `导入 ${selected.length} 门课` : `Import ${selected.length} courses`)
            : paths.length ? (zh ? '开始导入' : 'Import')
            : existing ? (zh ? '保存课程' : 'Save course') : (zh ? '创建课程' : 'Create course')}
        </button>
      </div>
    </form>
  );
}
