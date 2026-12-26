import { useState } from 'react';
import { Archive, Download, Loader2, Upload } from 'lucide-react';
import { ApiError, downloadSnapshot, importCoursePackage, restoreSnapshot } from '@/lib/api';
import type { Lang, SnapshotRestoreResult } from '@/lib/types';
import { DropzoneField } from '@/components/ui/DropzoneField';
import { playSound } from '@/lib/prismSound';
import { toast } from '@/components/ui/sonner';
import { SectionTitle } from './Panel';

type Props = {
  course: string;
  courseNames: string[];
  onLibraryRestored: (course: string | null, undoId?: string) => Promise<void>;
  busy: boolean;
  setBusy: (value: boolean) => void;
  lang: Lang;
};

const scopes = ['course', 'package', 'all'] as const;
export function PortableSnapshots({ course, courseNames, onLibraryRestored, busy, setBusy, lang }: Props) {
  const zh = lang === 'zh';
  const hasCourses = courseNames.includes(course);
  const [scope, setScope] = useState<(typeof scopes)[number]>(hasCourses ? 'course' : 'all');
  const [name, setName] = useState(hasCourses ? course : '');
  const [file, setFile] = useState<File | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const full = scope === 'all';
  const bundle = scope === 'package';
  const target = name.trim();
  const replace = full || courseNames.includes(target);

  const download = async (target?: string) => {
    setBusy(true);
    setError('');
    setStatus(zh ? '正在打包快照…' : 'Preparing snapshot…');
    try {
      await downloadSnapshot(target);
      toast.success(zh ? '已开始下载快照' : 'Snapshot download started');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setStatus('');
    }
  };

  const restore = async () => {
    if (!file || !confirmed || busy || (!full && !target)) return;
    setError('');
    setBusy(true);
    let restored = false;
    try {
      setStatus(zh ? '正在校验并恢复快照…' : 'Validating and restoring…');
      const result: SnapshotRestoreResult = bundle
        ? await importCoursePackage(target, file, { replace })
        : await restoreSnapshot(file, { course: full ? undefined : target, replace });
      if (!result.ok) throw new Error(zh ? '快照未恢复。' : 'Snapshot was not restored.');
      restored = true;
      setFile(null);
      setConfirmed(false);
      await onLibraryRestored(full ? null : result.course ?? target, result.undo_snapshot_id);
      playSound('crystal');
      toast.success(zh ? `已恢复快照，含 ${result.media} 项媒体${result.remapped ? '，已重映射冲突 ID' : ''}`
        : `Restored ${result.media} media item(s)${result.remapped ? ', with ID remapping' : ''}`);
    } catch (err) {
      if (restored) {
        const message = zh ? '快照已写入，请刷新页面以重新载入课程。' : 'Restore completed. Reload to refresh the course list.';
        setError(message);
        toast.warning(message);
      } else if (err instanceof ApiError && err.status === 409) {
        setError(zh ? '后台任务仍在运行，请等待结束或取消后再恢复。' : 'Wait for background jobs to finish or cancel them before restoring.');
      } else if (err instanceof ApiError && err.status === 423) {
        setError(zh ? '闭卷模考中，交卷后可恢复。' : 'Finish the closed-book exam before restoring.');
      } else if (err instanceof ApiError && err.status === 400) {
        setError(zh ? '请核对快照格式、恢复范围和课程名。' : 'Check the snapshot format, scope and course name.');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setStatus('');
      setBusy(false);
    }
  };

  const chooseFile = (next: File | null) => {
    setFile(next);
    setConfirmed(false);
    setError('');
  };

  return (
    <>
      <section className="nw-form-card">
        <SectionTitle icon={Archive}>{zh ? '导出 ZIP 快照' : 'Export a ZIP snapshot'}</SectionTitle>
        <p className="nw-form-help">{zh
          ? '包含学习记录、对话、已入库媒体和来源路径。整库还包含全局偏好与自定义透镜。原始文件、配置、密钥和模型缓存需另行保管。'
          : 'Includes study history, chats, imported media and source paths. Full exports include global preferences and custom lenses. Keep source files, configuration, keys and model caches separately.'}</p>
        <div className="nw-form-actions">
          {hasCourses && course && (
            <button type="button" className="nw-form-button primary" disabled={busy}
              data-testid="snapshot-export-course" onClick={() => download(course)}>
              <Download size={16} aria-hidden />{zh ? `导出「${course}」` : `Export ${course}`}
            </button>
          )}
          <button type="button" className="nw-form-button" disabled={busy} data-testid="snapshot-export-all" onClick={() => download()}>
            <Download size={16} aria-hidden />{zh ? '导出整库' : 'Export library'}
          </button>
        </div>
      </section>
      <section className="nw-form-card">
        <SectionTitle icon={Upload}>{zh ? '恢复快照或导入课程包' : 'Restore a snapshot or import a bundle'}</SectionTitle>
        <div className="nw-form-actions" role="group" aria-label={zh ? '恢复范围' : 'Restore scope'}>
          {scopes.map(key => (
            <button type="button" key={key} className="nw-form-button" disabled={busy} aria-pressed={scope === key}
              data-testid={`snapshot-scope-${key}`}
              onClick={() => { if (key !== scope) { setScope(key); chooseFile(null); } }}>
              {key === 'all' ? (zh ? '整库快照' : 'Library ZIP') : key === 'package'
                ? (zh ? '课程包' : 'Course bundle') : (zh ? '单课快照' : 'Course ZIP')}
            </button>
          ))}
        </div>
        {!full && (
          <label className="nw-form-field">
            <span>{zh ? '原课程名称' : 'Original course name'}</span>
            <input className="nw-form-input" type="text" data-testid="snapshot-course-name" autoComplete="off"
              value={name} list="snapshot-courses" disabled={busy}
              onChange={e => { setName(e.target.value); setError(''); setConfirmed(false); }} />
            <datalist id="snapshot-courses">{courseNames.map(c => <option key={c} value={c} />)}</datalist>
            <small>{bundle
              ? (zh ? '选择 .cram.zip 课程包。将合并没有同名冲突的自定义透镜，不会绑定原设备的目录。'
                : 'Choose a .cram.zip bundle. Adds nonconflicting custom lenses and omits original folder bindings.')
              : (zh ? '选择导出的单课 ZIP，名称必须与快照中的课程一致。' : 'Choose a single-course ZIP. Enter the name exactly as exported.')}</small>
          </label>
        )}
        <DropzoneField key={scope} disabled={busy} testId="snapshot-dropzone" accept={{ 'application/zip': ['.zip'] }}
          maxSize={1024 * 1024 * 1024} onFiles={files => chooseFile(files[0] ?? null)}
          onReject={message => { chooseFile(null); setError(message); }}>
          <Upload aria-hidden className="mx-auto mb-2 text-[var(--accent)]" size={20} />
          <strong>{file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KiB` : (zh ? '拖入快照或点按选择文件' : 'Drop a snapshot here or pick a file')}</strong>
          <p className="nw-form-help">{zh ? '仅从可信来源恢复，最大 1 GiB。' : 'Trusted sources only, up to 1 GiB.'}</p>
        </DropzoneField>
        <div className={`nw-form-note nw-form-stack${replace ? ' danger' : ''}`} data-testid="snapshot-replace-scope">
          <strong>{full
            ? (zh ? '会替换全部课程、学习进度、媒体与自定义透镜' : 'Replaces every course, study record, imported media item and custom lens')
            : !replace ? (zh ? '将添加课程，保留现有课程' : 'Adds a course without replacing existing courses')
              : (zh ? `将替换同名课程「${target}」及其学习记录与媒体` : `Replaces ${target}, its study records and imported media`)}
          </strong>
          {replace && <p>{full
            ? (zh ? '恢复前会创建本机撤销点。此浏览器的未提交草稿与旧离线队列会被清理，请先同步手机作答。源文件、模型配置和密钥不变。'
              : 'First saves a local restore point. Clears unsent drafts and old offline queues in this browser. Sync phone attempts first. Source files, settings and keys stay unchanged.')
            : (zh ? '此课的未提交草稿与旧离线队列会被清理。建议先导出当前课程，并同步手机作答。'
              : 'Clears unsent drafts and old offline queues for this course. Export the current course and sync phone attempts first.')}</p>}
          <label className="nw-form-option">
            <input type="checkbox" data-testid="snapshot-replace" disabled={busy || !file || (!full && !target)} checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)} />
            <span>{full ? (zh ? '我确认替换整个学习库' : 'I confirm the entire library will be replaced')
              : replace ? (zh ? '我确认替换同名课程' : 'I confirm this course will be replaced')
              : (zh ? '我信任此文件并确认导入' : 'I trust this file and confirm the import')}</span>
          </label>
        </div>
        <button type="button" className={`nw-form-button ${replace ? 'danger' : 'primary'}`} data-testid="snapshot-restore"
          disabled={!confirmed || busy || !file || (!full && !target)} onClick={restore}>
          {busy && <Loader2 size={16} className="animate-spin" />}
          {full ? (zh ? '恢复整库' : 'Restore library') : (zh ? '导入课程' : 'Import course')}
        </button>
      </section>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert" className="nw-form-note danger">{error}</p>}
    </>
  );
}
