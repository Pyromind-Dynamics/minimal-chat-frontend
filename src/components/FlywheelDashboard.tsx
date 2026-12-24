import { useState } from 'react';
import type { useDashboard } from '../hooks/useFlywheelDashboard';
import { graphRunStatusLabel, type GraphRunStatus } from '../echomindRuntime';
import type { DashboardMetric } from '../echomindPublication';
import {
  comparable, defaultEvaluation, metricChange, metricScale, metricValue, scoreMetrics, trendPoints,
  type DashboardRound, type FlywheelDashboardData, type VerifiedScore,
} from '../flywheelDashboard';

function Trend({rounds, score, metric}: {rounds: DashboardRound[]; score: VerifiedScore; metric: DashboardMetric}) {
  const points = trendPoints(rounds, score, metric);
  if (points.length < 2) return null;
  const values = points.map(p => p.value);
  const min = Math.min(...values), max = Math.max(...values);
  const description = points.map(p => '第 ' + p.round + ' 轮 ' + metricValue(metric, p.value)).join('，');
  const path = values.map((v, i) => [3 + 294 * i / (points.length - 1), max === min ? 20 : 36 - 32 * (v - min) / (max - min)]);
  return <div className="fw-trend" title={description}>
    <span>正式轮次 · {metric.label}</span>
    <span>第 {points[0].round} 轮 · {metricValue(metric, values[0])}</span>
    <svg width="300" height="40" viewBox="0 0 300 40" role="img" aria-label={description}>
      <polyline points={path.map(pair => pair.join(',')).join(' ')} fill="none" stroke="currentColor" strokeWidth="2" />
      {path.map(([x,y], i) => <circle key={i} cx={x} cy={y} r="2.5" fill="currentColor" />)}
    </svg>
    <span>第 {points.at(-1)?.round} 轮 · {metricValue(metric, values.at(-1))}</span>
  </div>;
}

const scoreName = (score: VerifiedScore) => [score.step != null && 'checkpoint-' + score.step, '评测 #' + score.eval_run_id,
  score.selected && '已选定'].filter(Boolean).join(' · ');

function Comparison({data, round}: {data: FlywheelDashboardData; round: DashboardRound}) {
  const [selection, choose] = useState<number>();
  const score = round.evaluations.find(item => item.eval_run_id === selection) ?? defaultEvaluation(round);
  if (!score) return null;
  const serving = data.serving;
  const canCompare = comparable(score, serving);
  const metrics = scoreMetrics(round, score);
  const primary = metrics.find(metric => metric.primary);
  return <>
    <div className="fw-caption">
      {round.evaluations.length > 1 ? <select aria-label="本轮评测" value={score.eval_run_id} onChange={e => choose(Number(e.target.value))}>
        {round.evaluations.map(item => <option key={item.eval_run_id} value={item.eval_run_id}>{scoreName(item)}</option>)}
      </select> : <strong>{scoreName(score)}</strong>}
      {canCompare && serving && <span>对比线上 #{serving.eval_run_id}</span>}
      <span>{score.sample_count} 条验证样本</span>
      {score.model_key && data.serving_model_key === score.model_key ? <span>当前线上</span>
        : round.training_strategy === 'quick' && <span>仅验收</span>}
    </div>
    {metrics.length > 0 ? <div className="fw-scores">
      {metrics.map(metric => {
        const change = metricChange(metric, score, serving);
        const {limit} = metricScale(metric);
        const value = score.metrics[metric.key];
        return <div key={metric.key} data-primary={metric.primary || undefined}>
          <span title={metric.key}>{metric.label}</span>
          <b>{metricValue(metric, value)}</b>
          {limit != null && value >= 0 && value <= limit && <div className="fw-bar" aria-hidden="true">
            <span style={{width: value / limit * 100 + '%'}} />
            {change && serving && serving.metrics[metric.key] >= 0 && serving.metrics[metric.key] <= limit &&
              <i style={{left: serving.metrics[metric.key] / limit * 100 + '%'}} />}
          </div>}
          {change && <small>线上 {change.reference} <em className={change.tone}>{change.delta}</em></small>}
        </div>;
      })}
    </div> : <p className="fw-note">报告中暂无本版本配置的指标。</p>}
    {!canCompare && <p className="fw-note">{serving ? '评测口径不一致或证据不足，暂不计算差值。' : '未找到线上模型可核验的评测，暂不计算差值。'}</p>}
    {primary && <Trend rounds={data.rounds} score={score} metric={primary} />}
    <details className="fw-source">
      <summary>指标来源与比较口径</summary>
      <p>{round.metrics_frozen ? '采用发布版本冻结的指标。' : '历史版本从评测配置和已核验的报告中读取指标。'}
        仅比较验证集、样本及评分规则一致的结果，差值按原始数值计算。正式趋势至少需要两轮成功且可比的正式训练，排除快速验收和中止轮次。</p>
      {metrics.map(m => <span key={m.key}>{m.label} · {m.key}{m.direction ? m.direction === 'maximize' ? ' ↑' : ' ↓' : ''}</span>)}
    </details>
  </>;
}

const status = (state: GraphRunStatus) => state === 'canceled' ? '已停止' : graphRunStatusLabel(state);

function RoundList({rounds, selected, onSelect}: {
  rounds: DashboardRound[]; selected?: string; onSelect: (id: string) => void;
}) {
  const [expanded, expand] = useState(false);
  if (!rounds.length) return null;
  const rows = [...rounds].reverse();
  return <section className="fw-rounds" aria-label="轮次记录">
    <h3>轮次记录 <small>共 {rows.length} 轮</small></h3>
    {(expanded ? rows : rows.slice(0, 6)).map(row => {
      const scores = row.evaluations;
      const scoreLabel = scores.length === 1 ? '评测 #' + scores[0].eval_run_id : scores.length + ' 份评测';
      return <button type="button" className="fw-round" key={row.run_id} onClick={() => onSelect(row.run_id)}
        aria-current={selected === row.run_id ? 'true' : undefined}>
        <strong>第 {row.round_no} 轮 {row.release_version != null && <small>V{row.release_version}</small>}</strong>
        <span>{status(row.status)}</span>
        <small>{[row.training_strategy === 'quick' ? '快速验收' : '发布参数',
          row.collection_count != null && '采集 ' + row.collection_count + ' 条', scores.length > 0 && scoreLabel].filter(Boolean).join(' · ')}</small>
      </button>;
    })}
    {rows.length > 6 && <button className="fw-link" type="button" onClick={() => expand(!expanded)}>
      {expanded ? '收起' : '查看全部 ' + rows.length + ' 轮'}</button>}
  </section>;
}

function Operations({data}: {data: FlywheelDashboardData}) {
  const {collection, rounds} = data;
  const completed = rounds.filter(r => r.training_strategy === 'published' && r.status === 'succeeded').length;
  const switched = data.deployments.filter(d => d.status === 'succeeded').length;
  return <div className="fw-operations">
    <h3>累计运行情况</h3>
    <dl>
      <div><dt>累计采集</dt><dd>{collection.total_samples ?? '—'} 条次</dd></div>
      <div><dt>去重样本</dt><dd>{collection.unique_samples ?? '—'} 条</dd></div>
      <div><dt>采集批次</dt><dd>{collection.batch_count} 批</dd></div>
      <div><dt>采集失败</dt><dd>{collection.failed_samples ?? '—'} 条</dd></div>
      <div><dt>正式完成</dt><dd>{completed} 轮</dd></div>
      <div><dt>上线变更</dt><dd>{switched} 次</dd></div>
    </dl>
  </div>;
}

export function FlywheelDashboard({dashboard, runId, collecting, onSelect}: {
  onSelect: (id: string) => void;
  dashboard: ReturnType<typeof useDashboard>; runId?: string; collecting: boolean;
}) {
  const {data, error, retry} = dashboard;
  const round = data?.rounds.find(item => item.run_id === runId);
  return <section aria-label="飞轮指标大盘" className="fw-dashboard">
    <div className="fw-head">
      <h3>{round ? '第 ' + round.round_no + ' 轮评测' : '飞轮指标'}</h3>
      {round && <span>{round.training_strategy === 'quick' ? '快速验收' : '发布参数'} · {status(round.status)}</span>}
      {data?.partial && <span>部分记录不可用</span>}
    </div>
    {!data ? <p className="fw-note" role="status">{error ? <>指标暂时不可用。<button type="button" onClick={retry} className="fw-link">重新读取</button></> : '正在读取飞轮指标…'}</p>
      : <>
        {round?.evaluations.length ? <Comparison key={round.run_id} data={data} round={round} />
          : <p className="fw-note">{collecting ? '正在采集，封批后显示本轮记录。' : runId ? '本轮暂无可核验的评测结果。' : '完成首轮采集和评测后，可在这里查看与线上模型的对比。'}</p>}
        <Operations data={data} />
        <RoundList rounds={data.rounds} selected={runId} onSelect={onSelect} />
      </>}
  </section>;
}
