export class ApiError extends Error {
  status: number;
  payload: unknown;

  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

export async function apiPost<T = unknown>(
  action: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, data);
  }
  return data as T;
}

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
    return { kind: 'none' };
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('image/')) {
    const blob = await res.blob();
    return { kind: 'image', blobUrl: URL.createObjectURL(blob) };
  }
  // Plain text / safe import returns JSON literal `null`
  await res.text();
  return { kind: 'none' };
}

export interface JobStreamCallbacks<T> {
  onRunning?: () => void;
  onDelta?: (delta: string) => void;
  onDone?: (result: T) => void;
  onCancelled?: () => void;
  onError?: (err: Error) => void;
}

export interface JobHandle {
  jobId: string;
  cancel: () => Promise<void>;
  close: () => void;
}

export async function startModelJob<T = Record<string, unknown>>(
  task: string,
  params: Record<string, unknown>,
  callbacks: JobStreamCallbacks<T>,
): Promise<JobHandle> {
  const { job: jobId } = await apiPost<{ job: string }>('start', { task, ...params });
  return attachJobStream<T>(jobId, callbacks);
}

export async function startDoctorJob<T = Record<string, unknown>>(
  callbacks: JobStreamCallbacks<T>,
): Promise<JobHandle> {
  const { job: jobId } = await apiPost<{ job: string }>('doctor', {});
  return attachJobStream<T>(jobId, callbacks);
}

export function attachJobStream<T = Record<string, unknown>>(
  jobId: string,
  callbacks: JobStreamCallbacks<T>,
): JobHandle {
  const source = new EventSource(`/events/${encodeURIComponent(jobId)}`);
  let closed = false;

  const safeClose = () => {
    if (!closed) {
      closed = true;
      source.close();
    }
  };

  source.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data) as {
        state?: 'running' | 'done' | 'cancelled';
        delta?: string;
        result?: T;
      };
      if (typeof msg.delta === 'string') {
        callbacks.onDelta?.(msg.delta);
      }
      if (msg.state === 'running') {
        callbacks.onRunning?.();
      } else if (msg.state === 'done') {
        safeClose();
        callbacks.onDone?.(msg.result as T);
      } else if (msg.state === 'cancelled') {
        safeClose();
        callbacks.onCancelled?.();
      }
    } catch (e) {
      safeClose();
      callbacks.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  };

  source.onerror = () => {
    if (!closed) {
      safeClose();
      callbacks.onError?.(new Error('SSE connection interrupted'));
    }
  };

  return {
    jobId,
    close: safeClose,
    cancel: async () => {
      try {
        await apiPost('cancel', { job: jobId });
      } finally {
        safeClose();
      }
    },
  };
}

/**
 * Serialized queue for `mock_save` requests so revision numbers never race or trigger 400 conflicts.
 */
export class MockSaveQueue {
  private chain: Promise<void> = Promise.resolve();
  private revision: number;

  constructor(initialRevision: number) {
    this.revision = initialRevision;
  }

  setRevision(rev: number) {
    this.revision = rev;
  }

  getRevision() {
    return this.revision;
  }

  enqueue(
    payload: {
      course: string;
      exam_id: number;
      item_id: number;
      student_answer?: string;
      flagged?: boolean;
      guessed?: boolean;
      mistake_tag?: string;
    },
    onSynced?: (rev: number) => void,
    onError?: (err: Error) => void,
  ): Promise<void> {
    const next = this.chain.then(async () => {
      try {
        const res = await apiPost<{ exam_id: number; item_id: number; revision: number }>(
          'mock_save',
          { ...payload, revision: this.revision },
        );
        this.revision = res.revision;
        onSynced?.(res.revision);
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });
    this.chain = next.catch(() => {});
    return next;
  }

  flush(): Promise<void> {
    return this.chain;
  }
}

export async function downloadAnkiPackage(course: string): Promise<'ok' | 'no_cards'> {
  const res = await fetch(`/export/anki/${encodeURIComponent(course)}`);
  if (res.status === 404) {
    return 'no_cards';
  }
  if (!res.ok) {
    throw new ApiError(`Export failed (${res.status})`, res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${course.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'cram-coach'}.apkg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'ok';
}
