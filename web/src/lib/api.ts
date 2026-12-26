import { QueryCache } from './queryCore';
import { getLocalTimezone } from './utils';
import type {
  BackupHealth, LocalSnapshot, CourseDeletion, ExamReadiness, Panorama, PriorityQueue, SrsOptimization,
  CourseStatus, CourseStatusResult, EvergreenTarget, EvergreenResult, LanInfo,
  MobileEvent, MobileSnapshot, NodeDigest, SyncEventsResult,
  CourseImportResult, DashboardResponse, DoctorResult, DrillOptions, EvidenceSearch,
  ExamLockInfo, FileTier, GraphResponse, HomeSummary, IngestPreview, JobFrame, JobProgress, JobStatus,
  Lang, LensBundle, LensImportResult, MaterialTier, MediaItem, OverviewResponse, PracticeSrsMeta, PracticeState,
  ReviewInput, SnapshotRestoreResult, SrsCard, StudyMode, T0Attempt, T0Mastery,
} from './types';

export class ApiError extends Error {
  status: number;
  payload: unknown;

  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }

  get isExamLocked(): boolean {
    return (
      this.status === 423 ||
      (typeof this.payload === 'object' &&
        this.payload !== null &&
        (this.payload as { error?: unknown }).error === 'exam_locked')
    );
  }

  get lockedExam(): ExamLockInfo | null {
    if (typeof this.payload === 'object' && this.payload !== null && 'exam' in this.payload) {
      const ex = (this.payload as { exam?: ExamLockInfo | null }).exam;
      return ex ?? null;
    }
    return null;
  }
}

type ExamLockedHandler = (course: string, exam: ExamLockInfo) => void;
let examLockedHandler: ExamLockedHandler | null = null;

export function setExamLockedHandler(fn: ExamLockedHandler | null) {
  examLockedHandler = fn;
}

function maybeNotifyExamLocked(status: number, data: unknown, course?: string) {
  if (status === 423) clearStudyCache();
  if (status !== 423 || !examLockedHandler) return;
  if (typeof data === 'object' && data !== null && 'exam' in data) {
    const exam = (data as { exam?: ExamLockInfo | null }).exam;
    if (exam && course) {
      examLockedHandler(course, exam);
    }
  }
}

// A validator never authorizes replay on its own. Every hit first goes to
// the server, which runs the exam guard before comparing the ETag.
const conditionalReads = new Set([
  'home_summary', 'courses', 'overview', 'dashboard', 'tree', 'graph', 'outline',
  'tutor_state', 'exam_lock', 'review_queue', 'lens_list', 'file_tiers', 't0_mastery',
  'exam_readiness', 'priority_queue',
]);
const zonedRequests = new Set([
  't0_attempt', 't0_mastery', 'practice', 'practice_reveal', 'status', 'next',
  'review', 'grade', 'review_queue', 'flashcards', 'submit-intuition', 'confidence', 'drill',
  'dashboard', 'home_summary', 'overview', 'panorama', 'priority_queue', 'exam_readiness',
  'lesson_start', 'tutor_start', 'tutor_state', 'tutor_next', 'tutor_reply', 'explain',
  'mock_create', 'mock_submit', 'mock_adjudicate', 'vision_save',
]);
const validators = new Map<string, { course?: string; etag: string; value: unknown }>();
let validatorEpoch = 0;
function clearValidators(course?: string) {
  validatorEpoch++;
  for (const [key, entry] of validators) {
    if (!course || !entry.course || entry.course === course) validators.delete(key);
  }
}

async function request<T>(
  action: string,
  params: Record<string, unknown> = {},
  notify = true,
  signal?: AbortSignal,
): Promise<T> {
  const task = action === 'start' ? params.task : action;
  const timezone = typeof task === 'string' && zonedRequests.has(task) && params.timezone === undefined
    ? getLocalTimezone() : undefined;
  const body = JSON.stringify({ action, ...params, ...(timezone && { timezone }) });
  const epoch = validatorEpoch;
  const prior = validators.get(body);
  const res = await fetch('/api', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(prior && { 'If-None-Match': prior.etag }),
    },
    body,
    signal,
  });
  if (res.status === 304 && prior) {
    if (validators.get(body) !== prior) {
      return request<T>(action, params, notify, signal);
    }
    return prior.value as T;
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const courseName = typeof params.course === 'string' ? params.course : undefined;
    if (notify) maybeNotifyExamLocked(res.status, data, courseName);
    else if (res.status === 423) clearStudyCache();
    const msg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, data);
  }
  const etag = res.headers.get('etag');
  if (etag && conditionalReads.has(action) && epoch === validatorEpoch) {
    validators.delete(body);
    if (validators.size >= 32) validators.delete(validators.keys().next().value!);
    validators.set(body, {
      course: typeof params.course === 'string' ? params.course : undefined,
      etag, value: data,
    });
  }
  return data as T;
}

// Only read-only navigation data is eligible for stale replay.
const navigation = new Set(['tree', 'graph', 'outline', 'review_queue', 'mistake_radar']);
const reads = new Set([
  'courses', 'info', 'settings', 'lens_list', 'overview', 'dashboard', 'exam_lock', 'poll',
  'doctor', 'check_update', 'pause', 'resume', 'concept', 'page', 'status', 'tutor_state',
  'folders', 'issues', 'paper_sources', 'ingest_preview', 'mock_get', 'mock_disputes',
  'file_tiers', 't0_mastery', 'search_evidence', 'home_summary', 'lens_export',
  'exam_readiness', 'priority_queue', 'panorama', 'backup_health', 'snapshot_list', 'course_trash',
]);
const navigationCache = new QueryCache();
// Coalesce simultaneous permission checks but never reuse a completed decision.
const permissions = new QueryCache(0);
const prefix = (course: string) => JSON.stringify(course) + '/';
const navKey = (action: string, course: string, params: Record<string, unknown>) =>
  prefix(course) + action + '/' + JSON.stringify(params);
let generation = 0;

export function clearStudyCache(course?: string) {
  generation++;
  navigationCache.invalidate(course ? prefix(course) : '');
  permissions.invalidate(course ? prefix(course) : '');
  clearValidators(course);
}

export function prefetchView(course: string, view: string) {
  if (!course) return;
  const actions = view === 'practice' ? ['review_queue', 'mistake_radar']
    : [view === 'tutor' ? 'tree' : view === 'dashboard' ? 'outline' : view];
  for (const action of actions) {
    if (!navigation.has(action)) continue;
    const params = action === 'review_queue' ? { course, limit: 100 } : { course };
    const key = navKey(action, course, params);
    void navigationCache.swr(key, () => request(action, params, false)).catch(() => {});
  }
}

export async function apiPost<T = unknown>(
  action: string,
  params: Record<string, unknown> = {},
  onRefresh?: (data: T) => void,
): Promise<T> {
  const course = typeof params.course === 'string' ? params.course : undefined;
  if (navigation.has(action) && course) {
    const key = navKey(action, course, params);
    const epoch = generation;
    const notify = (error: unknown) => {
      if (error instanceof ApiError) maybeNotifyExamLocked(error.status, error.payload, course);
    };
    try {
      // A second tab may have started a closed exam since hover.
      if (navigationCache.peek(key)) {
        const lock = await permissions.load(prefix(course), () =>
          request<{ locked: boolean; exam: ExamLockInfo | null }>('exam_lock', { course }, false));
        if (lock.locked) throw new ApiError('exam_locked', 423, lock);
      }
      const data = await navigationCache.swr(key, () => request<T>(action, params, false), onRefresh, notify);
      return epoch === generation ? data : request<T>(action, params);
    } catch (error) {
      notify(error);
      throw error;
    }
  }
  // A mode change affects future coaching decisions, not cached navigation.
  // The courses validator still goes to the server on the next explicit read.
  const writes = action !== 'coach_mode' && !reads.has(action) && !navigation.has(action);
  if (writes) clearStudyCache(course);
  const data = await request<T>(action, params);
  if (writes || (action === 'poll' && (data as {state?: string})?.state === 'done')) clearStudyCache(course);
  return data;
}

async function route<T>(path: string, course?: string, body?: object, signal?: AbortSignal): Promise<T> {
  const write = body && path !== '/api/lan/pair';
  if (write) clearStudyCache(course);
  const res = await courseTransfer(course ?? '', path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal && { signal }),
  } : { cache: 'no-store', ...(signal && { signal }) });
  if (write) clearStudyCache(course);
  return res.json();
}

// The action form of file-tier and home-summary uses the same guards and
// response schema as the direct routes, plus the shared invalidation path.
export const studyApi = {
  backupHealth: (retry = false) => apiPost<BackupHealth>('backup_health', { retry }),
  listSnapshots: () => apiPost<BackupHealth>('snapshot_list'),
  createSnapshot: () => apiPost<{ ok: true; snapshot: LocalSnapshot }>('snapshot_create'),
  restoreSnapshot: (snapshot_id: string) =>
    apiPost<SnapshotRestoreResult & { snapshot_id: string; undo_snapshot_id: string }>(
      'snapshot_restore', { snapshot_id, confirm: true }),
  courseTrash: () =>
    apiPost<{ courses: (CourseDeletion & { deleted_at: string })[] }>('course_trash'),
  renameCourse: (course: string, new_name: string) =>
    apiPost<{ ok: true; course: string; previous_name: string }>('course_rename', { course, new_name }),
  deleteCourse: (course: string, confirm: string) =>
    apiPost<CourseDeletion & { ok: true }>('course_delete', { course, confirm }),
  undoDelete: (course: string, undo_id: string) =>
    apiPost<SnapshotRestoreResult>('course_undo', { course, undo_id }),
  examReadiness: (course: string, timezone?: string) =>
    apiPost<ExamReadiness>('exam_readiness', { course, timezone }),
  optimizeSrs: (course: string) => apiPost<SrsOptimization>('srs_optimize', { course }),
  priorityQueue: (course: string, options: StudyMode & { energy?: PriorityQueue['energy']; minutes?: number } = {}) =>
    apiPost<PriorityQueue>('priority_queue', { course, ...options }),
  panorama: (course: string, options: StudyMode & { minutes?: number; offset?: number } = {}) =>
    apiPost<Panorama>('panorama', { course, ...options }),
  setCourseStatus: (course: string, status: CourseStatus, term?: string) =>
    route<CourseStatusResult>('/api/course/status', course, { course, status, term }),
  setEvergreen: (course: string, target: EvergreenTarget, evergreen: boolean) =>
    route<EvergreenResult>('/api/course/evergreen', course, { course, ...target, evergreen }),
  nodeDigest: (course: string, conceptId: number) =>
    route<NodeDigest>('/api/course/node-digest?' + new URLSearchParams({ course, concept_id: String(conceptId) }), course),
  summarizeNodeDigest: (course: string, conceptId: number) =>
    route<NodeDigest>('/api/course/node-digest/summarize', course, { course, concept_id: conceptId }),
  lanInfo: () => route<LanInfo>('/api/lan/info'),
  pairLan: (pin: string) => route<{ ok: true }>('/api/lan/pair', undefined, { pin }),
  mobileSnapshot: (course: string, timezone?: string, signal?: AbortSignal) =>
    route<MobileSnapshot>('/api/mobile/snapshot/' + encodeURIComponent(course)
      + (timezone ? '?timezone=' + encodeURIComponent(timezone) : ''), course, undefined, signal),
  syncEvents: (events: MobileEvent[], signal?: AbortSignal) => route<SyncEventsResult>('/api/mobile/sync-events', undefined, { events }, signal),
  home: (options: StudyMode & { minutes?: number } = {}) =>
    apiPost<HomeSummary>('home_summary', { ...options }),
  overview: (options: StudyMode & { minutes?: number } = {}) =>
    apiPost<OverviewResponse>('overview', { ...options }),
  dashboard: (course: string, options: StudyMode = {}) =>
    apiPost<DashboardResponse>('dashboard', { course, ...options }),
  tiers: (course: string) => apiPost<{ files: FileTier[] }>('file_tiers', { course }),
  setFileTier: (course: string, file_id: number, tier: MaterialTier) =>
    apiPost<Omit<FileTier, 'path'>>('file_tier', { course, file_id, tier }),
  mastery: (course: string, options: StudyMode & { limit?: number } = {}) =>
    apiPost<T0Mastery>('t0_mastery', { course, ...options }),
  // External self-tests only. Never replay a grade, review or mock submission.
  attempt: (course: string, attempt: T0Attempt & StudyMode) =>
    apiPost<T0Mastery>('t0_attempt', { course, ...attempt }),
  preview: (path: string, safe = false) => apiPost<IngestPreview>('ingest_preview', { path, safe }),
  weakChains: async (course: string) =>
    (await apiPost<GraphResponse>('graph', { course })).weak_chains ?? [],
  practice: (course: string, id: number, options: DrillOptions & { lang?: Lang } = {}) =>
    apiPost<PracticeState>('practice', { course, id, ...options }),
  drill: (course: string, question_id: number, concept_id?: number | null, options: StudyMode & { lang?: Lang } = {}) =>
    apiPost<PracticeState>('drill', { course, question_id, concept_id, ...options }),
  next: (course: string, options: DrillOptions & { lang?: Lang } = {}) =>
    apiPost<PracticeState>('next', { course, ...options }),
  reviewQueue: (course: string, options: DrillOptions & { limit?: number; focus_card_id?: number } = {}) =>
    apiPost<{ cards: SrsCard[] }>('review_queue', { course, ...options }),
  review: (course: string, input: ReviewInput) =>
    apiPost<{ card: SrsCard; metrics?: Pick<PracticeSrsMeta, 'duration_ms' | 'confidence' | 'calibration_gap'> }>('review', { course, ...input }),
  grade: (course: string, answer: string, options: Partial<Omit<ReviewInput, 'card_id'>> & { lang?: Lang } = {}) =>
    apiPost<PracticeState>('grade', { course, answer, ...options }),
  searchEvidence: (course: string, query: string, concept_id?: number) =>
    apiPost<EvidenceSearch>('search_evidence', { course, query, concept_id, embedding_destination: '' }),
  exportLenses: (id?: string) => apiPost<LensBundle>('lens_export', { id }),
  importLenses: (bundle: LensBundle) => apiPost<LensImportResult>('lens_import', { bundle }),
};

export async function fetchPagePreview(
  course: string,
  id: number,
  signal?: AbortSignal,
): Promise<{ kind: 'image'; blobUrl: string } | { kind: 'none' }> {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'preview', course, id }),
    signal,
  });
  if (!res.ok) {
    if (res.status === 423) {
      try {
        const data = await res.json();
        maybeNotifyExamLocked(423, data, course);
      } catch {
        // ignore parse error
      }
    }
    return { kind: 'none' };
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('image/')) {
    const blob = await res.blob();
    return { kind: 'image', blobUrl: URL.createObjectURL(blob) };
  }
  await res.text();
  return { kind: 'none' };
}

export const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;

export function getMediaUrl(course: string, id: number): string {
  return `/media/${encodeURIComponent(course)}/${id}`;
}

export async function uploadMedia(course: string, file: Blob): Promise<MediaItem> {
  const mime = (file.type || '').toLowerCase();
  if (mime !== 'image/png' && mime !== 'image/jpeg') {
    throw new ApiError('Only PNG or JPEG images are supported', 400);
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new ApiError('Image must be between 1 byte and 6 MiB', 400);
  }
  const res = await fetch(`/upload/${encodeURIComponent(course)}`, {
    method: 'POST',
    headers: { 'Content-Type': mime },
    body: file,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    maybeNotifyExamLocked(res.status, data, course);
    const msg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Upload failed (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }
  return data as MediaItem;
}

export interface JobStreamCallbacks<T> {
  onStatus?: (frame: JobStatus) => void;
  onRunning?: () => void;
  onPaused?: (progress?: JobProgress) => void;
  onProgress?: (progress: JobProgress, state: 'running' | 'paused') => void;
  onDelta?: (delta: string) => void;
  onDone?: (result: T) => void;
  onCancelled?: () => void;
  onError?: (err: Error, result?: T) => void;
}

export interface JobStreamOptions {
  isIndexJob?: boolean;
  signal?: AbortSignal;
  course?: string;
}

export interface JobHandle {
  jobId: string;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  cancel: () => Promise<void>;
  close: () => void;
}

type JobSnapshot<T> = Exclude<JobFrame<T>, { delta: string }> & {
  result?: T | null;
  progress?: JobProgress;
};

export async function pollJob<T = Record<string, unknown>>(jobId: string, signal?: AbortSignal) {
  const snap = await request<JobSnapshot<T>>('poll', { job: jobId }, true, signal);
  if (snap.state === 'done') clearStudyCache();
  return snap;
}

export async function startModelJob<T = Record<string, unknown>>(
  task: string,
  params: Record<string, unknown>,
  callbacks: JobStreamCallbacks<T>,
  opts?: JobStreamOptions,
): Promise<JobHandle> {
  opts?.signal?.throwIfAborted();
  // Keep the start response even when aborted in flight. We need its id to
  // cancel the server job, and must never retry this POST.
  const { job: jobId } = await apiPost<{ job: string }>('start', { task, ...params });
  return attachJobStream<T>(jobId, callbacks, {
    ...opts, course: typeof params.course === 'string' ? params.course : opts?.course,
  });
}

export async function startDoctorJob<T = DoctorResult>(
  callbacks: JobStreamCallbacks<T>,
  opts?: JobStreamOptions,
  // The existing CLI-only shortcut must never use a saved API key.
  params: {
    scope?: 'all' | 'openai';
    base_url?: string;
    api_key?: string;
    cli_paths?: Partial<Record<'codex' | 'claude' | 'agy' | 'doubao', string>>;
  } = { api_key: '' },
): Promise<JobHandle> {
  opts?.signal?.throwIfAborted();
  const { job: jobId } = await apiPost<{ job: string }>('doctor', params);
  return attachJobStream<T>(jobId, callbacks, opts);
}

export function attachJobStream<T = Record<string, unknown>>(
  jobId: string,
  callbacks: JobStreamCallbacks<T>,
  opts: JobStreamOptions = {},
): JobHandle {
  let source: EventSource | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const polling = new AbortController();

  function close() {
    if (closed) return;
    closed = true;
    source?.close();
    source = undefined;
    clearTimeout(timer);
    polling.abort();
    opts.signal?.removeEventListener('abort', abort);
  }

  async function cancel() {
    if (closed) return;
    close();
    const stop = apiPost('cancel', { job: jobId });
    callbacks.onCancelled?.();
    await stop;
  }
  function abort() { void cancel().catch(() => {}); }

  function fail(error: unknown, result?: T) {
    if (closed) return;
    close();
    const err = error instanceof Error ? error : new Error(String(error));
    if (err instanceof ApiError && err.isExamLocked) maybeNotifyExamLocked(423, err.payload, opts.course);
    callbacks.onError?.(err, result);
  }

  function receive(frame: JobFrame<T>) {
    if (closed) return;
    if ('delta' in frame) {
      if (typeof frame.delta !== 'string') throw new Error('Invalid delta');
      callbacks.onDelta?.(frame.delta);
    } else if (frame.state === 'cancelled') {
      close();
      callbacks.onCancelled?.();
    } else if (frame.state === 'done') {
      clearStudyCache(opts.course);
      const reason = frame.error || (frame.result as { error?: string } | null)?.error;
      if (reason) {
        fail(new ApiError(reason, reason === 'exam_locked' ? 423 : 500, frame.result), frame.result);
        return;
      }
      close();
      callbacks.onDone?.(frame.result);
    } else if (frame.state === 'running' || frame.state === 'paused') {
      callbacks.onStatus?.(frame);
      if (frame.progress) callbacks.onProgress?.(frame.progress, frame.state);
      if (frame.state === 'running') callbacks.onRunning?.();
      else callbacks.onPaused?.(frame.progress);
    } else throw new Error('Invalid job state');
  }

  // Poll the same job only. Reopening the EventSource would replay deltas.
  async function poll(failures = 0) {
    if (closed) return;
    let snap;
    try {
      snap = await request<JobSnapshot<T>>('poll', { job: jobId }, true, polling.signal);
    } catch (error) {
      if (closed) return;
      if (failures >= 3 || (error instanceof ApiError && error.status < 500)) return fail(error);
      timer = setTimeout(() => void poll(failures + 1), 500 * 2 ** failures);
      return;
    }
    try { receive(snap); }
    catch (error) { fail(error); }
    if (!closed) timer = setTimeout(() => void poll(), snap.state === 'paused' ? 2000 : 800);
  }

  function message(event: Event) {
    if (closed || !source) return;
    const data = (event as MessageEvent).data;
    if (event.type === 'error' && !data) {
      source.close();
      source = undefined;
      void poll();
      return;
    }
    try {
      const frame = JSON.parse(data);
      if (event.type === 'error' && frame.state !== 'cancelled') {
        frame.state = 'done';
        frame.error ||= frame.result?.error || 'Job failed';
      }
      receive(frame);
    } catch (error) { fail(error); }
  }

  if (opts.signal?.aborted) abort();
  else {
    opts.signal?.addEventListener('abort', abort, { once: true });
    try {
      source = new EventSource(`/events/${encodeURIComponent(jobId)}?format=sse`);
      for (const type of ['status', 'delta', 'done', 'error', 'message']) {
        source.addEventListener(type, message);
      }
    } catch {
      source?.close();
      source = undefined;
      void poll();
    }
  }

  return {
    jobId, close, cancel,
    pause: async () => { await apiPost('pause', { job: jobId }); },
    resume: async () => { await apiPost('resume', { job: jobId }); },
  };
}

export interface MockSavePayload {
  course: string;
  exam_id: number;
  item_id: number;
  student_answer?: string;
  flagged?: boolean;
  guessed?: boolean;
  mistake_tag?: string;
  media_id?: number | null;
}

/**
 * Serialized queue for `mock_save` requests.
 * Tracks per-item failures strictly so `mock_submit` never silently grades stale answers (P0-02).
 */
export class MockSaveQueue {
  private chain: Promise<boolean> = Promise.resolve(true);
  private revision: number;
  private failedItems = new Map<number, string>();
  private lastPayloads = new Map<number, MockSavePayload>();

  constructor(initialRevision: number) {
    this.revision = initialRevision;
  }

  setRevision(rev: number) {
    this.revision = rev;
  }

  getRevision() {
    return this.revision;
  }

  hasFailedItems(): boolean {
    return this.failedItems.size > 0;
  }

  getFailedItems(): Array<{ itemId: number; error: string }> {
    return Array.from(this.failedItems.entries()).map(([itemId, error]) => ({ itemId, error }));
  }

  enqueue(
    payload: MockSavePayload,
    onSynced?: (rev: number) => void,
    onError?: (err: Error, itemId: number) => void,
  ): Promise<boolean> {
    const merged: MockSavePayload = {
      ...(this.lastPayloads.get(payload.item_id) ?? {}),
      ...payload,
    };
    this.lastPayloads.set(payload.item_id, merged);

    const next = this.chain.then(async () => {
      try {
        const res = await apiPost<{ exam_id: number; item_id: number; revision: number }>(
          'mock_save',
          { ...payload, revision: this.revision },
        );
        this.revision = res.revision;
        this.failedItems.delete(payload.item_id);
        onSynced?.(res.revision);
        return true;
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        this.failedItems.set(payload.item_id, e.message);
        onError?.(e, payload.item_id);
        return false;
      }
    });
    this.chain = next.catch(() => false);
    return next;
  }

  async retryFailed(
    onSynced?: (rev: number) => void,
    onError?: (err: Error, itemId: number) => void,
  ): Promise<{ ok: boolean; failedItemIds: number[] }> {
    const ids = Array.from(this.failedItems.keys());
    for (const id of ids) {
      const payload = this.lastPayloads.get(id);
      if (payload) {
        await this.enqueue(payload, onSynced, onError);
      }
    }
    return {
      ok: this.failedItems.size === 0,
      failedItemIds: Array.from(this.failedItems.keys()),
    };
  }

  async flush(): Promise<{ ok: boolean; failedItemIds: number[] }> {
    await this.chain;
    return {
      ok: this.failedItems.size === 0,
      failedItemIds: Array.from(this.failedItems.keys()),
    };
  }
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function safeFileName(raw: string): string {
  return raw.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'naiwa-coach';
}

export async function downloadAnkiPackage(course: string): Promise<'ok' | 'no_cards'> {
  const res = await fetch(`/export/anki/${encodeURIComponent(course)}`);
  if (res.status === 404) {
    return 'no_cards';
  }
  if (!res.ok) {
    if (res.status === 423) {
      try {
        maybeNotifyExamLocked(423, await res.json(), course);
      } catch {
        // ignore
      }
    }
    throw new ApiError(`Export failed (${res.status})`, res.status);
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, `naiwa-coach-${safeFileName(course)}.apkg`);
  return 'ok';
}

export async function downloadObsidianPackage(course: string): Promise<void> {
  const res = await fetch(`/export/obsidian/${encodeURIComponent(course)}`);
  if (!res.ok) {
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      // ignore
    }
    maybeNotifyExamLocked(res.status, data, course);
    throw new ApiError(
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Obsidian export failed (${res.status})`,
      res.status,
      data,
    );
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, `${safeFileName(course)}-obsidian.zip`);
}

export async function downloadSnapshot(course?: string): Promise<void> {
  const url = course ? `/export/snapshot/${encodeURIComponent(course)}` : '/export/snapshot';
  const res = await fetch(url);
  if (!res.ok) {
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      // ignore
    }
    maybeNotifyExamLocked(res.status, data, course);
    throw new ApiError(
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Snapshot export failed (${res.status})`,
      res.status,
      data,
    );
  }
  const blob = await res.blob();
  const name = course
    ? `${safeFileName(course)}-snapshot.zip`
    : 'naiwa-coach-library-snapshot.zip';
  triggerBlobDownload(blob, name);
}

export async function restoreSnapshot(
  file: Blob,
  opts: { course?: string; replace?: boolean } = {},
): Promise<SnapshotRestoreResult> {
  const base = opts.course
    ? `/restore/snapshot/${encodeURIComponent(opts.course)}`
    : '/restore/snapshot';
  const url = opts.replace ? `${base}?replace=1` : base;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: file,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    maybeNotifyExamLocked(res.status, data, opts.course);
    const msg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Snapshot restore failed (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }
  clearStudyCache();
  return data as SnapshotRestoreResult;
}

async function courseTransfer(course: string, path: string, init?: RequestInit) {
  const res = await fetch(path, init);
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  maybeNotifyExamLocked(res.status, data, course);
  throw new ApiError(data?.error || `HTTP ${res.status}`, res.status, data);
}

export async function downloadExamKit(course: string) {
  const res = await courseTransfer(course, `/export/exam-kit/${encodeURIComponent(course)}`);
  triggerBlobDownload(await res.blob(), 'exam-kit.html');
}

/** Includes private course records and all global custom lens templates. */
export async function downloadCoursePackage(course: string) {
  const res = await courseTransfer(course, `/export/course/${encodeURIComponent(course)}`);
  triggerBlobDownload(await res.blob(), `${safeFileName(course)}.cram.zip`);
}

export async function importCoursePackage(
  course: string, file: Blob, opts: { replace?: boolean } = {},
): Promise<CourseImportResult> {
  const path = `/restore/course/${encodeURIComponent(course)}${opts.replace ? '?replace=1' : ''}`;
  const res = await courseTransfer(course, path, {
    method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file,
  });
  clearStudyCache();
  return res.json();
}
