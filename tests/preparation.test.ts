import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  canCreateProject, canRestartPreparation, managerChatEvents, preparationPlanStatus, projectAtRound,
  projectExecutionQueue, projectPlanRounds, stageOperations,
} from '../src/preparation.ts';
import type { ProjectSummary } from '../src/echomindContract.ts';
import type { ChatEvent, ConversationSnapshot, TimelineOperation } from '../src/types.ts';

const snapshot = {
  conversation_id: 'chat', status: 'idle', pending_permissions: [], pending_inputs: [], timeline: [],
  preparation: {
    phase: 'ready', revision: 2, review_pending: false,
    plan: {goal: 'Evaluate', resources: [], stages: [{id: 'eval', name: 'Eval', enabled: true}], tasks: [], edges: []},
    policy: {allowed_roles: ['eval'], workflow_nodes: [{id: 'eval', name: 'Eval', description: '', roles: ['eval'], tasks: []}]},
  },
} as unknown as ConversationSnapshot;

function multiRoundSnapshot(): ConversationSnapshot {
  const stages = [
    {id: 'init', kind: 'init', name: 'Initial baseline'},
    {id: 'train', kind: 'train', name: 'First training'},
    {id: 'eval', kind: 'eval', name: 'First evaluation'},
    {id: 'train2', kind: 'train', name: 'Second training'},
    {id: 'eval2', kind: 'eval', name: 'Second evaluation'},
    {id: 'repair', kind: 'eval', name: 'Second report repair'},
    {id: 'report', kind: 'eval', name: 'Second final report'},
    {id: 'dataset3', kind: 'dataset', name: 'Third dataset'},
    {id: 'train3', kind: 'train', name: 'Third training'},
    {id: 'eval3', kind: 'eval', name: 'Third evaluation'},
  ].map(stage => ({...stage, enabled: true, description: ''}));
  const extensions = [
    {extension_version: 1, approved: true, reason: 'Second experiment', added_stage_ids: ['train2', 'eval2'], added_task_ids: ['task-train2', 'task-eval2']},
    {extension_version: 2, approved: true, reason: 'Repair test delivery', source_task_id: 'task-eval2', added_stage_ids: ['repair'], added_task_ids: ['task-repair']},
    {extension_version: 3, approved: true, reason: 'Complete report', source_task_id: 'task-repair', added_stage_ids: ['report'], added_task_ids: ['task-report']},
    {extension_version: 4, approved: false, reason: 'Resample training data and evaluate on fixed test', added_stage_ids: ['dataset3', 'train3', 'eval3'], added_task_ids: ['task-dataset3', 'task-train3', 'task-eval3']},
  ];
  return {...snapshot, project: {
    project_id: 'project', plan_extension_version: 4, plan_extensions: extensions,
    plan: {goal: 'Iterative training', stages, edges: [],
      tasks: stages.map(stage => ({id: `task-${stage.id}`, name: `Task ${stage.name}`, stage_id: stage.id,
        description: '', kind: stage.kind === 'train' ? 'train_run' : stage.kind === 'dataset' ? 'clean_label' : 'model_eval',
        inputs: stage.id === 'dataset3' ? [{name: 'dataset', resource_id: 'dataset'}] : [], outputs: []})),
      resources: [{id: 'dataset', name: 'Fixed source data', storage_path: '/workspace/datasets/train.jsonl', description: ''}],
    },
  }} as unknown as ConversationSnapshot;
}

test('round grouping follows extensions and attaches report repairs to their originating round', () => {
  const project = multiRoundSnapshot().project!;
  assert.deepEqual(projectPlanRounds(project), [
    {id: 'initial', name: '第1轮', stageIds: ['init', 'train', 'eval']},
    {id: 'extension-1', name: '第2轮', stageIds: ['train2', 'eval2', 'repair', 'report']},
    {id: 'extension-4', name: '第3轮', stageIds: ['dataset3', 'train3', 'eval3']},
  ]);
  assert.equal(projectPlanRounds({...project, plan_extensions: undefined})[0].stageIds.length, 10);
});

test('later rounds display a confirmation card and default to the latest round instead of ten combined stages', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {PreparationPlanMessage} = await server.ssrLoadModule('/src/components/PreparationPlanMessage.tsx');
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const state = multiRoundSnapshot();
    const props = {snapshot: state, busy: false, onCreate() {}, onReview() {}};
    const card = renderToStaticMarkup(createElement(PreparationPlanMessage, props));
    assert.match(card, /追加轮次计划确认/);
    assert.match(card, /确认本轮计划并启动/);
    assert.match(card, /Third dataset/);
    assert.match(card, /\/workspace\/datasets\/train.jsonl/);
    assert.doesNotMatch(card, /First training|Second training|Second report repair/);
    const preparing = renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot: {...state, status: 'running'}}));
    assert.match(preparing, /disabled=""/);
    const workspace = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: state})).replaceAll('<!-- -->', '');
    assert.match(workspace, /<select aria-label="训练轮次"/);
    assert.match(workspace, /第1轮/);
    assert.match(workspace, /第2轮/);
    assert.match(workspace, /value="extension-4" selected="">第3轮（当前）<\/option>/);
    assert.match(workspace, /3 个阶段/);
    assert.match(workspace, /待用户确认/);
    assert.match(workspace, /Third training/);
    assert.doesNotMatch(workspace, /10 个阶段|First training|Second training|Second report repair/);
    const earlier = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: state, roundId: 'extension-1', onRoundChange() {}, onOpenRuntime() {},
    }));
    assert.match(earlier, /Second training.*Second report repair/);
    assert.doesNotMatch(earlier, /调试与发布|Third training/);
    const approved = {...state, project: {...state.project!, plan_extensions: state.project!.plan_extensions!.map(item => ({...item, approved: true}))}};
    assert.equal(renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot: approved})), '');
    // Verify active Project view renders the pending extension confirmation card when approved === false.
    const {readFileSync} = await import('node:fs');
    const planningChatSource = readFileSync(new URL('../src/components/ProductPlanningChat.tsx', import.meta.url), 'utf8');
    const activeBranch = planningChatSource.slice(0, planningChatSource.indexOf('aria-label="会话工作区"'));
    assert.match(activeBranch, /plan_extensions\?\.some\(item => item\.approved === false\)/);
    assert.match(activeBranch, /<PreparationPlanMessage/);
  } finally {
    await server.close();
  }
});

test('the project queue follows local dispatch priority and scopes pending platform tasks', () => {
  const queued = {
    ...snapshot,
    project: { project_id: 'p', plan_sequence: 2, plan: {
      tasks: [{id: 'init', name: '基线评测'}, {id: 'train', name: 'LoRA 训练'}],
    } },
    preparation: {...snapshot.preparation!, entry_task: {request_id: 'init'}},
    experiment_queue: [
      {task_id: 'req-01', kind: 'requirement', instruction: '核对划分比例\n保留完整明细'},
      {task_id: 'project-start:p', kind: 'project_start'},
      {task_id: 'project-continue:p:train', kind: 'project_continue'},
      {task_id: 'project-continue:2:p:train', kind: 'project_continue'},
      {task_id: 'project-continue:other:train', kind: 'project_continue'},
      {task_id: 'project-continue:2:other:train', kind: 'project_continue'},
      {task_id: 'chat-message:question', kind: 'chat_message'},
    ],
    external_tasks: [
      {task_id: 'studio-queue', status: 'pending', kind: 'workflow_run',
        correlation: {execution: {project_id: 'p', plan_sequence: 2, task_id: 'train'}}},
      {task_id: 'studio-running', status: 'running', kind: 'workflow_run'},
      {task_id: 'studio-paused', status: 'waiting', kind: 'workflow_run'},
      {task_id: 'studio-stale', status: 'pending', kind: 'workflow_run',
        correlation: {execution: {project_id: 'p', plan_sequence: 1, task_id: 'train'}}},
    ],
  } as ConversationSnapshot;
  assert.deepEqual(projectExecutionQueue(queued), [
    {id: 'project-continue:p:train', name: 'LoRA 训练'},
    {id: 'project-continue:2:p:train', name: 'LoRA 训练'},
    {id: 'req-01', name: '核对划分比例'},
    {id: 'project-start:p', name: '基线评测'},
    {id: 'studio-queue', name: 'LoRA 训练'},
  ]);
  assert.deepEqual(projectExecutionQueue({...queued, project: null}), []);
});

test('creation is offered only for the current ready draft after the turn ends', () => {
  assert.equal(canCreateProject(snapshot), true);
  assert.equal(canCreateProject({...snapshot, status: 'running'}), false);
  assert.equal(canCreateProject({...snapshot, experiment_queue: [{task_id: 'requirement:1', kind: 'requirement'}]}), false);
  assert.equal(canCreateProject({...snapshot, preparation: {...snapshot.preparation!, review_pending: true}}), false);
  assert.equal(canCreateProject({...snapshot, preparation: {...snapshot.preparation!, phase: 'collecting', plan: null}}), false);
  assert.equal(canCreateProject({...snapshot, pending_inputs: [{request_id: 'question', questions: []}]}), false);
});

test('only the idle writable development project can return to preparation', () => {
  const project = {project_id:'ab-cd', lifecycle:'development', conversation_id:'chat'} as ProjectSummary;
  const active = {
    ...snapshot, capabilities: {read_only:false}, project: {project_id:'abcd', plan_sequence:2},
    preparation: {...snapshot.preparation!, phase:'active', project_id:'abcd', restart_available:true},
    external_tasks: [{task_id:'previous',status:'stopped'}],
  } as ConversationSnapshot;
  assert.equal(canRestartPreparation(active, project), true);
  for (const restart_available of [undefined, false]) {
    assert.equal(canRestartPreparation({...active, preparation:{...active.preparation!,restart_available}}, project), false);
  }
  assert.equal(canRestartPreparation(active), false);
  assert.equal(canRestartPreparation(active, {...project, lifecycle:'frozen'}), false);
  assert.equal(canRestartPreparation(active, {...project, project_id:'other'}), false);
  assert.equal(canRestartPreparation(active, {...project, conversation_id:'other'}), false);
  assert.equal(canRestartPreparation({...active, preparation:{...active.preparation!,phase:'ready'}}, project), false);
  assert.equal(canRestartPreparation({...active, capabilities:{...active.capabilities,read_only:true}}, project), false);
  assert.equal(canRestartPreparation({...active, status:'running'}, project), false);
  assert.equal(canRestartPreparation({...active, pending_inputs:[{request_id:'confirm',questions:[]}]}, project), false);
  assert.equal(canRestartPreparation({...active, experiment_queue:[{task_id:'todo',kind:'requirement'}]}, project), false);
  for (const status of ['running','pending','waiting']) {
    assert.equal(canRestartPreparation({...active, external_tasks:[{task_id:'run',status}]}, project), false);
  }
  assert.equal(canRestartPreparation({...active, external_tasks:[{task_id:'run',status:'succeeded',resume_pending:true}]}, project), false);
  const run = {project_id:'abcd',plan_sequence:2,state:'waiting_analysis'} as import('../src/experimentExecutions.ts').ExperimentExecution;
  assert.equal(canRestartPreparation({...active, experiment_executions:[run]}, project), false);
  assert.equal(canRestartPreparation({...active, experiment_executions:[{...run,plan_sequence:1}]}, project), true);
  assert.equal(canRestartPreparation({...active, experiment_executions:[{...run,state:'needs_input'}]}, project), true);
});

test('stage projection uses business execution bindings and never the native run ID or role name', () => {
  const child = (project: string, stage: string, run: string) => ({kind: 'operation', category: 'subagent', item_id: run, run_id: 'native-shared-name', execution: {project_id: project, stage_id: stage, task_run_id: run, plan_sequence: 1}} as TimelineOperation);
  const state = {...snapshot, project: {project_id: 'project'} as ConversationSnapshot['project'], timeline: [child('project', 'init', 'business-one'), child('project', 'eval', 'business-two'), child('other', 'init', 'business-three')]};
  assert.deepEqual(stageOperations(state, 'init').map(item => item.execution?.task_run_id), ['business-one']);
});

test('preparation card and workspace render the current plan, creation and stage columns', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')}, server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {PreparationWelcome} = await server.ssrLoadModule('/src/components/PreparationWelcome.tsx');
    const {RestartPreparation} = await server.ssrLoadModule('/src/components/RestartPreparation.tsx');
    const restart = (canReuse: boolean) => renderToStaticMarkup(createElement(RestartPreparation, {canReuse, busy:false, onConfirm:async()=>{}}));
    assert.match(restart(true), /重新设计 Rubric/);
    assert.match(restart(true), /不会自动启动训练/);
    assert.match(restart(true), /checked=""[^>]*\/>任务或输出已变，重新评测/);
    assert.doesNotMatch(restart(true), /disabled=""/);
    assert.match(restart(false), /disabled=""[^>]*\/>仅调整评分，复用基模预测/);
    assert.match(restart(false), /返回准备阶段/);
    const welcome = renderToStaticMarkup(createElement(PreparationWelcome));
    assert.match(welcome, /收集信息/); assert.match(welcome, /审阅计划/); assert.match(welcome, /阶段执行/);
    const prep = {...snapshot, preparation: snapshot.preparation!};
    const {PreparationPlanMessage} = await server.ssrLoadModule('/src/components/PreparationPlanMessage.tsx');
    const {ChatPanel} = await server.ssrLoadModule('/src/components/ChatPanel.tsx');
    const props = {snapshot: prep, busy: false, onCreate: () => {}, onReview: () => {}};
    const planMessage = createElement(PreparationPlanMessage, props);
    const chat = renderToStaticMarkup(createElement(ChatPanel, {events: [], requestOptions: {}, status: 'idle'}, planMessage));
    assert.match(chat, /workflowPLAN/); assert.match(chat, /确认计划并启动/); assert.match(chat, /确认计划前/);
    assert.match(chat, /调整步骤与参数.*明确的限制和已审核的配置/);
    assert.doesNotMatch(chat, /准备 Checklist|信息收集进度|查看信息与依据/);
    assert.match(chat, /计划阶段 · 未启动/);
    const baseline = {run_id: 'original', task_id: '3232', status: 'completed' as const,
      sample_ids: [], failed_samples: 0, output_dir: '/init'};
    const revision = {...prep,
      project: {project_id: 'p', conversation_id: 'chat', plan_sequence: 1, creation_command_id: 'start',
        plan: prep.preparation.plan!, reward_bundle: {approval_id: 'approved-old'}, baseline},
      preparation: {...prep.preparation, project_id: 'p', reward_approval_id: 'approved-new',
        plan_history: [{plan_sequence: 1, plan: prep.preparation.plan!, replaced_in_round: true}],
        baseline: {...baseline, scoring: {task_id: '3248', status: 'completed' as const, reward_manifest_sha256: 'digest'}}}};
    assert.equal(preparationPlanStatus(revision), 'ready');
    const revised = renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot: revision}));
    assert.match(revised, /确认修订并继续/);
    assert.match(revised, /当前生效的 Reward.*approved-old/);
    assert.match(revised, /已批准待切换的 Reward.*approved-new/);
    assert.match(revised, /复用基模预测.*3232.*原预测重评分任务 3248/);
    const {BaselineSummary} = await server.ssrLoadModule('/src/components/observations/BaselineSummary.tsx');
    const initial = {...baseline, sample_count: 408, scoring:{...revision.preparation.baseline.scoring, run_id:'original', task_id:'3232'}};
    const summary = renderToStaticMarkup(createElement(BaselineSummary, {run:initial}));
    assert.match(summary, /共 408 条样本/);
    assert.match(summary, /基模评分 · 已完成/);
    assert.doesNotMatch(summary, /原预测重评分/);
    const sameRun = {...revision, preparation:{...revision.preparation, baseline:initial}};
    assert.doesNotMatch(renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot:sameRun})), /原预测重评分/);
    assert.equal(preparationPlanStatus({...revision, preparation: {...revision.preparation, phase: 'active'}}), null);
    assert.equal(preparationPlanStatus({...revision, project: {...revision.project, plan_sequence: 2}}), null);
    assert.equal(preparationPlanStatus({...revision, project: {...revision.project, project_id: 'other'}}), null);
    assert.equal(preparationPlanStatus({...revision, status: 'running'}), 'running');
    const stale = {...prep, preparation: {...prep.preparation, phase: 'planning' as const, review_pending: true}};
    const requiresReview = renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot: stale}));
    assert.match(requiresReview, /草稿需要重新核对/);
    assert.match(requiresReview, /重新核对计划/);
    assert.doesNotMatch(requiresReview, /确认计划并启动|等待本轮结束/);
    const running = renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot: {...stale, status: 'running'}}));
    assert.match(running, /正在核对草稿/);
    assert.doesNotMatch(running, /确认计划并启动|重新核对计划/);
    assert.equal(preparationPlanStatus({...stale, experiment_queue: [{task_id: 'supplement', kind: 'requirement'}]}), 'queued');
    assert.equal(preparationPlanStatus({...stale, automatic_turns_suspended: true}), 'paused');
    assert.equal(preparationPlanStatus({...stale, pending_inputs: [{request_id: 'question', questions: []}]}), 'input');
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const state = {...snapshot, project: {project_id: 'project', plan: {goal: 'Evaluate', resources: [], stages: [{id: 'init', name: 'Init', enabled: true}, {id: 'eval', name: 'Eval', enabled: true}], edges: [{source: 'init', target: 'eval'}]}}};
    const workspace = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: state, onOpenRuntime: () => {}}));
    assert.match(workspace.slice(0, workspace.indexOf('</header>')), /<button[^>]*>调试与发布<\/button>/);
    assert.match(workspace, /阶段 Init/); assert.match(workspace, /阶段 Eval/);
    assert.match(workspace, /<div role="region" aria-label="工作流阶段与执行详情" tabindex="0" class="stage-workspace-track/);
    assert.equal((workspace.match(/repeat\(2, 360px\)/g) ?? []).length, 2);
    assert.equal((workspace.match(/<ol aria-label="工作流阶段"/g) ?? []).length, 1);
    assert.doesNotMatch(workspace, /展开阶段状态|收起阶段状态|\shidden=""/);
    assert.doesNotMatch(workspace, /<details aria-label="子 Agent 运行"/);
    const queued = {
      kind: 'operation', category: 'subagent', item_id: 'unbound', name: 'search', started_seq: 1,
      status: 'running', output: [], thought: [], arguments: {},
      execution: { project_id: 'project', stage_id: 'eval', task_run_id: 'queued' },
      details: { subagent: { version: 1, role: 'search', task: 'Assigned search', status: 'queued' } },
    };
    const withQueue = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {...state, timeline: [queued]}}));
    assert.doesNotMatch(withQueue, /子 Agent 运行记录|Assigned search/);
    assert.match(workspace, /aria-label="工作流阶段依赖关系"/);
    assert.match(workspace, /<title>Init → Eval<\/title>/);
    assert.doesNotMatch(workspace, /Evaluate|<p[^>]*>Init → Eval<\/p>/);
    assert.doesNotMatch(workspace, /开始开发|重新开发/);
    const {WorkflowPlanPreview} = await server.ssrLoadModule('/src/components/WorkflowPlanPreview.tsx');
    const previewPlan = {...state.project.plan, resources: [{id: 'data', name: '验证集', uri: '/eval.jsonl'}], tasks: [{id: 'task-eval', stage_id: 'eval', name: '小样评测', description: '仅评测', inputs: [{name: 'dataset', resource_id: 'data'}], outputs: [{name: 'metrics.json', description: '真实指标'}]}]};
    const preview = renderToStaticMarkup(createElement(WorkflowPlanPreview, {plan: previewPlan, entryTaskId: 'task-eval'}));
    assert.match(preview, /首个启动任务/); assert.match(preview, /小样评测/); assert.match(preview, /metrics.json/);
    assert.match(preview.replaceAll('<!-- -->', ''), /输入 dataset ← 验证集/);
    const previousReader = {train_fields: {messages_field: 'messages'}, splits: {train: '/train.jsonl'}};
    const revisedPreview = renderToStaticMarkup(createElement(WorkflowPlanPreview, {
      plan: {...previewPlan, tasks: [{...previewPlan.tasks[0], training_data: {
        ...previousReader, message_media: 'top_level', collator_entry: 'reader.py:collate',
      }}]}, entryTaskId: 'task-eval', previousReader,
    }));
    assert.match(revisedPreview, /训练数据读取变更.*媒体映射：消息内嵌（inline） → 顶层字段（top_level）.*数据整理器：默认 → reader.py:collate.*查看任务与资源详情/);
    const initPlan = {...previewPlan, stages: [{id: 'baseline', kind: 'init', name: '自由标题', enabled: true}], tasks: [
      {...previewPlan.tasks[0], id: 'bench', stage_id: 'baseline', kind: 'bench'},
      {...previewPlan.tasks[0], id: 'analysis', stage_id: 'baseline', kind: 'analysis'},
    ], edges: []};
    const {WorkflowStageRow} = await server.ssrLoadModule('/src/components/WorkflowPlanPreview.tsx');
    const row = renderToStaticMarkup(createElement(WorkflowStageRow, {plan: initPlan, catalog: [{id: 'init', name: 'Init', roles: ['eval'], tasks: [{id: 'bench'}, {id: 'analysis'}]}]}));
    assert.equal((row.match(/data-stage-id=/g) ?? []).length, 1);
    assert.match(row, /Init/); assert.doesNotMatch(row, /自由标题|小样评测|metrics.json/);
    const runs = ['old', 'latest'].map((id, index) => ({run_id: id, stage_id: 'eval', task_name: `Eval ${id}`, state: index ? 'waiting_platform' : 'succeeded', report_state: 'not_started', artifacts: [], summary: index ? 'latest-run-detail' : 'old-run-detail'}));
    const history = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {...state, experiment_executions: runs}}));
    assert.match(history, /Eval 的执行记录/);
    assert.match(history, /等待平台/);
    assert.doesNotMatch(history, /任务与报告|latest-run-detail|old-run-detail/);
    const logTurns = ['execute', 'report'].map((phase, index) => ({
      kind: 'operation', category: 'subagent', item_id: phase, name: 'eval', started_seq: index + 1,
      status: 'completed', output: [], thought: [], arguments: {}, execution: {project_id: 'project', stage_id: 'eval', task_run_id: 'latest'},
      details: {subagent: {version: 1, phase, trace: {text: '内部执行日志'}}},
      activity: {truncated: false, items: [{
        kind: 'message', item_id: `message-${phase}`, started_seq: 1, role: 'assistant', status: 'completed',
        content: [{type: 'text', text: index ? '**报告已保存**' : '预测已完成'}],
      }, ...(index ? [] : [{
        kind: 'operation', item_id: 'tool-read', started_seq: 2, name: 'read', category: 'tool',
        status: 'completed', arguments: {path: '/eval.jsonl'}, output: [{type: 'text', text: '已读取四条数据'}], thought: [],
      }])]},
    }));
    const continuous = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {...state, experiment_executions: runs, timeline: logTurns}}));
    assert.doesNotMatch(continuous, /role="log"|子 Agent 会话|预测已完成|报告已保存|已读取四条数据|内部执行日志/);
    assert.match(continuous, /workflowPLAN · 阶段状态/);
    assert.match(continuous, /等待平台结果/);
    assert.doesNotMatch(continuous, /此前运行|第 2 轮|任务与报告/);
    const resumed = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {
      ...state,
      experiment_executions: [
        {...runs[0], state: 'reported', task_name: 'Recovered execution'},
        {...runs[1], state: 'failed', task_name: 'Failed launch'},
      ],
      timeline: [
        {...logTurns[0], activity: null, started_seq: 2},
        {...logTurns[1], started_seq: 1, completed_seq: 3, execution: {...logTurns[1].execution, task_run_id: 'old'}},
      ],
    }}));
    assert.match(resumed, /<option value="old" selected="">/);
    assert.match(resumed, /Recovered execution · 已完成/);
    assert.doesNotMatch(resumed, /子 Agent 会话|报告已保存|内部执行日志/);
    assert.match(resumed, /第 2 次 · Failed launch · 已失败/);
    const {ToolCallBlock} = await server.ssrLoadModule('/src/components/ToolCallBlock.tsx');
    const tool = renderToStaticMarkup(createElement(ToolCallBlock, {
      action: {tool_call: {name: 'inspect_resource', arguments: {uri: '/eval.jsonl'}}},
      observation: {observation: {content: 'preview text', to_llm_content: [{type: 'text', text: '4 rows; truncated'}]}},
      requestOptions: {},
    }));
    assert.match(tool, /inspect_resource/); assert.match(tool, /4 rows; truncated/);
  } finally {await server.close();}
});

test('manager chat omits both child actions and their paired observations', () => {
  const events = [{kind: 'ActionEvent', id: 'child', category: 'subagent'}, {kind: 'ObservationEvent', id: 'child-result', action_id: 'child'}, {kind: 'MessageEvent', id: 'manager'}, {kind: 'ActionEvent', id: 'manager-tool', category: 'tool'}] as ChatEvent[];
  assert.deepEqual(managerChatEvents(events).map(event => event.id), ['manager', 'manager-tool']);
});

test('task revisions stay in the same round and show revised training configuration for approval', async () => {
  const server = await createServer({server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const state = multiRoundSnapshot();
    state.project!.plan_extensions!.at(-1)!.approved = true;
    state.project!.plan_extensions!.push({extension_version: 5, approved: false, reason: 'Revise reader', added_stage_ids: [], added_task_ids: [], updated_task_ids: ['task-train3']});
    state.project!.plan.tasks!.find(task => task.id === 'task-train3')!.training_data = {
      splits: {train: '/workspace/studio/train_messages.jsonl'}, train_fields: {messages_field: 'messages'}, split_unit: 'record', allow_train_oversampling: true,
    };
    assert.equal(projectPlanRounds(state.project!).length, 3);
    const {PreparationPlanMessage} = await server.ssrLoadModule('/src/components/PreparationPlanMessage.tsx');
    const html = renderToStaticMarkup(createElement(PreparationPlanMessage, {snapshot: state, busy: false, onCreate() {}, onReview() {}})).replaceAll('<!-- -->', '');
    assert.match(html, /Third training/);
    assert.match(html, /train_messages.jsonl/);
    assert.match(html, /允许训练集重采样：是/);
    assert.doesNotMatch(html, /Third dataset|First training/);
  } finally { await server.close(); }
});

test('evaluation sidebar lists completion and pending tasks separately and offers round selection', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')}, server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const state = multiRoundSnapshot();
    const project = state.project!;
    project.plan.tasks!.push({...project.plan.tasks!.find(task => task.id === 'task-eval3')!, id: 'test3', name: 'Independent test'});
    state.experiment_executions = [{run_id: 'dev3', project_id: project.project_id, plan_sequence: project.plan_sequence,
      task_id: 'task-eval3', stage_id: 'eval3', state: 'succeeded', report_state: 'ready', role_id: 'main'}] as ConversationSnapshot['experiment_executions'];
    const {EvaluationTaskProgress, ProjectOverview} = await server.ssrLoadModule('/src/components/observations/ProjectOverview.tsx');
    const progress = renderToStaticMarkup(createElement(EvaluationTaskProgress, {snapshot: state, stageId: 'eval3'})).replaceAll('<!-- -->', '');
    assert.match(progress, /已交付报告/);
    assert.match(progress, /Independent test/);
    assert.match(progress, /待执行/);
    assert.doesNotMatch(progress, /First evaluation|Second report repair/);
    const overview = {snapshot: state, projectId: project.project_id, client: {}, options: {}, lineage: {view: 'research'}};
    const sidebar = renderToStaticMarkup(createElement(ProjectOverview, overview));
    assert.match(sidebar, /看板训练轮次/);
    assert.match(sidebar, /value="extension-4" selected=""/);
    for (const [workspaceRoundId, label] of [['', '第3轮'], ['extension-1', '第2轮']] as const) {
      const linked = renderToStaticMarkup(createElement(ProjectOverview, {...overview, workspaceRoundId}));
      assert.match(linked, /训练轮次/);
      assert.ok(linked.includes(label));
      assert.doesNotMatch(linked, /看板训练轮次/);
    }
  } finally {await server.close();}
});

test('an independent next plan requires confirmation while the approved Project remains visible', async () => {
  const server = await createServer({server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {PreparationPlanMessage} = await server.ssrLoadModule('/src/components/PreparationPlanMessage.tsx');
    const previous = snapshot.preparation!.plan!;
    const state = {...snapshot, project: {project_id: 'project', plan_sequence: 2, plan: previous},
      preparation: {...snapshot.preparation!, revision: 3, plan_history: [{plan_sequence: 2, plan: previous, entry_task: {request_id: 'old'}}],
        plan: {...previous, goal: 'Next experiment', stages: [{id: 'train3', name: 'Next training', kind: 'train', enabled: true}], tasks: [], edges: []}}} as unknown as ConversationSnapshot;
    assert.equal(canCreateProject(state), true);
    assert.equal(preparationPlanStatus(state), 'ready');
    const html = renderToStaticMarkup(createElement(PreparationPlanMessage, {snapshot: state, busy: false, onCreate() {}, onReview() {}}));
    assert.match(html, /Next training/);
    assert.match(html, /确认计划并启动/);
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const approved = {...state, project: {...state.project!, plan_sequence: 3, plan: state.preparation!.plan!},
      preparation: {...state.preparation!, phase: 'active' as const}, experiment_executions: [{run_id: 'old', stage_id: 'old-stage', stage_snapshot: {kind: 'train', name: 'Old training'}, task_id: 'old', project_id: 'project', plan_sequence: 2, state: 'succeeded'}]} as unknown as ConversationSnapshot;
    const workspace = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: approved}));
    assert.match(workspace, /Next training/);
    assert.doesNotMatch(workspace, /Old training/);

    assert.equal(canCreateProject({...state, status: 'running'}), false);
    const active = {...state, preparation: {...state.preparation!, phase: 'active' as const}};
    assert.equal(preparationPlanStatus(active), null);
    assert.equal(renderToStaticMarkup(createElement(PreparationPlanMessage, {snapshot: active, busy: false, onCreate() {}, onReview() {}})), '');
  } finally { await server.close(); }
});


test('archiving three extension rounds preserves their grouping beside a new iteration', async () => {
  const previous = {...multiRoundSnapshot().project!, plan_sequence: 3};
  const plan = {goal: 'Fourth GRPO preparation', resources: [], edges: [],
    stages: [{id: 'prepare4', kind: 'dataset', name: 'Fourth dataset', enabled: true, description: ''}],
    tasks: [{id: 'prepare-task4', stage_id: 'prepare4', name: 'Fourth preparation',
      kind: 'clean_label', inputs: [], outputs: [], description: ''}]};
  const project = {...previous, plan_sequence: 4, plan, plan_extensions: [],
    plan_extension_version: 0,
    plan_history: [{plan_sequence: 3, plan: previous.plan,
      plan_extensions: previous.plan_extensions, plan_extension_version: 4}]};
  const before = JSON.stringify(project);
  const rounds = projectPlanRounds(project);
  assert.deepEqual(rounds, [
    {id: 'plan-3', name: '第1轮', planSequence: 3, stageIds: ['init', 'train', 'eval']},
    {id: 'plan-3:extension-1', name: '第2轮', planSequence: 3, stageIds: ['train2', 'eval2', 'repair', 'report']},
    {id: 'plan-3:extension-4', name: '第3轮', planSequence: 3, stageIds: ['dataset3', 'train3', 'eval3']},
    {id: 'plan-4', name: '第4轮', planSequence: 4, stageIds: ['prepare4']},
  ]);
  assert.equal(JSON.stringify(project), before);
  assert.deepEqual(projectAtRound(project, 3).plan, previous.plan);

  // A later extension may reuse an extension number from an archived plan.
  const extended = {...project,
    plan: {...plan, stages: [...plan.stages,
      {id: 'train5', kind: 'train', name: 'Fifth training', enabled: true, description: ''}]},
    plan_extensions: [{extension_version: 1, approved: true, reason: 'Later experiment',
      added_stage_ids: ['train5'], added_task_ids: []}]};
  const later = projectPlanRounds(extended);
  assert.equal(later.length, 5);
  assert.equal(new Set(later.map(round => round.id)).size, 5);
  assert.deepEqual(later.slice(0, 4), rounds);
  assert.equal(later[4].name, '第5轮');

  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const {ProjectOverview} = await server.ssrLoadModule('/src/components/observations/ProjectOverview.tsx');
    const state = {...multiRoundSnapshot(), project};
    const html = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: state}));
    for (const round of rounds) assert.ok(html.includes(`value="${round.id}"`));
    assert.match(html, /value="plan-4" selected=""/);
    assert.match(html, /Fourth dataset/);
    assert.doesNotMatch(html, /data-stage-id="train2"|data-stage-id="train3"/);
    const historical = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: state, roundId: 'plan-3:extension-4', onRoundChange() {}, onOpenRuntime() {}}));
    assert.match(historical, /value="plan-3:extension-4" selected="">第3轮<\/option>/);
    assert.match(historical, /data-stage-id="train3"/);
    assert.doesNotMatch(historical, /调试与发布|data-stage-id="train2"|Fourth dataset|10 个阶段/);
    const sidebar = renderToStaticMarkup(createElement(ProjectOverview, {snapshot: state,
      projectId: project.project_id, client: {}, options: {}, lineage: {view: 'research'}}));
    for (const round of rounds) assert.ok(sidebar.includes(`value="${round.id}"`));
    assert.match(sidebar, /value="plan-4" selected=""/);
  } finally {await server.close();}
});

test('preparation and its following training plan stay in one round with separate records', async () => {
  const previous = {...multiRoundSnapshot().project!, plan_sequence: 3};
  const prepare = {goal: 'Prepare next training', resources: [], edges: [], tasks: [], stages: [
    {id: 'prepare4', kind: 'dataset', name: 'Prepared dataset', enabled: true, description: ''},
    {id: 'deferred-train4', kind: 'train', name: 'Deferred train', enabled: false, placeholder: true, description: ''},
    {id: 'deferred-eval4', kind: 'eval', name: 'Deferred eval', enabled: false, placeholder: true, description: ''},
  ]};
  const train = {goal: 'Execute prepared training', resources: [], edges: [], stages: [
    {id: 'gate4', kind: 'dataset', name: 'Training preflight', enabled: true, description: ''},
    {id: 'train4', kind: 'train', name: 'Fourth GRPO', enabled: true, description: ''},
    {id: 'eval4', kind: 'eval', name: 'Fourth evaluation', enabled: true, description: ''},
  ], tasks: [{id: 'task-train4', stage_id: 'train4', name: 'Fourth training task', kind: 'train_run', inputs: [], outputs: [], description: ''}]};
  const history = [
    {plan_sequence: 3, plan: previous.plan, plan_extensions: previous.plan_extensions, plan_extension_version: 4},
    {plan_sequence: 4, plan: prepare},
  ];
  const project = {...previous, plan_sequence: 5, plan: train,
    plan_extensions: [], plan_extension_version: 0, plan_history: history};
  const original = JSON.stringify(project);
  const rounds = projectPlanRounds(project);
  assert.deepEqual(rounds.map(round => round.name), ['第1轮', '第2轮', '第3轮', '第4轮']);
  assert.deepEqual(rounds.at(-1), {id: 'plan-4', name: '第4轮', planSequence: 5,
    stageIds: ['gate4', 'train4', 'eval4'], preparation: {planSequence: 4, stageIds: ['prepare4']}});
  assert.equal(JSON.stringify(project), original);
  assert.deepEqual(projectAtRound(project, 4).plan, prepare);
  assert.deepEqual(projectAtRound(project, 5).plan, train);
  const following = {...project, plan_sequence: 6, plan_history: [...history, {plan_sequence: 5, plan: train}]};
  assert.deepEqual(projectPlanRounds(following).map(round => round.name), ['第1轮', '第2轮', '第3轮', '第4轮', '第5轮']);
  assert.equal(projectPlanRounds(following)[3].preparation?.planSequence, 4);
  const extension = {...project, plan: {...train, stages: [...train.stages,
    {id: 'next-train', kind: 'train', name: 'New experiment', enabled: true, description: ''}]},
    plan_extensions: [{extension_version: 1, approved: true, reason: 'New training experiment',
      added_stage_ids: ['next-train'], added_task_ids: []}]};
  assert.equal(projectPlanRounds(extension).at(-1)?.name, '第5轮');
  const noPlaceholder = {...project, plan_history: [history[0],
    {plan_sequence: 4, plan: {...prepare, stages: [prepare.stages[0]]}}]};
  assert.equal(projectPlanRounds(noPlaceholder).length, 5);

  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const {ProjectOverview} = await server.ssrLoadModule('/src/components/observations/ProjectOverview.tsx');
    const state = {...multiRoundSnapshot(), project, experiment_executions: [
      {run_id: 'export4', project_id: project.project_id, stage_id: 'prepare4', task_id: 'export', plan_sequence: 4,
        state: 'succeeded', task_name: 'Verified export', report_state: 'ready', platform_task_id: '2979'},
      {run_id: 'export3', project_id: project.project_id, stage_id: 'prepare4', task_id: 'export', plan_sequence: 3,
        state: 'failed', task_name: 'Unrelated export', platform_task_id: '888'},
    ]};
    const workspace = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: state}));
    assert.match(workspace, /value="plan-4" selected="">第4轮（当前）<\/option>/);
    assert.match(workspace, /当前计划 V5/);
    assert.match(workspace, /<button[^>]*>版本记录<\/button>/);
    assert.doesNotMatch(workspace, /第5轮|历史计划 V|历史轮次（/);
    assert.doesNotMatch(workspace, /计划记录|版本 5|Deferred train|Deferred eval|Unrelated export|#888|data-stage-id="train3"/);
    assert.match(workspace, /Prepared dataset/);
    assert.match(workspace, /Verified export · 已完成/);
    assert.match(workspace, /#2979/);
    assert.match(workspace, /Training preflight/);
    assert.match(workspace, /Fourth GRPO/);
    assert.match(workspace, /Fourth evaluation/);
    const direct = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: {...state, project: {...project, plan: {...train, stages: train.stages.slice(1)}}}}));
    assert.match(direct, /3 个阶段/);
    assert.match(direct, /Verified export · 已完成/);
    assert.doesNotMatch(direct, /Training preflight|#888/);
    const reusedId = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: {...state, project: {...project, plan: {...train, stages: [
        {...train.stages[0], id: 'prepare4'}, ...train.stages.slice(1)]}}}}));
    assert.equal(reusedId.split('#2979').length - 1, 1);
    assert.match(reusedId, /aria-label="阶段 Training preflight"[^>]*><p[^>]*>尚未执行/);
    const historical = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: {...state, project: projectAtRound(project, 4)}}));
    assert.match(historical, /Prepared dataset/);
    assert.doesNotMatch(historical, /Fourth GRPO/);
    const sidebar = renderToStaticMarkup(createElement(ProjectOverview, {snapshot: state,
      projectId: project.project_id, client: {}, options: {}, lineage: {view: 'research'}}));
    assert.match(sidebar, /value="plan-4" selected=""/);
    assert.doesNotMatch(sidebar, /第5轮/);
    assert.doesNotMatch(sidebar, /计划记录|版本 5/);

    // Several training rounds share one legacy plan; a later plan was revised within round four.
    const revised = {...state, project: {...project, plan_sequence: 7, plan_history: [
      ...history, {plan_sequence: 5, plan: train, replaced_in_round: true},
    ]}};
    const roundId = 'plan-3:extension-1';
    const second = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: revised, roundId, onRoundChange() {}, cleanup: {}, onOpenRuntime() {},
    }));
    const panel = renderToStaticMarkup(createElement(ProjectOverview, {snapshot: revised, workspaceRoundId: roundId,
      projectId: project.project_id, client: {}, options: {}, lineage: {view: 'research'}}));
    assert.match(panel, /训练轮次.*第2轮/);
    assert.doesNotMatch(panel, /看板训练轮次|第5轮|历史轮次（|计划 V[3457]/);
    assert.match(second, /value="plan-3:extension-1" selected="">第2轮/);
    assert.match(second, /历史计划 V3.*只读.*版本记录/);
    assert.match(second, /研发第2轮更多操作.*删除本轮数据/);
    assert.match(second, /data-stage-id="train2"/);
    assert.doesNotMatch(second, /调试与发布|第5轮|历史轮次（|data-stage-id="train3"|Fourth GRPO|Verified export/);
    const {ResearchHistory} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const {researchRounds} = await server.ssrLoadModule('/src/preparation.ts');
    const revisions = renderToStaticMarkup(createElement(ResearchHistory, {
      history: researchRounds(revised.project, revised.experiment_executions).history,
      activeSequence: 7, selectedSequence: 3, onClose() {},
    }));
    assert.match(revisions, /计划 V5 · 已替换.*计划 V4.*value="3" selected="">计划 V3.*当前生效 V7/);
    assert.doesNotMatch(revisions, /计划 V6|删除本轮数据/);
  } finally {await server.close();}
});
