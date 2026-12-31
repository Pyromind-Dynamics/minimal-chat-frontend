import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { snapshotToChatEvents } from '../src/productSnapshot.ts';
import type { ContentItem, MessageEvent } from '../src/types.ts';

test('chat panel presentation', async t => {
  const server = await createServer({
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
  });
  t.after(() => server.close());
  const { MessageBubble } = await server.ssrLoadModule('/src/components/MessageBubble.tsx');
  const { ChatPanel } = await server.ssrLoadModule('/src/components/ChatPanel.tsx');
  const render = (content: ContentItem[], fields: Partial<MessageEvent> = {}) =>
    renderToStaticMarkup(createElement(MessageBubble, { event: {
      kind: 'MessageEvent', id: 'reply', source: 'agent', timestamp: '2026-12-30T08:00:00Z',
      llm_message: { role: 'assistant', content }, ...fields,
    } }));

  await t.test('empty assistant turns have no bubble or timestamp, but images and answers remain visible', () => {
    assert.equal(render([]), '');
    assert.equal(render([{ type: 'text', text: ' \n\t' }, { type: 'image', image_urls: [] }]), '');
    assert.match(render([{ type: 'image', image_urls: ['/preview.png'] }]), /<img.*preview.png.*<time/);
    assert.match(render([{ type: 'image_url', image_url: { url: '/sample.png' } }]), /<img.*sample.png.*<time/);
    assert.match(render([], { user_input_exchange: [
      { id: 'review', prompt: '继续吗？', answer: '继续', selectedOption: true, corrections: [] },
    ] }), /已回答的确认问题.*继续吗？/);
    assert.match(render([], { source: 'user', delivery_status: 'pending' }), /Sending…/);
  });

  await t.test('reasoning starts collapsed without a bubble, timestamp, active links or remote images', () => {
    const reasoning = '示例片段\n![image](/image) [link](/path) <img src="/test">';
    const standalone = render([], { reasoning });
    assert.match(standalone, /<details[^>]*data-message-reasoning[^>]*><summary[^>]*>.*思考.*<\/summary>/);
    assert.doesNotMatch(standalone, /<details[^>]* open=/);
    assert.match(standalone, /示例片段\n!\[image\]\(\/image\).*&lt;img/);
    assert.doesNotMatch(standalone, /<time|rounded-xl|<img|<a\b/);
    const mixed = render([{ type: 'text', text: '正文示例' }], { reasoning });
    assert.match(mixed, /示例片段.*<\/details>.*正文示例.*<time/s);
    assert.equal(mixed.match(/示例片段/g)?.length, 1);
  });

  await t.test('reasoning renders every paragraph, including text outside bold markers', () => {
    const mixed = render([], { reasoning: '开头\n\n**第一段**\n普通文字\n\n**第二段** 后续文字\n\n结尾' });
    assert.match(mixed, /开头.*<strong[^>]*>第一段<\/strong>.*普通文字.*第二段.*后续文字.*结尾/s);
    assert.doesNotMatch(mixed, /思考摘要|\*\*/);
    const joined = render([], { reasoning: '**标题一****标题二**' });
    assert.match(joined, /标题一\n标题二/);
    assert.doesNotMatch(joined, /思考摘要|\*\*/);
    assert.match(render([], { reasoning: '只收到半个 **标题' }), /只收到半个 \*\*标题/);
  });

  await t.test('empty and non-assistant reasoning are ignored', () => {
    assert.equal(render([], { reasoning: ' \n ' }), '');
    assert.doesNotMatch(render([], { source: 'user', reasoning: '示例片段' }), /示例片段|<details/);
    for (const role of ['user', 'system']) {
      assert.equal(render([], { llm_message: { role, content: [] }, reasoning: '示例片段' }), '');
    }
  });

  await t.test('snapshot plan explanation and steps appear once without raw JSON', () => {
    const events = snapshotToChatEvents({
      schema_version: 1, conversation_id: 'plan', through_seq: 1, status: 'running',
      timeline: [], pending_permissions: [], usage: { input_tokens: 0, output_tokens: 0, cached_tokens: 0 },
      capabilities: { resume: true, cancel: true, permission_reply: true, partial_message: true,
        fork: true, workflow_rollback: true, native_workspace_tools: [] },
      plan: { explanation: '发现重复文件', steps: [{ status: 'in_progress', step: '核对清单' }] },
    });
    const html = renderToStaticMarkup(createElement(ChatPanel, { events, status: 'running', requestOptions: {} }));
    assert.match(html, /发现重复文件.*核对清单/);
    assert.equal(html.match(/发现重复文件/g)?.length, 1);
    assert.equal(html.match(/核对清单/g)?.length, 1);
    assert.doesNotMatch(html, /UpdatePlanObservation/);
  });
});
