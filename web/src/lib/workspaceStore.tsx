import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { LensRunnerTarget } from '@/components/LensRunnerModal';
import type { ImportDrawerTab } from '@/components/SearchAndImportModals';
import type {
  CoachMode, CourseInfo, CourseStatus, CourseStatusResult, EvergreenTarget, LanInfo, MobileSnapshot, NodeDigest,
  ActiveJobState, DoctorResult, DrillFilters, ExamLockInfo, FileTier, HomeSummary, IngestPreview,
  MaterialTier, T0Attempt, T0Mastery, T0Recommendation, WeakChain,
} from './types';
import { apiPost, studyApi } from './api';
import { appendEvent, flushOutbox, pullSnapshot, readSnapshot, requestPersistence } from './offlinePwa';
import { optimisticUpdate } from './queryCache';

export function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(update: T | ((previous: T) => T)) {
      const next = typeof update === 'function' ? (update as (v: T) => T)(value) : update;
      if (Object.is(value, next)) return;
      value = next;
      listeners.forEach((notify) => notify());
    },
  };
}

type Store<T> = ReturnType<typeof createStore<T>>;

export function useStore<T>(store: Store<T>) {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

// Each overlay observes only its own slot. Keep the child mounted while closed
// so AnimatePresence can play the original exit and focus-return transitions.
export function Slot<T>({ store, children }: {
  store: Store<T>;
  children: (value: T) => ReactNode;
}) {
  const value = useStore(store);
  return children(value);
}

function createExamClock() {
  const remaining = createStore<number | null>(null);
  let deadline = 0;
  let timer: number | undefined;
  const stop = () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', tick);
  };
  function tick() {
    window.clearTimeout(timer);
    const ms = Math.max(0, deadline - Date.now());
    remaining.set(Math.ceil(ms / 1000));
    if (ms > 0) timer = window.setTimeout(tick, ms % 1000 || 1000);
    else stop();
  }
  const sync = (exam: Pick<ExamLockInfo, 'remaining_seconds'> | null) => {
    stop();
    if (!exam) {
      remaining.set(null);
      return;
    }
    // Server time is authoritative even if the system clock is offset.
    deadline = Date.now() + Math.max(0, exam.remaining_seconds) * 1000;
    document.addEventListener('visibilitychange', tick);
    tick();
  };
  return { remaining, sync, stop };
}

export function createStudyStore() {
  const courseStatus = createStore<CourseStatusResult | null>(null);
  const nodeDigest = createStore<NodeDigest | null>(null);
  const lanInfo = createStore<LanInfo | null>(null);
  const snapshot = createStore<MobileSnapshot | null>(null);
  const cram24h = createStore(false);
  const filters = createStore<DrillFilters>({});
  const fileTiers = createStore<FileTier[]>([]);
  const mastery = createStore<T0Mastery | null>(null);
  const redCards = createStore<T0Recommendation[]>([]);
  const weakChains = createStore<WeakChain[]>([]);
  const home = createStore<HomeSummary | null>(null);
  const preview = createStore<IngestPreview | null>(null);
  const doctor = createStore<DoctorResult | null>(null);
  // The server returns at most 100 recommendations. Use mastery.red_card
  // for the authoritative total, even when the visible pool is truncated.
  mastery.subscribe(() => redCards.set(mastery.get()?.recommendations.filter(r => r.red_card) ?? []));

  const active = new Map<object, symbol>();
  async function load<T, R extends T>(slot: Store<T>, request: () => Promise<R>) {
    const token = Symbol();
    active.set(slot, token);
    try {
      const value = await request();
      if (active.get(slot) === token) slot.set(value);
      return value;
    } finally {
      if (active.get(slot) === token) active.delete(slot);
    }
  }
  let courseEpoch = 0;
  function invalidateHome() {
    active.delete(home);
    home.set(null);
  }
  function resetProgress(keepHome = false) {
    active.delete(mastery);
    mastery.set(null);
    if (!keepHome) invalidateHome();
  }
  function clearCourse(keepHome = false) {
    courseEpoch++;
    for (const slot of [courseStatus, nodeDigest, snapshot]) {
      active.delete(slot);
      slot.set(null);
    }
    resetProgress(keepHome);
    active.delete(fileTiers);
    active.delete(weakChains);
    fileTiers.set([]);
    weakChains.set([]);
    filters.set({});
  }
  const mode = () => ({ cram_24h_mode: cram24h.get() });
  const drillOptions = () => ({ ...filters.get(), ...(cram24h.get() && mode()) });
  return {
    cram24h, filters, fileTiers, mastery, redCards, weakChains, home, preview, doctor,
    clearCourse, drillOptions,
    resetLibrary() {
      clearCourse();
      active.clear();
      preview.set(null);
      lanInfo.set(null);
      doctor.set(null);
      cram24h.set(false);
    },
    courseStatus, nodeDigest, lanInfo, snapshot,
    async setCourseStatus(course: string, status: CourseStatus, term?: string) {
      const saved = await load(courseStatus, () => studyApi.setCourseStatus(course, status, term));
      invalidateHome();
      return saved;
    },
    async setEvergreen(course: string, target: EvergreenTarget, evergreen: boolean) {
      const saved = await studyApi.setEvergreen(course, target, evergreen);
      invalidateHome();
      return saved;
    },
    refreshNodeDigest: (course: string, conceptId: number) =>
      load(nodeDigest, () => studyApi.nodeDigest(course, conceptId)),
    summarizeNodeDigest: (course: string, conceptId: number) =>
      load(nodeDigest, () => studyApi.summarizeNodeDigest(course, conceptId)),
    refreshLanInfo: () => load(lanInfo, studyApi.lanInfo),
    pairLan: studyApi.pairLan,
    refreshSnapshot: (course: string) => load(snapshot, async () => {
      void requestPersistence();
      return pullSnapshot(course);
    }),
    restoreSnapshot: (course: string) => load(snapshot, async () => (await readSnapshot(course)) ?? null),
    appendEvent,
    async syncEvents() {
      const result = await flushOutbox();
      if (result.accepted.length || result.duplicates.length) resetProgress();
      return result;
    },
    setCram24h(enabled: boolean) {
      if (enabled === cram24h.get()) return;
      resetProgress();
      cram24h.set(enabled);
    },
    refreshHome: (minutes?: number) => load(home, () => studyApi.home({ minutes, ...mode() })),
    refreshMastery: (course: string, limit = 100) =>
      load(mastery, () => studyApi.mastery(course, { limit, ...mode() })),
    async attempt(course: string, input: T0Attempt) {
      const epoch = courseEpoch;
      const result = await load(mastery, () => studyApi.attempt(course, { ...input, ...mode() }));
      if (courseEpoch === epoch) invalidateHome();
      return result;
    },
    refreshWeakChains: (course: string) => load(weakChains, () => studyApi.weakChains(course)),
    ingestPreview: (path: string, safe = false) => load(preview, () => studyApi.preview(path, safe)),
    refreshTiers: (course: string) => load(fileTiers, async () => (await studyApi.tiers(course)).files),
    async setFileTier(course: string, fileId: number, tier: MaterialTier) {
      const epoch = courseEpoch;
      active.delete(fileTiers);
      const saved = await optimisticUpdate<FileTier[], Omit<FileTier, 'path'>>(
        'file-tier', fileTiers,
        files => files.map(f => f.course === course && f.file_id === fileId
          ? { ...f, tier, source: 'manual', confidence: 1, manual_override: 1, reason: '手动指定' }
          : f),
        () => studyApi.setFileTier(course, fileId, tier),
      );
      if (courseEpoch === epoch) resetProgress();
      return saved;
    },
  };
}

// Keep the course list stable. Only the island and tutor observe the active mode.
// Serialize saves per course so a late response cannot undo a newer choice.
export function createCoachModes() {
  const entries = new Map<string, {
    mode: Store<CoachMode>;
    pending?: Promise<void>;
    revision: number;
  }>();
  let revision = 0;
  function entry(course: string) {
    let current = entries.get(course);
    if (!current) {
      current = { mode: createStore<CoachMode>('strict'), revision: 0 };
      entries.set(course, current);
    }
    return current;
  }
  return {
    forCourse: (course: string) => entry(course).mode,
    reset() { entries.clear(); revision++; },
    // Ignore snapshots started before or during a write, including failed saves.
    snapshot() {
      const started = revision;
      return (courses: CourseInfo[]) => {
        for (const course of courses) {
          const state = entry(course.name);
          if (!state.pending && state.revision <= started) state.mode.set(course.coach_mode ?? 'strict');
        }
      };
    },
    async change(course: string, mode: CoachMode) {
      const state = entry(course);
      if (!course || state.mode.get() === mode) return;
      const previous = state.pending;
      const save = optimisticUpdate('coach-mode', state.mode, () => mode, async () => {
        if (previous) await previous.catch(() => {});
        await apiPost('coach_mode', { course, coach_mode: mode });
      });
      state.pending = save;
      try {
        await save;
      } finally {
        state.revision = ++revision;
        if (state.pending === save) state.pending = undefined;
      }
    },
  };
}

/** Exactly one top-level tool is visible. Reading a cited page is a drill-down
 * and intentionally keeps the underlying study / lens draft mounted. */
export type WorkspacePanel =
  | { kind: 'command' | 'settings' | 'memory' | 'studio' | 'cheatsheet' | 'onboarding' | 'lanPairing' }
  | { kind: 'importer'; tab: ImportDrawerTab }
  | { kind: 'lens'; target: LensRunnerTarget }
  | { kind: 'bridge'; title: string; prompt: string }
  | { kind: 'nodeDigest'; course: string; conceptId: number; evergreen: boolean }
  | { kind: 'capture'; course: string; file?: File; text?: string };

function createWorkspace() {
  return {
    study: createStudyStore(),
    coachModes: createCoachModes(),
    clock: createExamClock(),
    jobs: createStore<Record<string, ActiveJobState>>({}),
    completion: createStore<{ kind?: 'set'; id: string; label: string; tone: 'good' | 'warn'; at: number } | null>(null),
    panel: createStore<WorkspacePanel | null>(null),
    source: createStore<{ pageId: number; cite: string } | null>(null),
    zenMode: createStore(false),
    mobileDesktopOverride: createStore(false),
  };
}

const WorkspaceContext = createContext<ReturnType<typeof createWorkspace> | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [state] = useState(createWorkspace);
  useEffect(() => {
    const markPrint = () => {
      document.body.dataset.cheatsheetOpen = state.panel.get()?.kind === 'cheatsheet' ? '1' : '0';
    };
    markPrint();
    const unsubscribe = state.panel.subscribe(markPrint);
    return () => {
      unsubscribe();
      delete document.body.dataset.cheatsheetOpen;
      state.clock.stop();
    };
  }, [state]);
  return <WorkspaceContext.Provider value={state}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('WorkspaceProvider missing');
  return value;
}
