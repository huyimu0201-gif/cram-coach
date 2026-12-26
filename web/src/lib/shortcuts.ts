export type Shortcut = 'Mod+K' | 'Mod+/' | 'Space' | '[' | ']' | 'Esc'
  | '0' | '1' | '2' | '3' | '4' | '5' | 'Alt+1' | 'Alt+2' | 'Alt+3' | 'Alt+4' | 'Alt+5' | 'Alt+6';
export type ShortcutBindings = Partial<Record<Shortcut, (event: KeyboardEvent) => void | boolean>>;

export function shortcutFor(event: KeyboardEvent): Shortcut | undefined {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey ||
      event.keyCode === 229 || (event.ctrlKey && event.metaKey)) return;
  const path = event.composedPath?.() ?? [];
  for (const item of path.length ? path : [event.target]) {
    const target = item as HTMLElement | null;
    if (target?.isContentEditable || target?.closest?.(
      'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[data-shortcuts="off"]'
    )) return;
    if (event.key === ' ' && target?.closest?.('button,a[href],summary,[role="button"],[role="checkbox"]')) return;
  }
  if (event.ctrlKey || event.metaKey) {
    if (event.altKey) return;
    if (event.key.toLowerCase() === 'k') return 'Mod+K';
    if (event.key === '/') return 'Mod+/';
    return;
  }
  if (event.altKey) {
    const digit = /^Digit([1-6])$/.exec(event.code)?.[1] ?? event.key;
    return /^[1-6]$/.test(digit) ? 'Alt+' + digit as Shortcut : undefined;
  }
  if (event.key === ' ') return 'Space';
  if (event.key === 'Escape') return 'Esc';
  if (/^[0-5]$/.test(event.key) || event.key === '[' || event.key === ']') return event.key as Shortcut;
}

interface ShortcutBus {
  scopes: Set<ShortcutBindings>;
  dispatch: (event: KeyboardEvent) => void;
}
const buses = new WeakMap<Window, ShortcutBus>();

/** Newest scope wins. Explicit false leaves the event available to earlier scopes. */
export function bindShortcuts(bindings: ShortcutBindings, target: Window = window) {
  let bus = buses.get(target);
  if (!bus) {
    const scopes = new Set<ShortcutBindings>();
    const dispatch = (event: KeyboardEvent) => {
      const key = shortcutFor(event);
      if (!key) return;
      for (const scope of [...scopes].reverse()) {
        const handler = scope[key];
        if (handler && handler(event) !== false) {
          event.preventDefault();
          return;
        }
      }
    };
    target.addEventListener('keydown', dispatch);
    bus = { scopes, dispatch };
    buses.set(target, bus);
  }
  const { scopes, dispatch } = bus;
  const entry = { ...bindings };
  scopes.add(entry);
  return () => {
    if (scopes.delete(entry) && scopes.size === 0) {
      target.removeEventListener('keydown', dispatch);
      buses.delete(target);
    }
  };
}
