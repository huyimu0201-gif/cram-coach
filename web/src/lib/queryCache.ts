import type { MainView } from './types';

import { prefetchView } from './api';
import { warmView } from './viewModules';

export { QueryCache } from './queryCore';

export function prefetchRouteData(view: MainView | 'outline', courseId: string) {
  // Keep mutations and exam starts out of hover handlers.
  if (view !== 'outline') warmView(view);
  prefetchView(courseId, view);
}

type Mutation = 'coach-mode' | 'file-tier' | 'mistake' | 'stars' | 'favorite' | 'fsrs' | 'todo';
type Target<T> = { get(): T; set(value: NoInfer<T>): void };
type Layer<T> = { change(value: T): T; settled: boolean };
type Ledger<T> = { base: T; shown: T; layers: Layer<T>[] };
const ledgers = new WeakMap<object, unknown>();

/** Use one stable store per entity. Rebase later edits if an earlier write fails. */
export async function optimisticUpdate<T, R>(
  _kind: Mutation, target: Target<T>, change: (value: T) => T, persist: () => Promise<R>,
): Promise<R> {
  const before = target.get();
  let ledger = ledgers.get(target) as Ledger<T> | undefined;
  if (!ledger || !Object.is(before, ledger.shown)) {
    ledger = { base: before, shown: before, layers: [] };
    ledgers.set(target, ledger);
  }
  const layer = { change, settled: false };
  ledger.shown = change(before);
  ledger.layers.push(layer);
  target.set(ledger.shown);
  try {
    const result = await persist();
    layer.settled = true;
    return result;
  } finally {
    if (ledgers.get(target) === ledger) {
      if (!layer.settled) ledger.layers.splice(ledger.layers.indexOf(layer), 1);
      while (ledger.layers[0]?.settled) ledger.base = ledger.layers.shift()!.change(ledger.base);
      if (!ledger.layers.length) ledgers.delete(target);
      if (!layer.settled && Object.is(target.get(), ledger.shown)) {
        ledger.shown = ledger.layers.reduce((value, edit) => edit.change(value), ledger.base);
        target.set(ledger.shown);
      }
    }
  }
}
