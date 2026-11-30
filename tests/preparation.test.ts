import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { canCreateProject, managerChatEvents, preparationPlanStatus, projectExecutionQueue, stageOperations } from '../src/preparation.ts';
import type { ChatEvent, ConversationSnapshot, TimelineOperation } from '../src/types.ts';

const snapshot = {
  conversation_id: 'chat', status: 'idle', pending_permissions: [], pending_inputs: [], timeline: [],
  preparation: {
    phase: 'ready', revision: 2, review_pending: false,
    plan: {goal: 'Evaluate', resources: [], stages: [{id: 'eval', name: 'Eval', enabled: true}], tasks: [], edges: []},
    policy: {allowed_roles: ['eval'], workflow_nodes: [{id: 'eval', name: 'Eval', description: '', roles: ['eval'], tasks: []}]},
  },
} as unknown as ConversationSnapshot;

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

test('stage projection uses business execution bindings and never the native run ID or role name', () => {
  const child = (project: string, stage: string, run: string) => ({kind: 'operation', category: 'subagent', item_id: run, run_id: 'native-shared-name', execution: {project_id: project, stage_id: stage, task_run_id: run, plan_sequence: 1}} as TimelineOperation);
  const state = {...snapshot, project: {project_id: 'project'} as ConversationSnapshot['project'], timeline: [child('project', 'init', 'business-one'), child('project', 'eval', 'business-two'), child('other', 'init', 'business-three')]};
  assert.deepEqual(stageOperations(state, 'init').map(item => item.execution?.task_run_id), ['business-one']);
});

test('preparation card and workspace render the current plan, creation and stage columns', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')}, server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {PreparationWelcome} = await server.ssrLoadModule('/src/components/PreparationWelcome.tsx');
    const welcome = renderToStaticMarkup(createElement(PreparationWelcome));
    assert.match(welcome, /收集信息/); assert.match(welcome, /审阅计划/); assert.match(welcome, /阶段执行/);
    const prep = {...snapshot, preparation: snapshot.preparation!};
    const {PreparationPlanMessage} = await server.ssrLoadModule('/src/components/PreparationPlanMessage.tsx');
    const {ChatPanel} = await server.ssrLoadModule('/src/components/ChatPanel.tsx');
    const props = {snapshot: prep, busy: false, onCreate: () => {}, onReview: () => {}};
    const planMessage = createElement(PreparationPlanMessage, props);
    const chat = renderToStaticMarkup(createElement(ChatPanel, {events: [], requestOptions: {}, status: 'idle'}, planMessage));
    assert.match(chat, /workflowPLAN/); assert.match(chat, /创建并启动/); assert.match(chat, /尚未创建 Project/);
    assert.doesNotMatch(chat, /准备 Checklist|信息收集进度|查看信息与依据/);
    assert.match(chat, /计划阶段 · 未启动/);
    const stale = {...prep, preparation: {...prep.preparation, phase: 'planning' as const, review_pending: true}};
    const requiresReview = renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot: stale}));
    assert.match(requiresReview, /草稿需要重新核对/);
    assert.match(requiresReview, /重新核对计划/);
    assert.doesNotMatch(requiresReview, /创建并启动|等待本轮结束/);
    const running = renderToStaticMarkup(createElement(PreparationPlanMessage, {...props, snapshot: {...stale, status: 'running'}}));
    assert.match(running, /正在核对草稿/);
    assert.doesNotMatch(running, /创建并启动|重新核对计划/);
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
