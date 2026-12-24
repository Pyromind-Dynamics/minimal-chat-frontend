import type { DashboardMetric } from './echomindPublication';
import type { GraphRunStatus, TrainingStrategy } from './echomindRuntime';

export interface VerifiedScore {
  eval_run_id: number;
  task_id?: string | null;
  workflow_id?: string | null;
  step: number | null;
  sample_count: number;
  metrics: Record<string, number>;
  selected: boolean;
  comparison_key: string | null;
  model_key: string | null;
}

export interface DashboardRound {
  run_id: string;
  round_no: number;
  release_version: number | null;
  status: GraphRunStatus;
  outcome: string | null;
  training_strategy: TrainingStrategy;
  collection_count: number | null;
  evaluations: VerifiedScore[];
  evaluation_progress?: {
    step: number; status: 'waiting' | 'running' | 'completed' | 'failed';
    task_id: string | null; workflow_id: string | null; eval_run_id: number | null;
  }[];
  dashboard_metrics: DashboardMetric[];
  metrics_frozen: boolean;
}

export interface FlywheelDashboardData {
  project_id: string;
  rounds: DashboardRound[];
  collection: {
    total_samples: number | null;
    unique_samples: number | null;
    failed_samples: number | null;
    batch_count: number;
  };
  serving: VerifiedScore | null;
  serving_model_key: string | null;
  deployments: {model_key: string; status: string}[];
  partial: boolean;
}

export function compactModel(uri?: string | null) {
  if (!uri) return '模型管理';
  const segments = uri.split('/').filter(Boolean);
  const checkpoint = segments.findLast(part => /^checkpoint-\d+$/.test(part));
  const method = segments.findLast(part => /^(sft|grpo|dpo|ppo|rl)$/i.test(part));
  return checkpoint ? [method?.toUpperCase(), checkpoint].filter(Boolean).join(' · ') : segments.at(-1) || '模型管理';
}

export function defaultEvaluation(round?: DashboardRound) {
  const scores = round?.evaluations ?? [];
  return scores.find(score => score.selected) ?? scores.at(-1);
}

export function comparable(a?: VerifiedScore | null, b?: VerifiedScore | null) {
  return !!a?.comparison_key && a.comparison_key === b?.comparison_key && a.sample_count > 0 && a.sample_count === b.sample_count;
}

export function scoreMetrics(round: DashboardRound, score: VerifiedScore) {
  return round.dashboard_metrics.filter(metric => Number.isFinite(score.metrics[metric.key]));
}

export function metricScale(metric: DashboardMetric) {
  // Releases created before score_ratio used ratio for their normalized overall score.
  const score = metric.unit === 'score_ratio' || (metric.unit === 'ratio' && metric.key === 'mean_overall_score');
  if (score) return {limit: 1, suffix: ' 分', deltaSuffix: ' 分'};
  if (metric.unit === 'ratio' || metric.unit === 'percent') {
    return {limit: metric.unit === 'ratio' ? 1 : 100, suffix: '%', deltaSuffix: ' 个百分点'};
  }
  const suffix = !metric.unit || metric.unit === 'count' || metric.unit === 'number' ? ''
    : metric.unit === 'seconds' ? ' s' : ' ' + metric.unit;
  return {limit: null, suffix, deltaSuffix: suffix};
}

export function metricValue(metric: DashboardMetric, raw: number | undefined, delta = false) {
  if (raw == null || !Number.isFinite(raw)) return '—';
  const {limit, suffix, deltaSuffix} = metricScale(metric);
  const value = limit === 1 ? raw * 100 : raw;
  const unit = delta ? deltaSuffix : suffix;
  const digits = metric.unit === 'count' && Number.isInteger(value) ? 0 : 2;
  const magnitude = Math.abs(value).toFixed(digits);
  const sign = value < 0 ? '−' : delta && value > 0 ? '+' : '';
  return sign + (value !== 0 && Number(magnitude) === 0 ? '<0.01' : magnitude) + unit;
}

export function metricChange(metric: DashboardMetric, score: VerifiedScore, serving?: VerifiedScore | null) {
  if (!serving || !comparable(score, serving)) return null;
  const value = score.metrics[metric.key], reference = serving.metrics[metric.key];
  if (!Number.isFinite(value) || !Number.isFinite(reference)) return null;
  const delta = value - reference;
  const tone = !delta || !metric.direction ? '' : (delta > 0) === (metric.direction === 'maximize') ? 'better' : 'worse';
  return {delta: metricValue(metric, delta, true), reference: metricValue(metric, reference), tone};
}

export function trendPoints(rounds: DashboardRound[], anchor: VerifiedScore, metric: DashboardMetric) {
  return rounds.flatMap(round => {
    if (round.status !== 'succeeded' || round.training_strategy !== 'published') return [];
    const score = defaultEvaluation(round);
    if (!score || (!score.selected && round.evaluations.length > 1) || !comparable(anchor, score)) return [];
    if (!round.dashboard_metrics.some(m => m.key === metric.key && m.unit === metric.unit && m.direction === metric.direction)) return [];
    const value = score.metrics[metric.key];
    return Number.isFinite(value) ? [{round: round.round_no, value}] : [];
  });
}
