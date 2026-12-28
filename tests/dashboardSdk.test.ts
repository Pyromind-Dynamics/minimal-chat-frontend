import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { baselineSelection } from '../src/dashboardSelection.ts';
import { dashboardQueryString, sameDashboardScope, requiresStandardTrainingDetails, type DashboardContext, type DashboardTemplate, type DashboardView } from '../src/dashboardContract.ts';

const context: DashboardContext = {
  project_id:'project-a', conversation_id:'chat-a', project_node_id:'train-a', phase:'research', stage_type:'train', run_id:'run-a',
  config_version:'cfg-1', metrics:[{key:'custom/score', title:'评分', unit:'number', axis:'log_step', axis_key:null}],
  capabilities:['getTask','getMetrics','getReport'], execution_status:'running', report_ready:false,
};
const flush = async () => {for (let i = 0; i < 8; i++) await Promise.resolve();};

test('baseline dashboard follows completed run and latest scoring, without duplicating Init or historical nodes', () => {
  const run = {status:'completed' as const, run_id:'base-1', output_dir:'/base', sample_ids:['a'], failed_samples:0};
  assert.equal(baselineSelection(undefined, false, false), undefined);
  assert.equal(baselineSelection({...run, status:'submitted'}, false, false), undefined);
  assert.equal(baselineSelection(run, true, false), undefined);
  assert.equal(baselineSelection(run, false, true), undefined);
  const selection = baselineSelection(run, false, false);
  assert.deepEqual(selection?.query, {project_node_id:'baseline:base-1'});
  const scoring = {run_id:'score-1', status:'completed' as const, reward_manifest_sha256:'approved'};
  const rescored = baselineSelection({...run, scoring}, false, false);
  assert.notEqual(selection?.revision, rescored?.revision);
  const again = baselineSelection({...run, scoring:{...scoring, run_id:'score-2'}}, false, false);
  assert.notEqual(again?.revision, rescored?.revision);
});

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
      onRequest:async () => false, revision:true, disabledReason:'历史执行只供回看。',
    }));
    assert.match(disabled, /disabled=""/);
    assert.match(disabled, /调整展示/);
    assert.doesNotMatch(disabled, /<details|<summary|<form|textarea/);
    assert.match(disabled, /历史执行只供回看/);
    const loading = renderToStaticMarkup(createElement(StageDashboardSlot, {
      projectId:'project-a', client:{}, query:{project_node_id:'dataset'}, options:{}, automaticGeneration:true,
      onRequestDashboard:async () => assert.fail('模板查询不应触发生成请求'),
    }, createElement('button', {}, '保留原始报告入口')));
    assert.match(loading, /正在读取节点看板/);
    assert.match(loading, /保留原始报告入口/);
    assert.match(loading, /展示正在生成，完成后自动更新/);
    assert.match(loading, /调整展示/);
    assert.ok(loading.indexOf('调整展示') < loading.indexOf('保留原始报告入口'));
    assert.doesNotMatch(loading, /让 Agent 生成看板|details[^>]+ open/);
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
      dashboardSeries: async (...args:unknown[]) => {
        calls.push(args);
        if (calls.length === 2) return new Promise(() => {});
        return page;
      },
      dashboardState: async () => ({context:{...context, execution_status:'succeeded', report_ready:true}}),
    }, projectId:'project-a', query:{project_node_id:'train-a'}, context, options:{}, signal:controller.signal});
    assert.equal(await read('getMetrics', {keys:['custom/score'], cursor:'opaque+=/'}), page);
    assert.equal((calls[0][2] as {cursor:string}).cursor, 'opaque+=/');
    assert.equal((calls[0][2] as {keys:string[]}).keys[0], 'custom/score');
    assert.equal((calls[0][1] as {run_id:string}).run_id, 'run-a');
    for (const method of ['getTask', 'getMetrics', 'getReport']) {
      await assert.rejects(read(method, {run_id:'other-run'}), /当前执行绑定/);
    }
    await assert.rejects(read('getMetrics', {keys:['not-configured']}), /已配置/);
    await assert.rejects(read('getSamples', {}), /暂不提供/);
    const pending = read('getMetrics', {keys:['custom/score']});
    const signal = calls[1][4] as AbortSignal;
    controller.abort();
    assert.equal(signal.aborted, true);
    await assert.rejects(pending, {name:'AbortError'});
  } finally {await server.close();}
});

test('dynamic training recovers once from an expired cursor without retrying other errors', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {createDashboardReader} = await server.ssrLoadModule('/src/dashboardHostSdk.ts');
    const {ProductApiError} = await server.ssrLoadModule('/src/api.ts');
    const seen: (string | undefined)[] = [];
    const read = createDashboardReader({client:{
      dashboardSeries: async (_id: string, _query: unknown, {cursor}: {cursor?: string}) => {
        seen.push(cursor);
        if (cursor === 'expired') throw new ProductApiError(422, 'Invalid or expired observations cursor');
        if (cursor === 'forbidden') throw new ProductApiError(403, 'forbidden');
        return {...context, next_cursor:'new', points:[]};
      },
    }, projectId:context.project_id, query:{project_node_id:context.project_node_id}, context, options:{}, signal:new AbortController().signal});
    assert.equal((await read('getMetrics', {cursor:'expired'})).next_cursor, 'new');
    await read('getMetrics', {cursor:'expired'});
    await read('getMetrics', {cursor:'new'});
    await assert.rejects(read('getMetrics', {cursor:'forbidden'}), /forbidden/);
    assert.deepEqual(seen, ['expired', undefined, undefined, 'new', 'forbidden']);
  } finally {await server.close();}
});

test('dashboard fallback shows a bounded plain-text reason and retains reload', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {DashboardFailureNotice} = await server.ssrLoadModule('/src/components/observations/StageDashboardFrame.tsx');
    const message = '当前执行绑定已变化 <img src=x onerror=alert(1)>' + 'x'.repeat(1000) + 'outside-limit';
    const html = renderToStaticMarkup(createElement(DashboardFailureNotice, {
      message, onReload:() => assert.fail('渲染错误说明不应发起重试'),
    }));
    assert.match(html, /展示暂不可用，已显示标准详情/);
    assert.match(html, /原因：当前执行绑定已变化/);
    assert.match(html, /重试/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(html, /<img|outside-limit/);
  } finally {await server.close();}
});

test('research history keeps its selector and never falls back to the current native report', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {ResearchStageDashboard} = await server.ssrLoadModule('/src/components/observations/ResearchStageDashboard.tsx');
    const props = {node:{id:'train-a', type:'train', current_run_ids:['current-run'], report_version_ids:['current-report']},
      bindings:[{run_id:'old-run', task_id:'old-task'}], reports:[], client:{}, projectId:'project-a', options:{}, visible:true,
      onRequestDashboard:async () => false};
    const history = renderToStaticMarkup(createElement(ResearchStageDashboard, props, createElement('p', {}, '当前原生训练报告')));
    assert.match(history, /执行／报告/);
    assert.match(history, /old-task/);
    assert.match(history, /此历史执行动态看板不可用/);
    assert.match(history, /disabled=""/);
    assert.doesNotMatch(history, /当前原生训练报告|展示正在生成/);
    const current = renderToStaticMarkup(createElement(ResearchStageDashboard, {
      ...props, bindings:[{run_id:'current-run', task_id:'current-task'}],
    }, createElement('p', {}, '当前原生训练报告')));
    assert.match(current, /执行／报告/);
    assert.match(current, /当前原生训练报告/);
    assert.match(current, /展示正在生成，完成后自动更新/);
    assert.doesNotMatch(current, /此历史执行动态看板不可用/);
  } finally {await server.close();}
});

test('checkpoint progress stays live without advertising a dashboard for a provisional comparison', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {ResearchStageDashboard} = await server.ssrLoadModule('/src/components/observations/ResearchStageDashboard.tsx');
    const render = (business_status: string, report_version_ids: string[]) =>
      renderToStaticMarkup(createElement(ResearchStageDashboard, {
        node:{id:'eval', type:'eval', current_run_ids:['current-run'], evaluation_progress:[{step:42}], business_status, report_version_ids},
        bindings:[], reports:[], client:{}, projectId:'project-a', options:{}, visible:true, onRequestDashboard:async () => false,
      }, createElement('p', {}, '检查点评测进度')));
    for (const interim of [render('waiting_platform', []), render('waiting_analysis', ['interim'])]) {
      assert.match(interim, /检查点评测进度/);
      assert.match(interim, /调整展示/);
      assert.doesNotMatch(interim, /展示正在生成/);
    }
    assert.match(render('succeeded', ['final']), /展示正在生成，完成后自动更新/);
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
  try {
    await flush(); assert.equal(selected, null); assert.equal(reads, 1);
    template = {id:'new-template', project_node_id:'train-a', sdk_version:'rsi-html-v1', html:'<html><head></head><body></body></html>', sha256:'digest'};
    t.mock.timers.tick(5000); await flush();
    assert.equal(selected, template); assert.equal(reads, 2);
    t.mock.timers.tick(60_000); await flush();
    assert.equal(reads, 2);
  } finally {poller.stop();}
});

test('revision discovery preserves the previous template until a new id is available', async t => {
  const {startDashboardDiscovery} = await import('../src/dashboardDiscovery.ts');
  t.mock.timers.enable({apis:['setTimeout', 'Date'], now:0});
  let id = 'old';
  let reads = 0;
  const seen: string[] = [];
  const poller = startDashboardDiscovery({
    previousTemplateId:'old', maxAttempts:60, isVisible:() => true,
    read:async () => {reads++; return {schema_version:1, context, catalog:{}, template:{id, project_node_id:'train-a', sdk_version:'rsi-html-v1', html:'<html><head></head><body></body></html>', sha256:'digest'}};},
    onData:view => {seen.push(view.template!.id);}, onError:() => assert.fail('unexpected error'),
  });
  try {
    await flush(); t.mock.timers.tick(5000); await flush();
    assert.deepEqual(seen, ['old', 'old']);
    id = 'new'; t.mock.timers.tick(5000); await flush();
    assert.deepEqual(seen, ['old', 'old', 'new']);
    t.mock.timers.tick(60_000); await flush(); assert.equal(reads, 3);
  } finally {poller.stop();}
});

test('revision discovery pauses while hidden and stops at its attempt budget', async t => {
  const {startDashboardDiscovery} = await import('../src/dashboardDiscovery.ts');
  t.mock.timers.enable({apis:['setTimeout', 'Date'], now:0});
  let visible = false;
  let reads = 0;
  let exhausted = 0;
  const poller = startDashboardDiscovery({
    previousTemplateId:'old', maxAttempts:2, isVisible:() => visible,
    read:async () => {reads++; return {schema_version:1, context, catalog:{}, template:null};},
    onData:() => {}, onError:() => assert.fail('unexpected error'), onExhausted:() => {exhausted++;},
  });
  try {
    await flush(); assert.equal(reads, 0);
    visible = true; poller.visibilityChanged(); await flush(); assert.equal(reads, 1);
    visible = false; poller.visibilityChanged(); t.mock.timers.tick(60_000); await flush(); assert.equal(reads, 1);
    visible = true; poller.visibilityChanged(); await flush(); assert.equal(reads, 2); assert.equal(exhausted, 1);
    t.mock.timers.tick(60_000); await flush(); assert.equal(reads, 2); assert.equal(exhausted, 1);
  } finally {poller.stop();}
});

test('authoring failures explain the final error and last validation without exposing raw feedback', async () => {
  const {dashboardAuthoringFailure} = await import('../src/dashboardDiscovery.ts');
  const failed = {job_id:'job', template_id:null, status:'failed' as const, error_code:'presentation_deadline'};
  const message = dashboardAuthoringFailure({...failed, presentation_issues:[
    'report_section_not_detected: internal details',
    'metrics_train_only: internal details',
    'unknown_issue: internal details',
  ]});
  assert.match(message, /超时/);
  assert.match(message, /报告详情区/);
  assert.match(message, /只有训练阶段/);
  assert.doesNotMatch(message, /internal|unknown_issue|presentation_deadline/);
  assert.match(dashboardAuthoringFailure({...failed, error_code:'generation_failed'}), /看板生成失败/);
  assert.match(dashboardAuthoringFailure({...failed, status:'superseded'}), /后续请求替代/);
  assert.equal(dashboardAuthoringFailure({...failed, status:'running'}), '');
});

test('discovery covers the full authoring deadline and stops on terminal jobs even with an unchanged template', async t => {
  const {DASHBOARD_AUTHORING_MAX_ATTEMPTS, startDashboardDiscovery} = await import('../src/dashboardDiscovery.ts');
  t.mock.timers.enable({apis:['setTimeout', 'Date'], now:0});
  for (const terminal of ['succeeded', 'failed', 'superseded']) {
    let status = 'running';
    let reads = 0;
    let errors = 0;
    const poller = startDashboardDiscovery({
      previousTemplateId:'old', maxAttempts:DASHBOARD_AUTHORING_MAX_ATTEMPTS, isVisible:() => true,
      isComplete:view => status === 'failed' || status === 'superseded' || (status === 'succeeded' && view?.template?.id === 'old'),
      read:async () => {
        reads++;
        if (status === 'failed' || status === 'superseded') throw new Error(status);
        return {schema_version:1, context, catalog:{}, template:{id:'old', project_node_id:'train-a', sdk_version:'rsi-html-v1', html:'<html><head></head><body></body></html>', sha256:'digest'}};
      },
      onData:() => {}, onError:() => {errors++;}, onExhausted:() => assert.fail('terminal job must not exhaust retries'),
    });
    try {
      await flush();
      for (let ms = 5000; ms < 620_000; ms += 5000) {t.mock.timers.tick(5000); await flush();}
      status = terminal;
      t.mock.timers.tick(5000); await flush(); assert.equal(reads, 125);
      t.mock.timers.tick(60_000); await flush(); assert.equal(reads, 125);
      assert.equal(errors, terminal === 'succeeded' ? 0 : 1);
    } finally {poller.stop();}
  }
});

test('injected SDK rejects a previous document connection before accepting its own channel', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {dashboardDocument} = await server.ssrLoadModule('/src/dashboardDocument.ts');
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const messages: Record<string, unknown>[] = [];
    const parent = {postMessage:(value: unknown) => messages.push(structuredClone(value) as Record<string, unknown>)};
    const page = {
      pyromind:undefined as {getTask: () => Promise<unknown>} | undefined,
      addEventListener(type: string, listener: (event: unknown) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
      },
      removeEventListener(type: string, listener: (event: unknown) => void) {listeners.get(type)?.delete(listener);},
      dispatchEvent(event: Event) {listeners.get(event.type)?.forEach(listener => listener(event)); return true;},
    };
    const template = {id:'template-1', sdk_version:'rsi-html-v1', project_node_id:'train-a', sha256:'digest', html:'<!doctype html><html><head></head><body><script>pyromind.getTask()</script></body></html>'};
    const html: string = dashboardDocument(template, context, 'current-document');
    const injection = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    assert.ok(injection);
    const animations: (() => void)[] = [];
    let resize = () => assert.fail('尚未连接时不应观察布局');
    let bodyHeight = 184;
    const document = {
      querySelectorAll: () => [],readyState:'complete', body:{getBoundingClientRect:() => ({height:bodyHeight}), get scrollHeight() {return bodyHeight;}},
      addEventListener:() => {}, removeEventListener:() => {}};
    class LayoutObserver {
      constructor(callback: () => void) {resize = callback;}
      observe() {}
      disconnect() {}
    }
    runInNewContext(injection, {window:page, parent, structuredClone, setTimeout, clearTimeout, DOMException, URL, Blob, Event, CustomEvent,
      document, ResizeObserver:LayoutObserver, requestAnimationFrame:(callback: () => void) => animations.push(callback),
      cancelAnimationFrame:() => {}, getComputedStyle:() => ({marginTop:'0', marginBottom:'0'})});
    assert.equal(messages[0].type, 'rsi-dashboard-ready');
    assert.equal(messages[0].connection_id, 'current-document');
    const requests: Record<string, unknown>[] = [];
    const oldPort = {onmessage:null, postMessage:() => assert.fail('旧文档不应收到数据请求')};
    const currentPort = {
      onmessage:null as ((event: {data: Record<string, unknown>}) => void) | null,
      postMessage:(value: unknown) => requests.push(structuredClone(value) as Record<string, unknown>),
    };
    const connect = (connectionId: string, port: object) => listeners.get('message')?.forEach(listener => listener({
      source:parent, data:{type:'rsi-dashboard-connect', connection_id:connectionId}, ports:[port],
    }));
    assert.ok(page.pyromind);
    const pending = page.pyromind.getTask();
    connect('previous-document', oldPort);
    await Promise.resolve();
    assert.equal(oldPort.onmessage, null);
    assert.equal(requests.length, 0);
    assert.equal(animations.length, 0);
    connect('current-document', currentPort);
    await Promise.resolve();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'getTask');
    assert.ok(currentPort.onmessage);
    currentPort.onmessage({data:{id:requests[0].id, ok:true, data:{execution_status:'running'}}});
    assert.deepEqual(await pending, {execution_status:'running'});
    animations.shift()?.();
    assert.deepEqual(requests.at(-1), {type:'layout', height:184});
    bodyHeight = 800; resize(); animations.shift()?.();
    assert.deepEqual(requests.at(-1), {type:'layout', height:800});
    bodyHeight = 120; resize(); animations.shift()?.();
    assert.deepEqual(requests.at(-1), {type:'layout', height:120});
    listeners.get('error')?.forEach(listener => listener({message:'Current document error'}));
    assert.equal(messages.at(-1)?.type, 'rsi-dashboard-error');
    assert.equal(messages.at(-1)?.connection_id, 'current-document');
  } finally {await server.close();}
});


test('a Train dashboard that omits metric reads cannot replace standard training details', () => {
  const view: DashboardView = {
    schema_version:1, context,
    template:{id:'report-only', project_node_id:'train-a', sdk_version:'rsi-html-v1',
      html:'<script>pyromind.getReport()</script>', sha256:'template-hash'},
    catalog:{presentation:{current_template:{presentation_issues:[
      'train_metrics_reader_not_detected: No pyromind.getMetrics(...) call was detected.',
    ]}}},
  };
  assert.equal(requiresStandardTrainingDetails(view), true);
  assert.equal(requiresStandardTrainingDetails({...view, context:{...context, stage_type:'eval'}}), false);
  assert.equal(requiresStandardTrainingDetails({...view, template:null}), false);
  assert.equal(requiresStandardTrainingDetails({...view, catalog:{presentation:{current_template:{presentation_issues:[]}}}}), false);
  assert.equal(requiresStandardTrainingDetails({...view, catalog:{presentation:{current_template:{presentation_issues:['report_section_not_detected: Add report details']}}}}), false);
});

test('dashboard intent shares a read, keeps fresh task context and isolates terminal snapshots', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {loadDashboard} = await server.ssrLoadModule('/src/dashboardReads.ts');
    const {createDashboardReader} = await server.ssrLoadModule('/src/dashboardHostSdk.ts');
    const binding = {...context, phase:'flywheel', release_id:'v1', graph_run_id:'a', stage_run_id:'s',
      execution_status:'succeeded', report_ready:true};
    const calls = {views:0, states:0, series:0, reports:0};
    const client = {
      dashboard: async () => {
        calls.views++;
        return {context:binding, template:{id:'tpl', project_node_id:'train-a'}};
      },
      dashboardState: async () => {calls.states++; return {context:binding};},
      dashboardSeries: async () => {calls.series++; return {...binding, observation_status:'available', points:[{value:1}]};},
      dashboardReport: async () => {calls.reports++; return {data:{documents:[{data:{}}]}};},
    };
    const target = {client, options:{}, projectId:'project-a', releaseId:'v1',
      query:{graph_run_id:'a', project_node_id:'train-a', stage_run_id:'s'}};
    const [view] = await Promise.all([loadDashboard(target), loadDashboard(target)]);
    const reader = (options = target.options) => createDashboardReader({...target, options, view, context:binding, signal:new AbortController().signal});
    for (let i = 0; i < 2; i++) {
      const read = reader();
      assert.equal(await read('getTask', {}), binding);
      await read('getMetrics', {});
      await read('getReport', {});
    }
    assert.deepEqual(calls, {views:1, states:0, series:1, reports:1});
    const refresh = reader();
    await refresh('getTask', {}); await refresh('getTask', {});
    await refresh('getMetrics', {}); await refresh('getMetrics', {cursor:'tail'});
    await refresh('getReport', {}); await refresh('getReport', {});
    assert.deepEqual(calls, {views:1, states:1, series:2, reports:2});
    await reader({})('getMetrics', {});
    await loadDashboard({...target, options:{}});
    await loadDashboard({...target, revision:'changed'});
    assert.deepEqual(calls, {views:3, states:1, series:3, reports:2});
    await assert.rejects(loadDashboard({...target, releaseId:'v2'}), /归属/);
    await assert.rejects(loadDashboard({...target, query:{...target.query, graph_run_id:'b'}}), /归属/);
  } finally {await server.close();}
});

test('published report views keep originals and only supply missing roles to legacy consumers', async () => {
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {reportForTemplate} = await server.ssrLoadModule('/src/dashboardHostSdk.ts');
    const view = {context:{phase:'flywheel', stage_type:'eval'}, template:{html:'doc.source_role === "quality_report"'}};
    const original = {role:'primary_report', source_role:'eval_report'};
    const projection = {role:'primary_report', source_role:'quality_report', derived_from:'eval_report', preservation:'derived'};
    const report = {data:{documents:[original], projections:[projection]}};
    assert.deepEqual(reportForTemplate(report, view).data.documents, [original, projection]);
    assert.deepEqual(report.data.documents, [original]);
    assert.equal(reportForTemplate(report, {...view, template:{html:'data.projections'}}), report);
    assert.equal(reportForTemplate(report, {...view, context:{phase:'research', stage_type:'eval'}}), report);
    report.data.documents.push({...original, source_role:'quality_report'});
    assert.equal(reportForTemplate(report, view), report);
  } finally {await server.close();}
});
