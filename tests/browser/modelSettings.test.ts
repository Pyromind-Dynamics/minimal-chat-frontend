import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

test('EchoMind model preferences are applied only when a new conversation is created', async t => {
  const server = await preview({preview:{host:'127.0.0.1', port:0}});
  t.after(() => server.close());
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const context = await browser.newContext({baseURL:server.resolvedUrls!.local[0]});
  const page = await context.newPage();
  page.setDefaultTimeout(5500);
  const base = '/api/v2/echomind/conversations';
  const defaults = {model:'gpt-6.2-sol', base_url:'https://a.example/v1'};
  const next = {model:'custom/test-b', base_url:'https://b.example/v1'};
  const manual = { ...next, base_url: 'https://gateway.example/v1' };
  const custom = {...manual,key_ref:'a'.repeat(32)};
  const snapshot = {conversation_id:'active', status:'idle', through_seq:1, capabilities:{}, timeline:[
      {kind:'message', item_id:'hello', role:'user', turn_id:'turn', status:'completed', started_seq:1,
        content:[{type:'text', text:'hello'}]},
    ],
    pending_inputs:[],pending_permissions:[],usage:{}};
  const writes: unknown[] = [];
  const tokenPlan = 'https://token-plan-cn-east-1.pyromind-asia.cn/v1';
  const reads: string[] = [];
  const probes: unknown[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const {pathname:path} = new URL(req.url());
    if (path === base + '/model-settings' && req.method() === 'PUT') {
      const body = req.postDataJSON();
      writes.push(body);
      if (body.base_url === tokenPlan) {
        return route.fulfill({json:{model:body.model, base_url:tokenPlan, key_ref:'b'.repeat(32)}});
      }
      return route.fulfill({json: body.base_url === manual.base_url ? custom : body});
    }
    if (path === base + '/model-settings/test') {
      probes.push(req.postDataJSON());
      return route.fulfill({json: probes.length === 1
        ? {ok:false, message:'密钥无效（HTTP 401）', latency_ms:10}
        : {ok:true, message:'连接成功', latency_ms:45}});
    }
    if (path === base + '/active/model-settings') {
      assert.equal(req.method(), 'GET');
      reads.push(req.url());
      return route.fulfill({json:{...manual, api_key_configured:true}});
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
  const open = () => page.locator('.echo-composer .echo-model').click();
  const probe = page.getByRole('button',{name:'测试连接'});
  const input = page.locator('textarea[placeholder*="EchoMind"]');
  const save = () => page.getByRole('button',{name:'保存并使用'}).click();
  const model = page.getByLabel('LLM_MODEL',{exact:true});
  const url = page.getByLabel('LLM_BASE_URL',{exact:true});
  const password = page.getByLabel('OPENAI_API_KEY',{exact:true});
  const select = async () => {
    await model.fill(next.model);
    await url.click();
    await page.getByRole('option',{name:next.base_url,exact:true}).click();
  };
  await page.goto('/?chat=echomind&userId=42');
  assert.equal(await page.locator('header').getByText('模型设置').count(),0);
  const notice = page.locator('.echo-composer-body').getByText('模型筛选仅供测试，线上不提供', {exact:true});
  await notice.waitFor();
  const send = page.locator('.echo-send');
  const sendColor = () => send.evaluate(el => getComputedStyle(el).backgroundColor);
  const sendOpacity = () => send.evaluate(el => getComputedStyle(el).opacity);
  const purple = 'rgb(112, 80, 200)';
  const border = () => page.locator('.echo-composer-body').evaluate(el => getComputedStyle(el).borderColor);
  await input.blur();
  const idleBorder = await border();
  await input.click();
  assert.equal(await border(), idleBorder);
  await input.fill('保留这段草稿');
  assert.equal(await border(), idleBorder);
  await input.press('Tab');
  assert.equal(await border(), idleBorder);
  await page.getByRole('button',{name:/选择新会话模型 gpt-6.2-sol/}).waitFor();
  assert.equal(await sendColor(), purple);
  await open();
  const names = ['deepseek/deepseek-flash','deepseek-v4-pro-0813','qwen3.8-flash','glm-5.3','glm-5.4','glm-5.3-flash','glm-5.3-flashx'];
  const group = page.getByRole('group',{name:'Token Plan'});
  assert.deepEqual(await group.getByRole('button').allTextContents(),names);
  await group.getByRole('button',{name:names[0], exact:true}).click();
  assert.equal(await model.inputValue(),'deepseek/deepseek-flash');
  assert.ok(await probe.isDisabled());
  assert.equal(await url.getAttribute('title'),tokenPlan);
  await page.setViewportSize({width:375,height:780});
  assert.equal(await page.locator('dialog select').count(),0);
  assert.equal(await url.innerText(),tokenPlan);
  await url.click();
  await page.getByRole('listbox',{name:'LLM_BASE_URL'}).waitFor();
  assert.equal(await page.getByRole('option').count(),3);
  assert.equal(await page.getByRole('listbox').evaluate(el => el.scrollWidth <= el.clientWidth),true);
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('listbox').count(),0);
  await page.getByRole('combobox',{name:'Token Plan 预设模型'}).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await model.inputValue(),names.at(-1));
  assert.equal(await page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth),true);
  await page.setViewportSize({width:1280,height:720});
  assert.equal(await page.getByRole('button',{name:'保存并使用'}).isDisabled(),true);
  await password.fill('clear-on-change');
  await select();
  assert.equal(await password.inputValue(),'');
  await page.getByRole('button',{name:'手动填写'}).click();
  await url.fill('http://gateway.example/v1');
  assert.equal(await password.isDisabled(),true);
  await url.fill(manual.base_url);
  assert.equal(await page.getByRole('button',{name:'保存并使用'}).isDisabled(),true);
  await password.fill('only-for-this-url');
  await url.fill(manual.base_url+'/');
  assert.equal(await password.inputValue(),'');
  await url.fill(manual.base_url);
  await password.fill('wrong');
  await probe.click();
  await page.getByText(/HTTP 401/).waitFor();
  await password.fill('custom-test-key');
  assert.equal(await page.getByText(/HTTP 401/).count(),0);
  await probe.click();
  await page.getByText('连接成功 · 45 ms').waitFor();
  assert.deepEqual(writes,[]);
  assert.deepEqual(probes,[{...manual, api_key:'wrong'},{...manual,api_key:'custom-test-key'}]);
  await save();
  await page.locator('dialog').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('custom-test-key')),false);
  assert.equal(await input.inputValue(),'保留这段草稿');
  const peer = await context.newPage();
  await peer.route('**/*', route => route.fulfill({contentType:'text/html', body:'<html></html>'}));
  await peer.goto(page.url());
  const preference = await peer.evaluate(() => Object.keys(localStorage).find(key => key.endsWith('.42.model')));
  assert.ok(preference);
  await peer.evaluate(key => localStorage.removeItem(key), preference);
  await page.getByRole('button',{name:/选择新会话模型 gpt-6.2-sol/}).waitFor();
  await peer.evaluate(([key,value]) => localStorage.setItem(key,value), [preference, JSON.stringify(custom)]);
  await page.getByRole('button',{name:/选择新会话模型 custom\/test-b/}).waitFor();
  assert.equal(await input.inputValue(),'保留这段草稿');
  await page.reload();
  await open();
  await page.getByRole('button',{name:'配置模型与网关'}).click();
  assert.equal(await model.inputValue(),next.model);
  assert.equal(await url.inputValue(),manual.base_url);
  assert.equal(await page.getByText('用网关默认密钥').count(),0);
  assert.equal(await password.inputValue(),'');
  assert.match(await password.getAttribute('placeholder') ?? '',/留空保留/);
  await probe.click();
  await page.getByText('连接成功 · 45 ms').waitFor();
  assert.deepEqual(probes[2],custom);
  await page.keyboard.press('Escape');
  await page.locator('dialog').waitFor({state:'hidden'});
  await input.fill('hello');
  await input.press('Enter');
  await page.waitForURL(/conversation=active/);
  const log = page.getByRole('log', {name:'EchoMind 对话记录'});
  await log.waitFor();
  for (const width of [1920, 1456, 1280, 390]) {
    await page.setViewportSize({width,height:820});
    const bounds = await log.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {left:rect.left + parseFloat(style.paddingLeft), right:rect.right - parseFloat(style.paddingRight)};
    });
    const frame = await page.locator('.echo-composer-body').boundingBox();
    const note = await notice.boundingBox();
    assert.ok(note && frame && note.x >= frame.x && note.x + note.width <= frame.x + frame.width
      && note.y + note.height <= frame.y + frame.height);
    assert.ok(frame && frame.height <= 96, 'single-line composer stays compact');
    assert.ok(Math.abs(frame.x - bounds.left) < 1 && Math.abs(frame.x + frame.width - bounds.right) < 1,
      'composer should align with both edges of the message content at ' + width);
  }
  await page.setViewportSize({width:1280,height:720});
  await input.fill('第一行\n第二行\n第三行');
  assert.ok((await page.locator('.echo-composer-body').boundingBox())!.height > 96);
  await input.fill('');
  const previous=[{...manual,api_key:'custom-test-key'},{llm:{...custom,use_gateway:true},extra:{}}];
  assert.deepEqual(writes,previous);
  await open();
  await page.getByText('当前会话的模型已固定').waitFor();
  assert.equal(await page.locator('dialog input, dialog select').count(),0);
  assert.equal(await page.locator('dialog').getByText(manual.base_url).count(),1);
  assert.equal(await probe.count(),0);
  await page.keyboard.press('Escape');
  await peer.evaluate(([key,value]) => localStorage.setItem(key,value), [preference, JSON.stringify(defaults)]);
  await page.getByRole('button',{name:/查看会话模型 custom\/test-b/}).waitFor();
  await peer.evaluate(([key,value]) => localStorage.setItem(key,value), [preference, JSON.stringify(custom)]);
  await peer.close();
  assert.ok(await send.isDisabled());
  assert.equal(await sendOpacity(), '0.38');
  assert.equal(await sendColor(), purple);
  await input.fill('continue');
  assert.ok(await send.isEnabled());
  assert.equal(await sendOpacity(), '1');
  assert.equal(await sendColor(), purple);
  assert.equal(await send.locator('svg').evaluate(el => getComputedStyle(el).stroke), 'rgb(255, 255, 255)');
  await send.hover();
  assert.equal(await sendColor(), 'rgb(91, 62, 174)');
  await input.press('Enter');
  assert.deepEqual(writes,previous);
  assert.ok(reads.some(url => url.endsWith('/active/model-settings')));
  await open();
  await page.getByRole('button',{name:'新建会话并选择模型'}).click();
  await page.getByRole('button',{name:'配置模型与网关'}).click();
  await page.getByRole('button',{name:'从列表选择'}).click();
  await select();
  await save();
  await page.locator('dialog').waitFor({state:'hidden'});
  assert.deepEqual(writes,[...previous,next]);
  await input.fill('new');
  await input.press('Enter');
  await page.waitForURL(/conversation=active/);
  assert.deepEqual(writes,[...previous,next,{llm:{...next,use_gateway:true},extra:{}}]);
  await page.getByRole('button',{name:'新会话',exact:true}).click();
  await open();
  await page.getByRole('button',{name:/gpt-6.2-sol.*a.example/}).click();
  await page.locator('dialog').waitFor({state:'hidden'});
  assert.deepEqual(writes.at(-1),defaults);

  await open();
  await group.getByRole('button',{name:'glm-5.3',exact:true}).click();
  await password.fill('token-test');
  await save();
  await page.getByRole('button',{name:'选择新会话模型 glm-5.3 Token Plan',exact:true}).waitFor();
  await open();
  assert.deepEqual(await group.getByRole('button').allTextContents(),names);
  await group.getByRole('button',{name:'glm-5.4',exact:true}).click();
  await page.getByRole('button',{name:'选择新会话模型 glm-5.4 Token Plan',exact:true}).waitFor();
  assert.deepEqual(writes.at(-1),{model:'glm-5.4',base_url:tokenPlan,key_ref:'b'.repeat(32)});
  await open();
  await page.getByRole('button',{name:/gpt-6.2-sol.*a.example/}).click();
  await page.locator('dialog').waitFor({state:'hidden'});
  assert.deepEqual(writes.at(-1),defaults);
});
