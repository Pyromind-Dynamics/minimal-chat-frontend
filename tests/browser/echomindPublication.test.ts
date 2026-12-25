import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';

let server: ViteDevServer;
let browser: Browser;

before(async () => {
  browser = await chromium.launch({channel: 'chrome'});
  server = await createServer({
    cacheDir: 'node_modules/.vite-publication-test',
    server: {port: 5200, host: '127.0.0.1', ws: false},
    define: {'import.meta.env.VITE_BACKEND_URL': JSON.stringify('')},
    plugins: [{
      name: 'isolated-publication-workbench', enforce: 'pre',
      transform(_code, id) {
        if (!id.endsWith('/src/main.tsx')) return;
        return `
          import {createRoot} from 'react-dom/client';
          import {ProjectRuntimeWorkbench} from './components/ProjectRuntimeWorkbench';
          import {BatchSampleCollection} from './components/BatchSampleCollection';
          import {startBatchSampleRun} from './echomindResources';
          import {createProductClient} from './productClient';
          import './index.css';
          const client = createProductClient('/api/v2/echomind/conversations');
          const batchSize = Number(new URLSearchParams(location.search).get('batchSize'));
          createRoot(document.getElementById('root')).render(batchSize ?
            <BatchSampleCollection projectId="sample" requestOptions={{}} batchSize={batchSize} sourcePath=""
              onStart={(selection, id, mode) => startBatchSampleRun('sample', id, selection, {}, undefined, undefined, mode)} /> :
            <ProjectRuntimeWorkbench client={client} projectId="sample" projectName="图文分类"
              requestOptions={{}} lineage={{pin:'',runs:[],retry(){}}} onClose={()=>{}} onProjectChanged={()=>{}} />
          );
        `;
      },
    }],
  });
  await server.listen();
});

after(async () => {
  await server?.close();
  await browser?.close();
});

test('publish a direct training graph, resume a draft, compare versions and schedule a rollback', async t => {
  const page = await browser.newPage({baseURL: server.resolvedUrls!.local[0]});
  t.after(() => page.close());
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(8000);
  const fingerprint = 'a'.repeat(64);
  const nodes = [
    {id: 'evaluation', title: '评测', type: 'evaluator', executor: 'evaluator_runtime', outputs: {}, config: {
      resources: [{name: '独立图文验证集', uri: '/workspace/validation.jsonl'}],
      evaluator_runtime: {checkpoint_mode: 'all_saved', native_evaluation: {
        dataset_sha256: fingerprint, script_uri: '/workspace/score.py', script_sha256: 'b'.repeat(64),
        config: {frozen_reward: {manifest_sha256: 'c'.repeat(64)}},
      }},
    },
      inputs: {validation_dataset: {binding: {kind: 'literal', value: '/workspace/validation.jsonl'}}}},
    {id: 'training', title: '训练', type: 'train', executor: 'train_runtime', outputs: {},
      inputs: {train_dataset: {binding: {kind: 'run_input', name: 'source_batch'}, artifact_type: 'dataset.messages.train'}},
      config: {train_runtime: {workflow: {nodes: []}}, runtime_input_defaults: {source_batch: '/workspace/training.jsonl'}}},
  ];
  const graph = {nodes, edges: [{source: 'training', target: 'evaluation'}]};
  const project = (frozen: boolean) => ({
    project: {project_id: 'sample', lifecycle: frozen ? 'frozen' : 'development', conversation_id: 'chat'}, graph,
  });
  const release = (version: number) => ({
    ...graph, project_id: 'sample', release_id: 'release-' + version, publication_mode: 'production', content_sha256: 'digest',
  });
  let active = 0;
  let draft: Record<string, unknown> | null = null;
  const summaries: string[] = [];
  const debug: Record<string, unknown>[] = [];
  const headers: Array<string | undefined> = [];
  const adopted: string[] = [];
  const source = {source_project_id: 'sample', source_project_name: '图文分类', run_id: 'test', release_id: 'debug'};
  let running = false;
  const firstRuns = Promise.withResolvers<void>();
  const catalogReads: Array<string | null> = [];
  let runReads = 0;
  const run = {run_id: 'test', release_id: 'debug', status: 'succeeded', execution_mode: 'debug',
    round_no: 1, current_stage_ids: [], promotion_result: {}, inputs: {}};
  const activeRun = {...run, run_id: 'round', status: 'running', release_id: 'release-2', execution_mode: 'published', round_no: 2, created_at: '2026-12-01T12:31:00Z'};
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/echomind/projects/sample', '');
    const body = request.postDataJSON();
    const respond = (value: unknown) => route.fulfill({contentType: 'application/json', body: JSON.stringify(value)});
    const draftHeader = request.headers()['x-echomind-draft'];
    if (path === '') return respond(project(!!active));
    if (path === '/publication/versions') {
      catalogReads.push(new URL(request.url()).searchParams.get('include_runs'));
      // Serial loading would deadlock: history must not block the first graph-runs request.
      await firstRuns.promise;
      return respond({
        versions: summaries.map((summary, i) => ({version: i + 1, release_id: 'release-' + (i + 1), release_ids: ['release-' + (i + 1)],
          run_ids: [], summary, published_at: '2026-12-01T12:00:00Z', published_by: 'user'})),
        active_version: active || null, active_release_id: active ? 'release-' + active : null, draft,
      });
    }
    if (path.startsWith('/publication/versions/')) return respond(release(Number(path.split('/').at(-1))));
    if (path === '/publication/draft') {
      if (request.method() === 'DELETE') { draft = null; return respond({discarded: true}); }
      draft = request.method() === 'POST'
        ? {draft_id:'draft', base_version: active, source_version:body.source_version ?? active, step:1, summary:'', project:project(false)}
        : {...draft, ...body};
      return respond(draft);
    }
    if (path === '/runtime-contract/draft') {
      headers.push(draftHeader);
      return respond({...graph, content_sha256:'draft-digest', quick_sample_limit:16, resource_release_id:'release-1', issues:[], assumptions:[]});
    }
    if (path === '/graph-runs') {
      runReads++;
      firstRuns.resolve();
      return respond(running ? [activeRun] : debug.length ? [run] : []);
    }
    if (path === '/graph-runs/debug') { debug.push(body); return respond(run); }
    if (path.startsWith('/graph-runs/')) return respond({run: running ? activeRun : run, stage_runs: [], task_runs: []});
    if (path === '/runtime-contract/debug-candidates') return respond(!active && debug.length ? [source] : []);
    if (path === '/runtime-contract/debug-adoption') {
      if (request.method() === 'GET') return respond({source, changes:[], content_sha256:'verified'});
      adopted.push(body.expected_preview_sha256);
      return respond({...graph, content_sha256:'draft-digest', resource_release_id:'release-1', issues:[], adopted_debug_run:source, assumptions:[]});
    }
    if (path === '/collection-simulations') return respond([]);
    if (path === '/consolidation-jobs') return respond({jobs:{}, stages:{}});
    if (path === '/runtime-slot') return respond({status: 'ready', active_release_id: 'release-' + (active || 1),
      serving_inference: {model_uri:'/model', resource_id:'inference', health:{status:'healthy'}},
      tracer: {resource_id:'tracer', health:{status:'healthy'}, buffer_config:{batch_size: 20}}});
    if (path === '/publish') {
      headers.push(draftHeader);
      summaries.push(body.summary);
      draft = null;
      return respond(release(++active));
    }
    if (path === '/publication/schedule') {
      headers.push(draftHeader);
      draft = {...draft, scheduled_at: '2026-12-01T12:30:00Z'};
      return respond(draft);
    }
    if (path === '/publication') return respond(release(active));
    if (path === '/model-reports') return respond({candidates:[]});
    if (path === '/deployments' && request.method() === 'GET') return respond([]);
    return respond(null);
  });

  await page.goto('/');
  const click = (name: string) => page.getByRole('button', {name, exact:true}).click();
  await click('下一步 · 调试验证');
  assert.deepEqual(catalogReads, ['false']);
  assert.equal(runReads, 1);
  await click('开始调试');
  await page.getByText('已开始调试当前执行方案。').waitFor();
  assert.equal(debug[0].training_strategy, 'quick');
  assert.equal(debug[0].sample_limit, 16);
  await click('采用本次调试并准备资源');
  assert.deepEqual(adopted, ['verified']);
  await click('下一步 · 版本发布');
  await page.locator('footer').getByRole('button', {name:'确认发布 V1'}).click();
  await click('切换模型');
  const switchPanel = page.getByRole('region', {name:'模型切换'});
  await switchPanel.getByText('暂无评测完成且产物完整的生产 checkpoint。').waitFor();
  assert.ok(await switchPanel.getByLabel('选择已评测 checkpoint').isDisabled());
  await click('运行概览');
  await click('版本记录');
  await click('发布新版本');
  await click('下一步 · 调试验证');
  await click('按当前方案准备资源');
  await click('下一步 · 版本发布');
  await page.getByLabel('发布说明').fill('继续使用线上模型');
  await click('返回正式飞轮');
  await click('继续编辑 V2');
  await page.getByLabel('发布说明').waitFor();
  assert.equal(await page.getByLabel('发布说明').inputValue(), '继续使用线上模型');
  await click('确认发布 V2');
  await click('版本记录');
  assert.equal(summaries[1], '继续使用线上模型');
  await page.getByRole('row').filter({hasText:'V1'}).getByText('查看详情').click();
  await page.getByText('未发现执行配置差异。').waitFor();
  const versions = page.getByRole('region', {name:'版本管理'});
  await versions.getByText('独立图文验证集', {exact:false}).waitFor();
  await versions.getByText('已冻结的项目评分规则').waitFor();
  assert.ok(!(await versions.innerText()).includes(fingerprint));
  await versions.getByText('文件路径与校验值（SHA-256）').click();
  await versions.getByText(fingerprint).waitFor();
  running = true;
  await click('回滚至 V1（创建 V3 草稿）');
  assert.equal(draft?.source_version, 1);
  await click('下一步 · 调试验证');
  await click('按当前方案准备资源');
  await click('下一步 · 版本发布');
  await click('确认本轮结束后发布 V3');
  await click('V3 待生效');
  assert.equal(active, 2);
  await page.getByText('第 2 轮起', {exact:true}).waitFor();
  await click('取消待发布版本');
  await click('确认取消待发布版本');
  await click('版本记录');
  assert.equal(draft, null);
  assert.equal(active, 2);
  assert.ok(catalogReads.every(item => item === 'false'));
  assert.deepEqual(headers.slice(0,2), [undefined, undefined]);
  assert.ok(headers.slice(2).every(header => header === 'draft'));
});

test('sample preview uses one quick step or an intact Tracer batch and can run one full interval directly', async t => {
  const page = await browser.newPage({baseURL: server.resolvedUrls!.local[0]});
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route('**/api/**', route => {
    const params = new URL(route.request().url()).searchParams;
    const strategy = params.get('training_strategy');
    const count = Number(params.get('sample_count'));
    const quick = strategy === 'quick';
    if (route.request().method() === 'POST') return route.fulfill({json: {}});
    assert.ok(Number.isSafeInteger(count) && count > 0);
    return route.fulfill({json: {training_strategy: strategy, sample_count: count, algorithm: 'SFT',
      recommended_sample_count: quick ? 16 : 1920, steps: Math.ceil(count / 16) * (quick ? 1 : 2),
      save_steps: quick ? 1 : 240, checkpoints: 1, filtered: true}});
  });
  const limit = page.getByLabel('采集条数');
  const mode = page.getByLabel('运行方式');
  const strategy = page.getByLabel('训练策略');
  const source = '/workspace/batch.jsonl';
  await page.goto('/?batchSize=20');
  await page.getByText(/本次预估 · SFT · 16 条 · 1 步/).waitFor();
  assert.equal(await mode.inputValue(), 'graph');
  assert.equal(await limit.inputValue(), '16');
  await page.getByLabel('采集路径').fill(source);
  await limit.fill('8');
  await page.getByText(/本次预估 · SFT · 8 条/).waitFor();
  await strategy.selectOption('published');
  assert.equal(await mode.inputValue(), 'tracer');
  assert.equal(await limit.inputValue(), '20');
  await page.getByText(/每批 20 条，采集条数须为整批的倍数/).waitFor();
  assert.match(await page.locator('form').innerText(), /system_prompt.*user_prompt.*images.*gt/);
  await page.getByRole('button', {name: '改为直接运行 1920 条'}).click();
  await page.getByText(/本次预估 · SFT · 1920 条 · 240 步/).waitFor();
  assert.equal(await mode.inputValue(), 'graph');
  assert.equal(await limit.getAttribute('max'), '1920');
  const request = page.waitForRequest('**/batch-sample-runs');
  await page.getByRole('button', {name: '运行一次已发布流程'}).click();
  const {limit: submitted, source_path, training_strategy} = (await request).postDataJSON();
  assert.deepEqual([submitted, source_path, training_strategy], [1920, source, 'published']);
  await strategy.selectOption('quick');
  assert.equal(await limit.inputValue(), '8');
  await mode.selectOption('tracer');
  assert.equal(await limit.inputValue(), '20');
  await page.goto('/?batchSize=1920');
  await strategy.selectOption('published');
  await page.getByText(/本次预估 · SFT · 1920 条 · 240 步/).waitFor();
  assert.equal(await limit.getAttribute('max'), '1920');
  assert.equal(await limit.inputValue(), '1920');
  assert.equal(await page.getByRole('button', {name: '改为直接运行 1920 条'}).count(), 0);
});

test('stop the current round from overview after viewing another round, and retry unconfirmed stops', async t => {
  const page = await browser.newPage({baseURL: server.resolvedUrls!.local[0]});
  t.after(() => page.close());
  page.setDefaultTimeout(7000);
  const graph = {nodes: [], edges: []};
  const release = {project_id: 'sample', release_id: 'online'};
  const current = {...release, run_id: 'current', status: 'waiting_external', round_no: 2,
    training_strategy: 'quick', execution_mode: 'published', current_stage_ids: ['train-stage'], inputs: {}, promotion_result: {},
    created_at: '2026-12-02T12:00:00Z', failure: null as null | {category: string; message: string; details: Record<string, unknown>}};
  const past = {...current, run_id: 'past', round_no: 1, status: 'succeeded'};
  const canceled: string[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/echomind/projects/sample', '');
    const reply = (json: unknown) => route.fulfill({json});
    if (path === '') return reply({project: {...release, lifecycle: 'frozen', conversation_id: 'chat'}, graph});
    if (path === '/publication') return reply({...graph, ...release, publication_mode: 'production'});
    if (path === '/publication/versions') return reply({
      versions: [{...release, version: 1, release_ids: ['online'], published_at: '2026-12-01T12:00:00Z'}],
      active_release_id: 'online', active_version: 1, draft: null,
    });
    if (path === '/graph-runs') return reply([current, past]);
    if (path.endsWith('/cancel')) {
      canceled.push(request.method() + ' ' + path);
      current.status = canceled.length === 1 ? 'paused' : 'canceled';
      current.failure = canceled.length === 1 ? {category: 'canceled',
        message: 'Platform cancellation could not be confirmed. Retry stopping the run. train: TrainRuntimeError',
        details: {cancellation_pending: true, node_id:'train'}} : null;
      return reply(current);
    }
    if (path.startsWith('/graph-runs/')) {
      const run = path.endsWith('/past') ? past : current;
      return reply({run, task_runs: [], stage_runs:[{
        graph_run_id:run.run_id, run_id:'train-stage', node_id:'train', node_type:'train', status:run.status, attempt:1,
        message:run.failure?.message, input_refs:[], output_refs:[],
        task_runs:[{status:'running', stage_run_id:'train-stage', task_run_id:'task', provider_run_id:run === past ? '1000' : '2048'}],
      }]});
    }
    if (path === '/model-reports') return reply({candidates: []});
    if (path === '/collection-simulations') return reply([]);
    return reply(null);
  });
  const action = (name: string) => page.getByRole('button', {name, exact: true});
  await page.goto('/');
  await action('停止本轮').waitFor();
  assert.equal(await page.getByLabel('飞轮第2轮更多操作').count(), 0);
  await action('飞轮轮次').click();
  await action('停止本轮').waitFor();
  await page.getByLabel('GraphRun 历史').selectOption('past');
  await page.getByText('past', {exact: true}).waitFor();
  assert.equal(await action('停止本轮').count(), 0);
  await action('运行概览').click();
  await action('停止本轮').click();
  await page.getByRole('dialog', {name: '停止第 2 轮'}).waitFor();
  await action('返回').click();
  assert.deepEqual(canceled, []);
  await action('停止本轮').click();
  await action('确认停止').click();
  await page.getByText(/平台尚未确认所有任务都已停止/).waitFor();
  const pending = page.getByRole('status', {name:'停止待确认'});
  await pending.getByText('2048', {exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /TrainRuntimeError|Platform cancellation|1000/);
  await action('飞轮轮次').click();
  await page.getByLabel('GraphRun 历史').selectOption('current');
  await action('重试停止').waitFor();
  await pending.getByText('2048', {exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /TrainRuntimeError|Platform cancellation|1000/);
  assert.equal(await action('恢复').count(), 0);
  await action('重试停止').click();
  await action('确认停止').click();
  await page.getByText('第 2 轮已停止，执行记录已保留。').waitFor();
  assert.deepEqual(canceled, Array(2).fill('POST /graph-runs/current/cancel'));
  assert.equal(await action('停止本轮').count(), 0);
  assert.equal(await action('重试停止').count(), 0);
  assert.equal(await pending.count(), 0);
});
