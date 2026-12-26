import { useState } from 'react';
import { BrainCircuit, ChevronDown, Clock3, Loader2, SlidersHorizontal, Target } from 'lucide-react';
import { studyApi } from '@/lib/api';
import { NumberFlow } from '@/components/ui/NumberFlow';
import { duration, gapText, percent } from '@/lib/today';
import type { ExamReadiness, Lang, SrsOptimization } from '@/lib/types';

function Fitting({ course, lang, onApplied }: { course: string; lang: Lang; onApplied: () => void }) {
  const zh = lang === 'zh';
  const [result, setResult] = useState<SrsOptimization>();
  const [fitting, setFitting] = useState(false);
  const [failed, setFailed] = useState(false);
  async function fit() {
    setFitting(true);
    setFailed(false);
    setResult(undefined);
    try {
      const next = await studyApi.optimizeSrs(course);
      setResult(next);
      if (next.applied) onApplied();
    } catch { setFailed(true); }
    finally { setFitting(false); }
  }
  return <details className="nw-details nw-fit">
    <summary data-testid="fit-details"><SlidersHorizontal />{zh ? '本机拟合 FSRS' : 'Fit FSRS locally'}<ChevronDown /></summary>
    <div className="nw-density-text">
      <p>{zh ? '仅在这台电脑重放本课最近 2,048 条复习日志。需至少 20 次相隔满 24 小时的复习，成功与失败各至少 2 次。'
        : 'Uses up to 2,048 recent course reviews on this computer. Needs at least 20 reviews spaced 24 hours apart with at least two successes and two failures.'}</p>
      <p>{zh ? '训练和验证损失都下降才自动启用，仅影响之后的排程。' : 'Applied to future reviews only if both training and validation losses improve.'}</p>
      <button className="nw-btn" data-testid="fit-srs" onClick={() => void fit()} disabled={fitting}>
        {fitting ? <Loader2 className="animate-spin" /> : <BrainCircuit />}{zh ? '在本机拟合并应用' : 'Fit and apply locally'}
      </button>
      {failed && <p role="alert" className="nw-error">{zh ? '拟合未完成，请刷新后重试。' : 'Fit failed. Refresh and try again.'}</p>}
      {result && <div role="status" className={'nw-notice ' + (result.applied ? 'good' : '')} data-testid="fit-result">
        <strong>{result.status === 'insufficient_history' ? (zh ? '有效历史不足，继续积累复习记录。' : 'More spaced reviews needed.')
          : result.applied ? (zh ? '已启用本课专属参数。' : 'Personal parameters enabled.') :
          (zh ? '未发现稳定改善，保留原参数。' : 'No consistent improvement. Parameters unchanged.')}</strong>
        <p>{zh ? '有效样本 ' : 'Eligible samples '}{result.sample_count}
          {result.status === 'insufficient_history' && ' / ' + result.minimum_samples}
          {result.validation_count > 0 && (zh ? ' · 验证 ' : ' · Validation ') + result.validation_count}</p>
        {result.baseline_loss != null && result.optimized_loss != null &&
          <p>{zh ? '损失 ' : 'Loss '}{result.baseline_loss.toFixed(4)} → {result.optimized_loss.toFixed(4)}</p>}
        {result.truncated_history && <p>{zh ? '仅采用最近的历史。' : 'Only recent history included.'}</p>}
      </div>}
    </div>
  </details>;
}

function Retention({ value }: { value: number | null }) {
  return <div className="nw-dial" data-testid="projected-retention">
    <svg viewBox="0 0 100 100" aria-hidden="true" fill="none" strokeWidth="7">
      <circle cx="50" cy="50" r="45" stroke="var(--line)" strokeDasharray={value === null ? '4 5' : undefined} />
      {value != null && <circle cx="50" cy="50" r="45" pathLength={100} stroke="var(--accent)" strokeLinecap="round"
        strokeDasharray={value * 100 + ' 100'} transform="rotate(-90 50 50)" />}
    </svg>
    <strong>{value != null && value >= .005 ? <NumberFlow value={Math.round(value * 100)} suffix="%" /> : percent(value)}</strong>
  </div>;
}

export function ForecastPanel({ stats, lang, course, error, onRefresh, onSetExam }: {
  stats?: ExamReadiness; lang: Lang; course: string; error: boolean; onRefresh: () => void; onSetExam: () => void;
}) {
  const zh = lang === 'zh';
  const reason = stats?.state === 'no_exam' ? (zh ? '设置日期后可预测考前留存。' : 'Set an exam date to project retention.')
    : stats?.state === 'post_exam' ? (zh ? '考试已结束，当前采用长期复习间隔。' : 'The exam has passed. Long-term scheduling is active.')
    : stats?.state === 'today' ? (zh ? '今天考试，取当前时刻。' : 'Exam today. Estimate as of now.')
    : stats && stats.reviewed === 0 ? (zh ? '完成首次复习后可估算留存率。' : 'Review a card to get an estimate.')
    : (zh ? '假设从现在起不再复习。' : 'Assuming no further review.');
  const m = stats?.metrics;
  const gap = m?.calibration_gap;
  return <section className="nw-sheet nw-forecast" data-testid="exam-readiness">
    <h2 className="nw-section-title">{zh ? '考前预计留存率' : 'Retention at exam'}
      {stats?.personalized && <span className="nw-chip">{zh ? '已拟合' : 'Personalized'}</span>}
    </h2>
    {error ? <div className="nw-forecast-state"><p role="alert">{zh ? '暂时无法读取预测。' : 'Could not load forecast.'}</p>
      <button className="nw-btn" onClick={onRefresh}>{zh ? '重试' : 'Retry'}</button></div> :
    !stats || !m ? <p className="nw-forecast-state" role="status">{zh ? '正在计算…' : 'Calculating…'}</p> : <>
      <div className="nw-forecast-top">
        <Retention value={stats.projected_retention} />
        <div>
          <p>{zh ? '当前留存' : 'Retention now'} <b data-testid="current-retention">{percent(stats.current_retention)}</b></p>
          <p>{zh ? '已练卡片' : 'Reviewed'} <b>{stats.reviewed} / {stats.cards}</b></p>
          <p>{zh ? '整套准备度' : 'Whole deck'} <b data-testid="deck-readiness">{percent(stats.projected_exam_readiness)}</b></p>
        </div>
      </div>
      <p className="nw-caption">{reason}
        {stats.state === 'no_exam' && <button className="nw-link" onClick={onSetExam}>{zh ? '设置考期' : 'Set date'}</button>}
      </p>
      <div className="nw-metrics">
        <p><Clock3 /><span>{zh ? '平均用时' : 'Mean time'}</span><b data-testid="mean-solve">{duration(m.mean_solve_ms, zh)}</b></p>
        <p><Target /><span>{zh ? '校准偏差' : 'Confidence gap'}</span><b data-testid="calibration-gap">{gapText(gap, zh)}</b></p>
      </div>
      <details className="nw-details">
        <summary data-testid="forecast-explain">{zh ? '查看分层与计算方式' : 'Breakdown and assumptions'}<ChevronDown /></summary>
        <div className="nw-density-text">
          <p>{zh ? '留存率只看已练卡。整套准备度按全部可用卡计算，未练卡计零。两项都不代表考试分数。'
            : 'Retention covers reviewed cards. Whole-deck readiness counts unseen cards as zero. Neither predicts a grade.'}</p>
          {stats.projected_at && <p>{zh ? '预测时点 ' : 'Projection '}{new Date(stats.projected_at).toLocaleString(zh ? 'zh-CN' : 'en', {
            timeZone: stats.timezone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
          })} · {stats.timezone}</p>}
          {stats.cards > 0 && <table>
            <thead><tr><th>{zh ? '层级' : 'Tier'}</th><th>{zh ? '已练' : 'Seen'}</th>
              <th>{zh ? '留存' : 'Recall'}</th><th>{zh ? '准备度' : 'Ready'}</th></tr></thead>
            <tbody>{Object.entries(stats.by_tier).sort(([a], [b]) => a.localeCompare(b)).map(([tier, v]) => v &&
              <tr key={tier}><th scope="row">{tier === 'unclassified' ? (zh ? '未分层' : 'Other') : tier}</th>
                <td>{v.reviewed}/{v.cards}</td><td>{percent(v.projected_retention)}</td><td>{percent(v.projected_exam_readiness)}</td></tr>)}</tbody>
          </table>}
          <p>{zh ? '用时样本 ' : 'Timed reviews '}{m.timed_reviews} · {zh ? '校准样本 ' : 'Calibrated '}{m.calibrated_reviews}</p>
          <p>{zh ? '校准偏差是自信度减实际正确率的均值，正值表示高估。平均绝对偏差为 ' :
            'Average confidence minus accuracy. Positive means overconfident. Mean absolute gap '}
            {m.mean_absolute_gap == null ? '—' : (m.mean_absolute_gap * 100).toFixed(1) + (zh ? ' 个百分点' : ' pp')}</p>
          {gap == null && <p>{zh ? '答题前选一次把握度，再提交作答即可积累样本。' : 'Choose confidence before answering to add samples.'}</p>}
        </div>
      </details>
    </>}
    <Fitting course={course} lang={lang} onApplied={onRefresh} />
  </section>;
}
