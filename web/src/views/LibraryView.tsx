import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Archive, ArchiveRestore, ArrowUpRight, BookMarked, Check, Clock3, DatabaseBackup, Download,
  FileArchive, FolderPlus, History, LibraryBig, Loader2, Pencil, Plus, RefreshCw, RotateCcw,
  ShieldAlert, ShieldCheck, Trash2, Undo2,
} from 'lucide-react';
import { ApiError, downloadCoursePackage, studyApi } from '@/lib/api';
import type { BackupHealth, CourseDeletion, CourseInfo, Lang, LocalSnapshot } from '@/lib/types';
import { validateNewName, type LibraryChange } from '@/lib/libraryState';
import { useWorkspace } from '@/lib/workspaceStore';
import { toast } from '@/components/ui/sonner';
import '@/styles/library.css';

type Tab = 'courses' | 'backups' | 'trash';
type Edit = { action: 'rename' | 'delete'; name: string };
type Deleted = CourseDeletion & { deleted_at: string };
type Props = {
  courses: CourseInfo[];
  course: string;
  lang: Lang;
  health: BackupHealth | null;
  undoId: string | null;
  onHealth: (health: BackupHealth) => void;
  onChange: (change: LibraryChange) => Promise<void>;
  onStudy: (name: string) => void;
  initialTab?: Tab;
  onTabChange: (tab: Tab) => void;
};

function errorMessage(issue: unknown, zh: boolean) {
  if (issue instanceof ApiError) {
    if (issue.status === 409) return zh ? '请先结束正在运行的后台任务，再手动操作。' : 'Finish active jobs before trying again.';
    if (issue.status === 423) return zh ? '请先完成闭卷考试。' : 'Finish the closed exam first.';
    if (issue.status === 404) return zh ? '记录不存在或已过期，请刷新列表。' : 'Record missing or expired. Refresh the list.';
    if (/already exists|overwrite|conflict/i.test(issue.message)) return zh ? '已有同名课程，请先改名。' : 'Rename the existing course first.';
    if (/size|exceeds/i.test(issue.message)) return zh ? '课程超过可撤销包上限，未删除。' : 'Course too large for an undo bundle. Nothing deleted.';
  }
  return zh ? '未能确认操作结果。请刷新列表核对，系统不会自动重试。' : 'Could not confirm the result. Refresh the list to check. No automatic retry.';
}

function timeLabel(iso: string | null, lang: Lang) {
  return iso ? new Date(iso).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }) : '—';
}

function CourseEdit({ edit, names, lang, onCancel, onSave }: {
  edit: Edit; names: string[]; lang: Lang; onCancel: () => void; onSave: (value: string) => void;
}) {
  const zh = lang === 'zh';
  const rename = edit.action === 'rename';
  const [value, setValue] = useState(rename ? edit.name : '');
  const invalid = rename ? validateNewName(value, edit.name, names) : value !== edit.name;
  const error = invalid === 'duplicate' ? (zh ? '已有同名课程' : 'Name already in use')
    : invalid === 'invalid' ? (zh ? '请用 1–120 个可见字符，首尾不要留空格。' : 'Use 1–120 printable characters with no surrounding spaces.') : '';
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!invalid) onSave(value);
  }
  const label = rename ? (zh ? '新课程名' : 'New course name')
    : (zh ? '输入完整课名「' + edit.name + '」以删除' : 'Type “' + edit.name + '” to delete');
  return (
    <form className="nw-edit" onSubmit={submit} onKeyDown={e => { if (e.key === 'Escape') onCancel(); }}>
      <label>
        <strong>{label}</strong>
        <input autoFocus className="nw-input" data-testid="course-confirm-input" value={value}
          autoComplete="off" onChange={e => setValue(e.target.value)} aria-invalid={!!error} />
      </label>
      {error && <p role="alert" className="nw-error">{error}</p>}
      <p>{rename
        ? (zh ? '学习记录和本浏览器中的离线草稿会一起改名。其他设备请先同步。' : 'History and offline drafts in this browser move with the course. Sync other devices first.')
        : (zh ? '课程移入回收站，7 天内可恢复。电脑上的资料原件不受影响。请先同步手机作答。' : 'Recoverable for 7 days. Original files stay on disk. Sync phone answers first.')}</p>
      <div className="nw-actions">
        <button type="button" className="nw-btn" onClick={onCancel}>{zh ? '取消' : 'Cancel'}</button>
        <button type="submit" data-testid="course-confirm" disabled={!!invalid} className={'nw-btn ' + (rename ? 'primary' : 'destructive')}>
          {rename ? (zh ? '确认改名' : 'Rename') : (zh ? '移入回收站' : 'Move to trash')}
        </button>
      </div>
    </form>
  );
}

export function LibraryView({ course, courses, lang, health, onHealth, undoId, onChange, onStudy, initialTab, onTabChange }: Props) {
  const zh = lang === 'zh';
  const { panel } = useWorkspace();
  const [tab, setTab] = useState<Tab>(initialTab ?? 'courses');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [selected, setSelected] = useState<LocalSnapshot | null>(null);
  const [trash, setTrash] = useState<Deleted[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lastDelete, setLastDelete] = useState<CourseDeletion | null>(null);
  const active = useRef(false);
  const epoch = useRef(0);
  const changeTab = (next: Tab) => {
    setTab(next);
    onTabChange(next);
    setEdit(null);
    setSelected(null);
    setError('');
    setNotice('');
  };
  useEffect(() => {
    if (initialTab && initialTab !== tab) {
      setTab(initialTab);
      setSelected(null);
      setEdit(null);
      setError('');
    }
  }, [initialTab, tab]);
  const reload = useCallback(async (retry = false) => {
    const ticket = ++epoch.current;
    setLoading(true);
    setError('');
    const [backup, removed] = await Promise.allSettled([
      retry ? studyApi.backupHealth(true) : studyApi.listSnapshots(), studyApi.courseTrash(),
    ]);
    if (ticket !== epoch.current) return;
    if (backup.status === 'fulfilled') onHealth(backup.value);
    if (removed.status === 'fulfilled') setTrash(removed.value.courses);
    if (backup.status === 'rejected' || removed.status === 'rejected') {
      setError(zh ? '部分列表未能刷新，请稍后重新读取。' : 'Some lists could not be refreshed. Reload to check.');
    }
    setLoading(false);
  }, [onHealth, zh]);
  useEffect(() => {
    void reload();
    return () => { epoch.current++; };
  }, [reload, courses]);
  async function perform(work: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (err) { setError(errorMessage(err, zh)); }
    finally { active.current = false; setBusy(false); }
  }
  function recover(item: CourseDeletion) {
    void perform(async () => {
      await studyApi.undoDelete(item.course, item.undo_id);
      setLastDelete(null);
      await onChange({ kind: 'recover', course: item.course });
      setNotice(zh ? '已恢复「' + item.course + '」' : 'Recovered ' + item.course);
    });
  }
  function restore(id: string) {
    void perform(async () => {
      const result = await studyApi.restoreSnapshot(id);
      setSelected(null);
      setLastDelete(null);
      await onChange({ kind: 'restore', course: null, undoId: result.undo_snapshot_id });
      setNotice(zh ? '已切换到所选学习库。' : 'The selected library is now active.');
    });
  }
  function saveCourse(target: Edit, value: string) {
    void perform(async () => {
      if (target.action === 'rename') {
        const saved = await studyApi.renameCourse(target.name, value);
        await onChange({ kind: 'rename', course: saved.course, previous: saved.previous_name });
        setNotice(zh ? '已改名为「' + saved.course + '」' : 'Renamed to ' + saved.course);
      } else {
        const deleted = await studyApi.deleteCourse(target.name, value);
        setLastDelete(deleted);
        await onChange({ kind: 'delete', course: deleted.course });
      }
      setEdit(null);
    });
  }
  function toggleArchive(item: CourseInfo) {
    void perform(async () => {
      const saved = await studyApi.setCourseStatus(item.name, item.status === 'archived' ? 'active' : 'archived');
      await onChange({ kind: 'status', course: saved.course, status: saved.status });
      setNotice(saved.status === 'archived' ? (zh ? '已归档，学习进度保留。' : 'Archived with progress intact.')
        : (zh ? '课程已恢复学习。' : 'Course active again.'));
    });
  }
  function createCheckpoint() {
    void perform(async () => {
      const res = await studyApi.createSnapshot();
      await reload();
      setNotice((zh ? '已创建手动快照 · ' : 'Checkpoint saved · ') + timeLabel(res.snapshot.created_at, lang));
    });
  }
  const portable = () => panel.set({ kind: 'importer', tab: 'snapshot' });
  const tabs = [
    ['courses', LibraryBig, zh ? '全部课程' : 'Courses', courses.length],
    ['backups', History, zh ? '时间机器' : 'Time machine', health?.snapshots.length],
    ['trash', Trash2, zh ? '回收站' : 'Trash', trash.length],
  ] as const;
  const labels = {
    undo: zh ? '恢复前撤销点' : 'Pre-restore', manual: zh ? '手动快照' : 'Manual', daily: zh ? '每日备份' : 'Daily',
  };
  return (
    <div className="nw-page nw-library" data-testid="library-view">
      <header className="nw-heading">
        <h1>{zh ? '课程与数据' : 'Library'}</h1>
        <div className="nw-actions">
          <button className="nw-icon" aria-label={zh ? '刷新列表' : 'Refresh lists'} disabled={loading || busy} onClick={() => void reload()}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />
          </button>
          <button className="nw-btn" onClick={portable} disabled={busy}><FileArchive />{zh ? '便携备份' : 'Backup ZIP'}</button>
          {tab === 'backups' ?
            <button className="nw-btn primary" disabled={busy} data-testid="snapshot-create" onClick={createCheckpoint}>
              <Plus />{zh ? '创建快照' : 'Create snapshot'}</button> :
            <button className="nw-btn primary" disabled={busy} onClick={() => panel.set({ kind: 'importer', tab: 'import' })}>
              <FolderPlus />{zh ? '导入课程' : 'Import course'}</button>}
        </div>
      </header>
      <div className="nw-tabs" role="group" aria-label={zh ? '管理范围' : 'Library sections'}>
        {tabs.map(([id, Icon, label, count]) => (
          <button key={id} data-testid={'library-' + id} disabled={busy} aria-pressed={tab === id} onClick={() => changeTab(id)}>
            <Icon />{label}{count != null && <span>{count}</span>}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        {busy && <p className="nw-notice" role="status"><Loader2 className="animate-spin" />{zh ? '正在更新学习库，请稍候…' : 'Updating the library…'}</p>}
        {notice && <p className="nw-notice good"><Check />{notice}</p>}
        {error && <p className="nw-notice danger" role="alert">{error}</p>}
      </div>
      <fieldset disabled={busy} className="nw-library-body" aria-busy={busy}>
        {lastDelete && <div className="nw-notice">
          <span>{lastDelete.course}{zh ? ' 已移入回收站。' : ' moved to trash.'}</span>
          <button className="nw-btn" data-testid="course-undo-now" onClick={() => recover(lastDelete)}><Undo2 />{zh ? '撤销删除' : 'Undo deletion'}</button>
        </div>}
        {undoId && (
          <div className="nw-notice undo" data-testid="restore-undo">
            <RotateCcw />
            <div><strong>{zh ? '可撤回上一次整库恢复' : 'Undo the last full restore'}</strong>
              <p>{zh ? '将再次替换所有课程，清除本浏览器的学习草稿，并保存当前库作为新撤销点。' : 'This replaces all courses, clears local drafts and saves a new undo checkpoint.'}</p>
              <code dir="ltr">{undoId}</code>
            </div>
            <button className="nw-btn" data-testid="snapshot-undo" onClick={() => restore(undoId)}>{zh ? '撤回整库恢复' : 'Undo full restore'}</button>
          </div>
        )}
        {tab === 'courses' && <>
          <p className="nw-help">{zh ? '归档会暂停学习和模考，仍可查资料、看图谱或导出。' : 'Archiving pauses study and exams. Search, graphs and export remain available.'}</p>
          <div className="nw-sheet">
            {!courses.length && <p className="nw-blank">{zh ? '还没有课程。可以导入资料，或从时间机器、回收站找回。' : 'Import a course or recover one from backups or trash.'}</p>}
            {courses.map(c => {
              const archived = c.status === 'archived';
              const StatusIcon = archived ? Archive : BookMarked;
              return <article className="nw-library-item" key={c.name} data-testid="library-course">
                <div className="nw-library-line">
                  <StatusIcon aria-hidden="true" />
                  <div className="nw-library-name">
                    <strong>{c.name}</strong>
                    {course === c.name && <span className="nw-chip">{zh ? '当前' : 'Current'}</span>}
                    {archived && <span className="nw-chip muted">{zh ? '已归档' : 'Archived'}</span>}
                    <p>{[c.term, c.mode === 'open' ? (zh ? '开卷' : 'Open book') : (zh ? '闭卷' : 'Closed book'),
                      c.exam || (zh ? '未设考期' : 'No exam date')].filter(Boolean).join(' · ')}</p>
                  </div>
                  <div className="nw-actions">
                    <button className="nw-btn quiet" onClick={() => onStudy(c.name)}>
                      {archived ? (zh ? '查看' : 'View') : (zh ? '学习' : 'Study')}<ArrowUpRight /></button>
                    <button className="nw-btn quiet" data-testid="course-rename" onClick={() => setEdit({ name: c.name, action: 'rename' })}>
                      <Pencil />{zh ? '改名' : 'Rename'}</button>
                    <button className="nw-btn quiet" data-testid="course-archive" onClick={() => toggleArchive(c)}>
                      {archived ? <ArchiveRestore /> : <Archive />}{archived ? (zh ? '取消归档' : 'Unarchive') : (zh ? '归档' : 'Archive')}</button>
                    <button className="nw-icon" title={zh ? '导出课程包，包含本机自定义透镜' : 'Export course with custom lenses'}
                      aria-label={zh ? '导出课程包' : 'Export course bundle'} onClick={() => void perform(async () => {
                        await downloadCoursePackage(c.name);
                        toast.success(zh ? '已导出课程包，包含自定义透镜。' : 'Exported course with custom lenses.');
                      })}><Download /></button>
                    <button className="nw-icon danger" data-testid="course-delete" aria-label={zh ? '删除课程' : 'Delete course'}
                      onClick={() => setEdit({ name: c.name, action: 'delete' })}><Trash2 /></button>
                  </div>
                </div>
                {edit?.name === c.name && (
                  <CourseEdit key={edit.action} edit={edit} lang={lang} names={courses.map(row => row.name)}
                    onCancel={() => setEdit(null)} onSave={v => saveCourse(edit, v)} />
                )}
              </article>;
            })}
          </div>
        </>}
        {tab === 'backups' && <>
          <section className="nw-sheet nw-backup-summary" data-testid="backup-health">
            {health?.healthy ? <ShieldCheck /> : health ? <ShieldAlert /> : <DatabaseBackup />}
            <div>
              <h2>{!health ? (zh ? '备份状态待确认' : 'Backup status unknown') : health.healthy
                ? (zh ? '每日备份正常' : 'Daily backup healthy') : (zh ? '每日备份异常' : 'Daily backup needs attention')}</h2>
              <p>{zh ? '最近每日备份' : 'Latest daily'} {health?.latest_daily ?? '—'} · {zh ? '最近检查' : 'Last attempt'} {timeLabel(health?.last_attempt_at ?? null, lang)}</p>
              {health?.error_code && <p className="nw-error">{health.error_code} · {zh ? '约 60 秒后自动重试。建议先保存手动快照。' : 'Retries in about 60 seconds. Save a manual snapshot first.'}</p>}
            </div>
            <button className="nw-btn" data-testid="backup-retry" disabled={loading} onClick={() => void reload(true)}>
              <RefreshCw />{zh ? '重新检查' : 'Retry check'}</button>
          </section>
          <p className="nw-help">{zh ? '本机保留今天和前 6 个自然日的快照。建议另存一份便携备份到其他磁盘。' : 'Snapshots cover today and the previous six calendar days. Save a ZIP on a separate disk as well.'}</p>
          <div className="nw-sheet">
            {!health?.snapshots.length && !loading && <p className="nw-blank">{zh ? '暂无可用快照' : 'No snapshots available'}</p>}
            {health?.snapshots.map(s => <article className="nw-library-item" key={s.snapshot_id}>
              <div className="nw-library-line">
                <Clock3 />
                <div className="nw-library-name">
                  <strong>{timeLabel(s.created_at, lang)}</strong><span className="nw-chip muted">{labels[s.kind]}</span>
                  <p>{s.bytes < 1048576 ? Math.ceil(s.bytes / 1024) + ' KiB' : (s.bytes / 1048576).toFixed(1) + ' MiB'}</p>
                </div>
                <button className="nw-btn" data-testid="snapshot-choose" aria-expanded={s.snapshot_id === selected?.snapshot_id} onClick={() => setSelected(s)}>
                  <History />{zh ? '恢复…' : 'Restore…'}</button>
              </div>
              {s.snapshot_id === selected?.snapshot_id && (
                <section className="nw-edit" data-testid="snapshot-confirmation" role="alert">
                  <strong>{zh ? '将整个学习库恢复到 ' : 'Restore the entire library to '}{timeLabel(s.created_at, lang)}</strong>
                  <p>{zh ? '所有课程的资料记录、入库媒体、作答和学习进度都将被替换，包含未选中的课程。本浏览器会清空旧课程状态、未提交草稿和离线题包。请先同步其他设备的作答。' : 'This replaces records, stored media, answers and progress in every course, including unselected ones. This browser clears old sessions, unsent drafts and offline decks. Sync other devices first.'}</p>
                  <p>{zh ? '不会改变磁盘原件、模型配置、凭证及回收站。恢复前会自动创建撤销点。' : 'Original files, model settings, credentials and trash are unchanged. A pre-restore checkpoint is saved automatically.'}</p>
                  <div className="nw-actions">
                    <button className="nw-btn" onClick={() => setSelected(null)}>{zh ? '取消' : 'Cancel'}</button>
                    <button className="nw-btn destructive" data-testid="snapshot-confirm" onClick={() => restore(s.snapshot_id)}>{zh ? '确认恢复整个学习库' : 'Restore all courses'}</button>
                  </div>
                </section>
              )}
            </article>)}
          </div>
        </>}
        {tab === 'trash' && <>
          <p className="nw-help">{zh ? '删除后保留 7 天。若已有同名课程，请先为它改名再找回。' : 'Recover within 7 days. Rename a conflicting course before restoring.'}</p>
          <div className="nw-sheet">
            {!trash.length && !loading && <p className="nw-blank">{zh ? '回收站是空的。' : 'Trash is empty.'}</p>}
            {trash.map(t => <article className="nw-library-item nw-library-line" key={t.undo_id}>
              <Trash2 />
              <div className="nw-library-name"><strong>{t.course}</strong>
                <p>{zh ? '删除于 ' : 'Deleted '}{timeLabel(t.deleted_at, lang)} · {zh ? '到期 ' : 'Expires '}{timeLabel(t.expires_at, lang)}</p>
              </div>
              <button className="nw-btn" data-testid="course-recover" onClick={() => recover(t)}
                disabled={courses.some(c => c.name === t.course)}><RotateCcw />{zh ? '恢复课程' : 'Recover'}</button>
            </article>)}
          </div>
        </>}
      </fieldset>
    </div>
  );
}
