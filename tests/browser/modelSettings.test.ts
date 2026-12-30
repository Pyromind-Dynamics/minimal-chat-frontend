import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

test('EchoMind model preferences are applied only when a new conversation is created', async t => {
  const server = await preview({preview:{host:'127.0.0.1', port:0}});
  t.after(() => server.close());
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage({baseURL:server.resolvedUrls!.local[0]});
  page.setDefaultTimeout(5500);
  const base = '/api/v2/echomind/conversations';
  const defaults = {model:'test-a', base_url:'https://a.example/v1'};
  const next = {model:'custom/test-b', base_url:'https://b.example/v1'};
  const manual = { ...next, base_url: 'https://gateway.example/v1' };
  const custom = {...manual,key_ref:'a'.repeat(32)};
  const snapshot = {conversation_id:'active', status:'idle', through_seq:1, capabilities:{}, timeline:[],
    pending_inputs:[],pending_permissions:[],usage:{}};
  const writes: unknown[] = [];
  const tokenPlan = 'https://token-plan-cn-east-1.pyromind-asia.cn/v1';
  const reads: string[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const {pathname:path} = new URL(req.url());
    if (path === base + '/model-settings' && req.method() === 'PUT') {
      writes.push(req.postDataJSON());
      return route.fulfill({json: req.postDataJSON().base_url === manual.base_url ? custom : next});
    }
    if (path.endsWith('/model-settings')) {
      reads.push(req.url());
      return route.fulfill({json:{default:defaults, gateways:[defaults.base_url,next.base_url,tokenPlan],
        requires_api_key:[tokenPlan]}});
    }
    if (path === base && req.method()==='POST') {
      writes.push(req.postDataJSON());
      return route.fulfill({json:snapshot});
    }
    if (path.endsWith('/events')) return route.fulfill({contentType:'text/event-stream',body:': ok\n\n'});
    if (path.endsWith('/commands')) return route.fulfill({json:{status:'completed',response:{accepted:true}}});
    if (path.endsWith('/snapshot')) return route.fulfill({json:snapshot});
    return route.fulfill({json:[]});
  });
  const open = () => page.getByRole('button',{name:'模型设置'}).click();
  const save = () => page.getByRole('button',{name:'应用设置'}).click();
  const model = page.getByLabel('LLM_MODEL',{exact:true});
  const url = page.getByLabel('LLM_BASE_URL',{exact:true});
  const password = page.getByLabel('OPENAI_API_KEY',{exact:true});
  const select = async () => {
    await model.fill(next.model);
    await url.selectOption(next.base_url);
  };
  await page.goto('/?chat=echomind&userId=42');
  await open();
  await url.selectOption(tokenPlan);
  assert.equal(await url.getAttribute('title'),tokenPlan);
  await page.setViewportSize({width:375,height:780});
  await page.locator('dialog div').filter({hasText:tokenPlan}).last().waitFor();
  assert.equal(await page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth),true);
  await page.setViewportSize({width:1280,height:720});
  assert.equal(await page.getByRole('button',{name:'应用设置'}).isDisabled(),true);
  await password.fill('clear-on-change');
  await select();
  assert.equal(await password.inputValue(),'');
  await page.getByRole('button',{name:'手动填写'}).click();
  await url.fill('http://gateway.example/v1');
  assert.equal(await password.isDisabled(),true);
  await url.fill(manual.base_url);
  assert.equal(await page.getByRole('button',{name:'应用设置'}).isDisabled(),true);
  await password.fill('only-for-this-url');
  await url.fill(manual.base_url+'/');
  assert.equal(await password.inputValue(),'');
  await url.fill(manual.base_url);
  await password.fill('custom-test-key');
  await save();
  await page.locator('dialog').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('custom-test-key')),false);
  await page.reload();
  await open();
  assert.equal(await model.inputValue(),next.model);
  assert.equal(await url.inputValue(),manual.base_url);
  assert.equal(await page.getByText('用网关默认密钥').count(),0);
  assert.equal(await password.inputValue(),'');
  assert.match(await password.getAttribute('placeholder') ?? '',/留空保留/);
  await page.getByRole('button',{name:'取消',exact:true}).click();
  const input = page.locator('textarea[placeholder*="EchoMind"]');
  await input.fill('hello');
  await input.press('Enter');
  await page.waitForURL(/conversation=active/);
  const previous=[{...manual,api_key:'custom-test-key'},{llm:{...custom,use_gateway:true},extra:{}}];
  assert.deepEqual(writes,previous);
  await open();
  assert.equal(await model.inputValue(),custom.model);
  assert.equal(await password.inputValue(),'');
  await page.getByText('已有会话继续执行时', {exact:false}).waitFor();
  assert.equal(await page.locator('dialog input[type=checkbox]').count(),0);
  await page.getByRole('button',{name:'从列表选择'}).click();
  await select();
  await save();
  await page.locator('dialog').waitFor({state:'hidden'});
  await input.fill('continue');
  await input.press('Enter');
  assert.deepEqual(writes,[...previous,next]);
  assert.ok(reads.every(url => url.endsWith('/conversations/model-settings')));
  await page.getByRole('button',{name:'新会话',exact:true}).click();
  await input.fill('new');
  await input.press('Enter');
  await page.waitForURL(/conversation=active/);
  assert.deepEqual(writes,[...previous,next,{llm:{...next,use_gateway:true},extra:{}}]);
});
