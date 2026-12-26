import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { X, type LucideIcon } from 'lucide-react';
import type { Lang } from '@/lib/types';
import '@/styles/settings.css';

type Tab<T extends string> = { id: T; label: string; compact?: string };
type PanelProps<T extends string> = {
  name: 'settings' | 'import';
  title: string;
  lang: Lang;
  tabs: readonly Tab<T>[];
  active: T;
  onTab: (id: T) => void;
  onClose: () => void;
  locked?: boolean;
  tabsDisabled?: boolean;
  footer?: ReactNode;
  persistent?: { id: T; content: ReactNode };
  children: ReactNode;
};

export function Panel<T extends string>({
  name, title, lang, tabs, active, onTab, onClose, locked, tabsDisabled, footer, persistent, children,
}: PanelProps<T>) {
  const nav = useRef<HTMLDivElement>(null);
  const previous = useRef(active);
  useEffect(() => {
    if (previous.current === active) return;
    previous.current = active;
    // Links and validation can navigate without direct tab interaction.
    nav.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [active]);
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const n = tabs.length;
    const next = {
      ArrowLeft: (index + n - 1) % n, ArrowRight: (index + 1) % n,
      Home: 0, End: n - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onTab(tabs[next].id);
  };
  return (
    <>
      <header className="nw-form-head">
        <h2>{title}</h2>
        <button type="button" className="nw-form-button plain icon" data-testid={`${name}-close-btn`}
          disabled={locked} aria-label={lang === 'zh' ? `关闭${title}` : `Close ${title}`} onClick={onClose}>
          <X aria-hidden size={20} />
        </button>
      </header>
      <div className="nw-form-tabs" role="tablist" aria-label={title} ref={nav}>
        {tabs.map(({ id, label, compact }, i) => (
          <button type="button" role="tab" key={id} data-testid={`${name}-tab-${id}`}
            id={`${name}-tab-${id}`} aria-controls={`${name}-page-${id}`} aria-label={label}
            disabled={locked || tabsDisabled} aria-selected={active === id} tabIndex={active === id ? 0 : -1}
            onKeyDown={e => move(e, i)} onClick={() => onTab(id)}>
            {lang === 'en' && compact ? <>
              <span className="nw-form-long">{label}</span>
              <span className="nw-form-short">{compact}</span>
            </> : label}
          </button>
        ))}
      </div>
      {tabs.map(({ id }) => (
        <div key={id} className="nw-form-page" role="tabpanel" hidden={active !== id} tabIndex={0}
          id={`${name}-page-${id}`} aria-labelledby={`${name}-tab-${id}`}>
          {id === persistent?.id ? persistent.content : active === id && children}
        </div>
      ))}
      {footer && <footer className="nw-form-foot">{footer}</footer>}
    </>
  );
}

export function SectionTitle({ icon: Icon, children, action }: {
  icon?: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="nw-form-row">
      <h3>{Icon && <Icon aria-hidden size={17} />}{children}</h3>
      {action}
    </div>
  );
}

export function Toggle({ checked, onChange, title, children, testId, disabled }: {
  checked: boolean;
  onChange: (next: boolean) => void;
  title: string;
  children?: ReactNode;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <div className="nw-form-toggle">
      <div>
        <strong>{title}</strong>
        {children && <p className="nw-form-help">{children}</p>}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={title} data-testid={testId}
        disabled={disabled} onClick={() => onChange(!checked)}>
        <span />
      </button>
    </div>
  );
}
