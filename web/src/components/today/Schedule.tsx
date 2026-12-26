import { useEffect, useState } from 'react';
import { CalendarRange, ChevronDown, Clock4, TriangleAlert } from 'lucide-react';
import { studyApi } from '@/lib/api';
import { itemKey, titleOf } from '@/lib/today';
import type { Lang, Panorama, PriorityQueue } from '@/lib/types';

type Props = { queue: PriorityQueue; lang: Lang; titles: Map<number, string>; cram: boolean };

export function Postponed({ queue, lang, titles }: Props) {
  const zh = lang === 'zh';
  const [limit, setLimit] = useState(6);
  if (queue.postponed_count === 0) return null;
  const reason = {
    capacity: zh ? '今日时间不足' : 'Time budget',
    spacing: zh ? '等待复测间隔' : 'Waiting for retest',
    exam_first: zh ? '真题优先' : 'Finals first',
  };
  return <details className="nw-details nw-postponed" data-testid="postponed">
    <summary>
      {queue.overloaded ? <TriangleAlert /> : <Clock4 />}
      <span>{zh ? queue.postponed_count + ' 项顺延' : queue.postponed_count + ' postponed'}
        {queue.overloaded && (zh ? ' · 超出今天预算 ' + queue.overload_minutes + ' 分钟' : ' · ' + queue.overload_minutes + ' min over budget')}
      </span><ChevronDown />
    </summary>
    <div className="nw-density-text">
      <p>{zh ? '按当前时间预算滚动安排。重新打开时会根据实际进度重算，漏学不会清零，也不改写 FSRS 到期日。'
        : 'Dates are projections under the current budget. Reopening recalculates from your progress. Missed days keep their work and FSRS due dates stay unchanged.'}</p>
      {!!queue.protected_pending && <p>{zh ? '其中有 ' + queue.protected_pending + ' 项优先真题或 T0 原题，调整预算可提前安排。'
        : queue.protected_pending + ' priority originals remain. Adjust the time budget to make room.'}</p>}
      {!!queue.outside_exam_window_minutes && <p className="nw-caution">{zh
        ? '预计有 ' + queue.outside_exam_window_minutes + ' 分钟排在考期窗口以外。'
        : queue.outside_exam_window_minutes + ' min fall outside the exam window.'}</p>}
      <ol className="nw-deferred">
        {queue.postponed.slice(0, limit).map(item =>
          <li key={itemKey(item)}>
            <div><strong>{titleOf(item, titles, zh)}</strong> · {reason[item.reason]}
              {item.ready_at && <span> · {zh ? '可复测 ' : 'Ready '}{new Date(item.ready_at).toLocaleString(zh ? 'zh-CN' : 'en', {
                month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: queue.timezone,
              })}</span>}</div>
            <div><time dateTime={item.scheduled_for}>{item.scheduled_for}</time> · {item.continuation && (zh ? '续做 ' : 'Continue ')}
              {item.remaining_minutes} min {item.outside_exam_window && <b>{zh ? '超出考期' : 'Past deadline'}</b>}</div>
          </li>)}
      </ol>
      {limit < queue.postponed.length && <button className="nw-link" onClick={() => setLimit(n => n + 12)}>{zh ? '查看更多顺延项' : 'More deferred work'}</button>}
      {queue.postponed_more && <p>{zh ? '仅显示前 100 条明细，汇总包含所有顺延项。' : 'Details limited to 100. Totals cover all deferred work.'}</p>}
    </div>
  </details>;
}

function CalendarPage({ queue, titles, lang, cram }: Props) {
  const zh = lang === 'zh';
  // Fetch 366-day server windows on full-week boundaries. Back from day 365
  // must land on day 358, not return to the first week of the course.
  const [cursor, setCursor] = useState(0);
  const offset = Math.floor(cursor / 364) * 364;
  const week = cursor - offset;
  const [plan, setPlan] = useState<Panorama | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    setPlan(null);
    studyApi.panorama(queue.course, { minutes: queue.minutes, offset, cram_24h_mode: cram, timezone: queue.timezone })
      .then(result => { if (alive) setPlan(result); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [queue, cram, offset, attempt]);
  if (failed) return <div className="nw-density-text">
    <p role="alert">{zh ? '无法读取排程。' : 'Could not load schedule.'}</p>
    <button className="nw-btn" onClick={() => setAttempt(n => n + 1)}>{zh ? '重试' : 'Retry'}</button>
  </div>;
  if (!plan) return <p className="nw-caption" role="status">{zh ? '正在排程…' : 'Planning…'}</p>;
  const end = week + 7 >= plan.plan.length;
  return <div className="nw-density-text" data-testid="panorama">
    <p>{zh ? '按每天 ' + plan.minutes + ' 分钟推演，可展开查看当天分配。' : 'Based on ' + plan.minutes + ' min per day. Expand any date for details.'}</p>
    {plan.plan.slice(week, week + 7).map(day => <details key={day.date} className="nw-day">
      <summary><time dateTime={day.date}>{day.date}</time>
        <span>{day.learn + day.sprint + day.reinforce} min</span><ChevronDown /></summary>
      <p>{zh ? '新学 ' : 'New '}{day.learn} · {zh ? '巩固 ' : 'Review '}{day.reinforce} · {zh ? '冲刺 ' : 'Sprint '}{day.sprint} · {zh ? '留白 ' : 'Free '}{day.reserve} min</p>
      {day.items?.map((item, i) => <p key={itemKey(item) + '-' + i}>
        {item.continuation && (zh ? '续做 · ' : 'Resume · ')}{titleOf(item, titles, zh)} · {item.minutes} min
        {item.first_step_only && (zh ? ' · 余 ' : ' · Remaining ') + item.remaining_minutes + ' min'}</p>)}
    </details>)}
    {(plan.plan.length > 7 || offset > 0 || plan.plan_more) && <div className="nw-actions">
      <button className="nw-btn" disabled={cursor === 0} onClick={() => setCursor(n => Math.max(0, n - 7))}>{zh ? '上页' : 'Previous'}</button>
      <button className="nw-btn" disabled={end && !plan.plan_more} onClick={() => setCursor(n => n + 7)}>{zh ? '下页' : 'Next'}</button>
      <span>{offset + week + 1}–{offset + Math.min(week + 7, plan.plan.length)}</span>
    </div>}
  </div>;
}

export function Schedule(props: Props) {
  const [open, setOpen] = useState(false);
  if (props.queue.days == null || props.queue.days < 0) return null;
  return <details className="nw-details" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary data-testid="plan-calendar"><CalendarRange />{props.lang === 'zh' ? '考前日程' : 'Exam calendar'}<ChevronDown /></summary>
    {open && <CalendarPage {...props} />}
  </details>;
}
