import assert from 'node:assert/strict';
import { before, after, test, type TestContext } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { preview, type PreviewServer } from 'vite';

let browser: Browser;
let server: PreviewServer;
const base = '/api/v2/echomind/conversations';
const snapshotUrl = (id: string) => `${base}/${id}/snapshot?compact_tools=true`;
const key = 'minimal-chat.echomind.v2.1001.selected';
const snapshot = (conversation_id: string) => ({
  conversation_id, status: 'idle', through_seq: 1, capabilities: {}, timeline: [],
  pending_inputs: [], pending_permissions: [], usage: {},
});

before(async () => {
  browser = await chromium.launch({ channel: 'chrome' });
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function setup(t: TestContext) {
  const page = await browser.newPage({ baseURL: server.resolvedUrls!.local[0] });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const writes: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') writes.push(path);
    if (path === '/api/echomind/projects') return route.fulfill({ json: [] });
    if (path === base + '/summaries') return route.fulfill({ json: [
      { ...snapshot('available'), title: '历史对话' },
      { ...snapshot('missing'), title: '失效对话' },
    ] });
    if (path === base) return route.fulfill({ json: snapshot('fresh') });
    if (path === base + '/fresh/commands') return route.fulfill({ json: { status: 'completed', response: { accepted: true } } });
    if (path.endsWith('/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': ok\n\n' });
    if (path === base + '/available/snapshot') return route.fulfill({ json: snapshot('available') });
    if (path === base + '/fresh/snapshot') return route.fulfill({ json: snapshot('fresh') });
    return route.fulfill({ status: 404, json: { detail: 'Conversation not found' } });
  });
  const input = page.locator('textarea[placeholder*="EchoMind"]');
  const notice = page.getByText(/原对话暂时不可用/);
  const open = (id: string) => page.goto('/?chat=echomind&userId=1001&conversation=' + id);
  return { page, input, notice, writes, open };
}

const preparingBaseline = {
  ...snapshot('available'),
  preparation:{phase:'planning', revision:3, plan:null, review_pending:false, project_id:null,
    policy:{allowed_roles:[],workflow_nodes:[]}, baseline:{status:'completed', run_id:'base', sample_ids:['1'],
      failed_samples:0, output_dir:'/results/base'}},
};

test('baseline report is read-only and reopens with the latest layout version', async t => {
  const {page, open} = await setup(t);
  await page.route(snapshotUrl('available'), route => route.fulfill({json:preparingBaseline}));
  const calls: string[] = [];
  await page.route('**/available/preparation/baseline-report?**', route => {
    const request = route.request();
    calls.push(request.method() + new URL(request.url()).search);
    return route.fulfill({json:{run_id:'base', scored:true, layout_id:'a'.repeat(64),
      layout_revision:calls.length === 1 ? 0 : 2, html:'基模报告 ' + calls.length}});
  });
  await open('available');
  const dialog = page.getByRole('dialog', {name:'基模评测报告'});
  for (const n of [1, 2]) {
    await page.getByRole('button', {name:'查看基模评测报告'}).click();
    await dialog.frameLocator('iframe').getByText('基模报告 ' + n).waitFor();
    assert.equal(await dialog.getByRole('heading').innerText(), '基模评测报告 · 已评分' + (n === 2 ? ' · 展示 V2' : ''));
    assert.deepEqual(await dialog.getByRole('button').allTextContents(), ['关闭']);
    assert.doesNotMatch(await dialog.innerText(), /a{64}|Main Agent|确认并复用|预览调整|采用调整|重新生成展示/);
    await dialog.getByRole('button', {name:'关闭'}).click();
  }
  assert.deepEqual(calls, ['GET?run_id=base', 'GET?run_id=base']);
});

test('preparation baseline preview remains isolated and rejects a stale report', async t => {
  const {page, open} = await setup(t);
  await page.route(snapshotUrl('available'), route => route.fulfill({json:preparingBaseline}));
  const calls: string[] = [];
  await page.route('**/available/preparation/baseline-report?run_id=base', route => {
    calls.push(route.request().method());
    return route.fulfill({json:{run_id:calls.length === 1 ? 'other' : 'base', scored:false,
      html:'<!DOCTYPE html><html><body><script>document.body.textContent=document.compatMode</script></body></html>'}});
  });
  await open('available');
  const button = page.getByRole('button', {name:'查看基模评测报告'});
  await button.waitFor();
  assert.deepEqual(calls, []);
  await button.click();
  const dialog = page.getByRole('dialog', {name:'基模评测报告'});
  await dialog.getByText(/与当前基模运行不匹配/).waitFor();
  assert.equal(await dialog.locator('iframe').count(), 0);
  await dialog.getByRole('button', {name:'重新读取'}).click();
  await dialog.frameLocator('iframe').getByText('CSS1Compat').waitFor();
  await dialog.getByText(/待评分/).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(calls, ['GET','GET']);
});

test('a stale deep link opens a writable new chat, with no automatic send or selection', async t => {
  const { page, input, notice, writes, open } = await setup(t);
  await page.addInitScript(key => {
    localStorage.setItem(key, 'missing');
    localStorage.setItem(key.replace('1001', '1002'), 'other');
  }, key);
  await open('missing&project=old&view=runtime&debugRun=old');
  await notice.waitFor();
  await page.getByText('历史对话').waitFor();
  assert.equal(new URL(page.url()).search, '?chat=echomind&userId=1001');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key.replace('1001', '1002')), 'other');
  assert.equal(await page.getByText('失效对话').count(), 0);
  assert.equal(await page.getByRole('alert').count(), 0);
  await input.fill('新任务');
  assert.deepEqual(writes, []);
  await Promise.all([page.waitForResponse('**/fresh/commands'), input.press('Enter')]);
  assert.deepEqual(writes, [base, base + '/fresh/commands']);
  assert.equal(new URL(page.url()).searchParams.get('conversation'), 'fresh');
});

test('a refresh after switching databases keeps the draft and other conversations usable', async t => {
  const { page, input, notice, writes, open } = await setup(t);
  await open('available');
  await page.locator('[aria-current="true"]').waitFor();
  await input.fill('未发送的草稿');
  await page.route(snapshotUrl('available'), route => route.fulfill({ status: 404 }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await notice.waitFor();
  assert.equal(await input.inputValue(), '未发送的草稿');
  await input.fill('可以继续编辑');
  assert.deepEqual(writes, []);
  await page.reload();
  await page.getByText('历史对话').waitFor();
  assert.equal(new URL(page.url()).searchParams.has('conversation'), false);
  await page.unroute(snapshotUrl('available'));
  await page.getByText('历史对话').click();
  await page.locator('[aria-current="true"]').waitFor();
  await input.fill('历史对话可用');
});

test('a rejected send restores the message without replaying it in another conversation', async t => {
  const { page, input, notice, writes, open } = await setup(t);
  await open('available');
  await page.locator('[aria-current="true"]').waitFor();
  await input.fill('保留这条消息');
  await input.press('Enter');
  await notice.waitFor();
  assert.equal(await input.inputValue(), '保留这条消息');
  assert.deepEqual(writes, [base + '/available/commands']);
});

test('switching conversations while a missing snapshot is loading keeps the new selection', async t => {
  const { page, input, notice, open } = await setup(t);
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route(snapshotUrl('missing'), async route => {
    started.resolve();
    await pending.promise;
    await route.fulfill({ status: 404 });
  });
  await open('missing');
  await started.promise;
  assert.equal(await page.locator('[aria-current="true"]').getAttribute('aria-label'), '失效对话 · missing');
  await page.getByText('历史对话').click();
  await page.locator('header').getByText('available').waitFor();
  pending.resolve();
  await input.fill('继续当前对话');
  assert.equal(await notice.count(), 0);
  assert.equal(new URL(page.url()).searchParams.get('conversation'), 'available');
});

test('one gateway error restores the requested conversation automatically', async t => {
  const { page, input, open, writes } = await setup(t);
  await page.route(snapshotUrl('available'), route => route.fulfill({ status: 503 }), { times: 1 });
  await open('available');
  await page.locator('header').getByText('available').waitFor();
  assert.equal(await page.getByRole('button', { name: '重试' }).count(), 0);
  assert.equal(new URL(page.url()).searchParams.get('conversation'), 'available');
  await input.fill('自动恢复');
  assert.deepEqual(writes, []);
});

test('persistent gateway errors keep the retry action and the requested conversation', async t => {
  const { page, input, open, writes } = await setup(t);
  let attempts = 0;
  await page.route(snapshotUrl('available'), route => {
    attempts++;
    return route.fulfill({ status: 503 });
  }, { times: 5 });
  await open('available');
  const retry = page.getByRole('button', { name: '重试' });
  await retry.waitFor({ timeout: 23000 });
  assert.equal(attempts, 5);
  assert.deepEqual(writes, []);
  await retry.click();
  await page.locator('header').getByText('available').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('conversation'), 'available');
  await input.fill('重试成功');
});

test('public progress stays between tool groups during streaming and replay, with no invented commentary', async t => {
  const { page, open } = await setup(t);
  const turn = { run_id: 'run', turn_id: 'turn' };
  const state = { ...snapshot('available'), status: 'running', active_run_id: 'run' };
  const text = '已核对训练输入，接下来检查可用 GPU。';
  const user = { ...turn, kind: 'message', item_id: 'question', role: 'user', status: 'completed',
    started_seq: 1, content: [{ type: 'text', text: '核对训练条件' }] };
  const tool = { ...turn, kind: 'operation', category: 'tool', output: [], thought: [], details: null };
  const read = { ...tool, item_id: 'read', name: 'read', started_seq: 2, status: 'completed', arguments: {} };
  const next = { ...tool, item_id: 'next', name: 'terminal', started_seq: 6, status: 'running',
    arguments: { command: 'PRIVATE_COMMAND' } };
  const progress = { ...turn, kind: 'message', role: 'assistant', item_id: 'progress', started_seq: 4,
    status: 'completed', content: [{ type: 'text', text }] };
  let replay = false;
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: replay
    ? { ...state, through_seq: 6, timeline: [user, read, progress, next] }
    : { ...state, timeline: [user] } }));
  const frames = [
    { type: 'operation.started', payload: { operation_id: 'read', name: 'read' } },
    { type: 'operation.completed', payload: { operation_id: 'read' } },
    { type: 'message.delta', payload: { message_id: 'progress', text } },
    { type: 'message.completed', payload: { message_id: 'progress', role: 'assistant', content: progress.content } },
    { type: 'operation.started', payload: { operation_id: 'next', name: 'terminal', arguments: next.arguments } },
  ].map((frame, index) => 'data: ' + JSON.stringify({ ...frame, ...turn, seq: index + 2, conversation_id: 'available' }) + '\n\n');
  await page.route('**/available/events?*', route => route.fulfill({
    contentType: 'text/event-stream', body: replay ? ': connected\n\n' : frames.join(''),
  }));
  const log = page.getByRole('log', { name: 'EchoMind 对话记录' });
  for (const mode of ['stream', 'replay']) {
    replay = mode === 'replay';
    if (replay) await page.reload();
    else await open('available');
    await log.locator('[data-main-tools] button[title=terminal][data-tool-running-indicator]').waitFor();
    const transcript = await log.innerText();
    assert.match(transcript, /核对训练条件.*读取文件.*已核对训练输入，接下来检查可用 GPU。.*运行命令.*执行中/s);
    assert.equal(await log.locator('[data-main-tools] button[title=read]').count(), 1);
    assert.equal(await page.locator('.echomind-conversation > .main-agent-header h2').innerText(), 'Main Agent');
    assert.equal(await log.getByText(text, { exact: true }).count(), 1);
    assert.equal(await log.locator('summary').count(), 0);
    assert.equal(await log.locator('[data-tool-running-indicator]').count(), 1);
    assert.doesNotMatch(transcript, /PRIVATE_COMMAND|已读取文件|已运行命令/);
  }
});

test('history opens before chat and fetches a tool result only on expansion', async t => {
  const { page, open } = await setup(t);
  const operation = {
    kind: 'operation', item_id: 'old/call+1', started_seq: 1, status: 'completed',
    category: 'tool', name: 'terminal', arguments: {command: 'pwd'}, thought: [], output: [], details: {},
  };
  const chat = Promise.withResolvers<void>();
  await page.route(snapshotUrl('available'), route => route.fulfill({json: {
    ...snapshot('available'), timeline: [{...operation, output_deferred: true}],
  }}));
  await page.route('**/available/chat/snapshot', async route => {
    await chat.promise;
    await route.fulfill({json: null});
  });
  let reads = 0;
  await page.route('**/available/operation?*', route => {
    reads++;
    assert.equal(new URL(route.request().url()).searchParams.get('operation_id'), operation.item_id);
    return route.fulfill({json: {...operation, output: [{type: 'text', text: '/workspace/example'}]}});
  });
  await open('available');
  assert.equal(await page.locator('[role=log] summary').count(), 0);
  const tool = page.getByRole('button', {name: /terminal/});
  await tool.waitFor();
  assert.equal(reads, 0);
  chat.resolve();
  await tool.click();
  await page.getByText('/workspace/example').waitFor();
  assert.equal(reads, 1);
});

test('an interrupted preparation question offers a reask, without resuming work', async t => {
  const { page, open, writes } = await setup(t);
  const timeline = [
    { kind: 'message', item_id: 'start', role: 'user', started_seq: 1, turn_id: 'run', status: 'completed',
      content: [{ type: 'text', text: '检查数据' }] },
    { kind: 'operation', item_id: 'ask', name: 'ask_user', started_seq: 2, turn_id: 'run', status: 'running',
      category: 'tool', arguments: {}, output: [], thought: [], details: { user_input: { status: 'interrupted' } } },
  ];
  await page.route(snapshotUrl('fresh'), route => route.fulfill({ json: {
    ...snapshot('fresh'), status: 'paused', automatic_turns_suspended: true, through_seq: 2, timeline,
  } }));
  await open('fresh');
  const reask = page.getByRole('button', { name: '重新提问' });
  await reask.waitFor();
  assert.equal(await page.getByRole('button', { name: '继续执行' }).count(), 0);
  await page.getByText('已中断', { exact: true }).waitFor();
  assert.equal(await page.getByText('等待用户回复', { exact: true }).count(), 0);
  assert.deepEqual(writes, []);
  const [request] = await Promise.all([
    page.waitForRequest(request => new URL(request.url()).pathname === base + '/fresh/commands'),
    reask.click(),
  ]);
  assert.match(request.postDataJSON().content[0].text, /重新发出.*原选项.*不要提交/);
});

test('an evaluation receipt updates in place without generating chat messages', async t => {
  const { page, open, writes } = await setup(t);
  let finished = false;
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: finished ? 3 : 2, status: finished ? 'idle' : 'waiting_for_external_task',
    external_tasks: [{ task_id: '123', kind: 'data_preparation', correlation: { type: 'main', task_kind: 'evaluation' },
      status: finished ? 'succeeded' : 'running' }],
  } }));
  await open('available');
  const receipt = page.locator('.workflow-status');
  await receipt.getByText('运行中').waitFor();
  assert.match(await receipt.innerText(), /评测工作流.*ID #123/s);
  assert.equal(await page.locator('[data-tool-running-indicator]').count(), 0);
  const badge = receipt.getByRole('status');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const rotation = await badge.evaluate(el => getComputedStyle(el, '::before').transform);
  await page.waitForFunction(initial => {
    const el = document.querySelector('.workflow-status [role="status"]');
    const transform = el && getComputedStyle(el, '::before').transform;
    return transform && transform !== 'none' && transform !== initial;
  }, rotation, { timeout: 2000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await badge.evaluate(el => getComputedStyle(el, '::before').animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  finished = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await receipt.getByText('已完成').waitFor();
  assert.equal(await badge.evaluate(el => getComputedStyle(el, '::before').content), 'none');
  assert.equal(await receipt.count(), 1);
  assert.equal(await page.locator('[data-chat-source="agent"]').count(), 0);
  assert.deepEqual(writes, []);
});

test('preparation shows finished tools during a call and compaction only while running', async t => {
  const { page, open, writes } = await setup(t);
  const operation = { kind: 'operation', run_id: 'run', turn_id: 'run', category: 'tool', arguments: {},
    output: [], thought: [], details: null };
  let seq = 4;
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: seq, status: seq < 6 ? 'running' : 'idle',
    active_run_id: seq < 6 ? 'run' : null, compaction_status: seq >= 5 ? 'started' : null,
    timeline: [
      { kind: 'message', item_id: 'user', role: 'user', run_id: 'run', turn_id: 'run', started_seq: 1,
        status: 'completed', content: [{ type: 'text', text: '检查数据' }] },
      { ...operation, item_id: 'read', name: 'read', started_seq: 2, status: 'completed' },
      { ...operation, item_id: 'cmd', name: 'terminal', started_seq: 4, status: seq === 4 ? 'running' : 'completed' },
    ],
  } }));
  await open('available');
  await page.locator('[data-main-tools] button[title=terminal][data-tool-running-indicator]').waitFor();
  await page.getByRole('button', {name: /读取文件.*已成功/}).waitFor();
  seq = 5;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('log').getByText('正在整理上下文…', { exact: true }).waitFor();
  seq = 6;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('log').getByText('正在整理上下文…', { exact: true }).waitFor({state: 'hidden'});
  assert.equal(await page.locator('[data-main-tools] button[aria-expanded=false]').count(), 2);
  assert.equal(await page.getByText(/正在整理上下文|正在准备项目/).count(), 0);
  assert.deepEqual(writes, []);
});

test('preparation shows each activity below the update that introduced it', async t => {
  const { page, open, writes } = await setup(t);
  await page.route('**/available/chat/snapshot', route => route.fulfill({ json: null }));
  const base = { run_id: 'run', turn_id: 'run', status: 'completed' };
  const message = (seq: number, role: string, text: string) => ({
    ...base, kind: 'message', item_id: 'msg' + seq, started_seq: seq, role, content: [{ type: 'text', text }],
    started_at: new Date(Date.UTC(2026, 11, 30, 9, 41, seq * 10)).toISOString(),
  });
  const tool = (seq: number, title: string, status = 'completed') => ({
    ...base, kind: 'operation', item_id: 'cmd' + seq, started_seq: seq, status, category: 'tool',
    name: 'terminal', arguments: { command: 'python audit.py', activity_title: title }, output: [], thought: [],
  });
  let seq = 6;
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: seq, status: seq < 8 ? 'running' : 'idle', active_run_id: seq < 8 ? 'run' : null,
    timeline: [
      message(1, 'user', '帮我检查这批数据，看看能不能用来训练。'),
      message(2, 'assistant', '我先看几条样本，确认图片和标签能否一一对应。'),
      tool(3, '检查数据格式'), tool(4, '核对图片和标签'),
      message(5, 'assistant', '抽查的样本都能匹配。我接着检查训练集和验证集有没有重复，避免高估模型效果。'),
      tool(6, '检查训练集和验证集是否重叠', seq === 6 ? 'running' : 'completed'),
      ...(seq >= 7 ? [tool(7, '核对样本来源', seq === 7 ? 'running' : 'completed')] : []),
      ...(seq === 8 ? [message(8, 'assistant', '检查完成，两个集合没有重复样本。')] : []),
    ],
  } }));
  await open('available');
  const log = page.getByRole('log', { name: 'EchoMind 对话记录' });
  await log.getByRole('button', {name: /检查训练集和验证集是否重叠.*执行中/}).waitFor();
  const text = await log.innerText();
  assert.match(text, /我先看.*核对图片和标签.*抽查的样本.*检查训练集和验证集是否重叠/s);
  const reply = log.locator('[data-chat-source="agent"]').first();
  const body = await reply.locator('.markdown-body').boundingBox();
  const row = await reply.boundingBox();
  const time = await reply.locator('time').boundingBox();
  assert.ok(body && row && Math.abs(body.width - row.width) < 2);
  assert.ok(body && time && Math.abs(time.x - body.x) < 2 && time.y >= body.y + body.height);
  assert.equal(await page.getByText(/Request failed/).count(), 0);
  assert.doesNotMatch(text, /本轮耗时|运行命令|audit\.py/);
  assert.equal(await log.locator('[data-tool-running-indicator]').count(), 1);
  const current = log.getByRole('button', {name: /检查训练集和验证集是否重叠/});
  await current.click();
  assert.equal(await current.getAttribute('aria-expanded'), 'true');
  seq = 7;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await log.getByRole('button', {name: /核对样本来源.*执行中/}).waitFor();
  assert.equal(await log.locator('summary').count(), 0);
  assert.equal(await current.getAttribute('aria-expanded'), 'true');
  assert.equal(await log.locator('[data-main-tools] button[aria-expanded=true]').count(), 1);
  await current.click();
  seq = 8;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await log.getByText('检查完成，两个集合没有重复样本。').waitFor();
  assert.equal(await log.locator('[data-tool-running-indicator], details[open]').count(), 0);
  assert.match(await log.innerText(), /核对样本来源.*检查完成/s);
  assert.doesNotMatch(await log.innerText(), /工具调用|audit\.py/);
  const calls = log.locator('[data-main-tools] button[title=terminal]');
  assert.equal(await calls.count(), 4);
  await calls.nth(1).click();
  assert.equal(await calls.nth(1).getAttribute('aria-expanded'), 'true');
  assert.match(await log.innerText(), /audit\.py/);
  assert.deepEqual(writes, []);
});

test('the context chart follows snapshot refreshes, shows compaction gaps and closes on Escape', async t => {
  const { page, open, writes } = await setup(t);
  const readings: (number | null)[] = [41000, 95000, null];
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: readings.length,
    context_usage: { context_window: 128000, tokens: readings.at(-1) },
    context_history: readings.map((tokens, i) => ({
      seq: i + 1, context_window: 128000, tokens, compacted: tokens === null,
    })),
  } }));
  await open('available');
  const meter = page.getByRole('button', { name: /查看上下文变化曲线/ });
  await meter.click();
  const dialog = page.getByRole('dialog', { name: '上下文变化曲线' });
  const slider = dialog.getByRole('slider');
  await dialog.getByText('压缩完成，等待下次测量').waitFor();
  assert.equal(await slider.getAttribute('aria-valuenow'), '3');
  await slider.press('ArrowLeft');
  assert.match(await slider.getAttribute('aria-valuetext') ?? '', /95,000.*74%/);
  await dialog.getByRole('button', { name: '定位压缩点' }).click();
  assert.equal(await slider.getAttribute('aria-valuenow'), '3');
  readings.push(22100);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await dialog.getByText(/当前 22,100/).waitFor();
  await slider.press('End');
  assert.equal(await slider.getAttribute('aria-valuenow'), '4');
  await page.setViewportSize({ width: 375, height: 730 });
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await slider.press('Home');
  assert.match(await slider.getAttribute('aria-valuetext') ?? '', /41,000/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await meter.evaluate(el => document.activeElement === el), true);
  assert.deepEqual(writes, []);
});

async function mockOpenStream(page: Page) {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).includes('/available/events')) return fetch(input, init);
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          window.addEventListener('test-sse', event => {
            const data = JSON.stringify((event as CustomEvent).detail);
            controller.enqueue(new TextEncoder().encode('data: ' + data + '\n\n'));
          }, { signal: init?.signal ?? undefined });
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
}

test('reasoning streams in place and stays collapsed when the answer arrives', async t => {
  const { page, open } = await setup(t);
  await mockOpenStream(page);
  const turn = { turn_id: 'turn', run_id: 'run' };
  const user = { ...turn, kind: 'message', item_id: 'question', role: 'user', status: 'completed',
    started_seq: 1, content: [{ type: 'text', text: '问题' }] };
  const first = '**片段一**';
  const second = '**片段二**\n\n普通段落一\n\n普通段落二';
  const message = { ...turn, kind: 'message', item_id: 'assistant', role: 'assistant', status: 'completed',
    started_seq: 2, reasoning: first + second, content: [{ type: 'text', text: '正文' }] };
  let replay = false;
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: replay ? 4 : 1, timeline: replay ? [user, message] : [user],
  } }));
  const send = (seq: number, type: string, payload: Record<string, unknown>) =>
    page.evaluate(detail => { window.dispatchEvent(new CustomEvent('test-sse', { detail })); },
      { ...turn, seq, type, conversation_id: 'available', payload: { message_id: 'assistant', role: 'assistant', ...payload } });
  await open('available');
  const log = page.getByRole('log', { name: 'EchoMind 对话记录' });
  await log.getByText('问题', { exact: true }).waitFor();
  const block = log.locator('details[data-message-reasoning]');
  const toggle = block.locator('summary');
  await send(2, 'message.delta', { reasoning_delta: first, text: '' });
  await toggle.waitFor();
  assert.equal(await block.getAttribute('open'), null);
  await toggle.click();
  await log.getByText('片段一', { exact: true }).waitFor();
  assert.equal(await toggle.innerText(), '思考');
  await toggle.click();
  await send(3, 'message.delta', { reasoning_delta: second, text: '' });
  const last = log.getByText('普通段落二', { exact: true });
  assert.equal(await last.count(), 0);
  await send(4, 'message.completed', { reasoning: message.reasoning, content: message.content });
  await log.getByText('正文', { exact: true }).waitFor();
  assert.equal(await last.isVisible(), false);
  await toggle.press('Enter');
  await last.waitFor();
  assert.match(await log.innerText(), /问题.*思考.*片段一\s+片段二.*普通段落一.*普通段落二.*正文/s);
  replay = true;
  await page.reload();
  await toggle.waitFor();
  assert.equal(await block.getAttribute('open'), null);
  await toggle.press('Enter');
  await last.waitFor();
  assert.equal(await toggle.innerText(), '思考');
  assert.doesNotMatch(await log.innerText(), /思考摘要|\*\*/);
  assert.equal(await block.count(), 1);
  assert.equal(await log.getByText('正文', { exact: true }).count(), 1);
});

test('private completions refresh context without rendering messages or polling per event', async t => {
  const { page, open, writes } = await setup(t);
  await page.clock.install();
  // Keep the stream open so a reconnect cannot accidentally refresh the chart.
  await mockOpenStream(page);
  let reads = 0;
  const tokens = [42000];
  await page.route(snapshotUrl('available'), route => {
    reads++;
    if (reads === 2) tokens[0] = 45986; // Initial stream-open refresh.
    return route.fulfill({ json: {
      ...snapshot('available'), through_seq: tokens.length,
      context_usage: { context_window: 128000, tokens: tokens.at(-1) },
      context_history: tokens.map((value, i) => ({
        seq: i + 1, context_window: 128000, tokens: value, compacted: false,
      })),
    } });
  });
  const complete = async (...values: number[]) => {
    const events = values.map(value => ({
      conversation_id: 'available', type: 'message.completed', seq: tokens.push(value),
      payload: value === 49001 ? {} : { content: [{ type: 'text', text: 'PRIVATE_COMPLETION' }] },
    }));
    await page.evaluate(events => {
      for (const detail of events) window.dispatchEvent(new CustomEvent('test-sse', { detail }));
    }, events);
  };

  await open('available');
  await page.getByRole('button', { name: /查看上下文变化曲线，当前 45,986/ }).click();
  const dialog = page.getByRole('dialog', { name: '上下文变化曲线' });
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  const start = reads;
  await complete(49001);
  await page.clock.runFor(1);
  await dialog.getByText(/当前 49,001/).waitFor();
  assert.equal(reads, start + 1);

  await complete(50001, 51001, 52001);
  await page.clock.runFor(290);
  assert.equal(await page.getByText('PRIVATE_COMPLETION').count(), 0);
  assert.equal(reads, start + 1);
  await page.clock.runFor(20);
  await dialog.getByText(/当前 52,001/).waitFor();
  await page.clock.runFor(600);
  assert.equal(reads, start + 2);
  assert.equal(await page.getByText('PRIVATE_COMPLETION').count(), 0);
  assert.deepEqual(writes, []);
});

test('recovery controls use the current revision and never send a new user message', async t => {
  const { page, open, writes } = await setup(t);
  let stopped = false;
  const record = { recovery_id: 'turn', phase: 'waiting', reason_code: 'runner_exit',
    revision: 4, attempt: 1, step: '检查任务', actions: ['recheck','stop'] };
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), status: 'error', recovery: stopped ? null : record,
  } }));
  let request: Record<string, unknown> = {};
  await page.route(base + '/available/recovery', route => {
    request = route.request().postDataJSON();
    stopped = true;
    return route.fulfill({ json: null });
  });
  await open('available');
  await page.getByText('执行进程已断开').waitFor();
  assert.equal(await page.getByRole('button', { name: '继续执行' }).count(), 0);
  const button = page.getByRole('button', { name: '停止恢复' });
  await button.click();
  await button.waitFor({state: 'hidden'});
  assert.equal(request.recovery_id, 'turn');
  assert.equal(request.revision, 4);
  assert.equal(request.action, 'stop');
  assert.ok(request.command_id);
  assert.deepEqual(writes, []);
});

test('a lost receipt is retried with byte-identical request data', async t => {
  const { page, open, input } = await setup(t);
  const bodies: string[] = [];
  await page.route(base + '/available/commands', route => {
    bodies.push(route.request().postData()!);
    if (bodies.length === 1) return route.abort('failed');
    return route.fulfill({json:{status:'completed', response:{accepted:true}}});
  });
  await open('available');
  await input.fill('核对任务');
  await input.press('Enter');
  await page.waitForResponse(r => r.url().endsWith('/commands'));
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
});

test('platform progress coexists with the original workflow receipt and survives reload', async t => {
  const { page, open, writes } = await setup(t);
  const operation = (seq: number, name: string, role: string) => ({
    kind: 'operation', item_id: 'op' + seq, name, agent_role: role, started_seq: seq, completed_seq: seq + 1,
    run_id: 'turn', turn_id: 'turn', status: 'completed', category: 'tool', arguments: {}, output: [], thought: [],
  });
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: 5, status: 'waiting_for_external_task',
    timeline: [operation(1, 'handoff_to_platform', 'main'), {...operation(3, 'submit_workflow', 'platform'), details:{task_id:'123'}}],
    external_tasks: [{ task_id: '123', kind: 'data_preparation', correlation: { type: 'main', task_kind: 'evaluation' },
      status: 'running' }],
  } }));
  await open('available');
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    const card = page.locator('[data-platform-inline]');
    await card.locator('summary').waitFor();
    assert.match(await card.locator('summary').innerText(), /等待工作流.*工具调用 1 次/s);
    const receipt = page.locator('.workflow-status');
    await receipt.getByText('运行中').waitFor();
    assert.match(await receipt.innerText(), /评测工作流.*ID #123/s);
    await page.setViewportSize({ width: reload ? 390 : 1280, height: 900 });
    const workflowBox = await receipt.boundingBox();
    const chatBox = await card.boundingBox();
    const composerBox = await page.locator('.echo-composer-body').boundingBox();
    assert.ok(workflowBox && chatBox && composerBox);
    assert.deepEqual([workflowBox.x - 1, workflowBox.width + 2], [composerBox.x, composerBox.width]);
    assert.deepEqual([workflowBox.x, workflowBox.width], [chatBox.x, chatBox.width]);
    assert.equal(workflowBox.height, chatBox.height);
    assert.equal(await card.getAttribute('open'), null);
    assert.equal(await receipt.count(), 1);
    await card.locator('summary').click();
    await card.getByText('提交工作流').waitFor();
    assert.equal(await card.locator('.workflow-status').count(), 1);
    assert.equal(await receipt.count(), 1);
  }
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: 7, status: 'idle',
    timeline: [operation(1, 'handoff_to_platform', 'main'),
      {...operation(3, 'read', 'platform'), status: 'failed'}, operation(5, 'handoff_to_main', 'platform')],
  } }));
  await page.reload();
  const summary = page.locator('summary').filter({hasText:'Platform Agent'});
  await summary.waitFor();
  assert.match(await summary.innerText(), /已回传.*失败 1 次/s);
  assert.equal(await summary.locator('..').getAttribute('open'), null);
  await summary.click();
  await summary.locator('..').getByText('读取文件').waitFor({timeout: 3000});
  assert.deepEqual(writes, []);
});

test('thinking starts folded, keeps manual choices through Platform handoff and resets on replay', async t => {
  const { page, open, writes } = await setup(t);
  const turn = { run_id: 'training', turn_id: 'training', status: 'completed' };
  const tool = (seq: number, name: string, args: Record<string, string> = {}) => ({
    ...turn, kind: 'operation', item_id: 'call' + seq, name, category: 'tool', started_seq: seq, completed_seq: seq + 1,
    arguments: args, thought: [], output: [], agent_role: name === 'handoff_to_platform' ? 'main' : 'platform',
  });
  let returned = false;
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: returned ? 10 : 8,
    status: returned ? 'idle' : 'running', active_run_id: returned ? null : 'training',
    timeline: [
      { ...turn, kind: 'message', item_id: 'user', role: 'user', started_seq: 1, content: [{ type: 'text', text: '核对结果' }] },
      tool(2, 'handoff_to_platform'),
      { ...turn, kind: 'message', item_id: 'review', role: 'assistant', started_seq: 4, content: [], reasoning: '核对计划与评测结果。' },
      tool(5, 'edit', { path: 'public_data/workflowPLAN.json' }),
      tool(7, 'terminal', { activity_title: '校验计划记录 JSON 完整性', command: 'python3 -c "import json"' }),
      ...(returned ? [tool(9, 'handoff_to_main')] : []),
    ],
  } }));
  await open('available');
  const thinking = page.locator('[data-message-reasoning]');
  const quote = page.locator('[data-platform-inline]');
  const header = quote.locator(':scope > summary');
  await header.waitFor();
  assert.equal(await quote.count(), 1);
  assert.ok(await page.locator('[data-platform-card]').evaluate(el => {
    const style = getComputedStyle(el);
    return style.borderWidth === '1px' && parseFloat(style.borderRadius) >= 12;
  }));
  assert.equal(await quote.getAttribute('open'), null);
  assert.equal(await thinking.isVisible(), false);
  assert.match(await header.innerText(), /Platform Agent.*工具调用 2 次/s);
  await header.press('Enter');
  assert.equal(await thinking.getAttribute('open'), null);
  assert.equal(await thinking.getByText('核对计划与评测结果。').isVisible(), false);
  await thinking.locator('summary').click();
  await thinking.getByText('核对计划与评测结果。').waitFor();
  const rows = quote.locator('.platform-call button');
  assert.equal(await rows.count(), 2);
  returned = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await header.filter({hasText: '已回传'}).waitFor();
  assert.notEqual(await quote.getAttribute('open'), null);
  assert.ok(await thinking.getByText('核对计划与评测结果。').isVisible());
  assert.match(await quote.innerText(), /工具调用\s*2 次.*编辑文件.*校验计划记录 JSON 完整性/s);
  assert.doesNotMatch(await quote.innerText(), /结果已交还 Main Agent|import json/);
  await rows.nth(1).click();
  await quote.getByText(/import json/).waitFor();
  await header.click();
  assert.equal(await rows.first().isVisible(), false);
  await header.click();
  await quote.getByText(/import json/).waitFor();
  await page.reload();
  await header.waitFor();
  assert.equal(await quote.getAttribute('open'), null);
  await header.click();
  await rows.nth(1).waitFor();
  assert.equal(await thinking.getAttribute('open'), null);
  assert.equal(await thinking.getByText('核对计划与评测结果。').isVisible(), false);
  assert.deepEqual(writes, []);
});

test('one collapsed Platform card spans progress replies until control is handed back', async t => {
  const {page, open, writes} = await setup(t);
  const turn = {run_id: 'run', turn_id: 'turn', status: 'completed'};
  const message = (seq: number, text: string, reasoning = '') => ({
    ...turn, kind: 'message', item_id: 'm' + seq, role: 'assistant', started_seq: seq, reasoning,
    content: text ? [{type: 'text', text}] : [],
  });
  const tool = (seq: number, name: string) => ({
    ...turn, kind: 'operation', item_id: 't' + seq, name, category: 'tool', started_seq: seq, completed_seq: seq + 1,
    agent_role: name === 'handoff_to_platform' ? 'main' : 'platform', arguments: {}, thought: [], output: [],
  });
  await page.route(snapshotUrl('available'), route => route.fulfill({json: {
    ...snapshot('available'), through_seq: 24, timeline: [
      {...message(1, '检查数据'), role: 'user'}, tool(2, 'handoff_to_platform'),
      message(4, '开始预览。', '检查样本。'), {...tool(5, 'read'), arguments: {path:'private/demo.json', activity_title:'核对验证集'}},
      message(7, '', '核对资源。'), tool(8, 'get_available_gpu'),
      message(10, '样本已核对。', '检查配置。'), tool(11, 'terminal'),
      message(13, '配置已核对。'), tool(14, 'read'), tool(16, 'handoff_to_main'),
      message(18, '准备下一项。'), tool(19, 'handoff_to_platform'),
      message(21, '正在评测。', '核对结果。'), tool(22, 'read'),
    ],
  }}));
  await open('available');
  const quotes = page.locator('[data-platform-inline]');
  await quotes.first().waitFor();
  assert.equal(await quotes.count(), 2);
  assert.equal(await page.locator('.platform-agent-name:visible').count(), 2);
  assert.equal(await page.locator('[data-platform-progress]').count(), 0);
  const first = quotes.first();
  assert.equal(await first.getAttribute('open'), null);
  await first.locator(':scope > summary').click();
  assert.equal(await quotes.last().getAttribute('open'), null);
  await quotes.last().locator(':scope > summary').click();
  assert.equal(await first.getByText('Platform Agent', {exact: true}).count(), 1);
  assert.equal(await first.locator('.platform-call').count(), 4);
  assert.match(await first.innerText(), /已回传.*工具调用 4 次.*开始预览。.*核对验证集.*查询可用算力.*样本已核对。.*运行命令.*配置已核对。.*读取文件/s);
  assert.doesNotMatch(await first.innerText(), /结果已交还 Main Agent|准备下一项|正在评测|检查样本|demo\.json/);
  await first.locator('[data-message-reasoning] summary').click();
  assert.match(await first.innerText(), /检查样本。.*核对资源。.*检查配置。/s);
  assert.equal(await first.locator('.platform-call button').count(), 4);
  assert.match(await quotes.last().innerText(), /工具调用 1 次.*正在评测。/s);
  assert.deepEqual(writes, []);
});

test('Platform shows per-call durations without dividers and only loads the requested result', async t => {
  const { page, open, writes } = await setup(t);
  const call = (seq: number, name: string, status = 'completed') => ({
    kind: 'operation', item_id: 'call' + seq, name, agent_role: name === 'handoff_to_platform' ? 'main' : 'platform',
    started_seq: seq, completed_seq: seq + 1, started_at: new Date(seq * 1000).toISOString(),
    completed_at: new Date(seq * 1000 + 1200).toISOString(),
    run_id: 'turn', turn_id: 'turn', category: 'tool', arguments: {}, status, output: [], thought: [],
  });
  const failed = { ...call(5, 'terminal', 'failed'), arguments: { activity_title: '检查评测文件', command: 'python audit.py' },
    output: [{type:'text', text:'未找到评测文件'}] };
  let reads = 0;
  await page.route('**/available/operation?*', route => {
    reads++;
    assert.equal(new URL(route.request().url()).searchParams.get('operation_id'), 'call5');
    return route.fulfill({json:{...failed, output:[{type:'text', text:'评测文件未生成，请检查输出目录。'}]}});
  });
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq: 8, timeline: [call(1, 'handoff_to_platform'),
      {...call(3, 'edit'), arguments: {path:'public_data/workflowPLAN.json'}}, {...failed, output_deferred: true},
      call(7, 'handoff_to_main')],
  } }));
  await open('available');
  const card = page.locator('[data-platform-inline]');
  await card.locator('summary').click();
  assert.match(await card.innerText(), /Platform Agent.*已回传.*工具调用 2 次.*失败 1 次.*编辑文件.*检查评测文件.*未找到评测文件/s);
  assert.match(await card.innerText(), /本轮耗时 6 秒/);
  assert.equal(await card.getByLabel('执行耗时 1.2 s').count(), 2);
  assert.equal(await card.locator('[aria-label^="工具总耗时"]').count(), 0);
  assert.ok(await card.locator('.platform-call').evaluateAll(rows => rows.length === 2 &&
    rows.every(row => getComputedStyle(row).borderBlockWidth === '0px')));
  await page.setViewportSize({width: 320, height: 800});
  const edges = await card.getByLabel('执行耗时 1.2 s').evaluateAll(clocks =>
    clocks.map(clock => clock.getBoundingClientRect().right));
  assert.equal(edges[0], edges[1]);
  assert.ok(await card.getByLabel('执行耗时 1.2 s').evaluateAll(clocks => clocks.every(clock => {
    const button = clock.closest('button')!;
    return button.scrollWidth <= button.clientWidth &&
      clock.getBoundingClientRect().left > button.getBoundingClientRect().left + button.clientWidth / 2;
  })));
  await card.getByText('只看失败').click();
  assert.doesNotMatch(await card.innerText(), /编辑文件|audit\.py/);
  assert.equal(reads, 0);
  await card.getByRole('button', {name:/检查评测文件/}).click();
  await card.getByText('评测文件未生成，请检查输出目录。').waitFor();
  const details = card.getByRole('region', {name:'工具参数与输出'});
  assert.equal(await details.evaluate(el => getComputedStyle(el).borderLeftWidth), '2px');
  assert.ok(await details.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(await card.getByLabel('执行耗时 1.2 s').count(), 1);
  assert.match(await card.innerText(), /python audit\.py/);
  assert.equal(reads, 1);
  await card.getByText('查看全部').click();
  await card.getByText('编辑文件').waitFor();
  await card.locator(':scope > summary').click();
  assert.equal(await card.getAttribute('open'), null);
  assert.deepEqual(writes, []);
});

test('live Platform preview shows status without tool names and keeps streaming thoughts inside', async t => {
  const {page, open} = await setup(t);
  await mockOpenStream(page);
  const turn = {turn_id:'t', run_id:'r'};
  await page.route(snapshotUrl('available'), route => route.fulfill({ json: {
    ...snapshot('available'), through_seq:1, status:'running', active_run_id:'r',
    timeline:[{...turn, kind:'message', item_id:'q', role:'user', started_seq:1, status:'completed',
      content:[{type:'text', text:'检查训练'}]}],
  }}));
  const send = (seq: number, type: string, payload: Record<string,unknown>) =>
    page.evaluate(detail => { window.dispatchEvent(new CustomEvent('test-sse', {detail})); },
      {...turn, conversation_id:'available', seq, type, payload});
  await open('available');
  await page.getByText('检查训练', {exact:true}).waitFor();
  await send(2, 'operation.started', {operation_id:'a', name:'handoff_to_platform', agent_role:'main'});
  await send(3, 'operation.completed', {operation_id:'a'});
  await send(4, 'message.started', {message_id:'p', role:'assistant'});
  await send(5, 'message.delta', {message_id:'p', reasoning_delta:'平台检查'});
  const card = page.locator('[data-platform-inline]');
  const preview = card.locator(':scope > summary');
  await preview.filter({hasText:'执行中'}).waitFor({timeout:5000});
  await preview.click();
  await card.locator('[data-message-reasoning] summary').click({timeout:5000});
  await card.getByText('平台检查', {exact:true}).waitFor({timeout:5000});
  assert.equal(await page.locator('[data-message-reasoning]').count(), 1);
  await preview.click();
  await send(6, 'operation.started', {operation_id:'b', name:'terminal', agent_role:'platform',
    arguments:{activity_title:'检查训练文件', command:'ls'}});
  await preview.filter({hasText:'工具调用 1 次'}).waitFor({timeout:5000});
  assert.match(await preview.innerText(), /执行中/);
  assert.doesNotMatch(await preview.innerText(), /检查训练文件|terminal|正在执行|平台检查/);
  await preview.click();
  await card.getByText('检查训练文件', {exact:true}).waitFor({timeout:5000});
  await send(7, 'operation.completed', {operation_id:'b'});
  await send(8, 'operation.started', {operation_id:'c', name:'handoff_to_main', agent_role:'platform'});
  await send(9, 'operation.completed', {operation_id:'c'});
  await send(10, 'message.delta', {message_id:'m', reasoning_delta:'主会话检查'});
  await preview.filter({hasText:'已回传'}).waitFor({timeout:5000});
  await page.locator('[data-message-reasoning]').last().locator('summary').click({timeout:5000});
  await page.getByText('主会话检查', {exact:true}).waitFor({timeout:5000});
  assert.equal(await card.getByText('主会话检查').count(), 0);
  assert.equal(await card.count(), 1);
});

test('expired snapshot login preserves the draft and resyncs with a read only', async t => {
  const { page, open, writes, input } = await setup(t);
  await mockOpenStream(page);
  let reads = 0;
  await page.route(snapshotUrl('available'), route => {
    if (++reads === 1 || reads > 2) return route.fulfill({ json: snapshot('available') });
    return route.fulfill({ status: 401, json: { detail: 'private-fixture' } });
  });
  await open('available');
  const expired = page.getByText(/登录已失效，当前显示上次同步的内容/);
  await expired.waitFor();
  await input.fill('未发送的补充说明');
  assert.equal(await page.getByText('private-fixture').count(), 0);
  await page.getByRole('button', { name: '重新同步' }).click();
  await expired.waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), '未发送的补充说明');
  assert.deepEqual(writes, []);
});

test('opening a conversation after login expiry retains its address and only retries the read', async t => {
  const { page, open, writes } = await setup(t);
  await page.route(snapshotUrl('available'), route => route.fulfill({
    status: 401, json: { detail: 'private-fixture' },
  }), { times: 1 });
  await open('available');
  await page.getByText(/请在连接设置中更新原账号登录，再重试打开当前对话/).waitFor();
  assert.equal(await page.getByText(/private-fixture/).count(), 0);
  await page.getByRole('button', { name: '重试' }).click();
  await page.locator('header').getByText('available').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('conversation'), 'available');
  assert.deepEqual(writes, []);
});
