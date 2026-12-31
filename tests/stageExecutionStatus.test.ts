import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { executionProgressLabel, type ExperimentExecution } from '../src/experimentExecutions.ts';
import { researchRounds, type PreparationView, type ProjectView } from '../src/preparation.ts';

const run: ExperimentExecution = {
  run_id: 'run1', project_id: 'project', plan_revision: null, task_id: 'task',
  stage_id: 'stage', task_name: 'Task', role_id: 'worker', state: 'waiting_platform',
  report_state: 'not_started', fingerprint: null, proposal: null, metrics: null,
  platform_task_id: 'platform-task', artifacts: [],
};

test('stage states distinguish platform waiting, analysis and delivery', () => {
  for (const [state, expected] of [
    ['waiting', '等待中'],
    ['running', '执行中'],
    ['waiting_platform', '等待平台结果'],
    ['waiting_receipt', '平台已成功 · 等待核验推理回执'],
    ['waiting_analysis', '结果已返回 · 等待分析与交付'],
    ['analyzing', '正在分析平台结果'],
    ['agent_completed', '本轮已结束 · 等待交付报告'],
    ['reported', '已交付报告'],
    ['cancel_requested', '取消中'],
    ['cancelled', '已取消'],
  ]) {
    assert.equal(executionProgressLabel({...run, state}), expected);
  }
  assert.equal(executionProgressLabel({...run, state: 'succeeded', report_state: 'not_started'}), '已完成');
  assert.equal(executionProgressLabel({...run, state: 'succeeded', report_state: 'registering'}), '执行已完成 · 正在登记产物');
  assert.equal(executionProgressLabel({...run, state: 'succeeded', report_state: 'registration_failed'}), '执行已完成 · 产物登记失败');
  assert.equal(executionProgressLabel({...run, state: 'succeeded', report_state: 'ready'}), '已交付报告');
  assert.equal(executionProgressLabel({...run, state: 'succeeded', report_state: 'queued'}), '执行已完成 · 正在生成报告');
  assert.equal(executionProgressLabel({...run, state: 'succeeded', report_state: 'failed'}), '已成功 · 报告失败');
});

test('research history separates reused stage IDs, attempts and reports from the active plan', async () => {
  const project = {project_id: 'project', plan_sequence: 19, plan: {
    stages: [{id: 'stage', name: '新训练', enabled: true}], edges: [],
  }} as ProjectView;
  const failed = {...run, run_id: 'first', plan_sequence: 18, plan_attempt: 1,
    stage_snapshot: {id: 'stage', name: '旧训练'}, state: 'failed', platform_task_id: '2831'};
  const retry = {...failed, run_id: 'retry', plan_attempt: 2, platform_task_id: '2839', state: 'succeeded',
    report_state: 'ready', artifacts: [{artifact_id: 'v474', name: 'report', uri: 'report', sha256: 'digest'}]};
  const current = {...run, run_id: 'active', plan_sequence: 19, platform_task_id: '2874'};
  const executions = [
    {...failed, stage_id: 'other', plan_sequence: 17, run_id: 'older'},
    failed, retry, current, {...run, run_id: 'legacy'},
    {...failed, project_id: 'unrelated', plan_sequence: 16, platform_task_id: 'foreign'},
  ];
  const {history} = researchRounds(project, executions);
  assert.deepEqual(history.map(([sequence]) => sequence), [18, 17, null]);
  assert.deepEqual(researchRounds(project, [run]).current, [run]);
  const preparation = {project_id: 'project', plan_history: [{plan_sequence: 18, plan: {
    goal: '首轮研发', stages: [{id: 'stage', name: '训练阶段', enabled: true}, {id: 'eval', name: '首次评测', enabled: true}],
    edges: [{source: 'stage', target: 'eval'}],
  }}]} as PreparationView;
  assert.equal(researchRounds(project, [], {...preparation, project_id: 'other'}).history.length, 0);
  const server = await createServer({server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {StageWorkspace, ResearchHistory} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const summary = {job_id: 'one', stage_id: 'stage', status: 'ready', run_ids: ['retry'],
      plan_sequence: 18, report_version_id: 'v475'};
    const analyses = [summary, {...summary, plan_sequence: 19, report_version_id: 'v485'},
      {...summary, run_ids: ['another'], report_version_id: 'v486'}];
    const snapshot = {project: {...project, plan_history: preparation.plan_history},
      experiment_executions: executions, stage_analyses: analyses, timeline: []};
    const workspace = (roundId: string) => renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot, roundId, onRoundChange() {}, onOpenRuntime() {},
    }));
    const active = workspace('');
    assert.match(active, /当前计划 V19/);
    assert.match(active, /value="plan-19" selected="">第2轮（当前）<\/option>/);
    assert.match(active, /调试与发布/);
    assert.doesNotMatch(active, /历史计划 V|历史轮次（|删除本轮数据/);
    assert.match(active, /<button[^>]*aria-haspopup="dialog"[^>]*>版本记录<\/button>/);
    assert.match(active, /1 个阶段/);
    assert.match(active, /Studio 任务 #2874/);
    assert.doesNotMatch(active, /旧训练|2831|2839|v474|v475|v485|foreign|执行历史/);
    const historical = workspace('plan-18');
    assert.match(historical, /历史计划 V18.*只读/);
    assert.match(historical, /训练阶段 的执行记录.*第 1 次.*已失败.*value="retry" selected="">第 2 次/);
    assert.match(historical, /Studio 任务 #2839/);
    assert.match(historical, /#echomind-report=v474/);
    assert.match(historical, /#echomind-report=v475[^>]*>阶段汇总/);
    assert.doesNotMatch(historical, /调试与发布|新训练|2874|v485|v486|foreign/);
    const waiting = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {
      project, experiment_executions: [failed, retry], timeline: [],
    }}));
    assert.match(waiting, /尚未执行/);
    assert.doesNotMatch(waiting, /旧训练|2839|报告已就绪/);
    const versions = (initialSequence: number) => renderToStaticMarkup(createElement(ResearchHistory, {
      history, analyses, initialSequence, activeSequence: 19, onClose() {},
    }));
    const older = versions(17);
    assert.match(older, /计划版本记录.*value="17" selected="">计划 V17/);
    assert.doesNotMatch(older, /2839|v474|v475/);
    const previous = versions(99);
    assert.match(previous, /计划版本记录.*value="18" selected="">计划 V18.*计划 V17.*未标注版本.*当前生效 V19/);
    assert.match(previous, /旧训练/);
    assert.match(previous, /第 1 次.*已失败.*#2831.*第 2 次.*#2839/);
    assert.match(previous, /#echomind-report=v474/);
    assert.match(previous, /#echomind-report=v475/);
    assert.doesNotMatch(previous, /调试与发布|新训练|2874|v485|v486|foreign/);
    const archived = renderToStaticMarkup(createElement(ResearchHistory, {
      history: researchRounds(project, executions, preparation).history, onClose: () => {},
    }));
    assert.match(archived, /首轮研发.*训练阶段 → 首次评测.*无执行记录/);
    assert.doesNotMatch(archived, /新训练|2874/);
  } finally { await server.close(); }
});

test('Dataset file details show label counts for a single class', async () => {
  const server = await createServer({
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom',
  });
  try {
    const {DatasetResultPanel} = await server.ssrLoadModule('/src/components/observations/DatasetResultPanel.tsx');
    const html = renderToStaticMarkup(createElement(DatasetResultPanel, {files: [{
      name: 'train', path: '/workspace/train.jsonl', size_bytes: 24, sample_count: 2,
      distributions: {label: {pass: 2}},
    }]})).replaceAll('<!-- -->', '');
    assert.match(html, /24 B/);
    assert.match(html, /2 条/);
    assert.match(html, /aria-label="label 样本分布"/);
    assert.match(html, /<th scope="row">pass<\/th><td>2<\/td>/);
  } finally {
    await server.close();
  }
});

test('current stage workspace displays blocked artifact delivery without old controls', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const html = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {
      conversation_id: 'chat',
      project: {project_id: 'project', plan: {goal: 'Workflow', stages: [{id: 'stage', name: 'Stage', enabled: true}], edges: []}},
      experiment_executions: [{...run, state: 'waiting_artifacts', report_state: 'failed',
        waiting_reason: "artifact 'val_data' is not readable: /workspace/val.jsonl"}],
      timeline: [],
    }}));
    assert.match(html, /产物登记失败/);
    assert.match(html, /role="alert"/);
    assert.match(html, /\/workspace\/val.jsonl/);
    assert.doesNotMatch(html, /仅重试报告|核对并绑定|后台工作队列/);

    const pendingStage = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {
      conversation_id: 'chat', timeline: [],
      project: {project_id: 'project', plan: {goal: 'Train', edges: [],
        stages: [{id: 'stage', name: 'Train', enabled: true}]}},
      experiment_executions: [{...run, task_name: '训练并合并', platform_task_id: '4446'}],
      external_tasks: [{task_id: '4446', kind: 'workflow_run', workflow_name: 'deeppcb-sft-plan4-a1', status: 'running'}],
    }}));
    assert.match(pendingStage, /训练并合并 · 等待平台结果.*Studio 任务 #4446/);
    assert.doesNotMatch(pendingStage, /deeppcb-sft-plan4-a1|ID #4446|workflow-id/);

    // Main-agent tool events can carry the same Studio task ID as the stage execution.
    const train = {...run, task_name: '训练并合并', role_id: 'main', platform_task_id: '1320',
      state: 'succeeded', report_state: 'registering'};
    const trainWorkspace = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: {conversation_id: 'chat', timeline: [],
        project: {project_id: 'project', plan: {goal: 'Train', edges: [],
          stages: [{id: 'stage', name: 'Train', enabled: true}]}},
        experiment_executions: [train]},
      events: [{kind: 'ActionEvent', id: 'inspect', task_id: '1320',
        tool_call: {name: 'inspect_workflow_task', arguments: {}}}], options: {},
    }));
    assert.match(trainWorkspace.split('</ol>')[0], /已完成/);
    assert.match(trainWorkspace, /正在登记产物/);
    assert.match(trainWorkspace, /Studio 任务 #1320/);
    assert.doesNotMatch(trainWorkspace, /任务执行详情|个步骤|inspect_workflow_task/);

    const {ObservationFormSection} = await server.ssrLoadModule('/src/components/observations/ObservationFormSection.tsx');
    const sidebar = renderToStaticMarkup(createElement(ObservationFormSection, {
      section: {id: 'report', label: 'Dataset', selection: 'analysis_version',
        blocks: [{type: 'status', subject: '数据准备', source: 'report'}]},
      node: {id: 'stage', type: 'dataset', business_status: 'succeeded', delivery_status: 'failed',
        delivery_error: 'invalid_report', current_run_ids: ['run1'], report_version_ids: []},
      status: 'failed', reports: [], bindings: [], configVersion: '1',
      projectId: 'project', client: {}, options: {},
    }));
    assert.match(sidebar, /产物登记失败/);
    assert.doesNotMatch(sidebar, /数据准备执行失败/);

    const trainReport = renderToStaticMarkup(createElement(ObservationFormSection, {
      section: {id: 'analysis', label: 'Train report', selection: 'analysis_version',
        blocks: [{type: 'summary'}, {type: 'metrics', source: 'analysis'}, {type: 'findings'}]},
      node: {id: 'stage', type: 'train', business_status: 'succeeded',
        current_run_ids: ['run1'], report_version_ids: ['v96']},
      status: 'succeeded', reports: [], bindings: [], configVersion: '1',
      projectId: 'project', client: {}, options: {},
      currentReport: {job_id: 'analysis', status: 'ready', result: {
        summary: '损失下降', findings: ['损失下降', '需要独立评测', '需要独立评测'],
        metrics: [{label: 'global_step', value: 72, unit: 'number'}],
      }},
    }));
    assert.match(trainReport, /class="observation-data-table" aria-label="指标"/);
    assert.match(trainReport, /<th scope="row">global_step<\/th><td>72<\/td>/);
    assert.match(trainReport, /训练报告汇总/);
    assert.doesNotMatch(trainReport, /训练结论|损失下降|需要独立评测/);

    const {ProjectExecutionQueue} = await server.ssrLoadModule('/src/components/ProjectExecutionQueue.tsx');
    const queue = renderToStaticMarkup(createElement(ProjectExecutionQueue, {snapshot: {
      project: {project_id: 'project', plan_sequence: 3, plan: {tasks: [{id: 'train', name: 'LoRA 训练'}]}},
      experiment_queue: [{task_id: 'project-continue:project:train', kind: 'project_continue'}],
    }}));
    assert.match(queue, /LoRA 训练/);
    assert.match(queue, /1 项排队中/);
    assert.match(queue, /aria-label="复制任务 ID：LoRA 训练"/);
    assert.doesNotMatch(queue, /project-continue:project:train/);

    const baseline = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {
      conversation_id: 'chat', status: 'paused',
      project: {project_id: 'project', plan_sequence: 3, plan: {
        stages: [{id: 'init', kind: 'init', name: 'Init', enabled: true},
          {id: 'dataset', kind: 'dataset', name: 'Dataset', enabled: true}],
        tasks: [{id: 'bench', kind: 'bench', stage_id: 'init', name: '基线评测'},
          {id: 'explain', kind: 'analysis', stage_id: 'init', name: '基线解读与 badcase 归因'}],
        edges: [{source: 'init', target: 'dataset'}],
      }},
      experiment_executions: [{...run, stage_id: 'init', task_id: 'bench', task_name: '基线评测',
        plan_sequence: 3, report_required: true, state: 'succeeded', report_state: 'ready'}],
      timeline: [{kind: 'notice', task_id: 'project-continue:2:project:explain'}],
    }}));
    assert.match(baseline, /repeat\(2, 360px\)/);
    assert.match(baseline, /基线评测 · 已交付报告/);
    assert.match(baseline, /基线解读与 badcase 归因<\/span><span[^>]*>已暂停/);
    assert.match(baseline, /aria-label="阶段 Init"[\s\S]*?基线解读与 badcase 归因[\s\S]*?aria-label="阶段 Dataset"/);
    assert.match(baseline, /Init → Dataset/);

    const model = {...run, role_id: 'main', task_id: 'model', task_name: '评测合并模型',
      state: 'needs_input', platform_task_id: '1272'};
    const analysis = {...run, role_id: 'main', run_id: 'run2', task_id: 'analysis', task_name: '评测结果分析',
      state: 'succeeded', platform_task_id: null};
    const snapshot = {conversation_id: 'chat', timeline: [],
      project: {project_id: 'project', plan: {goal: 'Evaluate', edges: [],
        stages: [{id: 'stage', name: 'Eval', enabled: true}],
        tasks: [model, analysis].map(r => ({id: r.task_id, stage_id: 'stage'}))}},
      experiment_executions: [model, analysis]};
    const evaluation = renderToStaticMarkup(createElement(StageWorkspace, {snapshot}));
    assert.match(evaluation.split('<select')[0], /执行受阻/);
    assert.match(evaluation, /评测结果分析 · 已完成/);
    assert.doesNotMatch(evaluation, /第 [12] 次/);
    const retry = {...model, run_id: 'retry', state: 'succeeded', platform_task_id: '1273'};
    const repaired = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: {...snapshot, experiment_executions: [model, analysis, retry]}}));
    assert.match(repaired, /第 2 次 · 评测合并模型 · 已完成/);
    assert.match(repaired, /Studio 任务 #1273/);
    assert.doesNotMatch(repaired.split('<select')[0], /执行受阻/);

    const delivered = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: {...snapshot, project: {...snapshot.project, plan: {
        ...snapshot.project.plan,
        tasks: [{id: 'model', stage_id: 'stage'}, {id: 'analysis', stage_id: 'stage', kind: 'analysis'}],
      }}, experiment_executions: [
        {...retry, plan_attempt: 2, report_required: true, report_state: 'ready'},
        {...analysis, state: 'queued'},
        {...model, plan_attempt: 1},
      ]}}));
    assert.match(delivered.split('<select')[0], /报告已交付 · 等待阶段分析/);
    assert.match(delivered, /已交付报告/);

    const reportStage = (reportState: string, artifacts: {artifact_id: string}[]) => renderToStaticMarkup(
      createElement(StageWorkspace, {snapshot: {...snapshot, project: {...snapshot.project, plan_sequence: 3,
        plan: {...snapshot.project.plan, tasks: [
          {id: 'model', stage_id: 'stage'}, {id: 'analysis', name: '候选对比', stage_id: 'stage', kind: 'analysis',
            outputs: [{name: 'comparison', kind: 'report'}]},
        ]}}, experiment_executions: [
          {...retry, plan_sequence: 3, report_required: true, report_state: 'ready', report_evidence_key: 'model'},
          {...analysis, plan_sequence: 3, report_required: true, report_state: reportState, artifacts},
        ]}}));
    for (const state of ['not_started', 'ready']) {
      const pending = reportStage(state, []);
      assert.match(pending, /候选对比<\/span><span[^>]*>待校验登记/);
      assert.match(pending, /报告已交付 · 等待阶段分析/);
    }
    const complete = reportStage('ready', [{artifact_id: 'comparison-version'}]);
    assert.match(complete, /候选对比<\/span><span[^>]*>报告已就绪/);
    assert.doesNotMatch(complete, /等待阶段分析/);
  } finally { await server.close(); }
});

test('superseded Eval stays historical and a report-only Eval shows completion', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const snapshot = {
      conversation_id: 'chat', timeline: [], status: 'idle',
      project: {project_id: 'project', plan_sequence: 3, superseded_task_ids: ['old'], plan: {
        stages: [{id: 'old', name: '旧评测', kind: 'eval', enabled: true},
          {id: 'report', name: '最终报告', kind: 'eval', enabled: true}], edges: [],
        tasks: [{id: 'old', stage_id: 'old', kind: 'model_eval', name: '旧评测'},
          {id: 'report', stage_id: 'report', kind: 'analysis', name: '已验证的比较报告', outputs: [{name: 'report', kind: 'report'}]}],
      }},
      experiment_executions: [
        {...run, task_id: 'old', stage_id: 'old', plan_sequence: 3, state: 'needs_input', waiting_reason: '原模型绑定失败'},
        {...run, run_id: 'report:1', task_id: 'report', task_name: '已验证的比较报告', stage_id: 'report',
          plan_sequence: 3, state: 'succeeded', report_state: 'ready', report_evidence_key: 'verified',
          artifacts: [{artifact_id: 'v277'}]},
      ],
    };
    const html = renderToStaticMarkup(createElement(StageWorkspace, {snapshot})).replaceAll('<!-- -->', '');
    assert.match(html, /已替代/);
    assert.match(html, /历史阻塞原因/);
    assert.match(html, /已验证的比较报告 · 执行已完成/);
    assert.doesNotMatch(html, /尚未执行/);
    const pending = renderToStaticMarkup(createElement(StageWorkspace, {snapshot: {...snapshot,
      experiment_executions: [snapshot.experiment_executions[0]]}}));
    assert.match(pending, /尚未执行/);
  } finally { await server.close(); }
});

test('Main Agent keeps current tools below sent progress and archives them after completion', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = {getItem: () => null};
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: storage});
  Object.defineProperty(globalThis, 'window', {configurable: true,
    value: {location: {search: '?userId=42', href: 'http://localhost:5173/?chat=echomind'},
      localStorage: storage, matchMedia: () => ({matches: false})}});
  try {
    const {ChatProvider} = await server.ssrLoadModule('/src/ChatContext.tsx');
    const {ProductPlanningChat} = await server.ssrLoadModule('/src/components/ProductPlanningChat.tsx');
    const operation = (name: string, status: string, started_seq: number) => ({
      kind: 'operation', category: 'tool', item_id: name, name, status, started_seq,
      execution: null, thought: [], arguments: {command: name === 'terminal' ? 'RUNNING_COMMAND' : 'READ_COMMAND'},
      output: [{type: 'text', text: name === 'terminal' ? 'RUNNING_LINE_1\nRUNNING_LINE_2' : 'READ_LINE_1\nREAD_LINE_2'}],
      details: null, task_id: 'project-start', run_id: 'main-run',
    });
    const initialSnapshot = {
      conversation_id: 'main', status: 'running', active_run_id: 'main-run', through_seq: 6, pending_inputs: [], pending_permissions: [],
      capabilities: {read_only: false},
      project: {project_id: 'project', cluster: 'cn-east-1', plan: {goal: 'Prepare images', tasks: [], edges: [],
        stages: [{id: 'dataset', kind: 'dataset', name: 'Dataset', enabled: true}]}},
      experiment_executions: [{...run, stage_id: 'dataset', state: 'queued', platform_task_id: null}],
      timeline: [{
        kind: 'message', item_id: 'progress-first', role: 'assistant', project_reply: 'progress',
        content: [{type: 'text', text: 'PUBLIC_PROGRESS_FIRST'}], started_seq: 1, status: 'completed', task_id: 'project-start',
      }, operation('read_file', 'completed', 2), {
        kind: 'message', item_id: 'progress-second', role: 'assistant', project_reply: 'progress',
        content: [{type: 'text', text: 'PUBLIC_PROGRESS_SECOND'}], started_seq: 3, status: 'completed', task_id: 'project-start',
      }, operation('terminal', 'running', 4), {
        kind: 'message', item_id: 'progress-third', role: 'assistant', project_reply: 'progress',
        content: [{type: 'text', text: 'PUBLIC_PROGRESS_THIRD'}], started_seq: 5, status: 'completed', task_id: 'project-start',
      }, {
        kind: 'message', item_id: 'private', role: 'assistant', content: [{type: 'text', text: 'PRIVATE_MODEL_REASONING'}],
        started_seq: 6, status: 'completed', task_id: 'project-start',
      }],
    };
    const render = (state: typeof initialSnapshot & {external_tasks?: {task_id: string; status: string}[]}) =>
      renderToStaticMarkup(createElement(ChatProvider, {initialSnapshot: state},
      createElement(ProductPlanningChat, {client: {}, chatClient: {}, title: 'EchoMind', storageNamespace: 'test'})))
      .replaceAll('<!-- -->', '');
    const html = render(initialSnapshot);
    const main = html.match(/<section aria-label="Main Agent 消息"[\s\S]*?<\/section>/)?.[0];
    assert.ok(main);
    assert.match(main, /PUBLIC_PROGRESS_FIRST.*read_file.*PUBLIC_PROGRESS_SECOND.*PUBLIC_PROGRESS_THIRD.*运行命令.*执行中/);
    assert.equal(main.match(/data-tool-running-indicator/g)?.length, 1);
    const header = (markup: string) => markup.match(/<header class="main-agent-header">(.*?)<\/header>/s)?.[1] ?? '';
    assert.match(header(main), /Main Agent.*暂停 Agent/);
    assert.doesNotMatch(header(main), /正在运行命令|正在调用工具|正在执行项目|execution-badge/);
    assert.doesNotMatch(main, /data-tool-activity/);
    assert.equal(main.match(/data-main-tools/g)?.length, 2);
    assert.equal(main.match(/aria-label="执行耗时 —"/g)?.length, 2);
    assert.doesNotMatch(main, /工具返回|RUNNING_COMMAND|READ_COMMAND|RUNNING_LINE_[12]|READ_LINE_[12]/);
    assert.doesNotMatch(html, /PRIVATE_MODEL_REASONING|ID #|Studio 任务 #|工具执行日志/);
    assert.match(html, /调试与发布/);

    const calling = render({...initialSnapshot, timeline: [operation('record_plan_task', 'running', 1)]});
    assert.doesNotMatch(header(calling), /正在调用工具|execution-badge/);
    assert.match(calling, /data-tool-running-indicator.*记录计划任务.*执行中/);
    const unknown = render({...initialSnapshot, timeline: [operation('unrecognized_action', 'running', 1)]});
    assert.match(unknown, /data-tool-running-indicator.*调用工具.*执行中/);

    const beforeTools = render({...initialSnapshot, timeline: []});
    assert.match(beforeTools, /role="status" aria-label="Main Agent 实时工具活动"[^>]*>.*data-tool-running-indicator.*title="正在执行项目…"/);
    assert.doesNotMatch(beforeTools, /暂无消息/);
    assert.doesNotMatch(header(beforeTools), /正在执行项目|execution-badge/);
    const platformWait = {...initialSnapshot, timeline: [], status: 'waiting_for_external_task'};
    const workflow = {task_id: '3821', kind: 'workflow_run', workflow_name: '商品属性识别 SFT 训练', status: 'running',
      submitted_at: '2026-12-29T02:00:02Z', updated_at: '2026-12-29T02:03:41Z'};
    const waiting = render({...platformWait, external_tasks: [workflow]});
    assert.match(waiting, /阶段工作台.*Main Agent 消息.*<header class="main-agent-header"><h2>Main Agent<\/h2>.*等待工作流结果.*<\/header>.*role="log".*workflow-status/s);
    assert.match(waiting, /等待工作流结果.*暂停 Agent.*工作流.*商品属性识别 SFT 训练.*ID #3821.*运行中.*提交 .*更新于 /);
    assert.doesNotMatch(waiting, /data-tool-running-indicator|项目任务运行中|Studio 任务/);
    const paused = {...platformWait, automatic_turns_suspended: true, external_tasks: [
      workflow, {task_id: '3822', status: 'pending'}, {task_id: 'old', status: 'failed'},
      {task_id: 'hidden', status: 'running', kind: 'historical_experience'},
    ]};
    const separate = render(paused);
    assert.match(separate, /已暂停.*继续执行.*ID #3821.*运行中.*ID #3822.*排队中/);
    assert.match(separate, /ID #old.*失败/);
    assert.doesNotMatch(separate, /#hidden|data-tool-running-indicator/);
    assert.match(render({...initialSnapshot, external_tasks: [workflow]}), /ID #3821.*运行中.*data-tool-running-indicator.*运行命令/);
    for (const [status, label] of [['succeeded', '已完成'], ['failed', '失败']]) {
      const result = render({...initialSnapshot, external_tasks: [{...workflow, status}]});
      assert.match(result, new RegExp('工作流.*ID #3821.*' + label + '.*运行命令'));
    }
    const failed = {...workflow, status: 'failed', error_summary: '训练资源不足'};
    assert.match(render({...platformWait, external_tasks: [failed]}), /ID #3821.*失败.*训练资源不足/);
    const submitted = render({...platformWait, external_tasks: [workflow], timeline: [
      {...operation('submit_workflow', 'completed', 4), started_at: '2026-12-29T02:00:00Z', completed_at: '2026-12-29T02:00:02Z'},
    ]});
    assert.match(submitted, /提交工作流.*执行耗时 2 s.*workflow-status/);
    // Only the individual tool duration is shown, never the turn duration.
    const timed = {
      ...platformWait, status: 'idle', active_run_id: null,
      run_timings: {'main-run': {started_at: '2026-12-29T01:59:55Z', completed_at: '2026-12-29T02:00:05Z'}},
    };
    for (const name of ['submit_workflow', 'terminal']) {
      const complete = render({...timed,
        external_tasks: [{...workflow, run_id: name === 'terminal' ? 'main-run' : 'request-id', status: 'succeeded'}],
        timeline: [{...operation(name, 'completed', 4), started_at: '2026-12-29T02:00:00Z',
          completed_at: '2026-12-29T02:00:02Z', details: name === 'terminal' ? null : {task_id: '3821'}}],
      });
      assert.match(complete, /workflow-status.*ID #3821.*已完成/);
      assert.match(complete, /执行耗时 2 s/);
      assert.doesNotMatch(complete, /本轮耗时|工具总耗时|data-tool-running-indicator/);
    }
    const card = submitted.match(/class="workflow-status"[^>]*>(.*?)<\/article>/s)?.[1];
    assert.ok(card);
    assert.match(card, /workflow-heading.*工作流.*商品属性识别 SFT 训练<\/span>.*ID #3821.*运行中.*提交 .*更新于 .*<\/div>/);
    assert.deepEqual([...card.matchAll(/<time dateTime="([^"]+)"/gi)].map(match => match[1]),
      [workflow.submitted_at, workflow.updated_at]);
    assert.match(separate, /ID #3822.*排队中.*提交 —.*更新于 —/);
    assert.match(card, /<span class="workflow-id">ID #3821<\/span>/);
    assert.doesNotMatch(card, /href=|打开 Studio/);
    assert.doesNotMatch(card, /<details|<summary|详情|所属阶段|收起/);
    assert.doesNotMatch(submitted, /data-tool-running-indicator|本轮耗时/);

    const settledTools = initialSnapshot.timeline.map(item => item.item_id === 'terminal' ? {...item, status: 'failed'} : item);
    const streaming = render({...initialSnapshot, timeline: settledTools.map(item =>
      item.item_id === 'progress-third' ? {...item, status: 'streaming'} : item)});
    assert.match(streaming, /PUBLIC_PROGRESS_THIRD.*运行命令.*失败.*data-tool-running-indicator.*正在执行项目…/);
    assert.doesNotMatch(streaming, /工具返回|RUNNING_LINE_[12]|READ_LINE_[12]/);
    const finishing = render({...initialSnapshot, timeline: settledTools});
    assert.match(finishing, /PUBLIC_PROGRESS_SECOND.*运行命令.*失败.*PUBLIC_PROGRESS_THIRD.*data-tool-running-indicator/);
    const finished = render({...initialSnapshot, status: 'finished', timeline: settledTools});
    const history = finished.match(/<section aria-label="Main Agent 消息"[\s\S]*?<\/section>/)?.[0];
    assert.ok(history);
    assert.match(history, /PUBLIC_PROGRESS_SECOND.*运行命令.*失败.*PUBLIC_PROGRESS_THIRD/);
    assert.doesNotMatch(history, /data-tool-running-indicator|正在运行命令/);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    await server.close();
  }
});
