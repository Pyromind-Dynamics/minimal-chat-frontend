import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactModel, comparable, defaultEvaluation, metricChange, metricValue, scoreMetrics, trendPoints,
  type DashboardRound, type VerifiedScore,
} from '../src/flywheelDashboard.ts';

const metric = {key: 'loss', unit: 'number', label: '损失', direction: 'minimize', primary: true} as const;
const score: VerifiedScore = {
  eval_run_id: 2, step: 10, sample_count: 100, metrics: {loss: 0}, selected: false,
  comparison_key: 'same', model_key: 'candidate',
};
const serving = {...score, metrics: {loss: 0.1508}, model_key: 'online'};
const round: DashboardRound = {
  run_id: 'r', round_no: 1, release_version: 2, status: 'succeeded', outcome: 'candidate_recorded',
  training_strategy: 'published', collection_count: 20, evaluations: [score], dashboard_metrics: [metric], metrics_frozen: true,
};

test('only equivalent evaluation evidence enables signed deltas, including zero and lower-is-better', () => {
  assert.deepEqual(scoreMetrics(round, score), [metric]);
  assert.deepEqual(metricChange(metric, score, serving), {reference: '0.15', delta: '−0.15', tone: 'better'});
  assert.equal(metricChange(metric, score, {...serving, comparison_key: 'other'}), null);
  assert.equal(metricChange(metric, score, {...serving, metrics: {}}), null);
  assert.equal(comparable(score, {...serving, sample_count: 99}), false);
  assert.equal(comparable({...score, comparison_key: null}, {...serving, comparison_key: null}), false);
  const pass = {...metric, unit: 'ratio', direction: 'maximize' as const};
  assert.equal(metricChange(pass, {...score, metrics: {loss: 61/408}}, {...serving, metrics: {loss: 60/408}})?.delta, '+0.25 个百分点');
  assert.equal(metricValue({...pass, key: 'mean_overall_score'}, 0.5725777), '57.26 分');
  assert.equal(metricValue(pass, undefined), '—');
});

test('published units define the display scale independently of domain, label and metric key', () => {
  const quality = {...metric, key: 'quality', unit: 'score_ratio'};
  assert.equal(metricValue(quality, 0.758), '75.80 分');
  assert.equal(metricValue(quality, -0.027, true), '−2.70 分');
  assert.equal(metricValue({...quality, unit: 'percent'}, 75.8), '75.80%');
  assert.equal(metricValue({...quality, key: 'mean_overall_score', unit: 'number'}, 12), '12.00');
  assert.equal(metricValue({...quality, unit: 'mm'}, 0.15), '0.15 mm');
  assert.equal(metricValue({...quality, unit: 'seconds'}, 0.11), '0.11 s');
});

test('trend excludes stopped, quick, unresolved and mismatched evaluations and honors the chosen checkpoint', () => {
  const selected = {...score, selected: true};
  const multi = {...round, evaluations: [selected, serving], round_no: 2};
  assert.equal(defaultEvaluation(multi), selected);
  assert.deepEqual(trendPoints([
    {...round, status: 'canceled'}, {...round, status: 'failed'}, {...round, training_strategy: 'quick'},
    {...round, evaluations: [score, serving]}, {...round, evaluations: [{...score, comparison_key: 'different'}]},
    {...round, dashboard_metrics: [{...metric, direction: 'maximize'}]}, round, multi,
  ], score, metric), [{round: 1, value: 0}, {round: 2, value: 0}]);
});

test('compact model label retains the actual checkpoint and optional training method', () => {
  assert.equal(compactModel('/runs/sft/job/checkpoint-240/merged-model'), 'SFT · checkpoint-240');
  assert.equal(compactModel('/models/vision-v2/'), 'vision-v2');
});
