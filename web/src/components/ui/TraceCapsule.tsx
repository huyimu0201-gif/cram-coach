import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Brain,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  FunctionSquare,
  HelpCircle,
  Image as ImageIcon,
  PenTool,
  Scale,
  SearchCheck,
  Target,
} from 'lucide-react';
import type { Lang, TraceEvent } from '@/lib/types';
import { getMotionTransition, usePrismPrefs } from '@/lib/prismMotion';
import { playSound } from '@/lib/prismSound';
import { cn } from '@/lib/utils';

const KNOWN_KINDS = new Set([
  'concept',
  'question',
  'page',
  'formula',
  'memory',
  'media',
  'handwriting',
  'cross_grade',
  'task',
  'local',
]);

export interface TraceCapsuleProps {
  trace?: TraceEvent[] | null;
  lang?: Lang;
  onOpenPage?: (pageId: number, cite?: string) => void;
  onJumpToConcept?: (conceptId: number) => void;
  onOpenMemory?: () => void;
  onOpenMedia?: (mediaId: number) => void;
  defaultExpanded?: boolean;
  className?: string;
}

/**
 * DeepSeek Harness-style collapsible provenance capsule.
 * Displays server-attributed `trace[]` references only (never model chain-of-thought).
 * Ignores unknown kinds per API_V5_CONTRACT.md.
 */
export function TraceCapsule({
  trace,
  lang = 'zh',
  onOpenPage,
  onJumpToConcept,
  onOpenMemory,
  onOpenMedia,
  defaultExpanded = false,
  className,
}: TraceCapsuleProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [prefs] = usePrismPrefs();

  const items = (trace ?? []).filter(
    (ev): ev is TraceEvent => Boolean(ev && typeof ev.kind === 'string' && KNOWN_KINDS.has(ev.kind)),
  );

  if (items.length === 0) return null;

  const renderChip = (ev: TraceEvent, idx: number) => {
    const baseCls =
      'inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink)] transition-colors';

    switch (ev.kind) {
      case 'page': {
        const pid = typeof ev.page_id === 'number' ? ev.page_id : null;
        const num = typeof ev.num === 'number' ? ev.num : null;
        if (pid === null) return null;
        const label = num !== null ? `p.${num}` : `page #${pid}`;
        return onOpenPage ? (
          <button
            key={idx}
            type="button"
            onClick={() => onOpenPage(pid)}
            className={cn(baseCls, 'hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer')}
          >
            <FileText className="size-2.5 text-[var(--accent)]" />
            <span>{label}</span>
          </button>
        ) : (
          <span key={idx} className={baseCls}>
            <FileText className="size-2.5 text-[var(--accent)]" />
            <span>{label}</span>
          </span>
        );
      }
      case 'formula': {
        const pid = typeof ev.page_id === 'number' ? ev.page_id : null;
        const num = typeof ev.num === 'number' ? ev.num : null;
        if (pid === null) return null;
        const label = num !== null ? (lang === 'zh' ? `公式 p.${num}` : `formula p.${num}`) : `formula #${pid}`;
        return onOpenPage ? (
          <button
            key={idx}
            type="button"
            onClick={() => onOpenPage(pid)}
            className={cn(baseCls, 'hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer')}
          >
            <FunctionSquare className="size-2.5 text-[var(--accent)]" />
            <span>{label}</span>
          </button>
        ) : (
          <span key={idx} className={baseCls}>
            <FunctionSquare className="size-2.5 text-[var(--accent)]" />
            <span>{label}</span>
          </span>
        );
      }
      case 'concept': {
        const cid = typeof ev.concept_id === 'number' ? ev.concept_id : null;
        if (cid === null) return null;
        const label = lang === 'zh' ? `考点 #${cid}` : `concept #${cid}`;
        return onJumpToConcept ? (
          <button
            key={idx}
            type="button"
            onClick={() => onJumpToConcept(cid)}
            className={cn(baseCls, 'hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer')}
          >
            <Target className="size-2.5 text-[var(--accent)]" />
            <span>{label}</span>
          </button>
        ) : (
          <span key={idx} className={baseCls}>
            <Target className="size-2.5 text-[var(--accent)]" />
            <span>{label}</span>
          </span>
        );
      }
      case 'question': {
        const qid = typeof ev.question_id === 'number' ? ev.question_id : null;
        if (qid === null) return null;
        return (
          <span key={idx} className={baseCls}>
            <HelpCircle className="size-2.5 text-[var(--warn)]" />
            <span>{lang === 'zh' ? `题目 #${qid}` : `Q#${qid}`}</span>
          </span>
        );
      }
      case 'memory': {
        const layer = typeof ev.layer === 'string' ? ev.layer : 'L?';
        const count = typeof ev.count === 'number' ? ev.count : 0;
        const label = `${layer} ×${count}`;
        return onOpenMemory ? (
          <button
            key={idx}
            type="button"
            onClick={onOpenMemory}
            className={cn(baseCls, 'hover:border-[var(--accent)] cursor-pointer')}
          >
            <Brain className="size-2.5 text-[var(--good)]" />
            <span>{label}</span>
          </button>
        ) : (
          <span key={idx} className={baseCls}>
            <Brain className="size-2.5 text-[var(--good)]" />
            <span>{label}</span>
          </span>
        );
      }
      case 'media': {
        const mid = typeof ev.media_id === 'number' ? ev.media_id : null;
        if (mid === null) return null;
        return onOpenMedia ? (
          <button
            key={idx}
            type="button"
            onClick={() => onOpenMedia(mid)}
            className={cn(baseCls, 'hover:border-[var(--accent)] cursor-pointer')}
          >
            <ImageIcon className="size-2.5 text-[var(--accent)]" />
            <span>{lang === 'zh' ? `配图 #${mid}` : `img #${mid}`}</span>
          </button>
        ) : (
          <span key={idx} className={baseCls}>
            <ImageIcon className="size-2.5 text-[var(--accent)]" />
            <span>{lang === 'zh' ? `配图 #${mid}` : `img #${mid}`}</span>
          </span>
        );
      }
      case 'handwriting': {
        const mid = typeof ev.media_id === 'number' ? ev.media_id : null;
        if (mid === null) return null;
        return onOpenMedia ? (
          <button
            key={idx}
            type="button"
            onClick={() => onOpenMedia(mid)}
            className={cn(baseCls, 'hover:border-[var(--warn)] cursor-pointer')}
          >
            <PenTool className="size-2.5 text-[var(--warn)]" />
            <span>{lang === 'zh' ? `手写稿 #${mid}` : `draft #${mid}`}</span>
          </button>
        ) : (
          <span key={idx} className={baseCls}>
            <PenTool className="size-2.5 text-[var(--warn)]" />
            <span>{lang === 'zh' ? `手写稿 #${mid}` : `draft #${mid}`}</span>
          </span>
        );
      }
      case 'cross_grade': {
        const itemId = typeof ev.item_id === 'number' ? ev.item_id : null;
        const selected = typeof ev.selected === 'string' ? ev.selected : '';
        return (
          <span key={idx} className={baseCls}>
            <Scale className="size-2.5 text-[var(--danger)]" />
            <span>
              {lang === 'zh' ? '双评' : 'dual'}
              {itemId !== null ? ` #${itemId}` : ''}
              {selected ? ` (${selected})` : ''}
            </span>
          </span>
        );
      }
      case 'local':
        return (
          <span key={idx} className={cn(baseCls, 'text-[var(--mute)]')}>
            <Cpu className="size-2.5" />
            <span>{lang === 'zh' ? '本地计算' : 'local'}</span>
          </span>
        );
      case 'task':
        return (
          <span key={idx} className={cn(baseCls, 'text-[var(--mute)]')}>
            <Cpu className="size-2.5" />
            <span>{lang === 'zh' ? '模型任务' : 'task'}</span>
          </span>
        );
      default:
        return null;
    }
  };

  return (
    <div data-testid="trace-capsule" className={cn('mt-2', className)}>
      <button
        type="button"
        onClick={() => {
          playSound('pebble');
          setExpanded((v) => !v);
        }}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--side)]/75 px-2.5 py-0.5 text-[10px] font-medium text-[var(--mute)] hover:border-[var(--accent)] hover:text-[var(--ink)] transition-colors cursor-pointer"
      >
        <SearchCheck className="size-3 text-[var(--accent)]" />
        <span>
          {lang === 'zh' ? `检索轨迹 · ${items.length} 项依据` : `Trace · ${items.length} refs`}
        </span>
        {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
      </button>

      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            initial={prefs.motion === 'off' ? { opacity: 1 } : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefs.motion === 'off' ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={getMotionTransition('micro', prefs.motion)}
            className="mt-1.5 flex flex-wrap gap-1.5 rounded-xl border border-[var(--line)]/80 bg-[var(--paper)]/80 p-2"
          >
            {items.map((ev, idx) => renderChip(ev, idx))}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
