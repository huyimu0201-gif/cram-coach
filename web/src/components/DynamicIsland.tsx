import { useMemo, useSyncExternalStore } from 'react';
import { Check, Clock3, Loader2, Lock, Pause, Play, Square, Unplug } from 'lucide-react';
import { useStore, useWorkspace } from '@/lib/workspaceStore';
import type { Lang } from '@/lib/types';
import type { useJobController } from '@/lib/useJobController';
import { formatClock } from '@/lib/utils';
import { stageLabel } from '@/lib/i18n';

type Props = {
  lang: Lang;
  locked: boolean;
  controller: ReturnType<typeof useJobController>;
  onExam: () => void;
  open: boolean;
  toggle: () => void;
};

// Announce progress, never echo the learner's answer or streamed model text.
function useJobHeaders() {
  const { jobs } = useWorkspace();
  const snapshot = useMemo(() => {
    let last = Object.values(jobs.get());
    return () => {
      const rows = Object.values(jobs.get());
      if (rows.length !== last.length || rows.some((row, i) => {
        const prev = last[i];
        return row.jobId !== prev.jobId || row.phase !== prev.phase || row.progress !== prev.progress || row.stage !== prev.stage;
      })) last = rows;
      return last;
    };
  }, [jobs]);
  return useSyncExternalStore(jobs.subscribe, snapshot);
}

export function DynamicIsland({ lang, locked, controller, onExam, open, toggle }: Props) {
  const ui = useWorkspace();
  const zh = lang === 'zh';
  const remaining = useStore(ui.clock.remaining);
  const jobs = useJobHeaders();
  const done = useStore(ui.completion);
  const { handlePauseJob, handleResumeJob, handleCancelJob, handleOfflineBridgeFromIsland } = controller;
  if (remaining === null && !jobs.length && !done) return null;
  return <div className="nw-activity" data-testid="dynamic-island" data-menu="jobs">
    {remaining !== null && <button data-testid="island-mock-timer" onClick={onExam}
      className={'nw-pill ' + (remaining < 300 ? 'urgent' : '')} title={zh ? '返回考场' : 'Return to exam'}>
      {locked ? <Lock /> : <Clock3 />}<span className="nw-time" data-testid="mock-countdown">{formatClock(remaining)}</span>
    </button>}
    {jobs.length > 0 ? <>
      <button className="nw-pill" aria-label={zh ? '后台任务' : 'Background jobs'} onClick={toggle} aria-expanded={open}>
        {jobs.every(job => job.phase === 'paused') ? <Pause /> : <Loader2 className="animate-spin" />}
        <span>{jobs.length > 1 ? (zh ? jobs.length + ' 项任务' : jobs.length + ' tasks') : jobs[0].label}</span>
      </button>
      {open && <section className="nw-popover nw-jobs" data-testid="island-live-panel">
        <h2>{zh ? '正在进行' : 'In progress'}</h2>
        {jobs.map(job => {
          const id = job.jobId;
          const paused = job.phase === 'paused';
          const stage = job.progress?.stage || job.stage;
          return <div key={id}>
            <strong>{job.label}</strong>
            <p>{paused ? (zh ? '已暂停' : 'Paused') : stage && stageLabel(stage, lang)}
              {job.progress && job.progress.total > 0 ? ' · ' + job.progress.current + ' / ' + job.progress.total : null}</p>
            <div className="nw-actions">
              {job.isIndexJob && <button className="nw-btn" data-testid={paused ? 'island-resume-btn' : 'island-pause-btn'}
                onClick={() => void (paused ? handleResumeJob(id) : handlePauseJob(id))}>
                {paused ? <Play /> : <Pause />}{paused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause')}</button>}
              {job.hasBridge && <button className="nw-btn" data-testid="island-bridge-btn" onClick={() => void handleOfflineBridgeFromIsland(id)}>
                <Unplug />{zh ? '转离线' : 'Offline'}</button>}
              <button className="nw-btn" data-testid="island-cancel-btn" onClick={() => void handleCancelJob(id)}>
                <Square />{zh ? '取消' : 'Cancel'}</button>
            </div>
          </div>;
        })}
      </section>}
    </> : done && <span key={done.id} className="nw-pill done" data-testid="island-done-pill" role="status">
      <Check />{done.kind === 'set' ? (zh ? '本组完成' : 'Set complete') : (zh ? '已完成' : 'Completed')}</span>}
  </div>;
}
