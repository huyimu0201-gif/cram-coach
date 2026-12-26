import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDown, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, Clock3, GripVertical, ListOrdered, Play,
  RotateCcw, SlidersHorizontal, Timer, Zap,
} from 'lucide-react';
import { studyApi } from '@/lib/api';
import { useWorkspace, useStore } from '@/lib/workspaceStore';
import { itemKey, maxBudget, minBudget, moveWithinBand, percent, sourceLabel, titleOf, validMinutes, type Energy } from '@/lib/today';
import type { Lang, PriorityItem, PriorityQueue } from '@/lib/types';
import { Postponed, Schedule } from './Schedule';
import { StudyLandscape } from './StudyLandscape';

type Props = {
  course: string;
  titles: Map<number, string>;
  lang: Lang;
  dataVersion: number;
  onPlan: (items: PriorityItem[]) => Promise<void>;
  openingPlan: boolean;
  onRefresh: () => void;
  onLearn: () => void;
  onReview: () => void;
  due: number;
  hasConcepts: boolean;
};

function Rationale({ item, zh }: { item: PriorityItem; zh: boolean }) {
  return <div className="nw-rationale">
    <p>{zh ? '出现 ' + item.frequency + ' 次 · 考试权重 ' : 'Frequency ' + item.frequency + ' · Exam weight '}
      {+item.exam_weight.toFixed(2)} · {zh ? '计分权重 ' : 'Points '}{item.points}</p>
    <p>{zh ? '遗忘风险 ' : 'Forgetting risk '}{percent(item.forgetting_risk)} · {zh ? '历史失误 ' : 'Miss rate '}{percent(item.red_rate)}
      {item.fsrs_retention != null && ' · FSRS ' + percent(item.fsrs_retention)}</p>
    {item.protected && <p>{zh ? '真题与未过关的 T0 原题优先。' : 'Priority is reserved for past papers and unfinished T0 originals.'}</p>}
    {item.recency_factor < 1 && <p>{zh ? '刚做错过，先隔题再做。' : 'Recently missed. Spaced behind other work.'}</p>}
    {item.first_step_only && <p>{zh ? '完整任务预计 ' + item.estimated_minutes + ' 分钟。本次只做第一步。'
      : 'Full estimate ' + item.estimated_minutes + ' min. Start with just the first step.'}</p>}
  </div>;
}

function Tasks({ items, titles, zh, onPlan, openingPlan, onOrder, reset, manual }: {
  items: PriorityItem[]; titles: Map<number, string>; zh: boolean; onPlan: Props['onPlan']; openingPlan: boolean;
  onOrder: (rows: PriorityItem[]) => void; reset: () => void; manual: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState<number>();
  const [limit, setLimit] = useState(5);
  const [expanded, setExpanded] = useState<string>();
  const move = (from: number, to: number) => {
    const next = moveWithinBand(items, from, to);
    if (items !== next) onOrder(next);
  };
  const reorder = items.some((item, i) => i > 0 && !item.first_step_only && item.protected === items[i - 1].protected);
  return <>
    <div className="nw-queue-title">
      <h2 className="nw-section-title">{zh ? '优先队列' : 'Study queue'} <span>{items.length}</span></h2>
      <div className="nw-actions">
        {(manual || editing) && <button className="nw-icon" disabled={!manual} onClick={reset} aria-label={zh ? '恢复推荐顺序' : 'Reset order'}
          title={zh ? '恢复推荐顺序' : 'Reset order'}><RotateCcw /></button>}
        {reorder && <button className="nw-btn quiet" aria-pressed={editing} onClick={() => setEditing(v => !v)}>
          {editing ? <Check /> : <ListOrdered />}{editing ? (zh ? '完成' : 'Done') : manual ? (zh ? '手动顺序' : 'Manual') : (zh ? '调整顺序' : 'Reorder')}
        </button>}
      </div>
    </div>
    {editing && <p className="nw-caption">{zh ? '用箭头或拖动手柄调整同组顺序。仅本次计划有效，优先题和未完步骤保留位置。'
      : 'Use arrows or drag within a priority group. Order resets with the plan. Partial tasks stay last.'}</p>}
    <ol className="nw-tasks">
      {items.slice(0, limit).map((item, i) => {
        const key = itemKey(item);
        const title = titleOf(item, titles, zh);
        const isOpen = expanded === key;
        const label = sourceLabel(item, zh);
        const first = item.first_step_only;
        return <li key={key} className={drag === i ? 'dragging' : ''}
          onDragOver={e => { if (drag != null) e.preventDefault(); }}
          onDrop={e => { e.preventDefault(); if (drag != null) move(drag, i); setDrag(undefined); }}>
          <div className="nw-task-row">
            {editing ? <span className="nw-drag" draggable onDragStart={e => {
              e.dataTransfer.setData('text/plain', key);
              e.dataTransfer.effectAllowed = 'move';
              setDrag(i);
            }} onDragEnd={() => setDrag(undefined)}><GripVertical /></span> :
              <span className={'nw-rank ' + (item.red_card ? 'red' : item.protected ? 'priority' : '')}>{String(i + 1).padStart(2, '0')}</span>}
            <button type="button" className="nw-task-info" aria-expanded={isOpen} aria-controls={'task-' + key}
              onClick={() => setExpanded(isOpen ? undefined : key)}>
              <span><strong>{title}</strong><ChevronDown /></span>
              <small>
                {item.tier && <span>{item.tier}</span>}
                <span>{label}{item.question_id ? ' #' + item.question_id : ''}</span>
                {item.red_card && <b className="red">{zh ? '红牌' : 'Red'}</b>}
                {item.protected && !item.red_card && <b>{zh ? '优先' : 'Priority'}</b>}
                {first && <b>{zh ? '只做第一步' : 'First step only'}</b>}
              </small>
            </button>
            {editing ? <div className="nw-actions">
              <button className="nw-icon" aria-label={(zh ? '上移 ' : 'Move up ') + title} onClick={() => move(i, i - 1)}
                disabled={i === 0 || first || item.protected !== items[i - 1]?.protected}><ArrowUp /></button>
              <button className="nw-icon" aria-label={(zh ? '下移 ' : 'Move down ') + title} onClick={() => move(i, i + 1)}
                disabled={i === items.length - 1 || items[i + 1]?.first_step_only || item.protected !== items[i + 1]?.protected}><ArrowDown /></button>
            </div> : <button className="nw-task-start" data-testid="start-plan-item" disabled={openingPlan} onClick={() => void onPlan(items.slice(i))}
              aria-label={(zh ? '从这里开始 · ' : 'Start here · ') + title + ' · ' + item.minutes + ' min'}>
              {item.minutes} min<ChevronRight />
            </button>}
          </div>
          <div id={'task-' + key} hidden={!isOpen}><Rationale zh={zh} item={item} /></div>
        </li>;
      })}
    </ol>
    {limit < items.length && <button className="nw-btn quiet nw-load-more" onClick={() => setLimit(n => n + 10)}>
      {zh ? '展开更多' : 'Show more'} · {items.length - limit}<ChevronDown /></button>}
  </>;
}

export function FocusPlan({ course, titles, lang, dataVersion, onPlan, openingPlan, onRefresh, onLearn, onReview, due, hasConcepts }: Props) {
  const zh = lang === 'zh';
  const { study, panel } = useWorkspace();
  const cram = useStore(study.cram24h);
  const [energy, setEnergy] = useState<Energy>('normal');
  const [minutes, setMinutes] = useState<number>();
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<{ key: string; queue?: PriorityQueue; failed?: boolean }>();
  const [manual, setManual] = useState<{ original: PriorityQueue; items: PriorityItem[] }>();
  const key = JSON.stringify([course, energy, minutes, cram, dataVersion]);
  const same = result?.key === key;
  const queue = same ? result?.queue : undefined;
  const failed = same && result?.failed;
  const ordered = !!queue && manual?.original === queue;
  const items = ordered ? manual.items : queue?.queue ?? [];
  const first = items[0];
  const defaultMinutes = energy === 'minimum' ? 15 : energy === 'rescue' ? 3 : null;
  const budgetMax = defaultMinutes ?? maxBudget;
  const heroTitle = first ? titleOf(first, titles, zh) :
    queue?.postponed_count ? (zh ? '先给记忆留点间隔' : 'Give recall a little space') :
    due ? (zh ? '从到期卡片开始' : 'Review due cards') :
    hasConcepts ? (zh ? '从一个考点开始' : 'Start with a concept') :
    (zh ? '先加入一份资料' : 'Add your first material');
  const labels = useMemo(() => [
    ['normal', Clock3, zh ? '日常计划' : 'Daily plan'],
    ['minimum', Timer, zh ? '15 分钟必胜包' : '15 min minimum'],
    ['rescue', Zap, zh ? '3 分钟救急包' : '3 min rescue'],
  ] as const, [zh]);
  useEffect(() => {
    let alive = true;
    studyApi.priorityQueue(course, { energy, minutes, cram_24h_mode: cram })
      .then(next => { if (alive) { setManual(undefined); setResult({ key, queue: next }); } })
      .catch(() => { if (alive) setResult({ key, failed: true }); });
    return () => { alive = false; };
  }, [key, course, energy, minutes, cram]);
  useEffect(() => {
    if (!queue) return;
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    const refreshAt = Math.min(midnight, ...queue.postponed.flatMap(item =>
      item.ready_at && Date.parse(item.ready_at) > +now ? [Date.parse(item.ready_at)] : []));
    const timer = window.setTimeout(onRefresh, refreshAt - +now + 150);
    return () => window.clearTimeout(timer);
  }, [queue, onRefresh]);
  function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number(draft);
    if (!validMinutes(n) || n > budgetMax) return;
    setMinutes(n);
    setEditing(false);
  }
  function start() {
    if (first) void onPlan(items);
    else if (due) onReview();
    else if (hasConcepts) onLearn();
    else panel.set({ kind: 'importer', tab: 'import' });
  }
  const cta = first ? first.first_step_only ? (zh ? '只做第一步' : 'Take the first step')
    : first.question_id ? (zh ? '开始练习' : 'Start practice')
    : first.card_id ? (zh ? '开始复习' : 'Review now') : (zh ? '开始精讲' : 'Start lesson')
    : due ? (zh ? '复习到期卡' : 'Review cards') : hasConcepts ? (zh ? '浏览考点' : 'Explore topics') : (zh ? '导入资料' : 'Import materials');
  return <div className="nw-focus-plan">
    <section className="nw-sheet nw-pack" aria-busy={!same || openingPlan} data-testid="focus-pack">
      <div className="nw-pack-controls">
        <div className="nw-segment" role="group" aria-label={zh ? '可用时间' : 'Study budget'}>
          {labels.map(([value, Icon, label]) => <button type="button" key={value} aria-pressed={energy === value}
            data-testid={'energy-' + value} disabled={openingPlan}
            onClick={() => { setEnergy(value); setMinutes(undefined); setEditing(false); }}>
            <Icon />{label}
          </button>)}
        </div>
        <button className="nw-icon" aria-label={zh ? '调整学习时间' : 'Edit study budget'} title={zh ? '调整学习时间' : 'Edit study budget'}
          data-testid="edit-budget" aria-expanded={editing} onClick={() => {
            setDraft(String(queue?.minutes ?? minutes ?? defaultMinutes ?? 60));
            setEditing(v => !v);
          }}><SlidersHorizontal /></button>
      </div>
      {editing && <form className="nw-actions nw-budget" onSubmit={submit}>
        <label>{zh ? '本次可用' : 'Time available'} <input className="nw-input" type="number" data-testid="budget-input" autoFocus
          value={draft} min={minBudget} max={budgetMax} required step={1} onChange={e => setDraft(e.target.value)} /> min</label>
        <button className="nw-btn" disabled={openingPlan}>{zh ? '重排' : 'Replan'}</button>
        <button type="button" className="nw-btn quiet" onClick={() => { setMinutes(undefined); setEditing(false); }}>{zh ? '恢复默认' : 'Reset'}</button>
        <button type="button" className="nw-btn quiet" onClick={() => setEditing(false)}>{zh ? '取消' : 'Cancel'}</button>
      </form>}
      <div className="nw-next">
        <StudyLandscape />
        {!queue ? <div className="nw-next-copy" role="status">
          <p>{failed ? (zh ? '计划暂时无法加载。' : 'Could not load this plan.') : (zh ? '正在安排下一步…' : 'Planning your next step…')}</p>
          {failed && <button className="nw-btn" onClick={onRefresh}>{zh ? '重试' : 'Retry'}</button>}
        </div> : <div className="nw-next-copy">
          <div className="nw-eyebrow">{energy === 'minimum' ? (zh ? '最小必胜包' : 'Minimum set') :
            energy === 'rescue' ? (zh ? '救急包' : 'Rescue set') : (zh ? '下一步' : 'Up next')}
            {first && <span> · {first.tier} {sourceLabel(first, zh)}</span>}</div>
          <h2 data-testid="next-topic" title={heroTitle}>{heroTitle}</h2>
          <p data-testid="pack-minutes">{first ? (zh ? '共 ' + items.length + ' 项 · 预计 ' + queue.planned_minutes + ' / ' + queue.minutes + ' 分钟'
            : items.length + ' tasks · ' + queue.planned_minutes + ' of ' + queue.minutes + ' min')
            : queue.postponed_count ? (zh ? '下方可查看复测时间与顺延原因。' : 'See retest times and reasons below.')
            : (zh ? '今天还没有排入的题目。' : 'No scheduled questions today.')}</p>
          <button type="button" data-testid="dashboard-primary-cta" className="nw-btn primary" onClick={start} disabled={openingPlan}>
            {first ? <Play fill="currentColor" /> : <ArrowRight />}{openingPlan ? (zh ? '正在准备…' : 'Opening…') : cta}
          </button>
        </div>}
      </div>
    </section>
    {queue && <section className="nw-sheet nw-queue" data-testid="priority-queue">
      {items.length > 0 && <Tasks key={key} {...{ items, titles, zh, onPlan, openingPlan }}
        manual={ordered} reset={() => setManual(undefined)} onOrder={rows => setManual({ original: queue, items: rows })} />}
      <Postponed queue={queue} lang={lang} titles={titles} cram={cram} />
      <Schedule queue={queue} lang={lang} titles={titles} cram={cram} />
      <div className="nw-cram">
        <div>
          <h3>{zh ? '考前 24 小时冲刺' : 'Final 24 hours'}</h3>
          <p>{zh ? '优先覆盖真题，红牌复测仍须间隔 4 小时。' : 'Prioritize originals. Red-card retests still require a four-hour gap.'}</p>
        </div>
        <button role="switch" type="button" data-testid="cram-24h-toggle" aria-checked={cram} aria-pressed={cram}
          aria-label={zh ? '考前 24 小时冲刺' : 'Final 24 hours'} onClick={() => study.setCram24h(!cram)}>
          <span />
        </button>
      </div>
    </section>}
  </div>;
}
