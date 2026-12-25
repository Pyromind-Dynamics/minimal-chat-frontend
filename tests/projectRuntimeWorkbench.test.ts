import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { consolidationArchiveAssets, pendingArtifactVerificationTask, selectProductionRun, type GraphRun, type GraphRunDetail } from '../src/echomindRuntime.ts';

test('recipe briefs retain only safe archive paths and roles', () => {
  assert.deepEqual(consolidationArchiveAssets({
    dataset: [
      {role: 'workflow', path: 'version://r19'},
      {role: 'historical_input', path: '/workspace/datasets/approved text.jsonl'},
      {role: 'invalid_path', path: '/workspace/datasets/../private.json'},
      {role: 'unsafe_role\ntext', path: '/workspace/datasets/invalid.jsonl'},
    ],
    eval: {
      runtime_script: {path: '/workspace/.pyromind-agent/conversation/runtime.py', sha256: 'digest'},
      url: {path: 'https://example.com/resource'},
      query: {path: '/workspace/eval/config.json?signature=invalid'},
    },
  }), [
    {stage: 'dataset', role: 'workflow', path: 'version://r19'},
    {stage: 'dataset', role: 'historical_input', path: '/workspace/datasets/approved text.jsonl'},
    {stage: 'eval', role: 'runtime_script', path: '/workspace/.pyromind-agent/conversation/runtime.py'},
  ]);
});

test('the active waiting task can use an authenticated request for artifact verification', () => {
  const detail = {
    run: {status: 'waiting_external', current_stage_ids: ['dataset']},
    stage_runs: [{
      run_id: 'old',
      status: 'waiting_external',
      task_runs: [{
        task_run_id: 'old-task',
        status: 'running',
        provider_reported_status: 'succeeded',
        provider_run_id: '1319',
      }],
    }, {
      run_id: 'dataset',
      status: 'waiting_external',
      task_runs: [{
        task_run_id: 'dataset-task',
        status: 'running',
        provider_reported_status: 'running',
        provider_run_id: '1321',
      }],
    }],
    task_runs: [],
  } as GraphRunDetail;
  const task = detail.stage_runs[1].task_runs[0];
  assert.equal(pendingArtifactVerificationTask(detail), undefined);

  const stage = detail.stage_runs[1];
  stage.node_id = 'dataset';
  stage.message = "dataset is waiting for request credentials to poll the platform task: Storage verification requires the project owner's browser session.";
  assert.equal(pendingArtifactVerificationTask(detail), task);
  task.requires_request_credentials = false;
  assert.equal(pendingArtifactVerificationTask(detail), undefined);
  task.requires_request_credentials = true;
  stage.message = 'Waiting for owner credentials.';
  assert.equal(pendingArtifactVerificationTask(detail), task);
  task.requires_request_credentials = false;
  task.provider_reported_status = 'succeeded';
  assert.equal(pendingArtifactVerificationTask(detail), task);

  detail.run.status = 'paused';
  assert.equal(pendingArtifactVerificationTask(detail), undefined);
  detail.run.status = 'waiting_external';
  task.status = 'succeeded';
  assert.equal(pendingArtifactVerificationTask(detail), undefined);
});

test('only a confirmed credential wait can advance a pending submission', () => {
  const detail = {
    run: {status: 'waiting_external', current_stage_ids: ['train']},
    stage_runs: [{
      run_id: 'train',
      status: 'waiting_external',
      task_runs: [{task_run_id: 'train-task', status: 'submitting', provider_run_id: null}],
    }],
    task_runs: [],
  } as GraphRunDetail;
  const task = detail.stage_runs[0].task_runs[0];
  assert.equal(pendingArtifactVerificationTask(detail), undefined);
  task.requires_request_credentials = true;
  assert.equal(pendingArtifactVerificationTask(detail), task);
  task.status = 'unknown';
  assert.equal(pendingArtifactVerificationTask(detail), undefined);
  task.status = 'submitting';
  task.provider_run_id = '2945';
  assert.equal(pendingArtifactVerificationTask(detail), undefined);
  task.provider_run_id = null;
  task.finished_at = '2026-12-15T16:20:00Z';
  assert.equal(pendingArtifactVerificationTask(detail), undefined);
});

test('runtime workbench explains runtime binding and derives repeatable run inputs', async () => {
  const server = await createServer({
    define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []},
    appType: 'custom',
  });
  try {
    const { ProjectRuntimeWorkbench, RunDetail } = await server.ssrLoadModule('/src/components/ProjectRuntimeWorkbench.tsx');
    const { collectRunInputs, reconcileRunInputs } = await server.ssrLoadModule('/src/echomindRuntime.ts');
    const html = renderToStaticMarkup(createElement(ProjectRuntimeWorkbench, {
      client: {},
      projectId: 'source-project',
      projectName: 'PCB AVI',
      requestOptions: {},
      onClose: () => {},
      onProjectChanged: () => {},
    }));
    assert.match(html, /正在读取版本记录/);
    assert.match(html, /调试与发布 · PCB AVI/);
    assert.match(html, /Project source-project/);
    const { ExecutionPlanConsolidation, DatasetReplayPolicy } = await server.ssrLoadModule('/src/components/ExecutionPlanConsolidation.tsx');
    const consolidation = renderToStaticMarkup(createElement(ExecutionPlanConsolidation, {
      client: {}, projectId: 'source-project', options: {}, disabled: false,
      onApply: async () => {}, renderDraft: () => null,
    }));
    assert.match(consolidation, /从研发成果生成执行方案/);
    assert.match(consolidation, /<button[^>]*>生成执行方案<\/button>/);
    assert.doesNotMatch(consolidation, /使用 Agent 编写的配方|配方路径|复制编写任务/);
    assert.doesNotMatch(consolidation, /读取研发成果/);
    assert.doesNotMatch(consolidation, /图片输入/);
    assert.doesNotMatch(consolidation, /让 Agent 生成执行方案/);
    assert.doesNotMatch(consolidation, /确认采用执行方案/);
    assert.doesNotMatch(consolidation, /type="checkbox"|发布后让新开的 Train 轮次使用/);
    const direct = renderToStaticMarkup(createElement(ExecutionPlanConsolidation, {
      client: {}, projectId: 'source-project', options: {}, disabled: false, directTraining: true,
      onApply: async () => {}, renderDraft: () => null,
    }));
    assert.doesNotMatch(direct, /Dataset/);
    assert.match(direct, /Train · 待验证.*Eval · 待验证/s);
    assert.equal(direct.match(/inputMode="numeric"/gi)?.length, 2);

    const policy = (replay: Record<string, unknown>) => renderToStaticMarkup(createElement(DatasetReplayPolicy, {replay}));
    const fixed = policy({batch_label_source: 'dataset', fixed_validation_path: '/workspace/train-val.jsonl', source_kinds: ['image_directory', 'record_directory']});
    assert.match(fixed, /由 Dataset 提供/);
    assert.match(fixed, /固定文件 · \/workspace\/train-val.jsonl/);
    assert.match(fixed, /图片目录、批次记录目录/);
    const split = policy({batch_label_source: 'collection', fixed_validation_path: null, source_kinds: ['jsonl', 'jsonl'], val_rows: [1, 2]});
    assert.match(split, /由采集侧提供/);
    assert.match(split, /从当前批次切分/);
    assert.match(split, /JSONL 文件/);
    assert.doesNotMatch(split, /JSONL 文件、JSONL/);
    const legacy = policy({source_kinds: []});
    assert.match(legacy, /未指定/);
    assert.doesNotMatch(legacy, /从当前批次切分/);

    const nodes = [{
      id: 'dataset',
      type: 'dataset',
      title: 'Dataset',
      status: 'idle',
      launch_mode: 'executor',
      executor: 'artifact_replay',
      inputs: {
        source_batch: {
          artifact_type: 'dataset.source',
          schema_ref: 'echomind://schemas/dataset-source/v1',
          required: true,
          binding: {kind: 'run_input', name: 'data'},
        },
      },
      outputs: {},
      config: {resources: [{id: 'data', uri: '/datasets/pcb_avi_eval_3'}]},
      policies: {},
    }, {
      id: 'train',
      type: 'train',
      title: 'Train',
      status: 'idle',
      launch_mode: 'executor',
      executor: 'artifact_replay',
      inputs: {
        base_model: {
          artifact_type: 'model.checkpoint',
          schema_ref: 'echomind://schemas/model/v1',
          required: true,
          binding: {kind: 'run_input', name: 'base_model'},
        },
      },
      outputs: {},
      config: {},
      policies: {},
    }];
    const dataset = nodes[0];
    const platformNodes = [{
      ...dataset,
      config: {
        ...dataset.config,
        runtime_input_defaults: {data: '/workspace/datasets/raw'},
      },
    }, ...nodes.slice(1)];
    assert.equal(collectRunInputs(platformNodes)[0].defaultValue, '/workspace/datasets/raw');
    const directNodes = [{id: 'fit', type: 'train', inputs: {
      train_dataset: {binding: {kind: 'run_input', name: 'source_batch'}, artifact_type: 'dataset.messages.train'},
    }, config: {runtime_input_defaults: {source_batch: '/workspace/train.jsonl'}}}, {id: 'check', type: 'evaluator', inputs: {}, config: {}}];
    const {isDirectTrainingGraph} = await server.ssrLoadModule('/src/echomindRuntime.ts');
    assert.equal(isDirectTrainingGraph(directNodes), true);
    assert.equal(isDirectTrainingGraph([...platformNodes, ...directNodes]), false);
    assert.deepEqual(reconcileRunInputs(directNodes, {}), {source_batch: '/workspace/train.jsonl'});
    assert.deepEqual(reconcileRunInputs(directNodes, {source_batch: ''}), {source_batch: ''});
    assert.deepEqual(reconcileRunInputs(directNodes, {source_batch: '/workspace/next.jsonl'}), {source_batch: '/workspace/next.jsonl'});
    const inputs = collectRunInputs(nodes);
    assert.deepEqual(inputs, [{
      name: 'data',
      artifactType: 'dataset.source',
      defaultValue: '/datasets/pcb_avi_eval_3',
      usedBy: ['dataset'],
    }, {
      name: 'base_model',
      artifactType: 'model.checkpoint',
      defaultValue: '',
      usedBy: ['train'],
    }]);
    assert.deepEqual(
      reconcileRunInputs(nodes, {
        data: '/workspace/datasets/raw',
        base_model: 'storage://models/base',
      }, true),
      {
        data: '/datasets/pcb_avi_eval_3',
        base_model: '',
      },
    );
    const train = nodes[1];
    const modelInput = train.inputs.base_model;
    const servingNodes = [dataset, {
      ...train,
      inputs: {
        base_model: {...modelInput, binding: {kind: 'runtime_slot', name: 'serving_model'}},
        legacy: {...modelInput, binding: {kind: 'runtime_slot', name: 'legacy_model'}},
      },
    }];
    assert.deepEqual(collectRunInputs(servingNodes).map(input => input.name), ['data', 'legacy_model']);
    assert.deepEqual(reconcileRunInputs(servingNodes, {
      data: '/workspace/batch', serving_model: '/workspace/stale', legacy_model: '/workspace/legacy',
    }), {data: '/workspace/batch', legacy_model: '/workspace/legacy'});
    assert.deepEqual(collectRunInputs([{...train, inputs: {
      base_model: {...modelInput, binding: {kind: 'run_input', name: 'serving_model'}},
    }}]).map(input => input.name), ['serving_model']);

    const run: GraphRun = {
      schema_version: 1, run_id: 'historical-run', project_id: 'source-project', release_id: 'release',
      release_digest: 'digest', round_no: 1, request_id: 'request', trigger: 'manual', status: 'succeeded',
      inputs: {}, current_stage_ids: [], promotion_result: {}, created_at: '2026-12-11T00:00:00Z',
    };
    const renderRun = (training_base?: GraphRun['training_base']) => renderToStaticMarkup(createElement(RunDetail, {
      detail: {run: {...run, training_base}, stage_runs: [], task_runs: []}, busy: false,
      onAdvance() {}, onPause() {}, onResume() {}, onRetry() {}, onCancel() {}, onRepair() {},
      repairing: false, repairProposal: null, repairError: null, onRefreshRepair() {}, onReviseRepair() {}, onRepairDebug() {},
    }));
    assert.doesNotMatch(renderRun(), /本轮训练基模/);
    assert.match(renderRun({model_uri: '/workspace/frozen-base', inference_resource_id: 'inference-at-start',
      deployment_id: 'deploy-at-start', candidate_id: 'candidate-at-start'}),
    /本轮训练基模.*\/workspace\/frozen-base.*inference-at-start.*deploy-at-start.*candidate-at-start/s);
  } finally {
    await server.close();
  }
});

test('batch estimates show per-batch work and the total across sealed Tracer batches', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {BatchTrainingEstimate} = await server.ssrLoadModule('/src/components/BatchSampleCollection.tsx');
    const plan = {training_strategy: 'quick', algorithm: 'GRPO', sample_count: 20, steps: 10, save_steps: 10, checkpoints: 1, filtered: false};
    const multi = renderToStaticMarkup(createElement(BatchTrainingEstimate, {plan, batches: 2}));
    assert.match(multi, /每批预估 · GRPO · 20 条 · 10 步 · 1 个 checkpoint/);
    assert.match(multi, /共 2 批，预计训练 20 步，评测 2 个 checkpoint/);
    const full = renderToStaticMarkup(createElement(BatchTrainingEstimate, {batches: 1,
      plan: {...plan, training_strategy: 'published', steps: 960, save_steps: 120, checkpoints: 8}}));
    assert.match(full, /本次预估 · GRPO · 20 条 · 960 步 · 每 120 步保存 · 8 个 checkpoint/);
    const short = renderToStaticMarkup(createElement(BatchTrainingEstimate, {batches: 24,
      plan: {...plan, training_strategy: 'published', algorithm: 'SFT', steps: 4, save_steps: 240}}));
    assert.match(short, /共 24 批，预计训练 96 步，评测 24 个 checkpoint/);
    assert.match(short, /单轮步数未达到保存间隔/);
    assert.doesNotMatch(full, /未达到保存间隔/);
  } finally { await server.close(); }
});

test('production flywheel keeps the active release and shows live and final stage states', async () => {
  const server = await createServer({
    define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []},
    appType: 'custom',
  });
  try {
    const { ProductionFlywheel } = await server.ssrLoadModule('/src/components/ProductionFlywheel.tsx');
    const prepared = {simulation_id: 'reserved', status: 'pending', manual_start: true,
      auto_start_graph_run: true, requested_samples: 5, completed_samples: 0, graph_run_ids: [], batch_ids: []};
    const { BatchSampleCollection } = await server.ssrLoadModule('/src/components/BatchSampleCollection.tsx');
    const renderCollection = (simulation: typeof prepared) => renderToStaticMarkup(createElement(ProductionFlywheel, {
      simulation, onOpenRun: () => {},
    }));
    assert.match(renderCollection(prepared), /等待手动启动/);
    assert.match(renderCollection({...prepared, status: 'feeding', completed_samples: 2}), /已采集 2\/5 条 · 正在采样/);
    assert.doesNotMatch(renderCollection(prepared), /<form|采集并运行一轮/);
    const sampling = renderToStaticMarkup(createElement(ProductionFlywheel, {sampling: true, simulation: null, onOpenRun: () => {}}));
    const directForm = renderToStaticMarkup(createElement(BatchSampleCollection, {
      sourcePath: '', batchSize: 5, directTraining: true, disabled: false, onStart: () => assert.fail('render must not submit'),
    }));
    assert.match(directForm, /Train 直接读取所选批次，Eval 沿用固定验证集/);
    assert.doesNotMatch(directForm, /Dataset/);
    assert.match(sampling, /aria-current="step".*轨迹采集.*正在采集/);
    assert.match(sampling, /<progress(?![^>]*value=)[^>]*aria-label="轨迹采集进度"/);
    assert.doesNotMatch(sampling, /已采集|采集完成|0\/5/);
    const form = renderToStaticMarkup(createElement(BatchSampleCollection, {
      sourcePath: '/workspace/input', batchSize: 5, disabled: false, onStart: () => assert.fail('render must not submit'),
    }));
    assert.equal(form.match(/<input /g)?.length, 3);
    assert.match(form, /name="source_path"[^>]*value="\/workspace\/input"/);
    assert.match(form, /max="1000"[^>]*name="limit"[^>]*value="1"/);
    assert.match(form, /name="first_group"[^>]*value="1"/);
    assert.match(form, /<option value="tracer">Tracer JSONL采集<\/option>/);
    assert.match(form, /<option value="graph" selected="">直接运行已发布流程（跳过采集）<\/option>/);
    assert.match(form, /<option value="quick" selected="">快速验收（推荐）<\/option>/);
    assert.match(form, /<option value="published">完整复现发布配置<\/option>/);
    assert.match(form, /正在预估训练量.*仅保存并评测末步 checkpoint.*验收模型不能上线/);
    assert.match(form, /跳过 Tracer 采集和封批/);
    assert.match(form, /运行一次已发布流程/);
    assert.doesNotMatch(form, /<(?:fieldset|input|select)\b[^>]*\s(?:readonly|disabled)=|name="(?:eval|validation_dataset)"/i);
    assert.match(form, /<button type="submit" disabled=""/);
    const jsonlForm = renderToStaticMarkup(createElement(BatchSampleCollection, {
      sourcePath: '/workspace/samples.jsonl', batchSize: 5, disabled: false, onStart: () => assert.fail('render must not submit'),
    }));
    assert.match(jsonlForm, /name="source_path"[^>]*value="\/workspace\/samples.jsonl"/);
    const run = {
      run_id: 'production-run',
      release_id: 'production-release',
      execution_mode: 'published',
      round_no: 3,
      trigger: 'manual',
      inputs: {tracer_batch: {batch_id: 'batch-00000000', resource_id: 'em-test'}},
      status: 'waiting_external',
      current_stage_ids: ['eval-now'],
      promotion_result: {},
    } as GraphRun;
    const recent = {...run, run_id: 'completed-run', status: 'succeeded'};
    const debug = {...run, run_id: 'debug-run', execution_mode: 'debug'};
    const oldRelease = {...run, run_id: 'old-run', release_id: 'old-release'};
    assert.equal(selectProductionRun([debug, recent, oldRelease, run], run.release_id), run);
    assert.equal(selectProductionRun([debug, recent, oldRelease], run.release_id), recent);

    const detail = {
      run,
      stage_runs: [{
        run_id: 'eval-before',
        node_type: 'evaluator',
        status: 'failed',
        attempt: 1,
        error: '以前的失败',
        task_runs: [],
      }, {
        run_id: 'dataset',
        node_type: 'dataset',
        status: 'succeeded',
        attempt: 1,
        task_runs: [{provider_run_id: '1075'}],
      }, {
        run_id: 'eval-now',
        node_type: 'evaluator',
        status: 'waiting_external',
        attempt: 2,
        task_runs: [{
          stage_run_id: 'eval-now',
          provider_run_id: '1078',
          status: 'running',
          provider_reported_status: 'running',
        }],
      }, {
        run_id: 'train',
        node_type: 'train',
        status: 'succeeded',
        attempt: 1,
        task_runs: [{provider_run_id: '1077'}],
      }],
      task_runs: [],
    } as GraphRunDetail;
    const render = () => renderToStaticMarkup(createElement(ProductionFlywheel, {
      run,
      detail,
      simulation: null,
      onOpenRun: () => {},
    }));

    const {PendingStopNotice} = await server.ssrLoadModule('/src/components/PendingStopNotice.tsx');
    const pending = (facts: Record<string, unknown>, detailRun = run) => renderToStaticMarkup(createElement(PendingStopNotice, {
      run: {...run, status:'paused', failure: {category:'canceled', details: {cancellation_pending:true, ...facts},
        message:'Platform cancellation could not be confirmed.'}},
      detail: {...detail, run: detailRun},
    }));
    assert.match(pending({}), /停止待确认.*1078/);
    assert.doesNotMatch(pending({}, {...run, run_id:'other'}), /1078|1077|1075/);
    const structured = pending({pending_tasks:[
      {node_id:'train', task_id:'5001', reason:'waiting'},
      {node_id:'eval', task_id:'5002', reason:'unconfirmed'},
    ]});
    assert.match(structured, /5001.*停止请求已提交.*等待平台确认.*5002.*暂时无法确认停止结果/);
    assert.doesNotMatch(structured, /1078|1077|1075|Platform cancellation/);

    const live = render();
    const directFlywheel = renderToStaticMarkup(createElement(ProductionFlywheel, {
      run, detail: {...detail, stage_runs: detail.stage_runs.filter(stage => stage.node_type !== 'dataset')},
      simulation: null, directTraining: true, onOpenRun: () => {},
    }));
    assert.doesNotMatch(directFlywheel, /Dataset/);
    assert.match(directFlywheel, /已完成 1\/2 个执行节点/);
    const cards = live.match(/<li\b[^>]*>[\s\S]*?<\/li>/g) ?? [];
    assert.equal(cards.length, 5);
    assert.match(cards[0], /轨迹采集.*已封批.*batch-00000000/);
    assert.match(cards[1], /Dataset.*成功.*平台任务 1075/);
    assert.match(cards[2], /Train.*成功.*平台任务 1077/);
    assert.match(cards[3], /aria-current="step".*Eval.*平台执行中.*平台任务 1078/);
    assert.match(live, /已完成 2\/3 个执行节点 · Eval 平台执行中 · 平台任务 1078/);
    assert.doesNotMatch(live, /以前的失败/);

    const withReports = renderToStaticMarkup(createElement(ProductionFlywheel, {
      run, detail, simulation: null, onOpenRun: () => {},
      summary: {
        collection_count: 18, evaluations: [{eval_run_id: 9, task_id: '2165', workflow_id: '550', step: 8}],
        evaluation_progress: [{step: 8, status: 'completed', task_id: '2165', workflow_id: '550'},
          {step: 16, status: 'running', task_id: '2166', workflow_id: '551'}],
      },
    }));
    assert.match(withReports, /已采集 18 条/);
    assert.match(withReports, /class="fw-id">平台任务 1078、2165、2166/);
    assert.match(withReports, /工作流 550、551.*已评 1 个检查点.*评测中 step 16/);
    assert.match(withReports, /checkpoint-8.*评测 #9/);

    const evaluation = detail.stage_runs[2];
    const activeTask = evaluation.task_runs[0];
    activeTask.requires_request_credentials = true;
    assert.match(render(), /Eval.*等待登录以查询结果.*平台任务 1078/);
    evaluation.task_runs[0] = {...activeTask, status: 'submitting', provider_run_id: null};
    const submitting = render();
    assert.match(submitting, /Eval.*等待登录以提交任务/);
    assert.doesNotMatch(submitting, /平台回调已成功|等待校验产物/);

    evaluation.task_runs[0] = activeTask;
    activeTask.provider_reported_status = 'succeeded';
    assert.match(render(), /Eval.*等待登录以校验产物/);
    activeTask.requires_request_credentials = false;
    evaluation.message = '需要项目所有者的浏览器会话';
    const verifying = render();
    assert.match(verifying, /Eval.*等待校验产物.*平台任务 1078.*需要项目所有者的浏览器会话/);

    evaluation.status = 'failed';
    evaluation.error = '评测报告缺失';
    run.status = 'paused';
    assert.match(render(), /aria-current="step".*Eval.*失败.*评测报告缺失/);

    evaluation.status = 'succeeded';
    run.current_stage_ids = [];
    run.status = 'succeeded';
    run.outcome = 'baseline_retained';
    run.promotion_result = {reason: 'finalizer_not_configured'};
    const complete = render();
    assert.match(complete, /本轮结果.*已完成.*保留当前线上模型，未配置自动切换/);
    assert.match(complete, /已完成 3\/3 个执行节点 · 执行成功/);
    assert.doesNotMatch(complete, /aria-current="step"/);
    run.inputs.tracer_batch = {};
    assert.match(render(), /轨迹采集.*使用运行输入/);
    run.request_id = 'batch-sample:request';
    assert.match(render(), /待确认采集记录/);
    const receipt = {source_path: '/workspace/photos', offset: 5, limit: 5};
    detail.sample_batch = receipt;
    assert.match(render(), /轨迹采集.*采集完成.*5\/5 条 · 从第 6 组开始/);
    const historical = (id: string) => renderToStaticMarkup(createElement(ProductionFlywheel, {
      run, lineageDetail: {run: {run_id: id}, nodes: [], sample_batch: receipt}, simulation: null, onOpenRun: () => {},
    }));
    assert.match(historical(run.run_id), /采集完成.*5\/5 条/);
    assert.doesNotMatch(historical('another-run'), /采集完成/);
    run.training_strategy = 'quick';
    run.training_plans = {train: {training_strategy: 'quick', algorithm: 'GRPO', sample_count: 20, steps: 10, save_steps: 10, checkpoints: 1, filtered: false}};
    run.outcome = 'candidate_recorded';
    const quick = render();
    assert.match(quick, /第 3 轮 · 快速验收.*GRPO · 20 条 · 10 步 · 1 个 checkpoint/);
    assert.match(quick, /验收完成.*验收模型不能上线/);
    assert.doesNotMatch(quick, /选择是否上线/);
  } finally {
    await server.close();
  }
});
