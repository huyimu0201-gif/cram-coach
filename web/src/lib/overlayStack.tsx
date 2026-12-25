import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';

export type OverlayKind =
  | 'drawer'
  | 'modal'
  | 'little-tutor'
  | 'island-hub'
  | 'popover'
  | 'concept-edit'
  | 'source-page'
  | 'command-palette'
  | 'onboarding'
  | 'lens-runner'
  | 'lightbox';

export interface OverlayEntry {
  id: string;
  kind: OverlayKind;
  close: () => void;
}

export const OVERLAY_Z_ORDER = {
  drawer: 50,
  modal: 60,
  'little-tutor': 65,
  island: 70,
  'island-hub': 70,
  popover: 70,
  'lens-runner': 75,
  'concept-edit': 75,
  'source-page': 78,
  'command-palette': 82,
  onboarding: 86,
  lightbox: 90,
  toast: 95,
} as const;

const Z_CLASS_MAP: Record<OverlayKind, string> = {
  drawer: 'cc-z-drawer',
  modal: 'cc-z-modal',
  'little-tutor': 'cc-z-little',
  'island-hub': 'cc-z-island',
  popover: 'cc-z-island',
  'lens-runner': 'cc-z-modal-top',
  'concept-edit': 'cc-z-modal-top',
  'source-page': 'cc-z-source-top',
  'command-palette': 'cc-z-command',
  onboarding: 'cc-z-onboarding',
  lightbox: 'cc-z-lightbox',
};

export function getOverlayZClass(kind: OverlayKind): string {
  return Z_CLASS_MAP[kind];
}

export const LIGHTBOX_OPEN_EVENT = 'cc:lightbox-open';

export function emitLightboxOpen() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(LIGHTBOX_OPEN_EVENT));
  }
}

interface OverlayStackContextValue {
  push: (entry: OverlayEntry) => void;
  remove: (id: string) => void;
  isTop: (id: string) => boolean;
  closeTop: () => boolean;
  hasOverlay: () => boolean;
  subscribeLightbox: (cb: () => void) => () => void;
  notifyLightboxOpen: () => void;
}

const OverlayStackContext = createContext<OverlayStackContextValue | null>(null);

export function OverlayStackProvider({ children }: { children: React.ReactNode }) {
  // Store stack and listeners exclusively in refs so context value identity NEVER changes,
  // preventing React #185 render loops when multiple overlays register/unregister.
  const stackRef = useRef<OverlayEntry[]>([]);
  const lightboxListenersRef = useRef<Set<() => void>>(new Set());

  const push = useCallback((entry: OverlayEntry) => {
    const cur = stackRef.current;
    const filtered = cur.filter((x) => x.id !== entry.id);
    if (
      filtered.length === cur.length - 1 &&
      cur[cur.length - 1]?.id === entry.id &&
      cur[cur.length - 1]?.kind === entry.kind
    ) {
      cur[cur.length - 1] = entry;
      return;
    }
    stackRef.current = [...filtered, entry];
  }, []);

  const remove = useCallback((id: string) => {
    const cur = stackRef.current;
    if (!cur.some((x) => x.id === id)) return;
    stackRef.current = cur.filter((x) => x.id !== id);
  }, []);

  const isTop = useCallback((id: string) => {
    const s = stackRef.current;
    return s.length > 0 && s[s.length - 1].id === id;
  }, []);

  const closeTop = useCallback(() => {
    const s = stackRef.current;
    if (s.length === 0) return false;
    const top = s[s.length - 1];
    top.close();
    return true;
  }, []);

  const subscribeLightbox = useCallback((cb: () => void) => {
    lightboxListenersRef.current.add(cb);
    return () => {
      lightboxListenersRef.current.delete(cb);
    };
  }, []);

  const notifyLightboxOpen = useCallback(() => {
    for (const cb of lightboxListenersRef.current) {
      try {
        cb();
      } catch {
        // ignore listener failure
      }
    }
    emitLightboxOpen();
  }, []);

  // Global Escape handler closes ONLY the top-most overlay
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (stackRef.current.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        closeTop();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeTop]);

  const value = useMemo(
    () => ({ push, remove, isTop, closeTop, subscribeLightbox, notifyLightboxOpen, hasOverlay: () => stackRef.current.length > 0 }),
    [push, remove, isTop, closeTop, subscribeLightbox, notifyLightboxOpen],
  );

  return (
    <OverlayStackContext.Provider value={value}>
      {children}
    </OverlayStackContext.Provider>
  );
}

const noOverlay = () => false;
export function useOverlayGuard() {
  return useContext(OverlayStackContext)?.hasOverlay ?? noOverlay;
}

export function useOverlayLayer(
  id: string,
  kind: OverlayKind,
  open: boolean,
  onClose: () => void,
) {
  const ctx = useContext(OverlayStackContext);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const push = ctx?.push;
  const remove = ctx?.remove;
  const isTopFn = ctx?.isTop;

  useEffect(() => {
    if (!push || !remove || !open) return;
    push({ id, kind, close: () => closeRef.current() });
    return () => remove(id);
  }, [push, remove, id, kind, open]);

  return {
    zClass: getOverlayZClass(kind),
    isTop: isTopFn ? isTopFn(id) : true,
  };
}

export function useLightboxOpenEffect(onLightboxOpen: () => void) {
  const ctx = useContext(OverlayStackContext);
  const cbRef = useRef(onLightboxOpen);
  cbRef.current = onLightboxOpen;
  const subscribe = ctx?.subscribeLightbox;

  useEffect(() => {
    const handler = () => cbRef.current();
    const unsubCtx = subscribe ? subscribe(handler) : undefined;
    window.addEventListener(LIGHTBOX_OPEN_EVENT, handler);
    return () => {
      unsubCtx?.();
      window.removeEventListener(LIGHTBOX_OPEN_EVENT, handler);
    };
  }, [subscribe]);
}
