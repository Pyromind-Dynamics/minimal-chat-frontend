import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { dashboardQueryString, sameDashboardScope, type DashboardContext, type DashboardTemplate } from '../src/dashboardContract.ts';
import { dashboardAuthoringPrompt } from '../src/dashboardAuthoring.ts';

const context: DashboardContext = {
  project_id:'project-a', conversation_id:'chat-a', project_node_id:'train-a', phase:'research', stage_type:'train', run_id:'run-a',
  config_version:'cfg-1', metrics:[{key:'custom/score', title:'评分', unit:'number', axis:'log_step', axis_key:null}],
  capabilities:['getTask','getMetrics','getReport'], execution_status:'running', report_ready:false,
};

test('dashboard query preserves selected attempts and cannot include arbitrary caller fields', () => {
  const query = dashboardQueryString({project_node_id:'node/a', run_id:'run/b', graph_run_id:'graph/a', report_version_id:'version/1', stage_run_id:'attempt/1', candidate_id:'checkpoint/1'});
  const params = new URLSearchParams(query);
  assert.equal(params.get('project_node_id'), 'node/a');
  assert.equal(params.get('stage_run_id'), 'attempt/1');
  assert.equal(params.get('candidate_id'), 'checkpoint/1');
  assert.equal(params.size, 6);
  assert.equal(sameDashboardScope(context, {...context, execution_status:'succeeded', report_ready:true}), true);
  assert.equal(sameDashboardScope(context, {...context, run_id:'run-b'}), false);
  assert.equal(sameDashboardScope(context, {...context, config_version:'cfg-2'}), false);
  assert.equal(sameDashboardScope({...context, analysis_job_id:'analysis-a'}, {...context, analysis_job_id:'analysis-b'}), false);
  assert.equal(sameDashboardScope({...context, candidate_id:'candidate-a'}, {...context, candidate_id:'candidate-b'}), false);
  assert.equal(sameDashboardScope(context, {...context, metrics:[{...context.metrics[0], axis:'time'}]}), false);
});

test('host delivery retry and dashboard authoring remain independent of template content', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {ArtifactDeliveryNotice} = await server.ssrLoadModule('/src/components/observations/ObservationFormSection.tsx');
    const {DashboardAuthoringAction, StageDashboardSlot} = await server.ssrLoadModule('/src/components/observations/StageDashboardFrame.tsx');
    const html = renderToStaticMarkup(createElement(ArtifactDeliveryNotice, {
      node:{id:'dataset', delivery_status:'failed', delivery_error:'invalid_output', delivery_error_field:'train_jsonl'},
      projectId:'project-a', client:{}, options:{},
    }));
    assert.match(html, /产物登记失败/);
    assert.match(html, /train_jsonl/);
    assert.match(html, /重试登记/);
    assert.doesNotMatch(html, /正在读取报告|iframe/);
    const disabled = renderToStaticMarkup(createElement(DashboardAuthoringAction, {
      onRequest:async () => false, revision:true, disabledReason:'请先处理当前对话的待授权操作。',
    }));
    assert.match(disabled, /disabled=""/);
    assert.match(disabled, /修订看板/);
    assert.match(disabled, /<details class="rsi-dashboard-authoring">/);
    assert.match(disabled, /<summary[^>]*>看板调整<\/summary>/);
    assert.match(disabled, /待授权操作/);
    const loading = renderToStaticMarkup(createElement(StageDashboardSlot, {
      projectId:'project-a', client:{}, query:{project_node_id:'dataset'}, options:{}, automaticGeneration:true,
      onRequestDashboard:async () => assert.fail('模板查询不应触发生成请求'),
    }, createElement('button', {}, '保留原始报告入口')));
    assert.match(loading, /正在读取节点看板/);
    assert.match(loading, /保留原始报告入口/);
    assert.match(loading, /看板随研发流程自动生成/);
    assert.match(loading, /重新生成看板/);
    assert.ok(loading.indexOf('保留原始报告入口') < loading.indexOf('看板调整'));
    assert.doesNotMatch(loading, /让 Agent 生成看板|details[^>]+ open/);
    const prompt = dashboardAuthoringPrompt('project-a', {project_node_id:'dataset', analysis_job_id:'analysis-a'});
    assert.match(prompt, /inspect_dashboard/);
    assert.match(prompt, /register_dashboard/);
    assert.match(prompt, /"analysis_job_id":"analysis-a"/);
    assert.match(prompt, /不提交或重跑 Dataset、Train、Eval/);
    assert.doesNotMatch(prompt, /project_id=/);
  } finally {await server.close();}
});

test('context-bound reader rejects identity overrides and preserves real metric pages', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {createDashboardReader} = await server.ssrLoadModule('/src/dashboardHostSdk.ts');
    const calls: unknown[][] = [];
    const page = {project_id:'project-a', project_node_id:'train-a', run_id:'run-a', config_version:'cfg-1',
      points:[{key:'custom/score', value:0, source_point_id:'p-1'}], next_cursor:'opaque+=/', truncated:true, gap:false, observation_status:'available'};
    const controller = new AbortController();
    const read = createDashboardReader({client:{
      dashboardSeries: async (...args:unknown[]) => {calls.push(args); return page;},
      dashboardState: async () => ({context:{...context, execution_status:'succeeded', report_ready:true}}),
    }, projectId:'project-a', query:{project_node_id:'train-a'}, context, options:{}, signal:controller.signal});
    assert.equal(await read('getMetrics', {keys:['custom/score'], cursor:'opaque+=/'}), page);
    assert.equal((calls[0][2] as {cursor:string}).cursor, 'opaque+=/');
    assert.equal((calls[0][2] as {keys:string[]}).keys[0], 'custom/score');
    assert.equal((calls[0][1] as {run_id:string}).run_id, 'run-a');
    const signal = calls[0][4] as AbortSignal;
    controller.abort(); assert.equal(signal.aborted, true);
    for (const method of ['getTask', 'getMetrics', 'getReport']) {
      await assert.rejects(read(method, {run_id:'other-run'}), /当前执行绑定/);
    }
    await assert.rejects(read('getMetrics', {keys:['not-configured']}), /已配置/);
    await assert.rejects(read('getSamples', {}), /暂不提供/);
  } finally {await server.close();}
});

test('research history keeps its selector and never falls back to the current native report', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {ResearchStageDashboard} = await server.ssrLoadModule('/src/components/observations/ResearchStageDashboard.tsx');
    const props = {node:{id:'train-a', type:'train', current_run_ids:['current-run'], report_version_ids:['current-report']},
      bindings:[{run_id:'old-run', task_id:'old-task'}], reports:[], client:{}, projectId:'project-a', options:{}, visible:true,
      onRequestDashboard:async () => true};
    const history = renderToStaticMarkup(createElement(ResearchStageDashboard, props, createElement('p', {}, '当前原生训练报告')));
    assert.match(history, /执行／报告/);
    assert.match(history, /old-task/);
    assert.match(history, /此历史执行动态看板不可用/);
    assert.match(history, /disabled=""/);
    assert.doesNotMatch(history, /当前原生训练报告|看板随研发流程自动生成/);
    const current = renderToStaticMarkup(createElement(ResearchStageDashboard, {
      ...props, bindings:[{run_id:'current-run', task_id:'current-task'}],
    }, createElement('p', {}, '当前原生训练报告')));
    assert.match(current, /执行／报告/);
    assert.match(current, /当前原生训练报告/);
    assert.match(current, /看板随研发流程自动生成/);
    assert.doesNotMatch(current, /此历史执行动态看板不可用/);
  } finally {await server.close();}
});

test('reader detects changed task scope and media routing uses registered identifiers', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {createDashboardReader, dashboardMediaBase} = await server.ssrLoadModule('/src/dashboardHostSdk.ts');
    const read = createDashboardReader({client:{dashboardState:async () => ({context:{...context, run_id:'another'}})},
      projectId:context.project_id, query:{project_node_id:context.project_node_id}, context, options:{}, signal:new AbortController().signal});
    await assert.rejects(read('getTask', {}), /绑定已变化/);
    assert.equal(dashboardMediaBase({...context, phase:'flywheel', candidate_id:'candidate/a'}), '/api/echomind/projects/project-a/model-reports/candidate%2Fa');
    assert.equal(dashboardMediaBase({...context, conversation_id:'chat/a', evaluation_run_id:'eval/a'}), '/api/v2/pyromind/conversations/chat%2Fa/evaluation-runs/eval%2Fa');
    assert.throws(() => dashboardMediaBase(context), /未登记/);
  } finally {await server.close();}
});

test('injected context escapes script delimiters while the original template stays reusable', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {dashboardDocument} = await server.ssrLoadModule('/src/dashboardDocument.ts');
    const template = {id:'template-1', sdk_version:'rsi-html-v1', project_node_id:'train-a', sha256:'digest', html:'<!doctype html><html><head></head><body><script>pyromind.getTask()</script></body></html>'};
    const html: string = dashboardDocument(template, {...context, project_id:'</script><script>alert(1)</script>'});
    assert.ok(html.includes('\\u003c/script>'));
    assert.ok(html.includes('window'));
    assert.equal((html.match(/<script>/g) ?? []).length, 2);
    assert.equal(html.includes('Authorization'), false);
    assert.equal(html.includes('requestScope'), false);
    assert.equal(template.html.includes('dashboardBootstrap'), false);
  } finally {await server.close();}
});

test('a template registered after initial fallback is discovered and discovery stops after adoption', async t => {
  const {startDashboardDiscovery} = await import('../src/dashboardDiscovery.ts');
  t.mock.timers.enable({apis:['setTimeout', 'Date'], now:0});
  let template: DashboardTemplate | null = null;
  let reads = 0;
  let selected: unknown;
  const poller = startDashboardDiscovery({
    read: async () => {reads++; return {schema_version:1, context, template, catalog:{}};},
    onData: view => {selected = view.template;},
    onError: () => assert.fail('unexpected read error'),
    isVisible: () => true,
  });
  const flush = async () => {for (let i = 0; i < 8; i++) await Promise.resolve();};
  try {
    await flush(); assert.equal(selected, null); assert.equal(reads, 1);
    template = {id:'new-template', project_node_id:'train-a', sdk_version:'rsi-html-v1', html:'<html><head></head><body></body></html>', sha256:'digest'};
    t.mock.timers.tick(5000); await flush();
    assert.equal(selected, template); assert.equal(reads, 2);
    t.mock.timers.tick(60_000); await flush();
    assert.equal(reads, 2);
  } finally {poller.stop();}
});
