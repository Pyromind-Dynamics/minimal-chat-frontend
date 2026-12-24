import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { DeploymentRecord } from '../src/echomindOperations.ts';
import type { FlywheelResourceObservations } from '../src/hooks/useFlywheelResourceObservations.ts';
import type { LineageRunDetail } from '../src/projectLineage.ts';
import { observationModules } from '../src/observationsPresentation.ts';

const now = '2026-11-30T06:34:02Z';
const detail: LineageRunDetail = {
  run: {
    run_id: 'run-1', round_no: 1, release_id: 'release-1', execution_mode: 'published',
    status: 'succeeded', created_at: now, source_batch_id: 'batch-42',
    source_tracer_resource_id: 'archived-tracer', archive_status: 'verified',
  },
  nodes: [], report_candidate_id: 'candidate-1', archive_uri: null, issues: [],
  tracer_batch: {batch_index: 42, status: 'released', released_at: now},
  model_uri: '/workspace/models/candidate-1',
};
const resources: FlywheelResourceObservations = {
  slot: {value: {
    status: 'ready', updated_at: now,
    tracer: {
      resource_id: 'current-tracer',
      health: {status: 'healthy', checked_at: now},
      buffer_config: {batch_size: 5, trajectory_buffer_size: 25, time_per_round_seconds: 300, training_save_path: '/workspace/train'},
    },
    serving_inference: {
      resource_id: 'current-inference', model_uri: '/workspace/models/online',
      endpoint: 'https://inference.example.test', health: {status: 'healthy', checked_at: now},
    },
    serving_inference_create: {
      model_path: '/workspace/models/online/', model_name: 'live-vision',
      gpu_card: 'NVIDIA-A10', gpu_count: 1, max_model_len: 8192, framework: 'sglang',
    },
  }},
  tracer: {value: {
    status: 'available', resource_id: 'current-tracer', checked_at: now,
    buffer: {held: 29, capacity: 25, collected: 0, batch_size: 5, ready_count: 0, inflight_count: 2},
  }},
  deployments: {value: []},
};

test('flywheel resource rows distinguish current status from round evidence', async t => {
  const server = await createServer({
    define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom',
  });
  try {
    const {FlywheelObservationModules} = await server.ssrLoadModule('/src/components/observations/FlywheelObservationModules.tsx');
    const {TracerObservationRow, InferenceObservationRow} = await server.ssrLoadModule('/src/components/observations/FlywheelResourceRows.tsx');
    const expanded = {expanded: true, toggle() {}, detail};
    const tracerModule = observationModules.find(module => module.id === 'tracer');
    const inferenceModule = observationModules.find(module => module.id === 'inference');

    await t.test('resources are visible before the first round', () => {
      const html = renderToStaticMarkup(createElement(FlywheelObservationModules, {detail: null, resources}));
      assert.match(html, /Tracer/);
      assert.match(html, /缓冲已满/);
      assert.match(html, /Inference/);
      assert.match(html, /live-vision/);
    });

    await t.test('rounds with direct training show only the two recorded workflow stages', () => {
      const nodes = ['train', 'evaluator'].map(node_type => ({node_type, node_id: node_type, attempts: []}));
      const html = renderToStaticMarkup(createElement(FlywheelObservationModules, {detail: {...detail, nodes}, resources}));
      assert.doesNotMatch(html, /Dataset/);
      assert.match(html, /Train.*Evaluation/s);
    });

    await t.test('actual zero and saturated counts render, and foreign or missing readings stay absent', () => {
      const render = (input: FlywheelResourceObservations) => renderToStaticMarkup(createElement(TracerObservationRow,
        {...expanded, module: tracerModule, resources: input}));
      const html = render(resources);
      assert.match(html, /29 \/ 25 条/);
      assert.match(html, /0 \/ 5 条/);
      assert.match(html, /max="25" value="25"/);
      assert.match(html, /缓冲区已满/);
      assert.match(html, /待处理<\/dt><dd>0 批/);
      assert.match(html, /current-tracer/);
      assert.match(html, /archived-tracer/);
      assert.match(html, /已释放/);

      const wrongTracer = {value: {...resources.tracer!.value!, resource_id: 'previous-tracer'}};
      const missing = {value: {...resources.tracer!.value!, buffer: null}};
      for (const stale of [wrongTracer, missing]) {
        const fallback = render({...resources, tracer: stale});
        assert.doesNotMatch(fallback, /<meter|0 \/ 5 条|29 \/ 25 条/);
      }
    });

    await t.test('manual sampling keeps its Storage source and offset', () => {
      const manual = {...detail, run: {...detail.run, source_batch_id: null, source_tracer_resource_id: null},
        sample_batch: {source_path: '/workspace/manual-set', offset: 10, limit: 5}, tracer_batch: null};
      const html = renderToStaticMarkup(createElement(TracerObservationRow,
        {...expanded, detail: manual, module: tracerModule, resources}));
      assert.match(html, /Storage 手动采样 · 5 条/);
      assert.match(html, /第 11 组/);
      assert.match(html, /\/workspace\/manual-set/);
      assert.doesNotMatch(html, /Tracer 封批/);
    });

    await t.test('a historical candidate needs its own deployment and explicit rollback record', () => {
      const previous = {resource_id: 'old-serving', model_uri: '/workspace/models/candidate-1', endpoint: null};
      const current = {resource_id: 'current-inference', model_uri: '/workspace/models/online', endpoint: null};
      const deployment: DeploymentRecord = {
        deployment_id: 'deployment-1', project_id: 'project', candidate_id: 'candidate-1', model_uri: previous.model_uri,
        previous: current, target: previous, status: 'succeeded', error: null,
        cleanup_status: 'not_required', cleanup_error: null, created_at: now, updated_at: now,
      };
      const rollback = {...deployment, deployment_id: 'rollback-1', candidate_id: 'other-candidate',
        previous, target: current, request: {rollback_deployment_id: 'deployment-1'}};
      const render = (history: DeploymentRecord[]) => renderToStaticMarkup(createElement(InferenceObservationRow,
        {...expanded, module: inferenceModule, resources: {...resources, deployments: {value: history}}}));
      const html = render([deployment, rollback]);
      assert.match(html, /当前部署/);
      assert.match(html, /在线/);
      assert.match(html, /live-vision/);
      assert.match(html, /NVIDIA-A10/);
      assert.match(html, /已回滚/);
      assert.match(html, /目标实例<\/dt><dd>old-serving/);
      assert.doesNotMatch(render([deployment]), /已回滚/);
      assert.match(render([rollback]), /本轮暂无部署记录/);
      assert.match(render([rollback]), /候选 ID<\/dt><dd>other-candidate/);
    });

    await t.test('Graph inference stage is still shown below the current serving identity', () => {
      const graphRun: LineageRunDetail = {...detail, nodes: [{node_id: 'inference', node_type: 'inference',
        attempts: [{stage_run_id: 'step-1', attempt: 1, status: 'waiting_external', task_ids: ['eval-instance'], inputs: [], outputs: []}]}]};
      const html = renderToStaticMarkup(createElement(InferenceObservationRow,
        {...expanded, detail: graphRun, module: inferenceModule, resources}));
      assert.match(html, /当前部署/);
      assert.match(html, /current-inference/);
      assert.match(html, /本轮推理节点/);
      assert.match(html, /等待外部任务/);
      assert.match(html, /eval-instance/);
    });
  } finally {
    await server.close();
  }
});
