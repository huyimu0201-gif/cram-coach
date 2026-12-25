import { memo, useState, type ReactNode } from 'react';
import { createStore, useStore } from '@/lib/workspaceStore';

export function useDraft<T>(initial: T) {
  const [store] = useState(() => createStore(initial));
  return [store, store.set] as const;
}

function DraftLeaf<T>({ store, children }: {
  store: ReturnType<typeof createStore<T>>;
  children: (value: T) => ReactNode;
}) {
  return children(useStore(store));
}

// The owning view reads store.get() only from events, never during render.
export const DraftSlot = memo(DraftLeaf) as typeof DraftLeaf;
