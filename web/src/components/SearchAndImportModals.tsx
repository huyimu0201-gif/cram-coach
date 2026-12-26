import { useEffect, useRef, useState } from 'react';
import { Copy, X } from 'lucide-react';
import type { CourseInfo, IngestStats, Lang, PaperSplitResult, SettingsConfig } from '@/lib/types';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { toast } from '@/components/ui/sonner';
import { MaterialIntake } from './preferences/MaterialIntake';
import { announceResult, ImportProgress, MaterialResult, type MaterialProps } from './preferences/MaterialOptions';
import { MaterialSources } from './preferences/MaterialSources';
import { PaperSources, SplitItems } from './preferences/PaperSources';
import { Panel } from './preferences/Panel';
import { PortableSnapshots } from './preferences/PortableSnapshots';

export type ImportDrawerTab = 'import' | 'folders' | 'papers' | 'snapshot';
type Report = { course: string; stats: IngestStats & PaperSplitResult };

export function ImportDrawer({
  open, onClose, course, hasCourses, courses, courseNames, settings, initialTab = 'import',
  onImported, onLibraryRestored, onRunIndexJob, onTiersChanged, lang,
}: {
  open: boolean;
  onClose: () => void;
  course: string;
  hasCourses: boolean;
  courseNames: string[];
  courses?: CourseInfo[];
  settings?: SettingsConfig | null;
  initialTab?: ImportDrawerTab;
  onImported: MaterialProps['onImported'];
  onLibraryRestored: (course: string | null, undoId?: string) => Promise<void>;
  onRunIndexJob: MaterialProps['onRun'];
  onTiersChanged?: () => void;
  lang: Lang;
}) {
  const zh = lang === 'zh';
  const hasTarget = hasCourses && courseNames.includes(course);
  const [tab, setTab] = useState<ImportDrawerTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [reports, setReports] = useState<Report[]>([]);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const visible = useRef(open);
  const resultRef = useRef<HTMLDivElement>(null);
  const active = hasTarget || tab === 'snapshot' ? tab : 'import';

  useEffect(() => {
    visible.current = open;
    if (open) setTab(initialTab);
    return () => { visible.current = false; };
  }, [initialTab, open]);

  useEffect(() => {
    if (busy || reports.length || error) resultRef.current?.focus();
  }, [busy, reports, error]);

  const runTask: MaterialProps['runTask'] = async work => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setReports([]);
    setError('');
    try {
      await work();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      toast.error(message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  function selectPage(next: ImportDrawerTab) {
    if (busy || restoring || next === active) return;
    setTab(next);
    setError('');
    setReports([]);
  }

  const common: MaterialProps = {
    course, settings, lang, onRun: onRunIndexJob, onImported, busy, runTask,
    notify: (name, stats, batch) => {
      setReports(old => [...old, { course: name, stats }]);
      if (!batch && !visible.current) announceResult(stats, lang);
    },
  };
  const output = (
    <div className="nw-form-config nw-form-report" ref={resultRef} tabIndex={-1}>
      {busy && <ImportProgress lang={lang} />}
      {error && <p role="alert" className="nw-form-note danger">{error}</p>}
      {reports.map(({ course: name, stats }) => {
        const items = stats.items ?? stats.paper_split?.items;
        return <div key={name} className="nw-form-config">
          <MaterialResult course={name} stats={stats} lang={lang}
            onPapers={active !== 'papers' && course === name && hasTarget && !busy
              ? () => selectPage('papers') : undefined} />
          {!!items?.length && <SplitItems items={items} lang={lang} />}
        </div>;
      })}
    </div>
  );
  const close = () => { if (!restoring) onClose(); };
  return (
    <VaulDrawerShell open={open} onClose={close} overlayId="import-drawer" testId="import-drawer"
      maxWidthClass="max-w-[660px]" panelClassName="nw-form">
      <Panel<ImportDrawerTab> name="import" title={zh ? '课程资料' : 'Course materials'} lang={lang}
        tabs={[
          { id: 'import', label: zh ? '导入' : 'Import' },
          ...(hasTarget ? [
            { id: 'folders' as const, label: zh ? '来源与分级' : 'Sources' },
            { id: 'papers' as const, label: zh ? '拆卷' : 'Papers' },
          ] : []),
          { id: 'snapshot', label: zh ? 'ZIP 迁移' : 'ZIP transfer', compact: 'ZIP' },
        ]}
        active={active} onTab={selectPage} onClose={close} locked={restoring} tabsDisabled={busy}
        persistent={{
          id: 'import',
          content: <>
            {active === 'import' && output}
            <MaterialIntake {...common} active={active === 'import'} courseNames={courseNames} courses={courses}
              onClose={close} />
          </>,
        }}>
        {active !== 'snapshot' && output}
        {active === 'folders' && <MaterialSources key={course} {...common} onTiersChanged={onTiersChanged} />}
        {active === 'papers' && <PaperSources key={course} {...common} />}
        {active === 'snapshot' && (
          <PortableSnapshots key={course} lang={lang} course={course} courseNames={courseNames}
            onLibraryRestored={onLibraryRestored} busy={restoring} setBusy={setRestoring} />
        )}
      </Panel>
    </VaulDrawerShell>
  );
}

export function OfflineBridgeModal({ open, title, prompt, onClose, lang }: {
  open: boolean;
  title: string;
  prompt: string;
  onClose: () => void;
  lang: Lang;
}) {
  const zh = lang === 'zh';
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success(zh ? '已复制离线提示词' : 'Prompt copied');
    } catch {
      toast.error(zh ? '请手动全选复制' : 'Select and copy manually');
    }
  }
  return (
    <VaulDrawerShell open={open} onClose={onClose} overlayId="offline-bridge-modal" testId="offline-bridge-modal"
      maxWidthClass="max-w-[640px]" panelClassName="nw-form">
      <header className="nw-form-head">
        <h2>{title}</h2>
        <button type="button" className="nw-form-button plain icon" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}>
          <X size={20} aria-hidden />
        </button>
      </header>
      <div className="nw-form-page">
        <p className="nw-form-note">
          {zh ? '提示词保存在当前页面，可能含课程资料和作答。复制到外部服务前请检查并移除隐私内容。'
            : 'This local prompt may contain course materials and answers. Review and remove any private content before sharing.'}
        </p>
        <textarea readOnly aria-label={zh ? '离线提示词' : 'Offline prompt'} className="nw-form-input nw-form-code"
          rows={19} value={prompt} spellCheck={false} />
      </div>
      <footer className="nw-form-foot">
        <button type="button" className="nw-form-button" onClick={onClose}>{zh ? '关闭' : 'Close'}</button>
        <button type="button" className="nw-form-button primary" onClick={copy}>
          <Copy size={16} aria-hidden />{zh ? '复制提示词' : 'Copy prompt'}
        </button>
      </footer>
    </VaulDrawerShell>
  );
}
