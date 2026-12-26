import { useCallback, useEffect, useRef } from 'react';
import { startModelJob, type JobHandle } from './api';
import { useWorkspace } from './workspaceStore';
import type { IngestStats, Lang, PaperSplitResult } from './types';
import { playSound } from './prismSound';
import { toast } from '@/components/ui/sonner';

const INDEX_TASK_NAMES = new Set(['ingest', 'sync', 'index', 'paper_split']);

export function useJobController(lang: Lang) {
  const ui = useWorkspace();
  const setJobsMap = ui.jobs.set;
  const setLastCompletedJob = ui.completion.set;
  const doneTimerRef = useRef<number | null>(null);
  const jobHandlesRef = useRef<Map<string, JobHandle>>(new Map());
  const bridgeCbsRef = useRef<Map<string, () => void>>(new Map());

  // Keep server work alive through viewport changes. A full restore must
  // retire both attached streams and starts whose replies are still in flight.
  const pending = useRef(new Set<() => void>());
  const resetJobs = useCallback(() => {
    if (doneTimerRef.current) window.clearTimeout(doneTimerRef.current);
    for (const detach of pending.current) detach();
    setJobsMap({});
    setLastCompletedJob(null);
  }, [setJobsMap, setLastCompletedJob]);
  useEffect(() => resetJobs, [resetJobs]);

  const completeSet = useCallback(() => {
    if (doneTimerRef.current) window.clearTimeout(doneTimerRef.current);
    setLastCompletedJob({ id: String(Date.now()), kind: 'set', label: '', tone: 'good', at: Date.now() });
    doneTimerRef.current = window.setTimeout(() => setLastCompletedJob(null), 2400);
    playSound('crystal');
  }, [setLastCompletedJob]);

  // Multi-job lifecycle helpers (P1-18)
  const removeJob = useCallback((jobId: string) => {
    jobHandlesRef.current.get(jobId)?.close();
    jobHandlesRef.current.delete(jobId);
    bridgeCbsRef.current.delete(jobId);
    setJobsMap((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  }, []);

  const handlePauseJob = useCallback(async (jobId: string) => {
    try {
      await jobHandlesRef.current.get(jobId)?.pause();
      setJobsMap((prev) =>
        prev[jobId] ? { ...prev, [jobId]: { ...prev[jobId], phase: 'paused' } } : prev,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleResumeJob = useCallback(async (jobId: string) => {
    try {
      await jobHandlesRef.current.get(jobId)?.resume();
      setJobsMap((prev) =>
        prev[jobId] ? { ...prev, [jobId]: { ...prev[jobId], phase: 'running' } } : prev,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleCancelJob = useCallback(
    async (jobId: string) => {
      const handle = jobHandlesRef.current.get(jobId);
      if (!handle) {
        removeJob(jobId);
        return;
      }
      try {
        await handle.cancel();
        toast.info(lang === 'zh' ? '已取消后台任务' : 'Task cancelled');
      } catch {
        // ignore if already finished
      } finally {
        removeJob(jobId);
      }
    },
    [removeJob, lang],
  );

  const handleOfflineBridgeFromIsland = useCallback(
    async (jobId: string) => {
      const cb = bridgeCbsRef.current.get(jobId);
      await handleCancelJob(jobId);
      if (cb) cb();
    },
    [handleCancelJob],
  );

  /**
   * P1-09: Returns a Promise resolving ONLY when SSE reaches done/cancelled/error.
   * P1-18: Stores each job by jobId in `jobsMap` so new tasks never overwrite paused index jobs.
   */
  const runAsyncJob = useCallback(
    <T,>(
      task: string,
      params: Record<string, unknown>,
      label: string,
      onDone?: (result: T) => void,
      onOfflineBridge?: () => void,
      signal?: AbortSignal,
    ): Promise<T | null> => {
      const isIndexTask = INDEX_TASK_NAMES.has(task);
      return new Promise<T | null>((resolve) => {
        let settled = false;
        let currentJobId = '';

        const detach = () => finish(null);
        const finish = (val: T | null) => {
          if (settled) return;
          settled = true;
          pending.current.delete(detach);
          if (currentJobId) removeJob(currentJobId);
          resolve(val);
        };

        pending.current.add(detach);
        startModelJob<T>(
          task,
          params,
          {
            onStatus: ({ stage, evidence_hops }) => {
              if (!currentJobId || (!stage && !evidence_hops)) return;
              setJobsMap(prev => {
                const job = prev[currentJobId];
                if (!job) return prev;
                return {
                  ...prev,
                  [currentJobId]: {
                    ...job, stage: stage ?? job.stage,
                    evidence_hops: evidence_hops ?? job.evidence_hops,
                  },
                };
              });
            },
            onRunning: () => {
              if (!currentJobId) return;
              setJobsMap((prev) =>
                prev[currentJobId] && !['streaming', 'running'].includes(prev[currentJobId].phase)
                  ? { ...prev, [currentJobId]: { ...prev[currentJobId], phase: 'running' } }
                  : prev,
              );
            },
            onPaused: (progress) => {
              if (!currentJobId) return;
              setJobsMap((prev) =>
                prev[currentJobId]
                  ? {
                      ...prev,
                      [currentJobId]: {
                        ...prev[currentJobId],
                        phase: 'paused',
                        progress: progress ?? prev[currentJobId].progress,
                      },
                    }
                  : prev,
              );
            },
            onProgress: (progress, st) => {
              if (!currentJobId) return;
              setJobsMap((prev) =>
                prev[currentJobId]
                  ? { ...prev, [currentJobId]: { ...prev[currentJobId], phase: st, progress } }
                  : prev,
              );
            },
            onDelta: (chunk) => {
              if (!currentJobId) return;
              setJobsMap((prev) =>
                prev[currentJobId]
                  ? {
                      ...prev,
                      [currentJobId]: {
                        ...prev[currentJobId],
                        phase: 'streaming',
                        deltaText: prev[currentJobId].deltaText + chunk,
                      },
                    }
                  : prev,
              );
            },
            onDone: (result) => {
              if (settled) return;
              playSound('crystal', true);
              if (doneTimerRef.current) window.clearTimeout(doneTimerRef.current);
              setLastCompletedJob({
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                label,
                tone: 'good',
                at: Date.now(),
              });
              doneTimerRef.current = window.setTimeout(() => {
                setLastCompletedJob(null);
              }, 3800);
              try { onDone?.(result); }
              finally { finish(result); }
            },
            onCancelled: () => {
              finish(null);
            },
            onError: (err, result) => {
              if (settled) return;
              // Legacy views use result.code / keep_draft to preserve work
              // after a server rejection. Do not turn it into a success toast.
              if (result !== undefined) {
                try { onDone?.(result); }
                finally { finish(result); }
                return;
              }
              toast.error(err.message);
              finish(null);
            },
          },
          { isIndexJob: isIndexTask, signal },
        )
          .then((handle) => {
            if (settled) return handle.close();
            currentJobId = handle.jobId;
            jobHandlesRef.current.set(currentJobId, handle);
            if (onOfflineBridge) bridgeCbsRef.current.set(currentJobId, onOfflineBridge);
            setJobsMap((prev) => ({
              ...prev,
              [currentJobId]: {
                jobId: currentJobId,
                task,
                course: typeof params.course === 'string' ? params.course : undefined,
                label,
                phase: 'running',
                isIndexJob: isIndexTask,
                hasBridge: Boolean(onOfflineBridge),
                startedAt: Date.now(),
                deltaText: '',
                progress: null,
              },
            }));
          })
          .catch((err) => {
            if (!settled && !signal?.aborted) toast.error(err instanceof Error ? err.message : String(err));
            finish(null);
          });
      });
    },
    [removeJob],
  );

  const runIndexJob = useCallback(
    async (
      task: 'ingest' | 'sync' | 'index' | 'paper_split',
      params: Record<string, unknown>,
      label: string,
      onDone?: (result: IngestStats & PaperSplitResult) => void,
      signal?: AbortSignal,
    ) => {
      return runAsyncJob<IngestStats & PaperSplitResult>(task, params, label, onDone, undefined, signal);
    },
    [runAsyncJob],
  );

  return { handlePauseJob, handleResumeJob, handleCancelJob, handleOfflineBridgeFromIsland,
    runAsyncJob, runIndexJob, completeSet, resetJobs };
}
