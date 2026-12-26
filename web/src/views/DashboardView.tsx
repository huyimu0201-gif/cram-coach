import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Archive, ArrowRight, CalendarDays, ChevronDown, ChevronRight, Flame, Lock, Play, RefreshCw,
} from 'lucide-react';
import { apiPost, studyApi } from '@/lib/api';
import { ForecastPanel } from '@/components/today/ForecastPanel';
import { FocusPlan } from '@/components/today/FocusPlan';
import { StudyProgress } from '@/components/today/StudyProgress';
import { NumberFlow } from '@/components/ui/NumberFlow';
import { toast } from '@/components/ui/sonner';
import { maxBudget, minBudget, validMinutes } from '@/lib/today';
import type {
  CourseInfo, DashboardResponse, ExamReadiness, Lang, OutlineResponse, OverviewResponse, PriorityItem,
} from '@/lib/types';
import '@/styles/today.css';

type DashboardProps = {
  course: string;
  courses: CourseInfo[];
  dashboard: DashboardResponse | null;
  overview: OverviewResponse | null;
  outline: OutlineResponse | null;
  loading: boolean;
  dataVersion: number;
  onRefresh: (minutes?: number) => Promise<void>;
  onSelectCourse: (course: string) => Promise<void>;
  onSelectConcept: (id: number) => void;
  onResumeStudy: (kind: 'review' | 'practice' | 'tutor', targetId: number) => void;
  onResumeExam: (examId: number) => void;
  onRunLens: (lensId: string, opts?: { conceptId?: number | null; topic?: string }) => void;
  onJumpToFsrs: () => void;
  onJumpToTutor: () => void;
  onOpenMock: () => void;
  onCoursesChanged: () => Promise<void>;
  onPlan: (items: PriorityItem[]) => Promise<void>;
  openingPlan: boolean;
  onManage: () => void;
  lang: Lang;
};

function CourseAllocation({ course, overview, lang, loading, onSelectCourse, onRefresh, onManage }:
  Pick<DashboardProps, 'course' | 'overview' | 'lang' | 'loading' | 'onSelectCourse' | 'onRefresh' | 'onManage'>) {
  const zh = lang === 'zh';
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(String(overview?.minutes ?? '')), [overview?.minutes]);
  if (!overview || overview.courses.length < 2) return null;
  return <details className="nw-sheet nw-allocation">
    <summary data-testid="all-courses">
      <span>{zh ? '多课时间分配' : 'Time across courses'}</span>
      <small>{overview.courses.length} {zh ? '门课程' : 'courses'} · {overview.minutes} min</small><ChevronDown />
    </summary>
    <div>
      <p className="nw-caption">{zh ? '按考期、未过关真题、红牌和到期量估算。这里的总时长只影响跨课建议。'
        : 'Based on deadlines, unfinished originals, red cards and due reviews. This budget only changes cross-course suggestions.'}</p>
      <form className="nw-actions" onSubmit={e => { e.preventDefault(); if (validMinutes(+draft)) void onRefresh(+draft); }}>
        <label>{zh ? '所有课程共 ' : 'Total '}<input type="number" min={minBudget} max={maxBudget} required className="nw-input"
          value={draft} onChange={e => setDraft(e.target.value)} /> min</label>
        <button disabled={loading} className="nw-btn">{zh ? '重新分配' : 'Allocate'}</button>
        <button type="button" className="nw-btn quiet" onClick={onManage}>{zh ? '管理课程' : 'Library'}</button>
      </form>
      {overview.courses.map(item => <button className="nw-alloc-item" key={item.course} aria-current={course === item.course}
        onClick={() => void onSelectCourse(item.course)}>
        <span><b>{item.course}</b><small>{item.locked ? (zh ? '闭卷考试中' : 'Exam locked') :
          (item.exam || (zh ? '未设考期' : 'No exam date')) + (zh ? ' · 到期 ' : ' · Due ') + item.due_count}</small></span>
        <progress max={100} value={item.share_percent} aria-label={item.course} />
        <b>{item.suggested_minutes} min</b><ChevronRight />
      </button>)}
    </div>
  </details>;
}

function StudySettings({ info, lang, onSave, onClose }: {
  info: CourseInfo; lang: Lang; onSave: () => Promise<void>; onClose: () => void;
}) {
  const zh = lang === 'zh';
  const [exam, setExam] = useState(info.exam ?? '');
  const [minutes, setMinutes] = useState(String(Math.max(1, Math.round(info.daily_hours * 60))));
  const [saving, setSaving] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !validMinutes(+minutes)) return;
    setSaving(true);
    try {
      const changed = exam !== (info.exam ?? '');
      await apiPost('setup', { course: info.name, daily_hours: +minutes / 60, ...(changed && { exam_date: exam || null }) });
      await onSave();
      onClose();
    } catch {
      toast.error(zh ? '无法保存，请检查日期和时长。' : 'Could not save. Check your date and study time.');
    } finally { setSaving(false); }
  }
  return <form className="nw-sheet nw-study-settings" onSubmit={save}
    onKeyDown={e => { if (e.key === 'Escape' && !saving) onClose(); }}>
    <label>{zh ? '考试日期' : 'Exam date'}<input className="nw-input" type="date" data-testid="exam-date-input" autoFocus
      min="1900-01-01" max="9999-12-31" value={exam} onChange={e => setExam(e.target.value)} /></label>
    <label>{zh ? '每天可学（分钟）' : 'Minutes per day'}<input className="nw-input" type="number" min={minBudget} max={maxBudget}
      required value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
    <div className="nw-actions">
      <button className="nw-btn primary" data-testid="save-exam-date" disabled={saving}>{zh ? '保存' : 'Save'}</button>
      <button type="button" className="nw-btn" disabled={saving} onClick={onClose}>{zh ? '取消' : 'Cancel'}</button>
      {exam && <button type="button" className="nw-btn quiet" disabled={saving} onClick={() => setExam('')}>{zh ? '清空考期' : 'Clear date'}</button>}
    </div>
    <p className="nw-caption">{zh ? '变更考试日期会根据原始复习间隔重算到期时间，已有评分保留。'
      : 'Changing the exam date recomputes due dates from the original intervals. Grades are kept.'}</p>
  </form>;
}

export function DashboardView(props: DashboardProps) {
  const { course, courses, dashboard, outline, loading, dataVersion, onRefresh, onJumpToTutor, onJumpToFsrs, onCoursesChanged,
    onPlan, openingPlan, onResumeExam, onResumeStudy, onManage, lang } = props;
  const zh = lang === 'zh';
  const info = courses.find(c => c.name === course);
  const archived = info?.status === 'archived';
  const ready = !!dashboard && dashboard.course === course && !dashboard.locked && !archived;
  const [stats, setStats] = useState<ExamReadiness>();
  const [error, setError] = useState(false);
  const [edit, setEdit] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const titles = useMemo(() => new Map((outline?.concepts ?? []).map(c => [c.id, c.title])), [outline]);
  const refresh = useCallback(() => { void onRefresh(); }, [onRefresh]);
  const now = new Date();
  const date = now.toLocaleDateString(zh ? 'zh-CN' : 'en', { weekday: 'long', month: 'long', day: 'numeric' });
  const days = dashboard?.days;
  const exam = dashboard?.active_exam;
  const resume = dashboard?.resume;
  useEffect(() => {
    if (!ready) return;
    let current = true;
    setError(false);
    studyApi.examReadiness(course).then(next => { if (current) setStats(next); })
      .catch(() => { if (current) { setStats(undefined); setError(true); } });
    return () => { current = false; };
  }, [course, ready, dataVersion]);
  const label = days == null ? (zh ? '设置考期' : 'Set exam date') : days === 0 ? (zh ? '今天考试' : 'Exam today')
    : days < 0 ? (zh ? '考后复习' : 'After exam') : zh ? '距考试 ' + days + ' 天' : days + (days === 1 ? ' day left' : ' days left');
  return <div className="nw-page nw-today" data-testid="dashboard-view">
    <header className="nw-heading nw-today-heading">
      <div><h1>{zh ? '今日学习' : 'Today'}</h1><time>{date}</time></div>
      {ready && <div className="nw-actions">
        {!!stats?.review_streak && <span className="nw-streak">
          <Flame />{zh ? '连续复习' : 'Streak'} <NumberFlow value={stats.review_streak} /> {zh ? '天' : stats.review_streak === 1 ? 'day' : 'days'}
        </span>}
        <button ref={editButton} title={info?.exam || undefined} data-testid="set-exam-date" className="nw-btn" onClick={() => setEdit(v => !v)} aria-expanded={edit}>
          <CalendarDays />{label}<ChevronDown /></button>
        <button data-testid="dashboard-refresh" className="nw-icon" onClick={refresh} disabled={loading} aria-label={zh ? '刷新学习计划' : 'Refresh plan'}>
          <RefreshCw className={loading ? 'animate-spin' : ''} /></button>
      </div>}
    </header>
    {ready && edit && info && <StudySettings info={info} lang={lang}
      onSave={async () => { await Promise.all([onCoursesChanged(), onRefresh()]); }}
      onClose={() => { setEdit(false); editButton.current?.focus({ preventScroll: true }); }} />}
    {exam && <div className="nw-notice nw-resume" data-testid={dashboard.locked ? 'dashboard-locked-banner' : 'dashboard-exam-resume'}>
      {dashboard.locked ? <Lock /> : <Play />}
      <span>{dashboard.locked ? (zh ? '闭卷考试进行中，提示、复习和回放暂时隐藏。' : 'Closed exam in progress. Study material is hidden.')
        : (zh ? '有一场开卷模考正在进行。' : 'You have a mock exam in progress.')}</span>
      <button className="nw-btn" onClick={() => onResumeExam(exam.exam_id)}>{zh ? '返回考场' : 'Resume exam'} <ArrowRight /></button>
    </div>}
    {archived ? <div className="nw-notice nw-resume"><Archive />
      <span>{zh ? '这门课已归档。仍可检索资料、查看图谱和导出。' : 'Archived. Search, graph and exports remain available.'}</span>
      <button className="nw-btn" onClick={onManage}>{zh ? '管理课程' : 'Manage courses'}</button>
    </div> : !dashboard ? <div className="nw-loading" role="status">
      {loading ? (zh ? '正在读取课程…' : 'Loading course…') : <>
        {zh ? '未能读取学习计划。' : 'Study plan unavailable.'}
        <button className="nw-btn" onClick={refresh}>{zh ? '重试' : 'Retry'}</button>
      </>}
    </div> : ready && <div className="nw-today-grid">
      <div className="nw-today-main">
        <FocusPlan course={course} lang={lang} dataVersion={dataVersion} onPlan={onPlan} openingPlan={openingPlan} titles={titles}
          onRefresh={refresh} onLearn={onJumpToTutor} onReview={onJumpToFsrs} due={dashboard.due_count} hasConcepts={titles.size > 0} />
        {resume && <button className="nw-sheet nw-resume" onClick={() => onResumeStudy(resume.kind, resume.target_id)} data-testid="resume-study">
          <Play /><span>{zh ? '接着上次学习' : 'Continue where you left off'}</span>
          <b>{resume.kind === 'practice' ? (zh ? '练习' : 'Practice') : resume.kind === 'tutor' ? (zh ? '分步精讲' : 'Tutor') : (zh ? '复习' : 'Review')}
            {resume.kind === 'practice' && !!resume.step && (zh ? ' · 第 ' + resume.step + ' 步' : ' · Step ' + resume.step)}</b><ChevronRight />
        </button>}
        <CourseAllocation course={course} overview={props.overview} lang={lang} loading={loading}
          onSelectCourse={props.onSelectCourse} onRefresh={onRefresh} onManage={onManage} />
      </div>
      <aside className="nw-today-side" aria-label={zh ? '学习洞察' : 'Study insights'}>
        <ForecastPanel stats={stats} lang={lang} error={error} course={course} onRefresh={refresh} onSetExam={() => {
          setEdit(true);
          editButton.current?.scrollIntoView({ block: 'nearest' });
        }} />
        <StudyProgress dashboard={dashboard} courses={courses} streak={stats?.review_streak} lang={lang}
          onSelectConcept={props.onSelectConcept} onResumeExam={onResumeExam} onOpenMock={props.onOpenMock}
          onRunLens={props.onRunLens} onJumpToFsrs={onJumpToFsrs} />
      </aside>
    </div>}
  </div>;
}
