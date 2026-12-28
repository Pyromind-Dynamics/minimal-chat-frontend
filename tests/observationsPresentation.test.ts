import assert from 'node:assert/strict';
import test from 'node:test';
import type { ObservationsConfig } from '../src/observationsContract.ts';
import { observationSections } from '../src/observationForms.ts';
import { awaitingCheckpointSelection, observationReportReadError, checkpointSelection, registeredCheckpointSelection, checkpointDuration, checkpointExecutionParts, checkpointStudioTiming, checkpointProgressLabel, checkpointProgressRows, checkpointProgressSummary, evaluationSubmissionBlockers, stageReportLinks, formatMetric, formatTrainingMetric, matchesObservationReportVersions, mergePoints, pointAxis, trainingCurvePath, observationStatusTone, observationBusinessStatus, trainingPanelBindings, observationHeadlineMetric, observationMessage, observationStageMessage, observationReportMessage, observationNodeStatus } from '../src/observationsPresentation.ts';

test('detail forms use the published block order and tolerate an older or unsupported layout', () => {
  const config: ObservationsConfig = { schema_version: 1, panels: [], detail_forms: { schema_version: 1, forms: [
    { project_node_id: 'init-a', sections: [{ id: 'metrics-only', label: 'Configured details', selection: 'report_version',
      blocks: [{ type: 'metrics', source: 'report' }, { type: 'select', label: 'Evaluation version' }] }] },
  ] } };
  const details = (value: ObservationsConfig) => observationSections(value, 'init-a', 'init', 'Baseline', '基线评估');
  assert.equal(details(config)[0].label, 'Configured details');
  assert.deepEqual(details(config)[0].blocks.map(block => block.type), ['metrics', 'select']);
  const legacy = details({ schema_version: 1, panels: [] });
  assert.deepEqual(details({ ...config, detail_forms: { schema_version: 2, forms: [] } }), legacy);
  assert.deepEqual(legacy[0].blocks.map(block => block.type), ['select', 'status', 'metrics', 'findings', 'artifacts']);
  const [evaluation] = observationSections({ schema_version: 1, panels: [] }, 'eval-a', 'eval', 'Evaluation', '评估');
  assert.equal(evaluation.selection, 'analysis_version');
  assert.deepEqual(evaluation.blocks.map(block => block.type), ['select', 'status', 'metrics']);
});
import type { MetricPoint, ObservationOverview, RunBinding } from '../src/observationsContract.ts';
import type { ConversationSnapshot } from '../src/types.ts';

test('units are explicit and missing numeric values stay empty', () => {
  assert.equal(formatMetric(0.85, 'ratio'), '85%');
  assert.equal(formatMetric(85, 'percent'), '85%');
  assert.equal(formatMetric(2.5, 'seconds'), '2.5 s');
  assert.equal(formatMetric(390, 'count'), '390');
  assert.equal(formatMetric(2.5, 'tokens/s'), '2.5 tokens/s');
  assert.equal(formatMetric(0), '0');
  assert.equal(formatMetric(Number.NaN), '—');
  assert.equal(formatMetric(null), '—');
  assert.equal(observationMessage('请求失败。 '), '请求失败');
  assert.equal(observationMessage('Value 0.85.'), 'Value 0.85');
  assert.equal(observationMessage('https://example.com/run.json'), 'https://example.com/run.json');
});

test('a readable subset of the registered reports remains visible', () => {
  assert.equal(matchesObservationReportVersions(['v2', 'v3'], ['v3']), true);
  assert.equal(matchesObservationReportVersions(['v2', 'v3'], ['v3', 'v4']), false);
  assert.equal(matchesObservationReportVersions(['v2', 'v3'], []), false);
});

test('report read errors stay distinct from execution attribution and pending checkpoint selection', () => {
  const field = 'reports.v2';
  assert.match(observationReportReadError([]), /归属校验/);
  assert.match(observationReportReadError([{field, code: 'invalid_report'}]), /无法解析/);
  assert.match(observationReportReadError([{field, code: 'unreadable_report'}]), /无法读取/);
  const progress = [{phase: 'publish', status: 'completed', stage: 'eval', training_run: 'sft', step: 66, attempt: 1, started_at: 5}] as const;
  const node = {type: 'eval', business_status: 'waiting_analysis', evaluation_progress: [...progress]};
  assert.equal(awaitingCheckpointSelection(node), true);
  assert.equal(awaitingCheckpointSelection({...node, type: 'train'}), false);
  assert.equal(awaitingCheckpointSelection({...node, business_status: 'succeeded'}), false);
  assert.equal(awaitingCheckpointSelection({...node, evaluation_progress: []}), false);
});

test('the Baseline headline shows accuracy independently of report order', () => {
  const samples = { label: 'evaluated_samples', value: 120, unit: 'count' };
  const resultAccuracy = { label: 'result_accuracy', value: 0.81, unit: 'ratio' };
  const labelAccuracy = { label: 'label_accuracy', value: 0.82, unit: 'ratio' };
  const accuracy = { label: 'accuracy', value: 0.8, unit: 'ratio' };
  assert.equal(observationHeadlineMetric('init', [samples, labelAccuracy]), labelAccuracy);
  assert.equal(observationHeadlineMetric('init', [samples, accuracy, labelAccuracy, resultAccuracy]), resultAccuracy);
  assert.equal(observationHeadlineMetric('init', [samples, accuracy]), accuracy);
  assert.equal(observationHeadlineMetric('init', [samples]), undefined);
  assert.equal(observationHeadlineMetric('eval', [samples]), samples);
  const micro = { label: 'micro_f1', value: 0, unit: 'ratio' };
  const macro = { label: 'macro_f1', value: 0.556, unit: 'ratio' };
  assert.equal(observationHeadlineMetric('eval', [macro, accuracy, micro], 'micro_f1'), micro);
  assert.equal(observationHeadlineMetric('eval', [macro, accuracy, micro], 'macro_f1'), macro);
  assert.equal(observationHeadlineMetric('eval', [macro, accuracy, micro], 'absent'), accuracy);
  assert.equal(observationHeadlineMetric('init', [macro, accuracy, micro], 'micro_f1'), accuracy);
  const distance = { label: 'hausdorff_distance', value: 0, unit: 'mm' };
  assert.equal(observationHeadlineMetric('init', [samples, distance]), distance);
  assert.equal(observationHeadlineMetric('eval', [{...samples, unit: 'number'}, distance]), distance);
  assert.equal(observationHeadlineMetric('init', [{...accuracy, value: NaN}, samples]), undefined);
});

test('sparse axes remain independent, and source identities deduplicate', () => {
  const point: MetricPoint = { key: 'loss', value: 2, unit: 'number', source_point_id: 'run:1:loss', source_run_id: 'run', log_step: 1, training_step: null, time: 1700000000 };
  const metric = { key: 'loss', title: 'Loss', unit: 'number' as const, axis: 'training_step' as const, axis_key: 'global_step' };
  assert.equal(pointAxis(point, metric), null);
  assert.equal(pointAxis(point, { ...metric, axis: 'time' }), 1700000000);
  assert.deepEqual(mergePoints([point], [{ ...point, value: 1 }]), [{ ...point, value: 1 }]);
  assert.equal(mergePoints([], Array.from({ length: 1001 }, (_, index) => ({ ...point, log_step: index, source_point_id: String(index) }))).length, 1000);
});
test('training curve connects samples smoothly without overshooting or dropping repeated steps', () => {
  assert.equal(trainingCurvePath([]), '');
  assert.equal(trainingCurvePath([{ x: 0, y: 5 }]), '');
  assert.equal(trainingCurvePath([
    { x: 0, y: 0 },
    { x: 3, y: 3 },
    { x: 6, y: 0 },
    { x: 6, y: 6 },
    { x: 9, y: 6 },
  ]), 'M0 0 C1 1, 2 3, 3 3 C4 3, 5 0, 6 0 L6 6 C7 6, 8 6, 9 6');
});
test('RSI status labels and color groups match the approved HTML', () => {
  for (const value of ['running', 'run', 'serving', 'feeding', 'active', 'busy']) assert.equal(observationStatusTone(value), 'running');
  for (const value of ['completed', 'succeeded', 'ready', 'healthy', 'ok', 'enabled']) assert.equal(observationStatusTone(value), 'success');
  for (const value of ['failed', 'error', 'unavailable', 'down', 'unhealthy']) assert.equal(observationStatusTone(value), 'error');
  for (const value of ['paused', 'stale', 'degraded', 'dry-run']) assert.equal(observationStatusTone(value), 'warning');
  for (const value of ['idle', 'pending', 'stopped']) assert.equal(observationStatusTone(value), 'neutral');
  assert.equal(observationBusinessStatus('succeeded'), 'completed');
  assert.equal(observationBusinessStatus('waiting_platform'), 'running');
  assert.equal(observationBusinessStatus('waiting'), 'waiting');
  assert.equal(observationBusinessStatus('waiting_receipt'), 'running');
  assert.equal(observationBusinessStatus('cancelled'), 'stopped');
  assert.equal(observationBusinessStatus('new_backend_state'), 'pending');
});
test('small and missing training values retain their configured units and precision', () => {
  const metric = { key: 'learning_rate', title: 'Learning rate', unit: 'number' as const, axis: 'log_step' as const, axis_key: null };
  assert.equal(formatTrainingMetric(0.00002, metric), '0.00002');
  assert.equal(formatTrainingMetric(0.000012345678901, metric), '1.235e-5');
  assert.equal(formatTrainingMetric(0.000000123456789, { ...metric, key: 'train/learning_rate' }), '1.235e-7');
  assert.equal(formatTrainingMetric(1e-7, metric), '1e-7');
  assert.equal(formatTrainingMetric(-1e-7, { ...metric, key: 'reward' }), '-1e-7');
  assert.equal(formatTrainingMetric(0, metric), '0');
  assert.equal(formatTrainingMetric(Number.NaN, metric), '—');
  assert.equal(formatTrainingMetric(1e-8, { ...metric, unit: 'ratio' }), '0.000001%');
  assert.equal(formatTrainingMetric(1.234567, { ...metric, key: 'eval_loss' }), '1.23457');
});

test('training bindings remain scoped to the selected stage', () => {
  const binding = (project_node_id: string, run_id: string): RunBinding =>
    ({ project_node_id, run_id, task_id: '123', business_status: 'running', platform_node_id: null });
  const first = binding('train-a', 'main:a:1');
  const retry = binding('train-a', 'main:a:2');
  const other = binding('train-b', 'main:b:1');
  const overview = { bindings: [first, retry, other] } as ObservationOverview;
  assert.deepEqual(trainingPanelBindings(overview, 'train-a'), [first, retry]);
  assert.deepEqual(trainingPanelBindings(overview, 'train-b'), [other]);
  assert.deepEqual(trainingPanelBindings(null, 'train-a'), []);
  assert.equal(observationStageMessage('数据准备', 'pending'), '数据准备尚未开始');
});

test('stage details distinguish business and report states in Chinese', () => {
  assert.equal(observationReportMessage('数据准备', 'queued'), '数据准备尚未开始');
  assert.equal(observationReportMessage('数据准备', 'running'), '数据准备正在执行');
  assert.equal(observationReportMessage('评估', 'waiting'), '评估已开始，等待后续任务');
  assert.equal(observationReportMessage('数据准备', 'needs_input'), '数据准备正在等待确认');
  assert.equal(observationReportMessage('数据准备', 'cancelled'), '数据准备已取消');
  assert.equal(observationReportMessage('数据准备', 'failed'), '数据准备执行失败');
  assert.equal(observationReportMessage('数据准备', 'succeeded'), '数据准备已完成，等待产物版本登记');
  assert.equal(observationReportMessage('数据准备', 'succeeded', 'queued'), '正在校验产物并生成报告');
  assert.equal(observationReportMessage('数据准备', 'succeeded', 'failed'), '数据准备已完成，报告生成失败');
  assert.equal(observationReportMessage('数据准备', 'succeeded', 'ready'), '报告已生成，详情暂不可用');
  assert.equal(observationReportMessage('基线评估', 'waiting_analysis'), '基线评估结果已返回，等待分析与交付');
  assert.equal(observationReportMessage('评估', 'waiting_receipt'), '平台已成功 · 等待核验推理回执');
});

test('the sidebar shows delivery waiting only for the current attempts of all stage tasks', () => {
  const node = { id: 'init', title: 'Init', type: 'init', business_status: 'running', current_run_ids: ['p:a:2', 'p:b:1'] };
  const overview = { project_id: 'p', plan_sequence: 4 } as ObservationOverview;
  const snapshot = {
    project: { project_id: 'p', plan_sequence: 4, plan: { tasks: [{ id: 'a', stage_id: 'init' }, { id: 'b', stage_id: 'init' }] } },
    experiment_executions: [
      { run_id: 'p:a:1', project_id: 'p', plan_sequence: 4, stage_id: 'init', role_id: 'main', task_id: 'a', state: 'failed' },
      { run_id: 'p:a:2', project_id: 'p', plan_sequence: 4, stage_id: 'init', role_id: 'main', task_id: 'a', state: 'waiting_analysis' },
      { run_id: 'p:b:1', project_id: 'p', plan_sequence: 4, stage_id: 'init', role_id: 'main', task_id: 'b', state: 'succeeded' },
    ],
  } as ConversationSnapshot;
  assert.equal(observationNodeStatus(overview, node, snapshot), 'waiting_analysis');
  assert.equal(observationNodeStatus(overview, { ...node, business_status: 'succeeded' }, snapshot), 'succeeded');
  assert.equal(observationNodeStatus(overview, {
    ...node, business_status: 'waiting_analysis', report_version_ids: ['v3'],
  }, snapshot), 'report_ready_pending_analysis');
  assert.equal(observationNodeStatus(overview, {
    ...node, business_status: 'waiting_analysis', delivery_status: 'pending',
  }, snapshot), 'waiting_delivery');
  assert.equal(observationNodeStatus(overview, { ...node, business_status: 'succeeded', delivery_status: 'registering' }, snapshot), 'waiting_analysis');
  assert.equal(observationNodeStatus(overview, { ...node, business_status: 'waiting_analysis', delivery_status: 'registering' }, snapshot), 'waiting_analysis');
  assert.equal(observationNodeStatus(overview, { ...node, business_status: 'waiting' }, snapshot), 'waiting');
  assert.equal(observationNodeStatus(overview, { ...node, business_status: 'succeeded', delivery_status: 'failed' }, snapshot), 'failed');
  assert.equal(observationNodeStatus({ ...overview, plan_sequence: 3 }, node, snapshot), 'running');
  assert.equal(observationNodeStatus(overview, { ...node, current_run_ids: ['p:a:1', 'p:b:1'] }, snapshot), 'running');
  assert.equal(observationNodeStatus(overview, { ...node, current_run_ids: ['p:a:2'] }, snapshot), 'running');
  const runs = snapshot.experiment_executions!;
  const waiting = { ...runs[1], state: 'waiting_receipt' };
  const running = { ...runs[2], state: 'waiting_platform' };
  assert.equal(observationNodeStatus(overview, node, { ...snapshot, experiment_executions: [runs[0], waiting, runs[2]] }), 'waiting_receipt');
  assert.equal(observationNodeStatus(overview, node, { ...snapshot, experiment_executions: [runs[0], waiting, running] }), 'running');
  assert.equal(observationNodeStatus(overview, node, { ...snapshot, experiment_executions: [runs[0], runs[1], running] }), 'running');
  assert.equal(observationNodeStatus(overview, node, { ...snapshot, experiment_executions: [...runs, { ...running, run_id: 'p:b:2' }] }), 'running');
});

test('stage links expose each registered report once and separate older attempts and completed summaries', () => {
  const node = { id: 'evaluation', title: 'Evaluation', type: 'eval', business_status: 'succeeded',
    current_run_ids: ['active'], report_version_ids: ['v2', 'v3'], historical_report_version_ids: ['v1'] };
  const run = { run_id: 'active', project_id: 'p', stage_id: 'evaluation', task_name: '候选评测',
    role_id: 'main', report_state: 'ready', report_required: true, artifacts: [{ artifact_id: 'v2' }] };
  const job = { stage_id: 'evaluation', status: 'ready', report_version_id: 'v4' };
  const links = stageReportLinks('p', node, '评测', [
    run, { ...run, run_id: 'old', artifacts: [{artifact_id: 'v1'}] },
    { ...run, project_id: 'other', artifacts: [{artifact_id: 'foreign'}] },
    { ...run, report_state: 'registering', artifacts: [{artifact_id: 'pending'}] },
  ] as Parameters<typeof stageReportLinks>[3], [
    job, {...job, report_version_id: 'v0'}, {...job, status: 'failed', report_version_id: 'failed'},
  ] as Parameters<typeof stageReportLinks>[4], job as Parameters<typeof stageReportLinks>[5]);
  assert.deepEqual(links.map(x => [x.id, x.historical]), [
    ['v2', false], ['v3', false], ['v4', false], ['v1', true], ['v0', true],
  ]);
  assert.equal(links[0].title, '候选评测');
  const baseline = stageReportLinks('p', { ...node, analysis_report_version_ids: ['v3'] }, '基线', [], []);
  assert.equal(baseline.filter(x => x.id === 'v3').length, 1);
  assert.equal(baseline.find(x => x.id === 'v3')?.attribution, true);
});

test('the existing report list adds one platform link per Evaluation run', () => {
  const url = 'https://pre2.pyromind.ai/evaluation/runs/72';
  const attempt = { id: 'attempt-1', kind: 'checkpoint' as const, step: 32,
    attempt: 1, status: 'running', model: '', dataset: '', metrics: [], run_id: 72,
    platform_url: url, report_path: null, error: null };
  const node = { id: 'eval', title: 'Evaluation', type: 'eval', business_status: 'running',
    current_run_ids: [], report_version_ids: ['v2'], evaluation_attempts: [
      attempt, { ...attempt, id: 'duplicate' }, { ...attempt, id: 'pending', platform_url: null },
    ] };
  const links = stageReportLinks('p', node, '评测', [], []);
  assert.deepEqual(links.map(({ title, href }) => [title, href]), [
    ['评测报告', undefined], ['平台评测 · Checkpoint 32', url],
  ]);
});

test('Eval blockers include attempts without a platform link and clear after retry', () => {
  const reason = 'Eval 沙箱缺少 Playwright，无法验收评测报告。';
  const attempt = { id: 'attempt-1', kind: 'checkpoint' as const, step: 49,
    attempt: 1, status: 'waiting', model: 'checkpoint-49', dataset: '', metrics: [],
    run_id: null, platform_url: null, report_path: null, error: null, submission_blocker: reason };
  const node = { id: 'eval', title: 'Evaluation', type: 'eval', business_status: 'waiting', current_run_ids: [] };
  const attempts = [attempt, { ...attempt, id: 'attempt-2', step: 98, model: 'checkpoint-98' }];
  assert.deepEqual(evaluationSubmissionBlockers({ ...node, evaluation_attempts: attempts }), [{ reason, steps: [49, 98] }]);
  assert.deepEqual(evaluationSubmissionBlockers({ ...node, evaluation_attempts: [
    { ...attempt, id: 'retry', attempt: 2, status: 'running', submission_blocker: null }, ...attempts,
  ] }), [{ reason, steps: [98] }]);
});

test('checkpoint details distinguish the pilot gate from scoring and publication failures', () => {
  const node = { id: 'eval', title: 'Eval', type: 'eval', current_run_ids: [], business_status: 'running' };
  const first = { phase: 'preflight', stage: 'eval', training_run: 'train', step: null, attempt: 1,
    status: 'completed', started_at: 1, ended_at: 4 } as const;
  const waiting = { ...first, phase: 'pilot', step: 20, status: 'waiting', pilot_step: 10,
    started_at: 12, ended_at: null } as const;
  const attempt = { id: 'attempt', training_run_id: 'train', kind: 'checkpoint', step: 20, attempt: 1,
    status: 'waiting', model: 'model', dataset: 'data', metrics: [], run_id: null, platform_url: null, report_path: null,
    pilot_step: 10, error: 'awaiting_checkpoint_script_verification', submission_blocker: '等待首评' } as const;
  const current = { ...node, evaluation_attempts: [attempt], evaluation_progress: [waiting, first] };
  assert.deepEqual(evaluationSubmissionBlockers(current), []);
  assert.deepEqual(checkpointProgressRows(current).map(row => row.label), ['脚本预检完成', '等待第 10 步首评通过']);
  assert.equal(checkpointProgressLabel({ ...first, reason: 'preflight_worker_revalidated' }), '脚本预检完成 · 已复验原脚本');
  assert.equal(checkpointProgressLabel({ ...first, phase: 'merge', status: 'failed', reason: 'checkpoint_save' }), '检查点保存失败');
  assert.equal(checkpointProgressLabel({ ...first, phase: 'merge', status: 'failed', reason: 'model_preparation' }), '模型准备失败');
  assert.equal(checkpointProgressLabel({ ...first, reason: 'preflight_generation_retried' }), '脚本预检完成 · 已重试生成');
  assert.equal(checkpointProgressLabel({ ...first, status: 'running', reason: 'preflight_generation_retry' }), '评分脚本生成中断，正在重试');
  assert.equal(checkpointProgressLabel({ ...first, reason: 'preflight_repaired_1' }), '脚本预检完成 · 自动修复 1 次');
  assert.equal(checkpointProgressLabel({ ...first, reason: 'preflight_repair_1' }), '脚本预检完成');
  assert.equal(checkpointProgressLabel({ ...first, status: 'failed', reason: 'preflight_repair_exhausted' }),
    '自动修复 3 次后，脚本预检仍未通过');
  assert.equal(checkpointProgressLabel({ ...first, status: 'running', reason: 'preflight_repair_1' }), '首次校验未通过，正在自动修复（1/3）');
  assert.equal(checkpointProgressLabel({ ...first, status: 'running', reason: 'preflight_repair_3' }), '正在自动修复评分脚本（3/3）');
  assert.equal(checkpointProgressLabel({ ...waiting, phase: 'publish' }), '评分已核验 · 报告待发布');
  assert.equal(checkpointProgressLabel({ ...waiting, phase: 'publish', reason: 'ATIF not available' }), '评分已核验 · 等待平台轨迹文件');
  assert.equal(checkpointProgressLabel({ ...waiting, reason: 'checkpoint_script_repair_required' }), '首评失败，等待修复');
  assert.equal(checkpointProgressRows({ ...node, evaluation_progress: [waiting, {...waiting, training_run: 'other'}] }).length, 2);
  assert.equal(checkpointProgressLabel({ ...waiting, phase: 'capacity', reason: 'evaluation_capacity' }), '等待评测名额');
  assert.equal(checkpointProgressLabel({ ...waiting, phase: 'capacity', status: 'completed' }), '已获得评测名额');
  assert.equal(checkpointProgressLabel({ ...waiting, phase: 'submission', reason: 'gpu_unavailable' }), '等待评测 GPU');
  assert.deepEqual(checkpointProgressRows(node), []);
  assert.equal(checkpointProgressSummary(node), undefined);
  const merged = { ...first, phase: 'merge', step: 10 } as const;
  assert.deepEqual(checkpointProgressSummary({ ...node, evaluation_progress: [merged] }),
    {label:'模型合并完成', detail:'CK 10', status:'running'});
  assert.deepEqual(checkpointProgressSummary({
    ...node, evaluation_progress: [{ ...merged, phase: 'publish' }],
  }), {label:'报告已发布', detail:'1 份报告', status:'waiting'});
  assert.deepEqual(checkpointProgressSummary(current),
    {label:'等待第 10 步首评通过', detail:'CK 20', status:'waiting'});
  const ready = {...first, training_run:'new', started_at:30, ended_at:31};
  assert.deepEqual(checkpointProgressSummary({...current, evaluation_progress:[waiting,ready]}),
    {label:'脚本预检完成', detail:undefined, status:'waiting'});
});


test('the instant model selection requires the final run and its exact registered version', () => {
  const overview = {project_id:'p', plan_sequence:2};
  const node = {id:'eval', type:'eval', title:'Select', business_status:'succeeded',
    current_run_ids:['run'], report_version_ids:['r']};
  const model = '/workspace/board/checkpoint-396/merged';
  const comparison = {selected_step:396, selected_model:model, selected_checkpoint:'/workspace/board/checkpoint-396'};
  const run = {...overview, run_id:'run', role_id:'main', task_id:'select', stage_id:'eval', stage_snapshot:{kind:'eval'},
    state:'succeeded', report_state:'ready', report_evidence_key:'evidence', artifacts:[{artifact_id:'r'}],
    metrics:{checkpoint_comparison:comparison}, delivery_outputs:{model}};
  const snapshot = {project:overview, experiment_executions:[run]} as ConversationSnapshot;
  assert.deepEqual(registeredCheckpointSelection(snapshot, overview, node), {step:396, model, reportId:'r'});
  for (const suffix of ['?query=1', '#part', ':v1', ' ', '\u00a0file']) {
    const path = model + suffix;
    const invalid = {...run, delivery_outputs:{model:path}, metrics:{checkpoint_comparison:{...comparison, selected_model:path}}};
    const source = {...snapshot, experiment_executions:[invalid]} as ConversationSnapshot;
    assert.equal(registeredCheckpointSelection(source, overview, node), undefined, JSON.stringify(path));
  }
  for (const change of [
    {type:'train'}, {business_status:'waiting_analysis'}, {delivery_status:'registering' as const},
    {current_run_ids:['other']}, {report_version_ids:['new']}, {report_version_ids:['r','extra']},
    {analysis_report_version_ids:['analysis']},
  ]) assert.equal(registeredCheckpointSelection(snapshot, overview, {...node, ...change}), undefined);
  assert.equal(registeredCheckpointSelection(snapshot, {...overview, plan_sequence:1}, node), undefined);
  const retry = {...run, run_id:'retry', plan_attempt:2, state:'running'};
  const refreshing = {...snapshot, experiment_executions:[run, retry]} as ConversationSnapshot;
  assert.equal(registeredCheckpointSelection(refreshing, overview, node), undefined);
  for (const change of [
    {stage_id:'other'}, {project_id:'other'}, {state:'waiting_analysis'}, {report_state:'registering'},
    {role_id:'assistant'}, {report_evidence_key:''}, {artifacts:[]}, {delivery_outputs:{model:'/workspace/other'}},
    {metrics:{checkpoint_comparison:{...comparison, selected_step:0}}},
    {metrics:{checkpoint_comparison:{...comparison, selected_model:'/workspace/../other'}},
      delivery_outputs:{model:'/workspace/../other'}},
  ]) {
    const changed = {...snapshot, experiment_executions:[{...run, ...change}]} as ConversationSnapshot;
    assert.equal(registeredCheckpointSelection(changed, overview, node), undefined);
  }
});

test('only the verified comparison can promote a workspace model path into the report', () => {
  const model = '/workspace/board/checkpoint-396/merged';
  const execution = {run_id: 817, step: 396, model_path: model, training_run: 'train', checkpoint: '/workspace/board/checkpoint-396'};
  const winner = {attempt_id: 'a', step: 396, status: 'completed', model_path: model, checkpoint: execution.checkpoint,
    verified_execution: execution, metrics: {micro_f1: 0.7438645, num_samples: 225, private: 'hidden'}};
  const report = {attempt_ids: ['a'], selected_model: model, selected_step: 396, selected_checkpoint: winner.checkpoint,
    training_run: 'train', ranking_order: ['micro_f1'], reports: [winner], failed_steps: []};
  assert.deepEqual(checkpointSelection(report), {step: 396, model, runId: 817, scores: [
    {key: 'micro_f1', label: 'micro-F1', text: '74.39%'}, {key:'num_samples', label:'样本数', text:'225'},
  ]});
  for (const change of [
    {attempt_ids: []}, {selected_step: 330}, {selected_model:'/workspace/other'}, {failed_steps: [330]},
    {reports: [winner, winner]}, {reports: [{...winner, status: 'failed'}]}, {reports: [{...winner, verified_execution: null}]},
    {training_run: 'another'}, {reports: [null, 'malformed']}, {selected_checkpoint: '/workspace/other'},
  ]) assert.equal(checkpointSelection({...report, ...change}), undefined);
  for (const path of ['/workspace/../another', '/workspace//other', 'https://example.org', '/target-workspace/model']) {
    assert.equal(checkpointSelection({...report, selected_model: path, reports: [{...winner, model_path:path,
      verified_execution: {...execution, model_path:path}}]}), undefined);
  }
});

test('checkpoint selection preserves a zero metric and ignores unranked metadata', () => {
  const model = '/workspace/model';
  const report = {training_run: 'train', selected_step: 1, selected_model: model, selected_checkpoint: '/workspace/ck',
    failed_steps: [], attempt_ids:['a'], ranking_order:['score','absent'], reports:[{step:1, status:'completed',
      model_path:model, checkpoint:'/workspace/ck', attempt_id:'a', metrics: {score:0, secret:'hidden'},
      verified_execution: {run_id:1, step:1, model_path:model, checkpoint:'/workspace/ck', training_run:'train'}}]};
  assert.deepEqual(checkpointSelection(report)?.scores, [{key:'score', label:'score', text:'0'}]);
  const scores = checkpointSelection({...report, ranking_order:['-errors', 'group.a', '-group.b'],
    reports: [{ ...report.reports[0], metrics: { errors: 0, group: { a: 1, b: 3 }, 'group.b': 2 }}]})?.scores;
  assert.deepEqual(scores?.map(item => [item.key, item.text]), [['errors','0'],['group.a','1'],['group.b','2']]);
  assert.equal(checkpointSelection({summary:'Ordinary report'}), undefined);
});


test('Studio timings preserve partial receipts and stay separate from worker totals', () => {
  const event = { phase:'execution', status:'completed', attempt:1, stage:'eval', step:66, run_id:8,
    training_run:'train', started_at:1, ended_at:101 } as const;
  const times = { task: 99000, node_18: 71000, node_18_to_10: 1000, node_10: 24000 };
  const row = { ...event, platform_timings_ms: times };
  assert.deepEqual(checkpointExecutionParts(row), []);
  assert.deepEqual(checkpointStudioTiming(row)?.parts.map(p => p.ms), [71000, 1000, 24000]);
  assert.equal(checkpointStudioTiming(event), undefined);
  assert.equal(checkpointStudioTiming({ ...row, status: 'running' }), undefined);
  assert.equal(checkpointStudioTiming({ ...row, phase: 'publish' }), undefined);
  const all = { ...times, created_to_start: 4000, start_to_node_18: 3000, node_10_to_finish: 0 };
  const complete = checkpointStudioTiming({ ...event, platform_timings_ms: all });
  assert.equal(complete?.task, 99000);
  assert.equal(complete?.createdToStart, 4000);
  assert.deepEqual(complete?.parts.map(p => p.ms), [3000, 71000, 1000, 24000, 0]);
  for (const task of [0, -1, NaN, 99001, 99000.5, Infinity]) {
    assert.equal(checkpointStudioTiming({ ...event, platform_timings_ms: { ...all, task } }), undefined);
  }
});

test('execution costs require a complete numeric sample from a completed Run', () => {
  const event = { phase:'execution', status:'completed', attempt:1, stage:'eval', step:66,
    training_run:'train', started_at:1, ended_at:101 } as const;
  assert.deepEqual(checkpointExecutionParts(event), []);
  const valid = { ...event, execution_breakdown_ms: {
    submit_to_worker: 74000, inference: 21000, worker_other:250, worker_end_to_completion_observed:4750,
  } };
  assert.deepEqual(checkpointExecutionParts(valid).map(v => v.share), [.74, .21, .0025, .0475]);
  const withRead = (gap: number) => checkpointExecutionParts({
    ...valid, execution_breakdown_ms: { ...valid.execution_breakdown_ms, finish_to_observed: gap },
  });
  assert.deepEqual(withRead(1250).map(v => v.ms), [74000, 21000, 250, 3500, 1250]);
  assert.equal(withRead(0).length, 5);
  for (const gap of [4751, NaN, -1, Infinity, 1.2]) {
    assert.deepEqual(withRead(gap), checkpointExecutionParts(valid));
  }
  assert.equal(checkpointDuration(250), '250 毫秒');
  assert.equal(checkpointDuration(74000), '74.0 秒');
  for (const inference of [NaN, Infinity, -1]) {
    assert.deepEqual(checkpointExecutionParts({ ...event, execution_breakdown_ms: { ...valid.execution_breakdown_ms, inference } }), []);
  }
  assert.deepEqual(checkpointExecutionParts({ ...valid, phase:'publish' }), []);
  assert.deepEqual(checkpointExecutionParts({ ...valid, status:'running' }), []);
});
