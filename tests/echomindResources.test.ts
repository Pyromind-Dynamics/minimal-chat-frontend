import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { ProjectRuntimeSlot } from '../src/echomindResources.ts';

test('the resource card displays the verified pair for its own release', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {ProjectRuntimeResources} = await server.ssrLoadModule('/src/components/ProjectRuntimeResources.tsx');
    const verifiedServingSlot: ProjectRuntimeSlot = {
      status: 'ready', active_release_id: 'release-a', updated_at: '2026-12-11T06:00:00Z',
      serving_inference: {resource_id: 'inference-a', endpoint: 'http://inference.invalid', model_uri: '/workspace/full-model',
        health: {status: 'healthy'}},
      tracer: {resource_id: 'tracer-a', endpoint: 'http://tracer.invalid', health: {status: 'healthy'},
        buffer_config: {batch_size: 4, trajectory_buffer_size: 8, time_per_round_seconds: 60, training_save_path: '/workspace/batches'}},
    };
    const render = (stagingReleaseId: string) => renderToStaticMarkup(createElement(ProjectRuntimeResources, {
      projectId: 'project', requestOptions: {}, published: null, stagingReleaseId, verifiedServingSlot,
    }));
    assert.match(render('release-a'), /inference-a.*\/workspace\/full-model.*http:\/\/inference\.invalid.*tracer-a.*http:\/\/tracer\.invalid/s);
    assert.doesNotMatch(render('release-b'), /inference-a|tracer-a/);
    const projectId = '6742edad-2fd1-419e-9e6c-979847463fe2';
    const script = `/app/trigger/echomind-project-${projectId}-${'a'.repeat(64)}.sh`;
    const renderPublished = (batch_execution_available: boolean, custom_runtime_script_path?: string) =>
      renderToStaticMarkup(createElement(ProjectRuntimeResources, {
        projectId, requestOptions: {}, canRunCollectionBatch: true,
        verifiedServingSlot: {...verifiedServingSlot, batch_execution_available,
          tracer: {...verifiedServingSlot.tracer, custom_runtime_script_path}},
        published: {publication_mode: 'production', release_id: 'release-a', nodes: []},
      }));
    const healthy = renderPublished(true, script);
    const unverified = renderPublished(false, script);
    const legacy = renderPublished(false, '/app/trigger/custom.sh');
    for (const html of [render('release-a'), healthy, unverified, legacy]) {
      assert.doesNotMatch(html, /后台 Storage|Sandbox ID|CPU 沙箱|检查存储绑定|配置批次自动释放|admin_key|密钥|使用已有的管理员授权/);
    }
    assert.match(healthy, /每采满 4 条自动封批/);
    assert.match(unverified, /请点击「检查健康」自动校验/);
    assert.match(legacy, /JSONL 采集需要平台 Tracer/);

    const {ProjectStorageBinding} = await server.ssrLoadModule('/src/components/ProjectStorageBinding.tsx');
    const storage = (issue?: string) => renderToStaticMarkup(createElement(ProjectStorageBinding, {projectId, requestOptions:{}, issue}));
    for (const issue of [undefined, '后台 Storage 正在准备，请稍后继续本次采集。', 'Storage object does not exist',
      '首次 Tracer JSONL 采集会创建并绑定项目 CPU 沙箱（4 核、8 GiB）。', 'JSONL 格式错误']) {
      assert.equal(storage(issue), '');
    }
    for (const issue of ['409: 请先绑定本账号的后台 Storage Sandbox。', 'The bound Storage Sandbox is not running.',
      '请重新检查绑定沙箱及挂载权限。']) {
      assert.match(storage(issue), /检查存储绑定/);
      assert.doesNotMatch(storage(issue), /Sandbox ID|验证并绑定/);
    }

    const {LegacyTracerAccess} = await server.ssrLoadModule('/src/components/ProjectRuntimeResources.tsx');
    const repair = renderToStaticMarkup(createElement(LegacyTracerAccess, {disabled:false, onVerify:()=>assert.fail()}));
    assert.match(repair, /检查健康.*使用已有的管理员授权/);
    assert.doesNotMatch(repair, /admin_key|password/);
  } finally {
    await server.close();
  }
});

test('resource setup passes an Inference job ID and collection can seal without launching a GraphRun', async t => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: {getItem: () => null, setItem: () => {}},
  });
  t.after(() => {
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  try {
    const {preflightRuntimeResources, applyRuntimeResourceProposal, requestRuntimeResourceRepair, ensureRuntimeSlot, setTracerAdminKey, startCollectionSimulation, resumeCollectionSimulation, startDemoCollection, sameCollectionPause, collectionSimulationActive, collectionSimulationStatus, isPlatformTracerScript, startBatchSampleRun, batchSampleSourcePath, batchSampleRequest} = await server.ssrLoadModule('/src/echomindResources.ts');
    const projectId = '6742edad-2fd1-419e-9e6c-979847463fe2';
    const scriptPath = `/app/trigger/echomind-project-${projectId}-${'a'.repeat(64)}.sh`;
    assert.equal(isPlatformTracerScript(projectId, scriptPath), true);
    assert.equal(isPlatformTracerScript(projectId.replaceAll('-', ''), scriptPath), true);
    assert.equal(isPlatformTracerScript('701530b0-c590-5ece-bee6-da7b16525265', scriptPath), false);
    assert.equal(isPlatformTracerScript(projectId, '/app/trigger/custom.sh'), false);
    assert.equal(isPlatformTracerScript(projectId, null), false);
    const paused = {simulation_id: 'first', status: 'paused', updated_at: 't1', error: 'storage unavailable'};
    assert.equal(sameCollectionPause(paused, {...paused}), true);
    for (const change of [{simulation_id: 'second'}, {status: 'pending'}, {status: 'feeding'}, {updated_at: 't2'}, {error: 'recheck'}]) {
      assert.equal(sameCollectionPause(paused, {...paused, ...change}), false);
    }
    const sealed = {status: 'waiting_batch', auto_start_graph_run: false, completed_rounds: 1, requested_rounds: 1, batch_ids: ['batch-00000001']};
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(sealed));
    const tracer = {origin_model: 'model', training_model: 'model', training_batch_size: 10, trajectory_buffer_size: 30,
      time_per_round_seconds: 60, training_rounds: 1, training_save_path: 'storage://traces', execution_mode: 'manual'};
    await ensureRuntimeSlot('project', {serving_inference_id: 'inference-a', tracer}, {});
    await applyRuntimeResourceProposal('project', 'sha256:reviewed', {});
    await requestRuntimeResourceRepair('project', 'failed-resource-1', {});
    await setTracerAdminKey('project', 'mock-admin-key', {});
    const source = {train_uri: 'storage://samples.jsonl', val_uri: 'storage://samples.jsonl', image_root: 'storage://images'};
    const result = await startCollectionSimulation('project', 'check-1', source, 10, false, {});
    const roundSource = {...source, val_uri: 'storage://validation.jsonl'};
    await startCollectionSimulation('project', 'check-2', roundSource, 10, true, {});
    const requests = fetch.mock.calls.map(({arguments: [url, init]}) => ({path: new URL(url, 'http://localhost').pathname, body: JSON.parse(init.body)}));
    assert.deepEqual(requests, [{
      path: '/api/echomind/projects/project/runtime-slot/ensure',
      body: {serving_inference_id: 'inference-a', tracer},
    }, {
      path: '/api/echomind/projects/project/runtime-slot/proposal/apply',
      body: {expected_digest: 'sha256:reviewed'},
    }, {
      path: '/api/echomind/projects/project/runtime-slot/repair',
      body: {expected_failure_id: 'failed-resource-1'},
    }, {
      path: '/api/echomind/projects/project/runtime-slot/tracer-admin',
      body: {admin_key: 'mock-admin-key'},
    }, {
      path: '/api/echomind/projects/project/collection-simulations',
      body: {request_id: 'check-1', source, limit: 10, rounds: 1, splits: ['train'], auto_start_graph_run: false},
    }, {
      path: '/api/echomind/projects/project/collection-simulations',
      body: {request_id: 'check-2', source: roundSource, limit: 10, rounds: 1, splits: ['train', 'val'], auto_start_graph_run: true},
    }]);
    await preflightRuntimeResources('project', 'sha256:reviewed', {});
    const [checkUrl, checkRequest] = fetch.mock.calls.at(-1)!.arguments;
    const check = new URL(checkUrl, 'http://localhost');
    assert.equal(check.pathname, '/api/echomind/projects/project/runtime-slot/proposal/preflight');
    assert.equal(check.searchParams.get('expected_digest'), 'sha256:reviewed');
    assert.equal(checkRequest.method ?? 'GET', 'GET');
    assert.equal(checkRequest.body, undefined);
    const directory = '/workspace/collection/images';
    const release = {nodes: [{type: 'dataset', inputs: {source_batch: {binding: {kind: 'run_input', name: 'raw'}}},
      config: {runtime_input_defaults: {raw: directory, source_batch: '/workspace/wrong'}}}]};
    assert.equal(batchSampleSourcePath(release), directory);
    assert.equal(batchSampleSourcePath({nodes: []}), '');
    const tracerRoute = {directory, batchSize: 5};
    for (const [path, limit, legacy] of [[directory + '/', 5, true], [directory + '/next', 5, false], [directory, 3, false]] as const) {
      const selection = {source_path: path, limit, offset: 10};
      let sampling = false;
      const submission = startBatchSampleRun('project', 'click-id', selection, {}, tracerRoute, () => { sampling = true; });
      assert.equal(sampling, !legacy);
      await submission;
      const [url, request] = fetch.mock.calls.at(-1)!.arguments;
      assert.equal(new URL(url, 'http://localhost').pathname, '/api/echomind/projects/project/' + (legacy ? 'demo-collection' : 'batch-sample-runs'));
      assert.deepEqual(JSON.parse(request.body), legacy ? {request_id: 'click-id', image_directory: directory, limit, offset: 10}
        : {request_id: 'click-id', ...selection});
    }
    await startBatchSampleRun('project', 'new-project', {source_path: directory, limit: 5, offset: 0}, {});
    assert.match(String(fetch.mock.calls.at(-1)!.arguments[0]), /batch-sample-runs$/);
    const jsonl = {source_path: '/workspace/samples.jsonl', limit: 5, offset: 10};
    const {previewBatchSampleRun} = await server.ssrLoadModule('/src/echomindResources.ts');
    await previewBatchSampleRun('project', 20, 'quick', {});
    const [previewUrl, previewInit] = fetch.mock.calls.at(-1)!.arguments;
    const preview = new URL(previewUrl, 'http://localhost');
    assert.equal(preview.pathname, '/api/echomind/projects/project/batch-sample-runs/preview');
    assert.deepEqual(Object.fromEntries(preview.searchParams), {sample_count: '20', training_strategy: 'quick'});
    assert.equal(previewInit.method ?? 'GET', 'GET');
    assert.equal(previewInit.body, undefined);
    for (const mode of ['tracer', 'graph'] as const) {
      const selection = {...jsonl, training_strategy: 'quick'};
      const quick = batchSampleRequest(selection, mode, null);
      assert.equal(batchSampleRequest({...selection}, mode, quick), quick);
      assert.notEqual(batchSampleRequest({...selection, training_strategy: 'published'}, mode, quick).id, quick.id);
      await startBatchSampleRun('project', quick.id, selection, {}, undefined, undefined, mode);
      const [url, request] = fetch.mock.calls.at(-1)!.arguments;
      assert.match(String(url), mode === 'tracer' ? /tracer-collections$/ : /batch-sample-runs$/);
      assert.deepEqual(JSON.parse(request.body), {request_id: quick.id, ...selection});
    }
    const first = batchSampleRequest(jsonl, 'tracer', null);
    assert.equal(batchSampleRequest({...jsonl}, 'tracer', first), first);
    const graph = batchSampleRequest(jsonl, 'graph', first);
    assert.notEqual(graph.id, first.id);
    for (const changed of [{...jsonl, limit: 4}, {...jsonl, offset: 0}, {...jsonl, source_path: '/workspace/other.jsonl'}]) {
      assert.notEqual(batchSampleRequest(changed, 'tracer', first).id, first.id);
    }
    for (const [mode, identity, path] of [
      ['tracer', first, 'tracer-collections'], ['tracer', first, 'tracer-collections'], ['graph', graph, 'batch-sample-runs'],
    ] as const) {
      let pending = false;
      await startBatchSampleRun('project', identity.id, jsonl, {}, {directory: jsonl.source_path, batchSize: 5}, () => { pending = true; }, mode);
      assert.equal(pending, true);
      const [url, request] = fetch.mock.calls.at(-1)!.arguments;
      assert.equal(new URL(url, 'http://localhost').pathname, `/api/echomind/projects/project/${path}`);
      assert.deepEqual(JSON.parse(request.body), {request_id: identity.id, ...jsonl});
    }
    assert.equal(collectionSimulationActive(result), false);
    assert.equal(collectionSimulationStatus(result), '批次已封存');
    assert.equal(collectionSimulationActive({...result, completed_rounds: 0}), true);
    assert.equal(collectionSimulationActive({...result, auto_start_graph_run: true}), true);
    await resumeCollectionSimulation('project', 'existing-simulation', {});
    const [url, init] = fetch.mock.calls.at(-1)!.arguments;
    assert.equal(new URL(url, 'http://localhost').pathname, '/api/echomind/projects/project/collection-simulations/existing-simulation/resume');
    assert.equal(init.method, 'POST');
    assert.equal(init.body, undefined);
    const range = {request_id: 'click-1', image_directory: '/workspace/line/images', offset: 5, limit: 5};
    await startDemoCollection('project', range, {});
    const [demoUrl, demoRequest] = fetch.mock.calls.at(-1)!.arguments;
    assert.equal(new URL(demoUrl, 'http://localhost').pathname, '/api/echomind/projects/project/demo-collection');
    assert.equal(demoRequest.method, 'POST');
    assert.deepEqual(JSON.parse(demoRequest.body), range);
  } finally { await server.close(); }
});

test('resource proposals request a reasoned Tracer batch size and show model merge progress', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {ModelPreparationStatus, RESOURCE_PROPOSAL_REQUEST} = await server.ssrLoadModule('/src/components/ProjectRuntimeResources.tsx');
    assert.match(RESOURCE_PROPOSAL_REQUEST, /propose_runtime_resources\(action='inspect'\).*tracer_batch_recommendation/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /我明确指定的每批条数.*否则优先采用 tracer_batch_recommendation\.batch_size.*save_steps.*约一个 checkpoint/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /reason.*筛选.*recommended_training_batch_size 不同.*对比说明/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /propose_runtime_resources\(action='propose'\).*显式传入选定的 batch_size/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /默认使用已批准的基模，省略 model_path/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /仅当我在主对话明确指定 Train 模型/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /用 validate_workflow_dsl 校验/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /workflow_path 和完整模型输出 output_model_path 写入 model_preparation/);
    assert.match(RESOURCE_PROPOSAL_REQUEST, /无需直接通过 SDK 创建平台任务或另建 Eval/);
    const preparation = {
      source_uri: '/workspace/train/adapter', base_model_uri: '/workspace/models/base',
      output_uri: '/workspace/deployment/merged', task_name: 'merge-model', task_id: '2100',
      submission_pending: false, attempt: 1,
    };
    for (const [status, label] of [
      ['preparing', '正在准备权重合并'], ['running', '正在合并模型权重'],
      ['succeeded', '模型权重合并完成'], ['failed', '模型权重合并失败'], ['uncertain', '正在确认权重合并任务'],
    ]) {
      const html = renderToStaticMarkup(createElement(ModelPreparationStatus, {preparation: {...preparation, status}}));
      assert.ok(html.includes(label));
      assert.match(html, /任务 2100/);
      assert.ok(html.includes(preparation.source_uri));
      assert.ok(html.includes(preparation.base_model_uri));
      assert.ok(html.includes(preparation.output_uri));
    }
    const failed = renderToStaticMarkup(createElement(ModelPreparationStatus, {
      preparation: {...preparation, status: 'failed', error: '合并任务失败，请检查任务日志。'},
    }));
    assert.match(failed, /role="alert"/);
    assert.match(failed, /合并任务失败，请检查任务日志/);
    assert.equal(renderToStaticMarkup(createElement(ModelPreparationStatus, {})), '');
    assert.equal(renderToStaticMarkup(createElement(ModelPreparationStatus, {preparation: null})), '');
  } finally { await server.close(); }
});

test('resource repair blocks the failed proposal and waits for the revised digest', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {resourceProposalCanApply, resourceRepairActive} = await server.ssrLoadModule('/src/echomindResources.ts');
    const proposal = {release_id: 'release', digest: 'sha256:failed'};
    const updated = {...proposal, digest: 'sha256:revised'};
    const failure = {failure_id: 'failure', proposal_digest: proposal.digest};
    const slot = {active_release_id: 'release', status: 'failed', resource_failure: failure};
    assert.equal(resourceProposalCanApply(null, proposal), true);
    assert.equal(resourceProposalCanApply(slot, null), false);
    assert.equal(resourceProposalCanApply(slot, proposal), false);
    assert.equal(resourceProposalCanApply({...slot, resource_failure: {...failure, retryable: false}}, proposal), false);
    const retryable = {...slot, resource_failure: {...failure, retryable: true}};
    assert.equal(resourceProposalCanApply(retryable, proposal), true);
    for (const status of ['pending', 'working', 'blocked']) {
      const repair = {failure_id: 'failure', status};
      assert.equal(resourceProposalCanApply({...slot, resource_repair: repair}, proposal), false);
      assert.equal(resourceProposalCanApply({...slot, resource_repair: repair}, updated), false);
      assert.equal(resourceProposalCanApply({...retryable, resource_repair: repair}, proposal), true);
      assert.equal(resourceRepairActive(repair), status !== 'blocked');
    }
    const review = {...slot, resource_repair: {failure_id: 'failure', status: 'awaiting_review'}};
    assert.equal(resourceProposalCanApply(review, proposal), false);
    assert.equal(resourceProposalCanApply(review, updated), true);
    assert.equal(resourceProposalCanApply({...retryable, resource_repair: review.resource_repair}, proposal), true);
    assert.equal(resourceProposalCanApply({active_release_id: 'release', model_preparation: {status: 'failed'}}, proposal), false);
    assert.equal(resourceProposalCanApply({active_release_id: 'release', model_preparation: {status: 'uncertain'}}, proposal), true);
    assert.equal(resourceRepairActive(review.resource_repair), false);
    assert.equal(resourceProposalCanApply({...review, active_release_id: 'older-release'}, proposal), true);
    assert.equal(resourceRepairActive(null), false);
  } finally { await server.close(); }
});

test('resource repair displays progress and offers a retry only when blocked', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {ResourceRepairStatus} = await server.ssrLoadModule('/src/components/ProjectRuntimeResources.tsx');
    for (const status of ['pending', 'working', 'awaiting_review', 'blocked']) {
      const html = renderToStaticMarkup(createElement(ResourceRepairStatus, {
        repair: {failure_id: 'failure', status, message: '已保留任务号，修订当前资源方案。'},
        disabled: true,
        onRetry: () => {},
      }));
      assert.match(html, /role="status"/);
      assert.match(html, /已保留任务号，修订当前资源方案/);
      assert.equal(html.includes('让 Agent 修订资源方案'), status === 'blocked');
      if (status === 'blocked') assert.match(html, /disabled=""/);
      if (status === 'awaiting_review') assert.match(html, /资源修订方案待确认/);
    }
    assert.equal(renderToStaticMarkup(createElement(ResourceRepairStatus, {})), '');
  } finally { await server.close(); }
});
