import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { mergeRunPages, type LineageRun, type LineageRunDetail } from '../src/projectLineage.ts';

const run: LineageRun = {
  run_id: 'run-1', round_no: 3, release_id: 'earlier-release', status: 'succeeded', execution_mode: 'published',
  created_at: '2026-11-27T00:00:00Z', source_batch_id: 'batch-a', archive_status: 'historical',
};

test('pagination keeps the newest summary when pages overlap and excludes debug rounds', () => {
  const old = {...run, run_id: 'older'};
  assert.deepEqual(mergeRunPages([
    {items: [run], next_cursor: 'cursor', production_release_id: 'release'},
    {items: [{...run, archive_status: 'pending'}, {...run, run_id: 'debug', execution_mode: 'debug'}, old],
      next_cursor: null, production_release_id: 'release'},
  ]), [run, old]);
});

test('history renders the frozen node IDs and every attempt, with individual preservation evidence', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {FlywheelLineagePanel, FlywheelRunEvidence} = await server.ssrLoadModule('/src/components/FlywheelLineagePanel.tsx');
    const first = {stage_run_id: 'stage-a', attempt: 1, status: 'failed' as const, inputs: ['raw-a'], task_ids: ['former-job'], outputs: []};
    const detail: LineageRunDetail = {run, nodes: [
      {node_id: 'train-a', node_type: 'train', attempts: [first, {...first, attempt: 2, stage_run_id: 'stage-b',
        task_ids: ['completed-job'], status: 'succeeded', outputs: [{role: 'trained_model', uri: 'model-a', preservation: 'reference_only'}]}]},
      {node_id: 'train-b', node_type: 'train', attempts: [], bindings: {base_model: {kind: 'node_output', node_id: 'train-a', port: 'trained_model'}}}],
      archive_uri: null, report_candidate_id: 'candidate-a', issues: ['旧轮缺少文件快照']};
    const html = renderToStaticMarkup(createElement(FlywheelRunEvidence, {detail}));
    for (const value of ['历史轮 · 无快照', 'earlier-release', 'batch-a', 'former-job', 'completed-job', '仅记录来源', 'train-b', 'train-a.trained_model', '旧轮缺少文件快照']) {
      assert.ok(html.includes(value), value);
    }
    assert.doesNotMatch(html, /<img|<iframe/);
    const evaluator = {node_id: 'score', node_type: 'evaluator', attempts: [{...first, status: 'succeeded'}]};
    const panel = (status: string) => renderToStaticMarkup(createElement(FlywheelLineagePanel, {
      projectId: 'project', client: {}, options: {}, lineage: {runs: [run], pin: run.run_id, detail: {
        ...detail, nodes: [evaluator], report_status: status,
        observation_reports: status === 'ready' ? {score: {files: [], metrics: [{label: 'accuracy', unit: 'ratio', value: 0.84}]}} : {},
      }},
    }));
    const ready = panel('ready');
    assert.equal((ready.match(/class="rsi-overview-item"/g) ?? []).length, 6);
    assert.match(ready, /历史轮次/);
    assert.match(ready, /Evaluation.*completed.*84%.*accuracy/);
    assert.match(ready, /<details[^>]*><summary[^>]*>本轮血缘与归档/);
    assert.doesNotMatch(ready, /重试登记|<iframe|<img/);
    assert.match(panel('invalid'), /Evaluation.*completed.*报告无效/);

  } finally { await server.close(); }
});
