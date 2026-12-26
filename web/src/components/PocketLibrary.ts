import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import {
  flushOutbox, listOfflineCourses, networkFailure,
  pocketCourses, pullSnapshot, readSnapshot, requestPersistence, watchPocket,
  type PocketCourse,
} from '@/lib/offlinePwa';
import type { MobileSnapshot } from '@/lib/types';
import { getLocalTimezone } from '@/lib/utils';

export const isLan = !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
type Status = 'loading' | 'pair' | 'locked' | 'offline' | 'empty' | 'ready' | 'error';
type Pack = { status: Status; course: string; directory: PocketCourse[]; snapshot?: MobileSnapshot; online: boolean };

// Local loopback and paired LAN devices share this narrow read path. No desktop
// bootstrap, providers, upload permissions or exam content is needed here.
export function usePocketLibrary(course: string, onSelect: (name: string) => void) {
  const [pack, setPack] = useState<Pack>({ status: 'loading', course, directory: [], online: navigator.onLine });
  const [version, setVersion] = useState(0);
  const select = useRef(onSelect);
  select.current = onSelect;
  const displayed = useRef(pack);
  displayed.current = pack;
  const paired = useRef(false);
  const refresh = useCallback(() => setVersion(value => value + 1), []);
  const pairingComplete = useCallback(() => { paired.current = true; refresh(); }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    function commit(next: Omit<Pack, 'course'>) {
      if (!cancelled) setPack({ course, ...next });
    }
    async function load() {
      const local = await listOfflineCourses();
      if (cancelled) return;
      if (isLan && !paired.current && !course && !local.length && navigator.onLine) {
        commit({ status: 'pair', directory: [], online: true });
        return;
      }
      let directory: PocketCourse[] = [];
      try {
        directory = await pocketCourses(controller.signal);
        if (cancelled) return;
        paired.current = true;
        if (!directory.length) {
          commit({ status: 'empty', directory, online: true });
          return;
        }
        const scope = displayed.current.course === course ? displayed.current.snapshot?.scope_id : undefined;
        const renamed = directory.find(row => row.previousName === course || (scope && row.scope_id === scope));
        if (renamed && renamed.name !== course) {
          select.current(renamed.name);
          return;
        }
        const selected = directory.find(row => row.name === course);
        if (!selected) {
          select.current((directory.find(row => !row.locked) ?? directory[0]).name);
          return;
        }
        if (selected.locked) {
          commit({ status: 'locked', directory, online: true });
          return;
        }
        const snapshot = await pullSnapshot(course, getLocalTimezone(), false, controller.signal);
        commit({ status: 'ready', directory, snapshot, online: true });
        void requestPersistence();
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError) {
          if (error.status === 401 || error.status === 403) {
            paired.current = false;
            commit({ status: 'pair', directory: [], online: true });
          } else {
            commit({ status: error.status === 423 ? 'locked' : 'error', directory, online: true });
          }
          return;
        }
        if (!networkFailure(error)) throw error;
        // Check again: a lock, rename or deletion may have invalidated the
        // snapshot while the connection was dropping.
        const names = await listOfflineCourses();
        if (cancelled) return;
        directory = names.map(name => ({ name, locked: false }));
        if (!names.includes(course) && names.length) {
          select.current(names[0]);
          return;
        }
        const snapshot = names.includes(course) ? await readSnapshot(course) : undefined;
        commit({ status: snapshot ? 'ready' : 'offline', directory, snapshot, online: false });
      }
    }
    void load().catch(() => commit({ status: 'error', directory: [], online: navigator.onLine }));
    return () => { cancelled = true; controller.abort(); };
  }, [course, version]);

  useEffect(() => {
    const visible = () => { if (!document.hidden) refresh(); };
    const stop = watchPocket(change => {
      if (change === 'permission' || change === 'sync' || change === 'library') refresh();
      if (change === 'unreachable') setPack(current => ({ ...current, online: false }));
    });
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, [refresh]);

  useEffect(() => {
    const midnight = new Date();
    midnight.setHours(24, 0, 1, 0);
    const timer = window.setTimeout(refresh, midnight.getTime() - Date.now());
    return () => window.clearTimeout(timer);
  }, [refresh, version]);

  const sync = useCallback(async () => {
    try {
      const directory = await pocketCourses();
      const courses = new Set(directory.filter(c => !c.locked).map(c => c.name));
      return await flushOutbox({ courses });
    } finally {
      refresh();
    }
  }, [refresh]);

  return {
    ...pack,
    status: pack.course === course ? pack.status : 'loading' as const,
    snapshot: pack.course === course ? pack.snapshot : undefined,
    refresh, sync, pairingComplete,
  };
}
