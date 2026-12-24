import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {latestGraphConsolidationJob, type ConsolidationJob, type ConsolidationReview, type ConsolidationState} from '../src/echomindRuntime.ts';
import {CONSOLIDATION_STAGES, canApplyConsolidation, completedSelection, consolidationRequestMode, evidenceTaskIds, matchesSelection, repairPlatformTasks, repairStage, restoreConsolidationRequest} from '../src/consolidationProgress.ts';
import type {ConversationSnapshot} from '../src/types.ts';

function state(): ConsolidationState {
  const job = (id: string, plan: number, created: string): ConsolidationJob => ({
    job_id: id, scope: 'graph', stage_id: null, objective: '验证执行方案', revision: 2,
    plan_sequence: plan, status: 'paused', task_ids: {}, blockers: [],
    repair_command_id: null, waiting_reason: '等待继续', created_at: created, updated_at: created,
  });
  return {
    revision: 4, conversation_id: 'chat', project_id: 'project', plan_sequence: 2,
    project_goal: '完成图片训练飞轮',
    stages: {dataset: {stage_id: 'dataset', current_revision: 2, status: 'verified', selected_delivery_id: 'delivery-2'}},
    jobs: {
      old: {...job('old', 1, '2026-11-24T10:00:00Z'), updated_at: '2026-11-24T13:00:00Z'},
      first: job('first', 2, '2026-11-24T11:00:00Z'),
      current: job('current', 2, '2026-11-24T12:00:00Z'),
    },
  };
}

test('consolidation progress selects the newest job within the current plan', () => {
  const snapshot = state();
  assert.equal(latestGraphConsolidationJob(snapshot)?.job_id, 'current');
  assert.equal(latestGraphConsolidationJob({...snapshot, plan_sequence: 3}), null);
});

test('only a unique winning checkpoint from the current training attempt can be suggested', () => {
  const run = (stage_id: string, task_id: string, platform_task_id: string) => ({
    stage_id, task_id, platform_task_id, project_id: 'project', plan_sequence: 19, plan_attempt: 1,
    role_id: 'main', state: 'succeeded', report_state: 'ready',
  });
  const dataset = run('dataset', 'prepare', '2871');
  const train = run('train', 'fit', '2874');
  const comparison = {...run('eval', 'best', '2892'),
    metrics: {checkpoint_comparison: {selected_step: 60, selected_model: '/winner'}}};
  const snapshot = {
    conversation_id: 'chat', project: {project_id: 'project', conversation_id: 'chat', plan_sequence: 19, plan: {
      stages: CONSOLIDATION_STAGES.map(id => ({id, kind: id, enabled: true})),
      tasks: [dataset, train, comparison].map((item, index, all) => ({
        id: item.task_id, stage_id: item.stage_id, inputs: index ? [{task_id: all[index - 1].task_id}] : [],
      })),
    }},
    experiment_executions: [dataset, train, comparison, {...train, plan_sequence: 18}, {...train, project_id: 'other'},
      run('eval', 'holdout', '2925')],
  } as unknown as ConversationSnapshot;
  const selection = completedSelection(snapshot);
  assert.ok(selection);
  const native = {project_id: 'project', conversation_id: 'chat', plan_sequence: 19, training_task_id: 'fit',
    training_attempt: 1, task_id: 'best', run_id: 411, config: {kind: 'checkpoint', step: 60}, model_uri: '/winner'};
  const result = (options = {}, taskId = '411') => ({context: {project_id: 'project', evidence: {
    conversation_id: 'chat', dataset: {task_id: '2871'}, train: {task_id: '2874'},
    eval: {task_id: taskId, source: 'checkpoint_evaluation', native_evaluation: {...native, ...options}},
  }}} as ConsolidationReview);
  assert.equal(matchesSelection(selection, result()), true);
  assert.equal(matchesSelection(selection, result({}, '2892')), false);
  for (const changes of [{plan_sequence: 18}, {training_attempt: 2}, {task_id: 'holdout'}, {model_uri: '/other'},
    {config: {kind: 'test', step: 60}}, {config: {kind: 'checkpoint', step: 20}}]) {
    assert.equal(matchesSelection(selection, result(changes)), false);
  }
  for (const extra of [train, {...train, plan_attempt: 2, state: 'failed'}, {...comparison, plan_attempt: 2, report_state: 'queued'}]) {
    assert.equal(completedSelection({...snapshot, experiment_executions: [...snapshot.experiment_executions!, extra]} as ConversationSnapshot), undefined);
  }

  const project = snapshot.project!;
  const path = '/workspace/split/train.jsonl';
  const directPlan = {...project.plan, resources: [{id: 'raw', storage_path: path}],
    stages: project.plan.stages.slice(1),
    tasks: [{id: 'fit', stage_id: 'train', inputs: [{resource_id: 'raw'}], training_data: {splits: {train: path}}},
      project.plan.tasks![2]]};
  const direct = {...snapshot, project: {...project, plan: directPlan},
    experiment_executions: [train, comparison, {...dataset, plan_sequence: 18}]} as ConversationSnapshot;
  const source = completedSelection(direct);
  assert.ok(source);
  const review = result();
  delete review.context.evidence.dataset;
  review.context.source_batch = path;
  assert.equal(matchesSelection(source, review), true);
  assert.deepEqual(evidenceTaskIds(review), {train: '2874', eval: '411'});
  assert.equal(matchesSelection(selection, review), false);
  assert.equal(matchesSelection(source, result()), false);
  review.context.evidence.direct_training_data = {splits: {train: '/workspace/other.jsonl'}};
  assert.equal(matchesSelection(source, review), false);
  review.context.evidence.direct_training_data.splits.train = path;
  assert.equal(matchesSelection(source, review), true);
  review.context.source_batch = '/workspace/validation.jsonl';
  assert.equal(matchesSelection(source, review), false);
  directPlan.resources[0].storage_path = '/workspace/other.jsonl';
  assert.equal(completedSelection(direct), undefined);
});

test('a complete static plan can be adopted without Dataset replay evidence', () => {
  const review: ConsolidationReview = {
    context: {evidence_sha256: 'evidence', base_model: '/workspace/base', validation_dataset: '/workspace/val.jsonl',
      evidence: {dataset: {task_id: '71', definition_sha256: 'dataset'}, train: {task_id: '72', definition_sha256: 'train'},
        eval: {task_id: '73', definition_sha256: 'eval'}}},
    proposal_path: '/recipe', proposal_sha256: 'proposal', issue: null, blockers: [],
    stages: CONSOLIDATION_STAGES.map(stage => ({stage, status: 'ready', verification: 'static'})),
    draft: {schema_version: 1, source_project_id: 'project', source_graph_id: 'graph', source_graph_digest: 'digest',
      nodes: [], edges: [], assumptions: [], issues: [], content_sha256: 'contract'},
  };
  assert.equal(canApplyConsolidation(review), true);
  const direct = {...review, context: {...review.context, evidence: {...review.context.evidence, dataset: null}},
    stages: review.stages!.slice(1)};
  assert.equal(canApplyConsolidation(direct), true);
  assert.equal(canApplyConsolidation({...review, stages: direct.stages}), false);
  assert.equal(canApplyConsolidation({...direct, stages: review.stages}), false);
  assert.equal(canApplyConsolidation({...review, stages: review.stages!.map(row => row.stage === 'dataset'
    ? {...row, verification: 'replayed', verification_local_run_ids: ['sample']} : row)}), true);
  const invalid: Array<ConsolidationReview | null> = [
    null, {...review, draft: null}, {...review, proposal_sha256: null}, {...review, issue: 'Missing binding'},
    {...review, blockers: [{stage: 'dataset', code: 'binding', message: 'Missing binding'}]},
    {...review, stages: review.stages!.slice(0, 2)},
    {...review, stages: review.stages!.map(row => row.stage === 'dataset' ? {...row, status: 'blocked'} : row)},
  ];
  for (const value of invalid) assert.equal(canApplyConsolidation(value), false);
});

test('reopening an interrupted generation reads the same task selection without submitting again', () => {
  const taskIds = {dataset: '1601', train: '1602', eval: '1604'};
  const restored = restoreConsolidationRequest(JSON.stringify({taskIds, reviewOnly: false, retryCommandId: 'old-attempt'}));
  assert.ok(restored);
  assert.deepEqual(restored, {taskIds, reviewOnly: true});
  assert.deepEqual(restoreConsolidationRequest(JSON.stringify({taskIds, reviewOnly: false, followServingModel: false})),
    {taskIds, reviewOnly: true, followServingModel: false});
  assert.equal(consolidationRequestMode(restored.reviewOnly, null, false), 'review');
  assert.equal(consolidationRequestMode(restored.reviewOnly, false, false), 'review');
  assert.equal(consolidationRequestMode(restored.reviewOnly, true, true), 'review');
  assert.deepEqual(restoreConsolidationRequest(JSON.stringify(restored)), restored);
  assert.equal(consolidationRequestMode(false, null, false), null);
  assert.equal(consolidationRequestMode(false, false, false), 'generate');
  assert.equal(consolidationRequestMode(false, true, false), 'background');
  assert.equal(restoreConsolidationRequest('{"taskIds":{"unknown":"1"},"reviewOnly":false}'), null);
});

test('a repair owns its submitted tasks and callback continuations, independently of other runs', () => {
  const command = 'consolidation-' + '1'.repeat(64) + '-eval-a1';
  const tasks = [
    {task_id: '75', run_id: 'other-run', status: 'running'},
    {task_id: '76', run_id: command, status: 'succeeded'},
    {task_id: '77', run_id: 'callback:76:succeeded:next', status: 'running'},
    {task_id: '78', run_id: 'callback:78:succeeded:cycle', status: 'running'},
  ];
  assert.deepEqual(repairPlatformTasks(tasks, command).map(task => task.task_id), ['76', '77']);
  assert.deepEqual(repairPlatformTasks(tasks, null), []);
  const job = state().jobs.current;
  assert.equal(repairStage({...job, blockers: [{stage: 'dataset', code: 'old', message: 'old'}]}, null), undefined);
  assert.equal(repairStage({...job, repair_command_id: command}, null), 'eval');
  assert.equal(repairStage({...job, status: 'ready', repair_command_id: command}, null), undefined);
});

test('progress distinguishes stage delivery from execution checks and offers resume', async () => {
  const server = await createServer({
    define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom',
  });
  try {
    const {ConsolidationProgress} = await server.ssrLoadModule('/src/components/ExecutionPlanConsolidation.tsx');
    const html = renderToStaticMarkup(createElement(ConsolidationProgress, {state: state(), disabled: false, onControl: () => {}}));
    assert.match(html, /完成图片训练飞轮/);
    assert.match(html, /Dataset · 交付已验收/);
    assert.match(html, /已暂停/);
    assert.match(html, /继续固化任务/);
    assert.doesNotMatch(html, /暂停固化任务|生产验证通过/);
    const running = state();
    running.jobs.current.status = 'waiting_external';
    const waiting = renderToStaticMarkup(createElement(ConsolidationProgress, {state: running, disabled: false, onControl: () => {}}));
    assert.match(waiting, /等待外部任务或产物/);
    assert.match(waiting, /暂停固化任务/);
    const review: ConsolidationReview = {
      context: {evidence_sha256: 'digest', base_model: '/base', validation_dataset: '/val',
        evidence: {dataset: {task_id: '71', definition_sha256: 'dataset'}, train: {task_id: '72', definition_sha256: 'train'},
          eval: {task_id: '73', definition_sha256: 'eval'}}},
      proposal_path: '/recipe', proposal_sha256: null, draft: null, issue: null,
      stages: [{stage: 'dataset', status: 'ready', verification: 'replayed', verification_task_ids: ['70', '74']},
        {stage: 'train', status: 'ready', verification: 'static'}, {stage: 'eval', status: 'blocked'}],
      blockers: [{stage: 'eval', code: 'recipe', message: '缺少输入映射\n缺少评分脚本'}],
    };
    const command = 'consolidation-' + '1'.repeat(64) + '-eval-a1';
    const repair = {stage: 'eval', command_id: command, status: 'working', message: '完成后会重新校验。'};
    const fallback = (overrides = {}) => renderToStaticMarkup(createElement(ConsolidationProgress, {
      state: null, disabled: false, onControl: () => {}, review, repair, externalTasks: [
        {task_id: '75', run_id: 'unrelated', status: 'pending'},
        {task_id: '76', run_id: command, status: 'succeeded'},
        {task_id: '77', run_id: 'callback:76:succeeded:next', status: 'running'},
      ], ...overrides,
    })).replaceAll('<!-- -->', '');
    const suggestion = {...review, stages: [], blockers: [], context: {...review.context, evidence: {...review.context.evidence,
      eval: {...review.context.evidence.eval, source: 'checkpoint_evaluation', native_evaluation: {plan_sequence: 19, config: {step: 60}}},
    }}};
    const sources = fallback({recommended: true, repair: null, review: suggestion});
    assert.match(sources, /计划 V19 · 推荐研发来源/);
    assert.match(sources, /Dataset #71.*Train #72.*Eval run 73.*验证集选中 checkpoint-60/s);
    assert.equal((sources.match(/<svg aria-hidden="true"/g) ?? []).length, 2);
    const direct = fallback({recommended: true, repair: null, review: {...suggestion, context: {...suggestion.context,
      evidence: {...suggestion.context.evidence, dataset: null}}}});
    assert.match(direct, /Train #72.*Eval run 73/s);
    assert.doesNotMatch(direct, /Dataset/);
    assert.equal((direct.match(/<svg aria-hidden="true"/g) ?? []).length, 1);
    assert.match(sources, /点击「生成执行方案」完成校验/);
    assert.doesNotMatch(sources, /已通过校验|可采用|已发布|阶段校验结果/);
    const compiled = fallback({recommended: true, repair: null, review: {...suggestion, draft: {nodes: []}}});
    assert.doesNotMatch(compiled, /推荐研发来源/);
    assert.match(compiled, /阶段校验结果/);
    const replaying = fallback();
    assert.match(replaying, /Eval · 等待平台回调/);
    assert.match(replaying, /Dataset · 已用新批次回放验证.*研发任务 71.*回放已核验 · 70、74/s);
    assert.match(replaying, /Train · 已通过静态校验/);
    assert.match(replaying, /aria-current="step"[^>]*><strong>Eval · 待补齐/);
    assert.match(replaying, /平台任务 76 · 成功.*平台任务 77 · 执行中.*缺少输入映射\n缺少评分脚本/s);
    assert.doesNotMatch(replaying, /平台任务 75|暂停固化任务|执行方案已发布/);
    const localReplay = fallback({review: {...review, stages: [
      {stage: 'dataset', status: 'ready', verification: 'replayed', verification_local_run_ids: ['local-a', 'local-b']},
      ...review.stages!.slice(1),
    ]}});
    assert.match(localReplay, /Dataset · 已在会话沙箱验证.*研发任务 71.*已核验 2 批小样/s);
    assert.doesNotMatch(localReplay, /local-a|local-b|回放已核验 · 70、74/);
    assert.match(fallback({repair: {...repair, status: 'needs_input'}}), /等待用户确认/);
    assert.match(fallback({repair: {...repair, command_id: ''}}), /Eval · 等待当前会话/);
    const ready = fallback({state: {...running, jobs: {current: {...running.jobs.current, status: 'ready'}}},
      repair: null, review: {...review, stages: [...review.stages!.slice(0, 2), {stage: 'eval', status: 'ready', verification: 'static'}],
        blockers: []}, canApply: true});
    assert.match(ready, /校验通过，可采用执行方案/);
    assert.doesNotMatch(ready, /aria-current="step"|等待平台回调|待补齐|已发布/);
    const staticPlan = fallback({repair: null, canApply: true, review: {...review, blockers: [],
      stages: CONSOLIDATION_STAGES.map(stage => ({stage, status: 'ready', verification: 'static'}))}});
    assert.match(staticPlan, /静态校验通过，可采用执行方案/);
    assert.match(staticPlan, /实际执行可在采用后的调试中验证/);
    assert.doesNotMatch(staticPlan, /已在会话沙箱验证|已用新批次回放验证|回放已核验|已核验 2 批|生产验证通过|已发布/);
    for (const status of ['ready', 'blocked']) {
      const starting = fallback({state: {...running, jobs: {current: {...running.jobs.current, status, review, repair_command_id: command}}},
        requestLabel: '正在核对新任务', canApply: true});
      assert.match(starting, /正在核对新任务/);
      assert.doesNotMatch(starting, /已通过静态校验|校验通过，可采用|缺少评分脚本|研发任务 71|平台任务 77|继续固化任务/);
    }
    const graphIssue = fallback({repair: null, review: {...review, blockers: [], issue: '执行图缺少必需连接'}});
    assert.match(graphIssue, /需要处理阻塞项.*role="alert"[^>]*>执行图缺少必需连接/s);
  } finally {
    await server.close();
  }
});
