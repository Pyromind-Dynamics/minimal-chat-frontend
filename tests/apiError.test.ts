import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupErrorMessage, formatApiError } from '../src/apiError.ts';

test('cleanup distinguishes login, access and confirmed cluster failures', () => {
  const message = (status: number, detail: string) => cleanupErrorMessage(
    Object.assign(new Error(formatApiError(status, JSON.stringify({ detail }))), { status }),
  );
  assert.match(message(401, 'Login required'), /登录已失效.*401.*重新登录/);
  assert.match(message(403, 'Forbidden'), /权限不足.*403.*管理员/);
  assert.doesNotMatch(message(403, 'Forbidden'), /重新登录/);
  const cluster = '当前集群与项目所属集群不匹配，请切换到项目所属集群「cn-east-1#pre2」后重试。';
  assert.equal(message(409, cluster), cluster);
  const upstream = 'Storage 查询目录失败（file_list，HTTP 403）权限不足，请联系管理员。';
  assert.equal(message(409, upstream), upstream);
  assert.equal(message(404, 'Not found'), 'Request failed: 404 Not found');
});

test('validation errors show the reason without echoing the submitted answer', () => {
  const body = JSON.stringify({ detail: [{ msg: 'Value error, input response exceeds the size limit', input: { text: 'x'.repeat(66000) } }] });
  assert.equal(formatApiError(422, body), 'Request failed: 422 Value error, input response exceeds the size limit');
});

test('product errors keep their code and proxy errors stay bounded', () => {
  assert.equal(formatApiError(409, JSON.stringify({ detail: { code: 'input_pending', message: 'Answer first.' } })), 'Request failed: 409 input_pending: Answer first.');
  assert.equal(formatApiError(503, JSON.stringify({ detail: 'Retry later.' })), 'Request failed: 503 Retry later.');
  assert.ok(formatApiError(502, 'x'.repeat(66000)).length < 1100);
});

test('busy deletion shows the next action while other requests keep their error context', () => {
  const detail = { code: 'conversation_busy', message: '请先点击「取消并暂停」，再删除会话。' };
  const body = JSON.stringify({ detail });
  assert.equal(formatApiError(409, body, 'DELETE'), detail.message);
  assert.equal(formatApiError(409, JSON.stringify(detail), 'DELETE'), detail.message);
  assert.equal(formatApiError(409, JSON.stringify({ detail: '请先停止任务。' }), 'DELETE'), '请先停止任务。');
  assert.match(formatApiError(409, body, 'POST'), /^Request failed: 409 conversation_busy/);
  assert.match(formatApiError(500, body, 'DELETE'), /^Request failed: 500/);
});
