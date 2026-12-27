import assert from 'node:assert/strict';
import { before, after, test, type TestContext } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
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

test('baseline layout is confirmed explicitly and preview errors preserve the previous report', async t => {
  const {page, open} = await setup(t);
  await page.route(snapshotUrl('available'), route => route.fulfill({json:preparingBaseline}));
  const first = 'a'.repeat(64), adjusted = 'b'.repeat(64);
  let revision = 0, previews = 0;
  const writes: string[] = [];
  await page.route('**/available/preparation/baseline-report?**', route => {
    const {searchParams} = new URL(route.request().url());
    const preview = searchParams.get('preview') === 'true';
    if (route.request().method() === 'POST') {
      writes.push(searchParams.toString());
      revision++;
    } else if (preview && !previews++) {
      return route.fulfill({status:409, json:{detail:'暂无调整稿'}});
    }
    const draft = preview || revision === 2;
    return route.fulfill({json:{run_id:'base', scored:true, layout_id:draft ? adjusted : first,
      layout_revision:revision, html:draft ? '调整稿内容' : '原稿内容'}});
  });
  await open('available');
  await page.getByRole('button', {name:'查看基模评测报告'}).click();
  const dialog = page.getByRole('dialog', {name:'基模评测报告'});
  const button = (name: string) => dialog.getByRole('button', {name, exact:true});
  const frame = dialog.frameLocator('iframe');
  await frame.getByText('原稿内容').waitFor();
  await dialog.getByText(/应用于本项目后续评测/).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /a{64}/);
  assert.deepEqual(writes, []);
  await button('确认并复用').click();
  await dialog.getByText(/展示 V1/).waitFor();
  await button('预览调整').click();
  await dialog.getByRole('alert').waitFor();
  await frame.getByText('原稿内容').waitFor();
  await button('预览调整').click();
  await frame.getByText('调整稿内容').waitFor();
  await button('返回当前版').click();
  await frame.getByText('原稿内容').waitFor();
  assert.deepEqual(writes, ['run_id=base&layout_id=' + first]);
  await button('预览调整').click();
  await button('采用调整').click();
  await dialog.getByText(/展示 V2/).waitFor();
  assert.equal(await button('采用调整').count(), 0);
  assert.deepEqual(writes, ['run_id=base&layout_id=' + first, 'run_id=base&layout_id=' + adjusted + '&preview=true']);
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

test('a server error keeps the retry action and the requested conversation', async t => {
  const { page, input, open } = await setup(t);
  await page.route(snapshotUrl('available'), route => route.fulfill({ status: 503 }), { times: 1 });
  await open('available');
  await page.getByRole('button', { name: '重试' }).click();
  await page.locator('header').getByText('available').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('conversation'), 'available');
  await input.fill('重试成功');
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
  await page.locator('summary').filter({hasText: '运行命令'}).click();
  const tool = page.getByRole('button', {name: /terminal/});
  await tool.waitFor();
  assert.equal(reads, 0);
  chat.resolve();
  await tool.click();
  await page.getByText('/workspace/example').waitFor();
  assert.equal(reads, 1);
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
