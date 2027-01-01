import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

async function setupOverview(t: TestContext, {
  withBaseline = false, withInit = withBaseline, needsConfirmation = false, checkpoints = false, provisional = false, selectedModel = '', revisions = false,
  timeline = [] as unknown[], externalTasks = [] as unknown[], chatRunning = false, activeRun = '',
} = {}) {
  const browser = await chromium.launch({ channel: 'chrome' });
  const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  const page = await browser.newPage({ baseURL: server.resolvedUrls!.local[0] });
  await page.setViewportSize({width: 720, height: 900});
  const pending = Promise.withResolvers<void>();
  t.after(async () => { pending.resolve(); await browser.close(); await server.close(); });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(error.message); t.diagnostic(error.message); });
  const projectId = 'project';
  const projectPath = '/api/echomind/projects/' + projectId;
  const graph = {nodes: [
    {id: 'training', type: 'train', title: '训练', executor:'train_runtime', inputs: {}, outputs: {}, config: {}},
    {id: 'validator', type: 'evaluator', title: '评测', executor:'evaluator_runtime', inputs: {}, outputs: {}, config: {}},
  ], edges: [{source: 'training', target: 'validator'}]};
  const release = {project_id: projectId, ...graph, release_id:'rel', publication_mode:'production',
    promotion_policy: {metric:'score', direction:'maximize'}, content_sha256:'digest', published_at:'2026-12-01T10:00:00Z'};
  const base = '/api/v2/echomind/conversations';
  const stages = (withInit ? ['init', 'train', 'eval'] : ['train', 'eval'])
    .map(kind => ({id: kind, name: kind, kind, enabled: true, description: ''}));
  const baseline = withBaseline ? {
    status: 'completed', run_id: 'base-run', task_id: '3334', failed_samples: 1, output_dir: '/results/base',
    sample_ids: withInit ? ['s1', 's2'] : [], sample_count: withInit ? undefined : 408,
    scoring: {status: 'completed', task_id: withInit ? '3586' : '3334', run_id: withInit ? 'rescore' : 'base-run',
      reward_manifest_sha256: 'f'.repeat(64), differences: [{case_id: 's1', reviewed: 1, observed: 0.8}]},
  } : null;
  const history = revisions ? [1, 2].map(plan_sequence => ({
    plan_sequence, replaced_in_round: true, plan: {
      stages: [{id:'data', name:'Prepare', kind:'dataset', enabled:true}, ...stages],
      tasks: [{id:'export', name:'Export', stage_id:'data', kind:'clean_label', inputs:[], outputs:[]}],
      edges: [], resources: [],
    },
  })) : [];
  const current = history.length + 1;
  const snapshot = {
    conversation_id: 'c', status: activeRun ? 'running' : withBaseline ? 'paused' : 'idle',
    active_run_id: activeRun || null, through_seq: Math.max(5, timeline.length), capabilities: {}, timeline, external_tasks: externalTasks,
    experiment_executions: revisions ? history.map(({plan_sequence}) => ({
      project_id: projectId, plan_sequence, stage_id:'data', task_id:'export', role_id:'main', state:'succeeded',
      run_id:'export-' + plan_sequence, plan_attempt:1, task_name:'Export', report_state:'not_started',
    })) : selectedModel ? [{
      project_id: projectId, plan_sequence: 1, run_id: 'select', task_id: 'eval', stage_id: 'eval',
      stage_snapshot: {kind:'eval'}, role_id: 'main', state: 'succeeded', report_state: 'ready',
      report_evidence_key: 'verified', artifacts: [{artifact_id:'r'}], delivery_outputs:{model:selectedModel},
      metrics:{checkpoint_comparison:{selected_step:396, selected_model:selectedModel, selected_checkpoint:'/workspace/board/checkpoint-396'}},
    }] : undefined,
    automatic_turns_suspended: withBaseline, project_identity: {project_id:projectId, name:'请用 /workspace/datasets/benchs_dataset/hq'},
    pending_inputs: [], pending_permissions: needsConfirmation ? [{
      permission_id: 'check-1', description: '核对测试任务', choices: ['allow_once', 'deny'],
    }] : [], usage: {},
    preparation: withBaseline ? {phase: 'active', revision: 1, next_reward_approval_id: 'pending-2',
      policy: {allowed_roles: [], workflow_nodes: []}, plan: null, review_pending: false, project_id: projectId} : null,
    project: { project_id: projectId, plan_sequence: current, plan_history:history, baseline, route_evidence: '已核对样本',
      reward_bundle: {approval_id: 'active-1'}, plan: {
      goal: 'Demo', stages, edges: [], resources: [],
      tasks: stages.map(({id}) => ({id, name: id, stage_id: id,
        kind: id === 'train' ? 'train_run' : 'model_eval', description: '', inputs: [], outputs: []})),
    } },
  };
  let reads = 0;
  let reports = 0;
  let catalog = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/echomind/projects') return route.fulfill({ json: [] });
    if (path === projectPath) return route.fulfill({json: {
      project: {project_id: projectId, name:'Demo', lifecycle:'frozen', conversation_id:'c'}, graph,
    }});
    if (path === projectPath + '/publication/versions') return route.fulfill({json: {
      versions: [{version: 2, release_id:'rel', release_ids:['rel'], run_ids:[], summary:'示例', published_at:release.published_at}],
      active_release_id:'rel', active_version: 2, draft: null,
    }});
    if (path === projectPath + '/publication') return route.fulfill({json: release});
    if (path === projectPath + '/model-reports') return route.fulfill({json: {project_id: projectId, candidates:[]}});
    if (path === projectPath + '/flywheel-dashboard') return route.fulfill({json: {
      project_id: projectId, rounds: [], serving:null, serving_model_key:null, deployments:[], partial:false,
      collection: {total_samples:null, unique_samples:null, failed_samples:null, batch_count:0},
    }});
    if (path === projectPath + '/runtime-slot') return route.fulfill({json: {status:'ready', active_release_id:'rel'}});
    if (['/graph-runs', '/collection-simulations', '/deployments'].some(suffix => path === projectPath + suffix)) {
      return route.fulfill({json: []});
    }
    if (path === base + '/summaries') return route.fulfill({ json: [{...snapshot, title:'Demo'}] });
    if (path === base + '/c/model-settings') return route.fulfill({json: {
      model:'deepseek-v4.1-flash-1017', base_url:'https://token-plan-cn-east-1.pyromind-asia.cn/v1', api_key_configured:true,
    }});
    if (path === base + '/c/chat/snapshot') return route.fulfill({json: chatRunning ? {
      conversation_id:'chat', status:'running', through_seq:1, capabilities:{}, timeline:[],
      pending_inputs:[], pending_permissions:[], usage:{},
    } : null});
    if (path === base + '/c/snapshot') return route.fulfill({ json: snapshot });
    if (path.endsWith('/events')) return route.fulfill({contentType:'text/event-stream', body:': ok\n\n'});
    if (path.endsWith('/lineage/runs')) {
      catalog++;
      return route.fulfill({ json: {items: [], next_cursor: null, production_release_id: 'rel'} });
    }
    if (path.endsWith('/observations/overview')) {
      const sequence = Number(new URL(route.request().url()).searchParams.get('plan_sequence'));
      if (history.some(item => item.plan_sequence === sequence)) return route.fulfill({json: {
        project_id: projectId, plan_sequence: sequence, config_version:'cfg', record_version:'5',
        nodes: [{id:'data', type:'dataset', title:'Export ' + sequence, business_status:'succeeded',
          current_run_ids:[], historical_report_version_ids:[], report_version_ids:[]}],
        config:{panels:[]}, bindings:[], available_runs:[], stage_analyses:[],
      }});
      if (++reads > 1) await pending.promise;
      return route.fulfill({json: {
        project_id: projectId, plan_sequence: current, config_version: 'cfg', record_version: '5',
        nodes: stages.map(({id}) => ({
          id, type: id, title: id, business_status: id === 'train' && reads === 1 ? 'running' : 'succeeded',
          ...(checkpoints && id === 'eval' ? {
            business_status: selectedModel && reads > 1 ? 'succeeded' : provisional ? 'waiting_analysis' : 'pending',
            evaluation_progress: [
              {training_run:'train', stage:id, phase:'preflight', status:'completed', step:null, attempt:1,
                started_at:1798272785, ended_at:1798272904, reason:'preflight_repaired_1'},
              {training_run:'train', stage:id, phase:'execution', status:'completed', step:66, attempt:1,
                started_at:1798273010, ended_at:1798273311, run_id:8, execution_breakdown_ms: {
                  submit_to_worker:209500, inference:69550, worker_other:1750, worker_end_to_completion_observed:20200, finish_to_observed:4900,
                }, platform_timings_ms: {
                  created_to_start:2000, task:293000, start_to_node_18:3000, node_18:191000,
                  node_18_to_10:10000, node_10:83000, node_10_to_finish:6000,
                }},
              {training_run:'train', stage:id, phase:'publish', status:'completed', step:66, attempt:1,
                started_at:1798273314, ended_at:1798273330, run_id:8},
              {training_run:'train', stage:id, phase:'merge', status:'running', step:132, attempt:1,
                started_at:1798273488, ended_at:null, reason:'model_merge'},
            ],
          } : {}),
          current_run_ids: id === 'eval' && selectedModel ? ['select'] : [],
          historical_report_version_ids: id === 'eval' && selectedModel ? ['old'] : [],
          report_version_ids: id === 'eval' && (!checkpoints || provisional) ? ['r'] : id === 'init' ? ['base-report'] : [],
        })),
        config: {panels: []}, bindings: [], available_runs: [], stage_analyses: [],
      }});
    }
    if (path.endsWith('/observations/report-details')) {
      reports++;
      return route.fulfill({ status:409, json:{detail:'Observation report could not be read'} });
    }
    return route.fulfill({status:404, json:{detail:'Not found'}});
  });
  await page.goto('/?chat=echomind&userId=1001&conversation=c');
  const overview = page.getByRole('complementary', {name:'RSI Overview', exact:true});
  const expand = page.getByRole('button', {name:'Expand RSI Overview'});
  await expand.waitFor();
  await page.setViewportSize({width: 1440, height: 900});
  assert.equal(reads, 0);
  assert.equal(catalog, 0);
  assert.equal(reports, 0);
  return {page, overview, expand, errors, pending, counts: () => ({reads, reports, catalog})};
}

test('workflow cards match both edges of Main Agent replies at wide and narrow widths', async t => {
  const {page, errors} = await setupOverview(t, {
    timeline: [{kind: 'message', role: 'assistant', item_id: 'm1', started_seq: 1, run_id: 'run', turn_id: 'run',
      status: 'completed', project_reply: '已提交训练。', content: [{type: 'text', text: '已提交训练。'}]}],
    externalTasks: [{task_id: '3821', kind: 'workflow_run', workflow_name: 'DeepPCB SFT 训练', status: 'running',
      submitted_at: '2026-12-29T02:00:02Z', updated_at: '2026-12-29T02:03:41Z'}],
  });
  const log = page.getByRole('log', {name: 'Main Agent 消息记录'});
  const card = log.locator('.workflow-status');
  const reply = log.locator('[data-chat-source="agent"] > div');
  await reply.waitFor();
  await card.waitFor();
  for (const width of [1440, 390]) {
    await page.setViewportSize({width, height: 900});
    const a = await card.boundingBox();
    const b = await reply.boundingBox();
    assert.ok(a && b);
    assert.deepEqual([a.x, a.width], [b.x, b.width]);
    const input = await page.locator('.project-chat-composer .echo-composer-body').boundingBox();
    assert.ok(input);
    const frame = await page.locator('.main-agent-messages').boundingBox();
    assert.ok(frame);
    assert.deepEqual([frame.x, frame.width], [input.x, input.width]);
    assert.equal(a.x - frame.x, width === 390 ? 12 : 16);
    assert.ok(await log.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  assert.deepEqual(errors, []);
});

test('Main Agent shows each tool, duration and state in order with one disclosure', async t => {
  const turn = {run_id: 'run', turn_id: 'run', status: 'completed'};
  const message = (seq: number, reasoning: string, reply?: string) => ({
    ...turn, kind: 'message', item_id: 'm' + seq, started_seq: seq, role: 'assistant', reasoning,
    project_reply: reply, content: reply ? [{type: 'text', text: reply}] : [],
  });
  const tool = (seq: number, name: string, status = 'completed') => ({
    ...turn, kind: 'operation', item_id: 't' + seq, started_seq: seq, category: 'tool', agent_role: 'main', name, status,
    started_at: new Date(1000 * seq).toISOString(), completed_at: new Date(1000 * seq + 350).toISOString(),
    arguments: {path: 'private_dir/sample.json'}, output: [], thought: [],
  });
  const {page, errors} = await setupOverview(t, {timeline: [
    {...message(1, ''), role: 'user', content: [{type: 'text', text: '检查这批数据。'}]},
    tool(2, 'ls'), message(3, '', '已找到数据目录。'),
    message(4, '核对训练样本'), {...tool(5, 'read'), arguments: {path: 'private_dir/sample.json', activity_title: '检查样本字段'}}, tool(6, 'read'),
    message(7, '检查工作流'), tool(8, 'write', 'failed'), tool(9, 'validate_workflow_dsl'), tool(10, 'search'),
    message(11, '确认检查结果'), message(12, '', '配置检查完成。'),
    message(13, '检查可用资源'), tool(14, 'get_available_gpu'),
  ]});
  const log = page.getByRole('log', {name: 'Main Agent 消息记录'});
  await log.getByRole('button', {name:/查询可用算力/}).waitFor();
  const toggles = log.locator('details[data-message-reasoning] > summary');
  assert.equal(await toggles.count(), 2);
  assert.equal(await log.getByText('Main Agent', {exact: true}).count(), 0);
  assert.equal(await log.locator('[data-platform-card]').count(), 0);
  assert.deepEqual(await page.locator('.main-agent-messages').evaluate(el => {
    const style = getComputedStyle(el);
    return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth,
      style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius];
  }), ['1px', '0px', '0px', '0px', '9px', '9px', '0px', '0px']);
  assert.deepEqual(await page.locator('.main-agent-header').evaluate(el => {
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.borderBottomWidth];
  }), ['rgb(248, 250, 252)', '0px']);
  assert.equal(await page.locator('.project-chat-composer').evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
  assert.equal(await toggles.first().evaluate(el => getComputedStyle(el).fontWeight), '400');
  assert.ok(await toggles.first().evaluate(el =>
    getComputedStyle(el).color === getComputedStyle(el.querySelector('svg')!).color));
  assert.equal(await toggles.first().locator('../..').evaluate(el => getComputedStyle(el).borderWidth), '0px');
  assert.doesNotMatch(await log.innerText(), /核对训练样本|确认检查结果|检查可用资源/);
  assert.equal(await log.locator('[data-tool-activity]').count(), 0);
  const calls = log.locator('[data-main-tools] button[aria-expanded]');
  assert.equal(await calls.count(), 7);
  assert.equal(await calls.locator('[aria-label="执行耗时 350 ms"]').count(), 7);
  assert.equal(await log.locator('[data-main-tools] button[aria-expanded=true]').count(), 0);
  assert.ok(await calls.nth(3).getByText('失败', {exact:true}).isVisible());
  assert.doesNotMatch(await log.innerText(), /工具调用|全部成功|private_dir|未提供可展示的错误摘要/);
  assert.match(await calls.nth(1).innerText(), /检查样本字段/);
  assert.doesNotMatch(await log.innerText(), /sample\.json/);
  await toggles.first().click();
  await toggles.last().click();
  assert.match(await log.innerText(), /查看目录.*已找到数据目录.*核对训练样本.*检查样本字段.*读取文件.*检查工作流.*写入文件.*失败.*检查工作流配置.*搜索.*确认检查结果.*配置检查完成.*检查可用资源.*查询可用算力/s);
  await calls.nth(1).click();
  assert.equal(await log.locator('[data-main-tools] button[aria-expanded=true]').count(), 1);
  const details = log.getByRole('region', {name:'工具参数与输出'});
  assert.match(await details.innerText(), /private_dir\/sample\.json/);
  assert.equal(await details.evaluate(el => getComputedStyle(el).borderLeftWidth), '2px');
  await toggles.first().click();
  assert.doesNotMatch(await log.innerText(), /核对训练样本|检查工作流\s*\n|确认检查结果/);
  assert.equal(await calls.nth(1).getAttribute('aria-expanded'), 'true');
  assert.equal(await calls.count(), 7);
  await calls.nth(1).press('Enter');
  assert.equal(await details.count(), 0);
  assert.doesNotMatch(await log.innerText(), /private_dir/);
  assert.equal(await calls.locator('[aria-label="执行耗时 350 ms"]').count(), 7);
  assert.ok(await calls.evaluateAll(rows => rows.every(row => getComputedStyle(row).borderBlockWidth === '0px')));
  assert.deepEqual(errors, []);
});

test('Overview shows completed datasets from consecutive revisions with the same stage ID', async t => {
  const {page, overview, expand, errors} = await setupOverview(t, {revisions: true});
  const runs = new Set<string | null>();
  await page.route('**/observations/dashboard?**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('project_node_id') === 'data') runs.add(params.get('run_id'));
    return route.fulfill({status:404, json:{detail:'Not found'}});
  });
  await expand.click();
  await overview.getByRole('button', {name:/Dataset.*2\/2/}).click();
  assert.deepEqual(await overview.locator('summary').filter({hasText:/Export/}).allTextContents(),
    ['Export 1 · completed', 'Export 2 · completed']);
  await overview.locator('summary').filter({hasText:/Export 1/}).click();
  await t.waitFor(() => assert.equal(runs.size, 2), {timeout: 3000});
  assert.deepEqual(runs, new Set(['export-1', 'export-2']));
  assert.deepEqual(errors, []);
});

test('Overview reopens before revalidation, with no repeat reads for a report conflict', async t => {
  const {page, overview, expand, errors, pending, counts} = await setupOverview(t);
  const cold = await expand.evaluate(button => new Promise<number>(resolve => {
    const started = performance.now();
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[aria-label="Module overview"]')?.textContent?.includes('running')) return;
      observer.disconnect();
      requestAnimationFrame(() => resolve(performance.now() - started));
    });
    observer.observe(document.body, {childList:true, subtree:true, characterData:true});
    button.click();
    setTimeout(() => {observer.disconnect(); resolve(-1);}, 4000);
  }));
  assert.ok(cold >= 0);
  const running = overview.getByRole('button', {name:/Train.*running/});
  await running.waitFor();
  await page.waitForTimeout(1250);
  assert.equal(counts().reports, 1);
  assert.equal(counts().catalog, 0, 'research does not poll production rounds');
  assert.equal(await overview.getByText(/基模推理/).count(), 0);
  await page.getByRole('button', {name:'Collapse RSI Overview'}).click();
  await expand.waitFor();
  const warm = await expand.evaluate(button => new Promise<number>(resolve => {
    const started = performance.now();
    button.click();
    requestAnimationFrame(() => {
      const train = document.querySelector('[aria-label="Module overview"]');
      resolve(train?.textContent?.includes('running') ? performance.now() - started : -1);
    });
  }));
  assert.ok(warm >= 0, 'cached training status should be present on the first animation frame');
  await running.waitFor();
  t.diagnostic(`local open to status ${Math.round(cold)}ms, re-open to first frame with status ${Math.round(warm)}ms`);
  pending.resolve();
  await overview.getByRole('button', {name:/Train.*completed/}).waitFor();
  assert.equal(counts().reads, 2);
  assert.deepEqual(errors, []);
});

test('research composer keeps model and all actions in one row as the sidebar changes width', async t => {
  const {page, expand, pending, errors} = await setupOverview(t, {withBaseline:true, chatRunning:true});
  pending.resolve();
  const body = page.locator('.project-chat-composer .echo-composer-body');
  const model = body.getByRole('button', {name:/查看会话模型.*deepseek/});
  await model.waitFor();
  await body.getByRole('button', {name:'停止回复'}).waitFor();
  await body.getByRole('button', {name:'立即发给 Main Agent'}).waitFor();
  const draft = body.locator('textarea');
  await draft.fill('保留未发送内容');
  assert.equal(await body.locator('.echo-send').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(112, 80, 200)');
  await expand.click();
  for (const width of [1920, 1440, 1280, 1101, 1024, 820, 390, 320]) {
    if (width === 390) await page.getByRole('button', {name:'Collapse RSI Overview'}).click();
    await page.setViewportSize({width, height:760});
    const boxes = await body.getByRole('button').evaluateAll(buttons => buttons.map(button => {
      const {left, right, top, height} = button.getBoundingClientRect();
      return {left, right, bottom:top + height, center:top + height / 2, send:button.matches('[type=submit]')};
    }).sort((a,b) => a.left - b.left));
    const frame = await body.boundingBox();
    const chat = await page.locator('.main-agent-messages').boundingBox();
    assert.ok(frame && chat && Math.abs(frame.x - chat.x) < 1 && Math.abs(frame.width - chat.width) < 1);
    assert.ok(frame.height <= 82);
    const note = await body.getByText('模型筛选仅供测试，线上不提供', {exact:true}).boundingBox();
    assert.ok(note && note.x >= frame.x && note.x + note.width <= frame.x + frame.width
      && note.y + note.height <= frame.y + frame.height);
    assert.equal(boxes.length, 4);
    assert.ok(boxes.every(box => box.bottom <= note.y || box.right <= note.x || box.left >= note.x + note.width),
      'model notice overlaps an action at ' + width);
    assert.ok(boxes.every((box, i) => Math.abs(box.center - boxes[0].center) < 1 &&
      box.right > box.left && (!i || box.left >= boxes[i-1].right)), 'overlap or wrapping at ' + width);
    assert.ok(boxes[0].left >= frame.x && boxes[3].send && boxes[3].right <= frame.x + frame.width);
    assert.equal(await draft.inputValue(), '保留未发送内容');
  }
  await model.click();
  const panel = page.getByRole('dialog', {name:'当前会话模型'});
  await panel.getByText('deepseek-v4.1-flash-1017').waitFor();
  await panel.getByText('https://token-plan-cn-east-1.pyromind-asia.cn/v1').waitFor();
  assert.deepEqual(errors, []);
});

test('long tool history scrolls inside the chat without adding blank space below the composer', async t => {
  const timeline = Array.from({length: 80}, (_, i) => ({
    kind: 'operation', item_id: 'read-' + i, started_seq: i + 1, category: 'tool', agent_role: 'main',
    name: 'read', status: 'completed', run_id: 'run', turn_id: 'turn', arguments: {}, output: [], thought: [],
  }));
  const {page, errors} = await setupOverview(t, {timeline});
  const log = page.getByRole('log', {name: 'Main Agent 消息记录'});
  const calls = log.getByRole('button', {name: /read.*已成功/});
  await calls.last().waitFor();
  assert.equal(await calls.count(), timeline.length);
  for (const width of [1470, 390]) {
    await page.setViewportSize({width, height: 801});
    await log.evaluate(el => { el.scrollTop = 0; });
    const latest = page.getByRole('button', {name: '查看最新消息 ↓'});
    await latest.waitFor();
    assert.ok(await log.evaluate(el => el.scrollHeight > el.clientHeight));
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 801);
    await latest.click();
    await latest.waitFor({state: 'hidden'});
    await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    assert.ok(await log.evaluate(el => el.scrollTop > 0));
    // Narrow screens keep the collapsed RSI sidebar below the workspace.
    assert.ok(await page.locator('.project-chat-composer').evaluate(el => {
      const workspace = el.closest('.echomind-project-workspace')!;
      const bottom = el.getBoundingClientRect().bottom;
      return bottom <= window.innerHeight && Math.abs(bottom - workspace.getBoundingClientRect().bottom) < 2;
    }));
  }
  assert.deepEqual(errors, []);
});

test('research chat grows to the composer as the workspace resizes', async t => {
  const {page, expand, pending, errors} = await setupOverview(t);
  pending.resolve();
  await expand.click();
  const chat = page.getByRole('region', {name: 'Main Agent 消息', exact: true});
  const composer = page.locator('.project-chat-composer');
  await chat.waitFor();
  assert.equal(await page.getByRole('region', {name: '任务执行队列'}).count(), 0);
  const heights: number[] = [];
  for (const height of [1213, 913]) {
    await page.setViewportSize({width: 2045, height});
    const box = await chat.boundingBox();
    const input = await composer.boundingBox();
    assert.ok(box && input);
    const gap = input.y - box.y - box.height;
    t.diagnostic(`research viewport ${height}px, chat ${box.height}px, gap ${gap}px`);
    assert.ok(gap >= 0 && gap <= 12);
    assert.ok(input.y + input.height <= height + 1);
    heights.push(box.height);
  }
  assert.ok(heights[0] - heights[1] >= 290);
  await page.getByRole('button', {name:'Collapse RSI Overview'}).click();
  await page.setViewportSize({width: 390, height: 680});
  assert.ok((await chat.boundingBox())!.height >= 150);
  await page.locator('.project-chat-composer textarea').fill('保留输入');
  const mobileInput = await composer.boundingBox();
  assert.ok(mobileInput && mobileInput.y + mobileInput.height <= 681);
  assert.deepEqual(errors, []);
});

test('baseline without an Init node loads its own dashboard, then opens a read-only report on demand', async t => {
  const {page, expand, overview, pending, errors} = await setupOverview(t, {withBaseline:true, withInit:false});
  pending.resolve();
  const baselineRequests: string[] = [];
  const dashboardRequests: string[] = [];
  await page.route('**/observations/dashboard?**', route => {
    const query = new URL(route.request().url()).searchParams;
    dashboardRequests.push(query.toString());
    const nodeId = query.get('project_node_id');
    return route.fulfill({json:{
      context:{project_id:'project', conversation_id:'c', phase:'research', stage_type:'init',
        config_version:'cfg', project_node_id:nodeId, metrics:[], execution_status:'succeeded',
        report_ready:true, capabilities:['getTask']},
      template:{id:'base-v1', project_node_id:nodeId, sdk_version:'rsi-html-v1',
        html:'<html><head></head><body><script>pyromind.getTask().then(t=>document.body.textContent=t.project_node_id)</script></body></html>'},
      catalog:{},
    }});
  });
  await page.route('**/api/v2/echomind/conversations/c/preparation/baseline-report?run_id=base-run', route => {
    const method = route.request().method();
    if (method === 'OPTIONS') return route.fulfill({status:204});
    baselineRequests.push(method);
    if (baselineRequests.length === 1) return route.fulfill({status:409, json:{detail:'基模结果暂不可用'}});
    return route.fulfill({json:{run_id:'base-run', html:'<html><body>报告 ' + method + '</body></html>', scored:true}});
  });
  await expand.click();
  await overview.getByRole('button', {name:/Train.*running/}).waitFor();
  const row = overview.getByRole('button', {name:/^Baseline/});
  assert.match(await row.innerText(), /408 条样本/);
  assert.doesNotMatch(await row.innerText(), /原预测重评分/);
  await row.click();
  await page.frameLocator('iframe[title="init · 节点展示"]').getByText('baseline:base-run').waitFor();
  assert.deepEqual(dashboardRequests, ['project_node_id=baseline%3Abase-run']);
  assert.deepEqual(baselineRequests, []);
  await overview.getByRole('button', {name:'查看基模评测报告'}).click();
  const dialog = page.getByRole('dialog', {name:'基模评测报告'});
  await dialog.getByRole('alert').waitFor();
  await dialog.getByRole('button', {name:'重新读取'}).click();
  const frame = dialog.frameLocator('iframe');
  await frame.getByText('报告 GET').waitFor();
  assert.equal(await dialog.locator('iframe').getAttribute('sandbox'), 'allow-scripts');
  assert.deepEqual(await dialog.getByRole('button').allTextContents(), ['关闭']);
  await dialog.getByText(/已评分/).waitFor();
  await dialog.getByRole('button', {name:'关闭'}).click();
  assert.equal(await dialog.isVisible(), false);
  assert.deepEqual(baselineRequests, ['GET','GET']);
  assert.deepEqual(errors, []);
});

test('project baseline shares the existing row in both views and retains the research report', async t => {
  const {page, overview, expand, errors, pending} = await setupOverview(t, {withBaseline: true});
  pending.resolve();
  assert.equal(await page.getByText(/基模推理/).count(), 0);
  await expand.click();
  await overview.getByRole('button', {name: /Train.*running/}).waitFor();
  const row = overview.getByRole('button', {name: /^Baseline/});
  const workspaces = page.getByRole('navigation', {name: '项目工作区'});
  const input = page.locator('.project-chat-composer textarea');
  await input.fill('保留未发送内容');
  for (const view of ['研发', '生产']) {
    const tab = workspaces.getByRole('button', {name: new RegExp('^' + view)});
    await tab.click();
    assert.equal(await tab.getAttribute('aria-pressed'), 'true');
    assert.equal(await overview.getByRole('group', {name:'看板视图'}).count(), 0);
    if (view === '生产') {
      await overview.getByRole('tabpanel', {name:'RSI Overview'}).waitFor();
      assert.deepEqual(await overview.getByRole('tab').allTextContents(), ['RSI Overview', '飞轮大盘']);
      await overview.getByRole('tab', {name:'RSI Overview'}).press('End');
      await overview.getByRole('tabpanel', {name:'飞轮大盘'}).waitFor();
      await overview.getByRole('tab', {name:'飞轮大盘'}).press('Home');
      await overview.getByText('等待第一批数据。').waitFor();
      assert.equal(new URL(page.url()).searchParams.get('view'), 'runtime');
      assert.equal(await page.getByRole('navigation', {name:'EchoMind 导航'}).count(), 0);
      assert.equal(await input.isVisible(), true);
      assert.equal(await page.getByRole('region', {name:'任务执行队列'}).count(), 0);
      assert.equal(await page.getByRole('button', {name:'项目信息与连接设置'}).innerText(), 'Demo');
      await page.getByRole('heading', {name:'Main Agent · 飞轮对话'}).waitFor();
      await page.getByRole('button', {name:'继续执行'}).waitFor();
      await page.getByRole('button', {name:'立即发给 Main Agent'}).waitFor();
      assert.match(await input.getAttribute('placeholder') ?? '', /飞轮进度/);
      assert.equal(await input.inputValue(), '保留未发送内容');
    } else assert.equal(await overview.getByRole('tablist').count(), 0);
    assert.equal(await row.count(), 1);
    assert.match(await row.innerText(), /基模推理 · 已完成 · 任务 3334 · 原预测重评分 3586/);
    assert.equal(await page.getByText(/基模推理 · 已完成/).count(), 1);
    await row.click();
    const data = overview.getByLabel('基模推理详情');
    const details = await data.innerText();
    assert.match(details, /共 2 条样本，1 条生成失败/);
    assert.match(details, /\/workspace\/results\/base/);
    assert.match(details, /原预测重评分 · 已完成 · 任务 3586/);
    assert.match(details, /s1 · 校准 1 → 复评 0.8/);
    assert.match(details, /active-1/);
    assert.match(details, /pending-2/);
    assert.match(details, /已核对样本/);
    if (view === '研发') {
      const report = overview.getByRole('link', {name:'基线评估报告'});
      assert.equal(await report.getAttribute('href'), '#echomind-report=base-report&view=readable');
    }
    await row.click();
    assert.equal(await data.count(), 0);
  }
  await workspaces.getByRole('button', {name:'研发'}).click();
  await page.getByRole('navigation', {name:'EchoMind 导航'}).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('view'), false);
  assert.equal(await input.inputValue(), '保留未发送内容');
  assert.deepEqual(errors, []);
});

test('first publication returns to research and restores the debug step on re-entry', async t => {
  const {page, pending, errors} = await setupOverview(t);
  pending.resolve();
  await page.setViewportSize({width: 666, height: 641});
  const graph = {nodes: [], edges: []};
  await page.route('**/projects/project', route => route.fulfill({json: {
    project: {project_id: 'project', lifecycle: 'development', conversation_id: 'c'}, graph,
  }}));
  await page.route('**/projects/project/publication/versions?**', route => route.fulfill({json: {
    versions: [], active_version: null, active_release_id: null, draft: null,
  }}));
  await page.route('**/projects/project/runtime-contract/draft', route => route.fulfill({json: {
    ...graph, content_sha256: 'draft', issues: [], assumptions: [],
  }}));
  await page.route('**/projects/project/lineage/runs?**', route => route.fulfill({json: {
    items: [], next_cursor: null, production_release_id: null,
  }}));
  const enter = page.getByRole('button', {name: '调试与发布', exact: true});
  const exit = page.getByRole('button', {name: '返回研发', exact: true});
  await enter.click();
  await page.getByRole('button', {name: '下一步 · 调试验证'}).click();
  await exit.click();
  await enter.waitFor();
  assert.equal(new URL(page.url()).searchParams.has('view'), false);
  assert.equal(await page.getByRole('button', {name: '研发', exact: true}).getAttribute('aria-pressed'), 'true');
  await enter.click();
  await page.getByRole('heading', {name: '调试验证', exact: true}).waitFor();
  assert.equal(await exit.isVisible(), true);
  assert.deepEqual(errors, []);
});

test('mobile runtime links preserve the selected debug run and open the sidebar on demand', async t => {
  const {page, expand, overview, pending, errors} = await setupOverview(t);
  pending.resolve();
  await page.setViewportSize({width: 390, height: 820});
  await page.goto('/?chat=echomind&userId=1001&project=project&conversation=c&view=runtime&debugRun=r1');
  const workspaces = page.getByRole('navigation', {name:'项目工作区'});
  const production = workspaces.getByRole('button', {name:/^生产/});
  await production.waitFor();
  assert.equal(await production.getAttribute('aria-pressed'), 'true');
  await expand.click();
  await overview.getByText('等待第一批数据。').waitFor();
  assert.equal(await page.getByRole('main').isVisible(), false);
  await overview.getByRole('button', {name:'Collapse RSI Overview'}).click();
  await page.getByRole('main').waitFor();
  await workspaces.getByRole('button', {name:'研发'}).click();
  await page.getByRole('navigation', {name:'EchoMind 导航'}).waitFor();
  await production.click();
  assert.equal(new URL(page.url()).searchParams.get('debugRun'), 'r1');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.deepEqual(errors, []);
});

test('production links workflow nodes to one RSI panel and keeps intervention notices reachable', async t => {
  const {page, overview, expand, pending, errors} = await setupOverview(t, {needsConfirmation: true});
  pending.resolve();
  const run = {project_id:'project', run_id:'round-3', round_no:3, execution_mode:'published',
    release_id:'rel', created_at:'2026-12-02T10:00:00Z', status:'succeeded', archive_status:'verified',
    current_stage_ids:[], promotion_result:{}, source_batch_id:'batch', inputs:{}, trigger:'tracer_batch'};
  const nodes = ['training', 'validator'].map((node_id, i) => ({
    node_id, node_type: i === 0 ? 'train' : 'evaluator', title: i === 0 ? '训练' : '评测',
    attempts: [{stage_run_id: 'stage-' + i, attempt:1, status:'succeeded', task_ids: ['task-' + i], inputs:[], outputs:[]}],
  }));
  await page.route('**/projects/project/graph-runs', route => route.fulfill({json:[run]}));
  await page.route('**/projects/project/graph-runs/round-3', route => route.fulfill({json:{
    run, stage_runs: nodes.map(node => ({...node.attempts[0], node_id:node.node_id, node_type:node.node_type, task_runs:[]})), task_runs:[],
  }}));
  await page.route('**/projects/project/lineage/runs?**', route => route.fulfill({json:{
    production_release_id:'rel', next_cursor:null, items:[run],
  }}));
  await page.route('**/projects/project/lineage/runs/round-3', route => route.fulfill({json:{
    run, nodes, report_candidate_id:null, archive_uri:null, issues:[],
  }}));
  const tabs = page.getByRole('navigation', {name:'项目工作区'});
  await tabs.getByRole('button', {name:/^生产/}).click();
  await tabs.getByText('V2', {exact:true}).waitFor();
  await page.getByRole('button', {name:'查看待确认事项'}).click();
  await page.getByText('核对测试任务', {exact:true}).waitFor();
  assert.equal(await page.locator('.project-chat-composer').isVisible(), true);
  for (const [label, moduleId] of [['轨迹采集', 'tracer'], ['Train', 'train'], ['Eval', 'eval']]) {
    await expand.waitFor();
    const stage = page.locator('.fw-track button').filter({hasText: label});
    await stage.click();
    await overview.locator(`[data-module="${moduleId}"] > button[aria-expanded=true]`).waitFor();
    await overview.getByRole('tab', {name:'RSI Overview', selected:true}).waitFor();
    await overview.getByRole('tabpanel', {name:'RSI Overview'}).getByText(/第 3 轮/).first().waitFor();
    assert.equal(await overview.getByRole('combobox', {name:'历史轮次'}).count(), 1);
    await overview.getByRole('tab', {name:'飞轮大盘'}).click();
    await overview.getByRole('tabpanel', {name:'飞轮大盘'}).waitFor();
    await overview.getByRole('button', {name:'Collapse RSI Overview'}).click();
  }
  assert.deepEqual(errors, []);
});

test('both narrow-screen shortcuts open the requested panel and share the selected production round', async t => {
  const {page, overview, expand, pending, errors} = await setupOverview(t);
  pending.resolve();
  await page.setViewportSize({width:666, height:641});
  const runs = [3, 2].map(n => ({
    project_id:'project', run_id:'round-' + n, round_no:n, execution_mode:'published', release_id:'rel',
    created_at:`2026-12-0${n}T10:00:00Z`, status:'succeeded', archive_status:'verified', source_batch_id:'batch-' + n,
    current_stage_ids:[], promotion_result:{}, inputs:{}, trigger:'tracer_batch',
  }));
  await page.route('**/projects/project/graph-runs', route => route.fulfill({json:runs}));
  for (const run of runs) {
    await page.route('**/projects/project/graph-runs/' + run.run_id, route => route.fulfill({json:{
      run, stage_runs:[], task_runs:[],
    }}));
  }
  await page.route('**/projects/project/lineage/runs?**', route => route.fulfill({json:{
    production_release_id:'rel', next_cursor:null, items:runs,
  }}));
  for (const run of runs) {
    await page.route('**/projects/project/lineage/runs/' + run.run_id, route => route.fulfill({json:{
      run, nodes:[], report_candidate_id:null, archive_uri:null, issues:[],
    }}));
  }
  await page.route('**/projects/project/flywheel-dashboard', route => route.fulfill({json: {
    project_id: 'project', serving:null, serving_model_key:null, deployments:[], partial:false,
    collection: {total_samples:55, unique_samples:55, failed_samples:0, batch_count:2},
    rounds: runs.toReversed().map(run => ({...run, training_strategy:'published', release_version:2,
      collection_count:run.round_no === 2 ? 22 : 33, evaluations:[], dashboard_metrics:[], metrics_frozen:true})),
  }}));
  await page.getByRole('navigation', {name:'项目工作区'}).getByRole('button', {name:/^生产/}).click();
  const openDashboard = overview.getByRole('button', {name:'飞轮大盘'});
  await openDashboard.waitFor();
  const composer = page.locator('.project-chat-composer textarea');
  await composer.fill('先看本轮结果');
  await page.getByRole('button', {name:'立即发给 Main Agent'}).waitFor();
  await composer.press('Escape');
  assert.deepEqual(await overview.getByRole('button').allTextContents(), ['RSI Overview', '飞轮大盘']);
  await openDashboard.click();
  const dashboard = overview.getByRole('tabpanel', {name:'飞轮大盘'});
  await dashboard.waitFor();
  const picker = overview.getByRole('combobox', {name:'历史轮次'});
  await picker.selectOption('round-2');
  await dashboard.getByRole('heading', {name:'第 2 轮评测'}).waitFor();
  assert.equal(await page.getByRole('main').isVisible(), false);
  await overview.getByRole('tab', {name:'飞轮大盘'}).press('ArrowRight');
  await overview.getByRole('tabpanel', {name:'RSI Overview'}).getByText(/第 2 轮/).first().waitFor();
  assert.equal(await picker.inputValue(), 'round-2');
  await overview.getByRole('button', {name:'Collapse RSI Overview'}).click();
  assert.equal(await composer.inputValue(), '先看本轮结果');
  await expand.click();
  await overview.getByRole('tab', {name:'RSI Overview', selected:true}).waitFor();
  assert.equal(await picker.inputValue(), 'round-2');
  await overview.getByRole('tab', {name:'飞轮大盘'}).click();
  await picker.selectOption({label:'当前进度'});
  await dashboard.getByRole('heading', {name:'第 3 轮评测'}).waitFor();
  assert.equal(await picker.inputValue(), '');
  await page.setViewportSize({width: 2354, height: 1118});
  const main = page.getByRole('main');
  const switcher = main.getByRole('combobox', {name:'切换飞轮轮次'});
  await switcher.waitFor();
  assert.equal(await main.getByText('轮次记录').count(), 0);
  const records = dashboard.getByRole('region', {name:'轮次记录'});
  await records.getByRole('button', {name:/第 2 轮/}).click();
  assert.equal(await switcher.inputValue(), 'round-2');
  const workflow = main.getByRole('region', {name:'生产飞轮'});
  const menu = workflow.getByLabel('飞轮第2轮更多操作');
  await menu.click();
  const remove = workflow.getByRole('button', {name:'删除本轮数据'});
  await remove.click({trial:true});
  const item = await remove.boundingBox();
  const card = await workflow.boundingBox();
  assert.ok(item && card && item.x > card.x + card.width / 2 && item.x + item.width <= card.x + card.width
    && item.y >= card.y && item.y + item.height <= card.y + card.height, 'round menu opens inside the right side of the workflow');
  await switcher.selectOption({label:'跟随当前进度'});
  await dashboard.getByRole('heading', {name:'第 3 轮评测'}).waitFor();
  await workflow.getByLabel('飞轮第3轮更多操作').waitFor();
  assert.equal(await remove.isVisible(), false);
  const chat = await main.getByRole('region', {name:'Main Agent 消息'}).boundingBox();
  const flow = await workflow.boundingBox();
  assert.ok(chat && flow);
  t.diagnostic('workflow to chat gap ' + (chat.y - flow.y - flow.height) + 'px, chat height ' + chat.height + 'px');
  assert.ok(chat.y - flow.y - flow.height < 90, 'no unused space under the workflow');
  assert.ok(chat.height > 500, 'agent messages use the available height');
  assert.deepEqual(errors, []);
});

test('published Eval reuses results on reopen and serves the bound report to the original iframe', async t => {
  const {page, overview, expand, errors, pending} = await setupOverview(t);
  pending.resolve();
  const run = {run_id:'quality-1', round_no:1, execution_mode:'published', release_id:'rel',
    status:'succeeded', archive_status:'verified', created_at:'2026-12-02T10:00:00Z'};
  const nodes = [{node_id:'quality', node_type:'evaluator', attempts:[
    {stage_run_id:'try1', attempt:1, status:'succeeded', task_ids:[], inputs:[], outputs:[]},
  ]}];
  const reads = {views:0, task:0, report:0};
  await page.route('**/projects/project/flywheel-dashboard', route => route.fulfill({json:{
    project_id:'project', rounds:[{...run, training_strategy:'grpo', collection_count:20, metrics_frozen:true,
      evaluations:[{eval_run_id:88, step:10, selected:false, sample_count:20, metrics:{custom_loss:0.21, quality:0.82}}],
      dashboard_metrics:[
        {key:'quality', label:'质量', unit:'ratio', primary:false, direction:'maximize'},
        {key:'custom_loss', label:'预测误差', unit:'number', primary:true, direction:'minimize'},
      ]}],
    serving:null, serving_model_key:null, deployments:[], partial:false,
    collection:{total_samples:20, unique_samples:null, failed_samples:null, batch_count:1},
  }}));
  await page.route('**/projects/project/lineage/runs?**', route => route.fulfill({json:{
    production_release_id:'rel', next_cursor:null, items:[run],
  }}));
  await page.route('**/projects/project/lineage/runs/quality-1', route => route.fulfill({json:{
    run, nodes, report_candidate_id:'model1', archive_uri:null, issues:[],
  }}));
  const context = {phase:'flywheel', project_id:'project', conversation_id:'c', release_id:'rel', graph_run_id:'quality-1',
    config_version:'cfg', project_node_id:'quality', stage_type:'eval', stage_run_id:'try1', candidate_id:'model1',
    execution_status:'succeeded', report_ready:true, metrics:[], capabilities:['getTask', 'getReport']};
  await page.route('**/observations/dashboard?**', route => {
    reads.views++;
    return route.fulfill({json:{context, catalog:{}, template:{id:'quality-v1', project_node_id:'quality',
      sdk_version:'rsi-html-v1', html:`<html><head></head><body><script>
        (async () => {
          const task = await pyromind.getTask();
          const report = await pyromind.getReport();
          const candidate = report.data.documents.find(d => d.source_role === 'selection_report');
          document.body.textContent = task.graph_run_id + ' score=' + candidate.data.reports[0].metrics.quality;
        })();
      </script></body></html>`}}});
  });
  await page.route('**/observations/dashboard-state?**', route => {reads.task++; return route.fulfill({json:{context}});});
  await page.route('**/observations/dashboard-report?**', route => {
    reads.report++;
    return route.fulfill({json:{data:{
      documents:[], documents_unavailable:[{code:'report_source_missing'}],
      projections:[{role:'primary_report', source_role:'selection_report', preservation:'derived', derived_from:'eval_report',
        data:{reports:[{metrics:{quality:0.82}}]}}],
    }}});
  });
  await page.getByRole('navigation', {name:'项目工作区'}).getByRole('button', {name:/^生产/}).click();
  await expand.click();
  const row = overview.locator('[data-module="eval"] > button');
  await row.getByText('预测误差 · #88').waitFor({timeout:5000});
  assert.match(await row.innerText(), /0\.21/);
  const body = page.frameLocator('aside iframe').getByText('quality-1 score=0.82');
  for (let i = 0; i < 2; i++) {
    const start = performance.now();
    await row.click();
    await body.waitFor({timeout:5000});
    await overview.getByText(/原始评测文件缺失/).waitFor({timeout:3000});
    t.diagnostic('Local mock Eval open ' + (i+1) + ' ' + Math.round(performance.now() - start) + 'ms');
    await row.click();
    await overview.locator('iframe').waitFor({state:'detached'});
  }
  assert.deepEqual(reads, {views:1, task:0, report:1});
  assert.deepEqual(errors, []);
});

test('checkpoint progress is visible during training before the selection task starts', async t => {
  const {page, overview, expand, errors, pending} = await setupOverview(t, {checkpoints: true});
  await expand.click();
  const row = overview.getByRole('button', {name:/^Evaluation.*running.*模型合并中.*CK 132/});
  await row.click();
  const progress = overview.getByLabel('检查点评测进度');
  await progress.locator('summary').filter({hasText: '脚本预检完成 · 自动修复 1 次'}).click();
  await progress.getByText('CK 66').click();
  const execution = progress.getByRole('group', {name: '平台执行耗时估算'});
  assert.match(await execution.innerText(), /进程启动前\s*209.5 秒/);
  assert.match(await execution.innerText(), /模型推理\s*69.5 秒/);
  assert.match(await execution.innerText(), /进程结束至平台完成\s*15.3 秒/);
  assert.match(await execution.innerText(), /平台完成至回读\s*4.9 秒/);
  assert.equal(await execution.locator('i').count(), 5);
  const studio = progress.getByRole('group', {name: 'Studio 任务计时'});
  const timing = await studio.innerText();
  assert.match(timing, /创建至开始\s*2\.0 秒/);
  assert.match(timing, /任务执行\s*293\.0 秒/);
  assert.match(timing, /开始至节点 18\s*3\.0 秒/);
  assert.match(timing, /节点 18\s*191\.0 秒/);
  assert.match(timing, /节点间隔\s*10\.0 秒/);
  assert.match(timing, /节点 10\s*83\.0 秒/);
  assert.match(timing, /节点 10 结束至任务完成\s*6\.0 秒/);
  assert.doesNotMatch(timing, /排队|加载/);
  assert.match(await progress.innerText(), /301.0 秒/);
  await progress.getByText('CK 132').click();
  assert.match(await progress.innerText(), /\d{2}:\d{2}:\d{2} – 进行中/);
  assert.equal(await progress.getByRole('alert').count(), 0);
  await page.setViewportSize({width: 390, height: 820});
  assert.equal(await progress.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
  pending.resolve();
  assert.deepEqual(errors, []);
});

test('provisional evaluation report does not hide later checkpoints', async t => {
  const {overview, expand, errors, pending} = await setupOverview(t, {checkpoints: true, provisional: true});
  await expand.click();
  await overview.getByRole('button', {name:/^Evaluation.*running.*模型合并中.*CK 132/}).waitFor();
  pending.resolve();
  assert.deepEqual(errors, []);
});


test('a registered checkpoint displays verified rank metrics before final selection', async t => {
  const {page, overview, expand, errors, pending} = await setupOverview(t, {checkpoints: true, provisional: true});
  await page.route('**/observations/report-details?**', route => route.fulfill({json:{
    project_id:'project', project_node_id:'eval', report_version_ids:['r'], files:[], issues:[],
    metrics:[{label:'micro_f1', value:0.08135, unit:'ratio'}, {label:'micro_recall', value:0.08266, unit:'ratio'}],
  }}));
  await expand.click();
  const row = overview.getByRole('button', {name:/^Evaluation.*running.*模型合并中.*CK 132/});
  await row.click();
  pending.resolve();
  await overview.getByText('检查点报告已发布，选模完成后将更新汇总').waitFor();
  await overview.getByText('8.135%', {exact:true}).waitFor();
  await overview.getByText('8.266%', {exact:true}).waitFor();
  assert.equal(await overview.getByText(/归属校验|无法解析|产物校验提示/).count(), 0);
  assert.ok(await row.isVisible());
  assert.deepEqual(errors, []);
});


test('Eval keeps expanded checkpoint timings open when the selected model moves ahead of progress', async t => {
  const {page, overview, expand, pending, errors} = await setupOverview(t, {
    checkpoints: true, provisional: true, selectedModel: '/workspace/board/checkpoint-396/merged',
  });
  await page.clock.install();
  await expand.click();
  await overview.getByRole('button', {name:/^Evaluation/}).click();
  const progress = overview.getByLabel('检查点评测进度');
  await progress.getByText('CK 66').click();
  const timings = progress.getByRole('group', {name:'Studio 任务计时'});
  assert.ok(await timings.isVisible());
  const card = overview.getByRole('region', {name:'选中模型'});
  assert.equal(await card.count(), 0);
  pending.resolve();
  await page.clock.fastForward(5100);
  await card.waitFor();
  assert.ok(await timings.isVisible());
  assert.ok(await card.evaluate(el => el.getBoundingClientRect().top) < await progress.evaluate(el => el.getBoundingClientRect().top));
  assert.deepEqual(errors, []);
});

test('Eval shows the selected model before dashboard discovery and until the matching template reads its report', async t => {
  const selectedModel = '/workspace/board/checkpoint-396/merged-model-0123456789abcdef';
  const {page, overview, expand, errors, pending} = await setupOverview(t, {selectedModel});
  const reportGate = Promise.withResolvers<void>();
  t.after(() => reportGate.resolve());
  const details = {project_id:'project', project_node_id:'eval', report_version_ids:['r'], files:[], issues:[],
    primary_metric:'micro_f1', metrics:[{label:'micro_f1', value:0.08135, unit:'ratio'}]};
  let ready = false;
  let reads = 0;
  let templateReads = 0;
  await page.route('**/observations/report-details?**', async route => {
    reads++;
    await pending.promise;
    await route.fulfill({json:details});
  });
  await page.route('**/observations/dashboard?**', async route => {
    const version = new URL(route.request().url()).searchParams.get('report_version_id');
    await pending.promise;
    const context = {phase:'research', project_id:'project', conversation_id:'c', plan_sequence:1, config_version:'cfg',
      project_node_id:'eval', stage_type:'eval', run_id:'select', report_version_id:version, execution_status:'succeeded',
      report_ready:true, metrics:[], capabilities:['getTask','getReport']};
    await route.fulfill({json:{context, catalog:{}, template: ready && version === 'r' ? {
      id:'final', project_node_id:'eval', sdk_version:'rsi-html-v1',
      html:'<html><head></head><body><script>(async()=>{await pyromind.getTask(); const r=await pyromind.getReport(); document.body.textContent="Final "+r.data.primary_metric;})();</script></body></html>',
    } : null}});
  });
  await page.route('**/observations/dashboard-report?**', async route => {
    templateReads++;
    await reportGate.promise;
    await route.fulfill({json:{kind:'observation', data:details}});
  });
  await expand.click();
  const row = overview.getByRole('button', {name:/^Evaluation.*已选模型.*CK 396/});
  await row.click();
  const card = overview.getByRole('region', {name:'选中模型'});
  await card.getByText('选中模型 · 第 396 步').waitFor();
  assert.equal(await card.locator('code').innerText(), selectedModel);
  assert.equal(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  pending.resolve();
  await overview.locator('[data-module="eval"] .rsi-module-body').getByText('8.135%', {exact:true}).waitFor();
  assert.ok(await card.isVisible());
  assert.equal(templateReads, 0);
  const choice = overview.getByLabel('执行／报告');
  await choice.selectOption('report:old');
  await overview.getByText(/此历史执行动态看板不可用/).waitFor();
  assert.equal(await card.count(), 0);
  ready = true;
  const request = page.waitForRequest('**/observations/dashboard-report?**');
  await choice.selectOption('report:r');
  await request;
  assert.ok(await card.isVisible());
  reportGate.resolve();
  await page.frameLocator('aside iframe').getByText('Final micro_f1').waitFor();
  await card.waitFor({state:'detached'});
  assert.equal(reads, 1);
  assert.equal(templateReads, 1);
  assert.deepEqual(errors, []);
});

test('selection previews share the verified model and keep ordinary raw reports unchanged', async t => {
  const {page, pending, errors} = await setupOverview(t, {checkpoints:true});
  const path = '/workspace/models/deeppcb/plan-run/checkpoint-396/merged-model-0123456789abcdef';
  const checkpoint = '/workspace/models/deeppcb/plan-run/checkpoint-396';
  const model = {step:396, model_path:path, checkpoint};
  const comparison = {selected_step:396, selected_model:path, selected_checkpoint:checkpoint, training_run:'train',
    attempt_ids:['a'], ranking_order:['micro_f1'], failed_steps:[], summary:'已完成选模。',
    reports:[{...model, status:'completed', attempt_id:'a', metrics:{micro_f1:0.7438645, num_samples:225},
      verified_execution:{...model, run_id:817, training_run:'train'}}]};
  await page.route('**/reports/*', route => route.fulfill({json:{
    text: JSON.stringify(route.request().url().endsWith('/v2') ? comparison : {summary:'旧报告'}),
  }}));
  // Keep this test independent of browser grants and the user's clipboard.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable:true,
    value:{writeText:async (value: string) => { document.body.dataset.copied = value; }}}));
  const dialog = page.getByRole('dialog', {name:'报告预览'});
  const chosen = dialog.getByRole('region', {name:'选中模型'});
  for (const [view, width] of [['', 1440], ['&view=readable', 390]] as const) {
    await page.setViewportSize({width, height:850});
    await page.evaluate(hash => { window.location.hash = hash; }, 'echomind-report=v2' + view);
    await chosen.waitFor();
    assert.equal(await chosen.locator('code').innerText(), path);
    assert.match(await chosen.innerText(), /第 396 步/);
    assert.match(await chosen.innerText(), /74.39%/);
    assert.equal(await chosen.locator('a').count(), 0);
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await chosen.getByRole('button', {name:'复制路径'}).click();
    assert.equal(await page.locator('body').getAttribute('data-copied'), path);
    await dialog.getByText('报告原文（JSON）').click();
    assert.match(await dialog.locator('pre').innerText(), /selected_model/);
    await dialog.getByRole('button',{name:'关闭'}).click();
    await dialog.waitFor({state:'hidden'});
  }
  await page.evaluate(() => { window.location.hash = 'echomind-report=v1'; });
  await dialog.locator('pre').waitFor();
  assert.equal(await chosen.count(), 0);
  assert.equal(await dialog.locator('pre').innerText(), JSON.stringify({summary:'旧报告'}, null, 2));
  pending.resolve();
  assert.deepEqual(errors, []);
});

test('toggling reasoning preserves the leading tool, live call and open details across a handoff', async t => {
  const common = {turn_id: 'r', run_id: 'r', status:'completed'};
  const step = (seq: number) => ({...common, kind:'message', item_id:'m'+seq, role:'assistant',
    started_seq:seq, reasoning: '检查进展 ' + seq, content:[]});
  const call = (seq: number, name: string, role: string, status = 'completed') => ({
    ...common, kind:'operation', item_id:'op'+seq, agent_role:role, category:'tool', name, status,
    arguments:{}, output:[], thought:[], started_seq:seq,
  });
  const {page, errors} = await setupOverview(t, {activeRun:'r', timeline:[
    step(1), call(2, 'read', 'main'), call(3, 'handoff_to_platform', 'main'),
    call(5, 'edit', 'platform', 'failed'), step(6), call(7, 'terminal', 'platform', 'running'),
  ]});
  const log = page.getByRole('log', {name:'Main Agent 消息记录'});
  const groups = log.locator('[data-main-tools]');
  const platform = log.locator('[data-platform-inline]');
  const header = platform.locator(':scope > summary');
  await header.waitFor();
  assert.equal(await platform.getAttribute('open'), null);
  assert.match(await header.innerText(), /执行中.*工具调用 2 次.*失败 1 次/s);
  assert.doesNotMatch(await header.innerText(), /正在执行|运行命令/);
  assert.equal(await header.locator('svg').count(), 2); // timer and disclosure only
  assert.equal(await header.locator('.platform-agent-name').evaluate(el => el.previousElementSibling === null), true);
  assert.equal(await groups.count(), 1);
  assert.match(await groups.first().innerText(), /读取文件/);
  assert.equal(await groups.first().getByLabel('执行耗时 —').count(), 1);
  assert.doesNotMatch(await groups.first().innerText(), /安排平台执行|耗时/);
  assert.equal(await platform.getByRole('button', {name:/terminal/}).isVisible(), false);
  await header.click();
  await platform.getByRole('button', {name:/terminal/}).waitFor();
  const disclosure = platform.locator('[data-message-reasoning] summary');
  const edit = platform.getByRole('button', {name:/edit/});
  await edit.click();
  const before = await header.innerText();
  await disclosure.click();
  await platform.getByText('检查进展 6', {exact: true}).waitFor();
  assert.equal(await platform.locator('.platform-call').count(), 2);
  assert.equal(await header.innerText(), before);
  assert.equal(await edit.getAttribute('aria-expanded'), 'true');
  assert.match(await platform.innerText(), /思考.*检查进展 6.*编辑文件.*运行命令/s);
  await disclosure.press('Enter');
  assert.equal(await edit.getAttribute('aria-expanded'), 'true');
  await header.click();
  assert.match(await header.innerText(), /执行中.*工具调用 2 次.*失败 1 次/s);
  assert.doesNotMatch(await header.innerText(), /正在执行|运行命令/);
  assert.equal(await platform.getByRole('button').count(), 0);
  assert.deepEqual(errors, []);
});
