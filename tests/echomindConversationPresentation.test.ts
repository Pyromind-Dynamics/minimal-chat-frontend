import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  groupEchoMindTurns, isImmediateMessage, mainAgentEvents, mainAgentMessages, mainAgentProjectEntries,
  mainAgentToolbars, mergeChatHistory, preparationChatEvents, publicChatEvents, splitPreparationTools,
  toolsAfterMessages, visibleExecutionEvents,
} from '../src/echomindConversationPresentation.ts';
import { snapshotToChatEvents } from '../src/productSnapshot.ts';
import { projectTimelineEvents } from '../src/productMessages.ts';
import { summarizeToolActivity, toolActivityHeading } from '../src/toolActivityPresentation.ts';
import type { ConversationSnapshot, TimelineItem, TimelineMessage, TimelineOperation } from '../src/types.ts';

function snapshot(items: TimelineItem[], extra: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    schema_version: 1, conversation_id: 'session', through_seq: 50, status: 'running',
    capabilities: { resume: true, cancel: true, permission_reply: true, partial_message: true,
      fork: true, workflow_rollback: true, native_workspace_tools: [] },
    timeline: items, pending_permissions: [],
    usage: { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }, ...extra,
  };
}

function message(item_id: string, started_seq: number, role: TimelineMessage['role'], run_id: string): TimelineMessage {
  return { kind: 'message', item_id, started_seq, role, run_id, status: 'completed',
    content: [{ type: 'text', text: item_id }] };
}

function operation(item_id: string, started_seq: number, run_id: string,
  fields: Partial<TimelineOperation> = {}): TimelineOperation {
  return { kind: 'operation', item_id, started_seq, run_id, name: 'terminal', category: 'tool',
    status: 'running', arguments: {}, output: [], thought: [], details: null, ...fields };
}

function receipt(taskId: string, seq: number): TimelineOperation {
  return operation(taskId, seq, 'shared-chat-run', {
    name: 'queue_echomind_requirement', status: 'completed',
    output: [{ type: 'text', text: JSON.stringify({ task_id: taskId, status: 'queued' }) }],
  });
}

function group(chat: ConversationSnapshot, execution: ConversationSnapshot) {
  return groupEchoMindTurns(snapshotToChatEvents(chat), snapshotToChatEvents(execution), execution);
}

test('project Chat shows its own messages and tools and hides historical Main Agent notices', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { EchoMindAgentChat } = await server.ssrLoadModule('/src/components/EchoMindAgentChat.tsx');
    const html = renderToStaticMarkup(createElement(EchoMindAgentChat, {
      client: {}, managerId: 'manager', options: {}, managerClient: {}, allowImmediate: true,
      initialSnapshot: snapshot([
        { ...message('saved-agent-request', 1, 'user', 'follow-up'), turn_id: 'follow-up' },
        { ...operation('chat-status', 2, 'follow-up', {name: 'get_echomind_status', status: 'completed'}), turn_id: 'follow-up' },
        { ...message('saved-agent-reply', 3, 'assistant', 'follow-up'), turn_id: 'follow-up' },
        { ...message('immediate:main-immediate:x', 4, 'user', 'main'), command_id: 'main-immediate:x' },
        { ...message('saved-result-notice', 4, 'assistant', 'manager-run'),
          execution_notice: { origin_turn_id: 'follow-up', has_result: true } },
      ]),
    }));
    assert.match(html, /saved-agent-request.*查询项目状态 1 次.*saved-agent-reply/);
    assert.match(html, /<button[^>]*type="button"[^>]*disabled=""[^>]*>立即发给 Main Agent<\/button>/);
    assert.doesNotMatch(html, /main-immediate:x|Main Agent · 已接收|Main Agent 已接收 ·/);
    assert.doesNotMatch(html, /saved-result-notice/);
    assert.doesNotMatch(html, /会话执行记录|查看待确认事项/);
    assert.doesNotMatch(html, /可以继续提问或补充需求/);
  } finally { await server.close(); }
});

test('only pending immediate messages in the current run show a receipt label', async () => {
  const rows = ['first', 'second', 'abandoned'].map((key, index) => {
    const command_id = 'main-immediate:' + key;
    return { ...message('immediate:' + command_id, index + 1, 'user', index === 2 ? 'old' : 'active'),
      command_id, status: index ? 'streaming' as const : 'completed' as const };
  });
  const server = await createServer({server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { MessageBubble } = await server.ssrLoadModule('/src/components/MessageBubble.tsx');
    const events = snapshotToChatEvents(snapshot(rows));

    for (const [index, entry] of mainAgentProjectEntries(events, [], mainAgentMessages(events, 'active', 'running')).entries()) {
      assert.equal(entry.kind, 'reply');
      if (entry.kind !== 'reply') continue;
      const html = renderToStaticMarkup(createElement(MessageBubble, {event: entry.message}));
      assert.ok(html.includes(rows[index].item_id));
      if (index === 1) assert.match(html, /role="status"[^>]*>待接收</);
      else assert.doesNotMatch(html, /role="status"|待接收/);
      assert.doesNotMatch(html, /Sending…|已接收|未接收/);
    }
  } finally { await server.close(); }
});

test('running indicator follows the latest turn in a shared run and leaves earlier summaries in place', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { EchoMindConversationTimeline } = await server.ssrLoadModule('/src/components/EchoMindConversationTimeline.tsx');
    const items = ['original', 'follow-up', 'last-follow-up', 'other'].flatMap((turn, index) => {
      const run = turn === 'other' ? 'other-run' : 'original';
      return [
        { ...message(turn, index * 2 + 1, 'user', run), turn_id: turn,
          started_at: new Date((index + 1) * 3000).toISOString() },
        operation('tool-' + turn, index * 2 + 2, run, { turn_id: turn, status: 'completed' }),
      ];
    });
    for (const projectChat of [false, true]) {
      for (const [count, active, expected] of [[2, 'original', 0], [4, 'original', 1], [8, 'original', 2], [8, null, -1]] as const) {
        const state = snapshot(items.slice(0, count), {
          status: active ? 'running' : 'idle', active_run_id: active,
          run_timings: { original: { started_at: new Date(3000).toISOString(),
            completed_at: active ? null : new Date(16000).toISOString() } },
        });
        const events = snapshotToChatEvents(state);
        const props = projectChat ? {projectChat, events} : {events: publicChatEvents(events),
          executionEvents: events.filter(event => event.kind !== 'MessageEvent')};
        const html = renderToStaticMarkup(createElement(EchoMindConversationTimeline, {
          ...props, snapshot: state, options: {}, activeRunId: active, workingText: active ? '正在回复…' : undefined,
        }));
        const sections = [...html.matchAll(/<section aria-label="本轮执行"[^>]*>([\s\S]*?)<\/section>/g)];
        assert.equal(sections.length, count / 2);
        assert.doesNotMatch(html, /本轮耗时|工具总耗时|执行耗时/);
        assert.deepEqual(sections.flatMap(([section], index) => section.includes('data-tool-running-indicator') ? [index] : []),
          expected === -1 ? [] : [expected]);
      }
    }
  } finally { await server.close(); }
});

test('the current conversation shows one status before and between tools and stops while waiting', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')},
    server: {middlewareMode: true, ws: false}, optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { EchoMindConversationTimeline } = await server.ssrLoadModule('/src/components/EchoMindConversationTimeline.tsx');
    const { EchoMindAgentChat } = await server.ssrLoadModule('/src/components/EchoMindAgentChat.tsx');
    const request = { ...message('request', 1, 'user', 'current'), turn_id: 'current' };
    const tool = operation('tool', 2, 'current', { name: 'read', turn_id: 'current', status: 'completed' });
    const ask = operation('ask', 3, 'current', { name: 'ask_user', turn_id: 'current' });
    for (const projectChat of [false, true]) {
      const render = (items: TimelineItem[], status: ConversationSnapshot['status'] = 'running', readOnly = false) => {
        const state = snapshot(items, { status, active_run_id: 'current' });
        const events = snapshotToChatEvents(state);
        if (projectChat && !readOnly) return renderToStaticMarkup(createElement(EchoMindAgentChat, {
          client: {}, managerClient: {}, managerId: 'manager', options: {}, initialSnapshot: state,
        }));
        return renderToStaticMarkup(createElement(EchoMindConversationTimeline, {
          ...(projectChat ? { projectChat, events } : { events: publicChatEvents(events),
            executionEvents: events.filter(event => event.kind === 'ActionEvent' || event.kind === 'ObservationEvent') }),
          snapshot: state, activeRunId: 'current', options: {}, readOnly,
          workingText: status === 'running' ? '正在回复…' : undefined,
        }));
      };
      for (const items of [[], [request]]) {
        const preparing = render(items);
        assert.equal(preparing.match(/data-tool-running-indicator/g)?.length, 1);
        assert.match(preparing, /role="status"[^>]*>.*title="正在回复…"/);
      }
      const between = render([request, tool]);
      assert.equal(between.match(/data-tool-running-indicator/g)?.length, 1);
      assert.match(between, /title="正在回复… · 读取文件 1 次"/);
      const waiting = render([request, tool, ask]);
      assert.match(waiting, /title="等待用户回复…"/);
      assert.doesNotMatch(waiting, /data-tool-running-indicator/);
      for (const status of ['idle', 'finished', 'paused', 'waiting_for_confirmation'] as const) {
        assert.doesNotMatch(render([request, tool], status), /data-tool-running-indicator|正在回复…/);
      }
      assert.doesNotMatch(render([request, tool], 'running', true), /data-tool-running-indicator|正在回复…/);
    }
  } finally { await server.close(); }
});

test('project Chat keeps its tools when a linked Main Agent run is active', () => {
  const taskId = 'requirement:chat:request';
  const chat = snapshot([
    { ...message('question', 1, 'user', 'shared-chat-run'), turn_id: 'question' },
    { ...operation('shared-id', 2, 'shared-chat-run', {name: 'get_echomind_status'}), turn_id: 'question' },
    { ...receipt(taskId, 3), turn_id: 'question' },
  ]);
  const manager = snapshot([
    { ...operation('shared-id', 1, 'manager-run'), task_id: taskId },
  ], {
    active_run_id: 'manager-run',
    task_origins: {[taskId]: 'question'},
    task_runs: {'manager-run': {task_id: taskId, seq: 1, status: 'running'}},
  });
  const { turns, background } = groupEchoMindTurns(snapshotToChatEvents(chat), snapshotToChatEvents(manager), manager, true);
  const names = turns[0].execution.flatMap(event => event.kind === 'ActionEvent' ? [event.tool_call.name] : []);
  assert.deepEqual(names, ['get_echomind_status', 'queue_echomind_requirement']);
  assert.deepEqual(turns[0].progress, []);
  assert.deepEqual(background, []);
});

test('the activity heading falls back to the tool label for private or multiline titles', () => {
  const heading = (activity_title: string) => toolActivityHeading(snapshotToChatEvents(snapshot([
    operation('cmd', 1, 'run', { arguments: { activity_title, command: 'not a title' } }),
  ])))?.title;
  assert.equal(heading('核对输入'), '核对输入');
  for (const title of ['读取文件\n下一行', 'token=example', 'https://example.org/data?signature=value']) {
    assert.equal(heading(title), '运行命令');
  }
});

test('read labels identify the file for both agents while keeping paths out of summaries', () => {
  const title = (args: Record<string, string>, platform = false) => toolActivityHeading(snapshotToChatEvents(snapshot([
    operation('read', 1, 'run', { name: 'read', arguments: platform ? JSON.stringify(args) : args,
      status: platform ? 'completed' : 'running', agent_role: platform ? 'platform' : 'main' }),
  ])))?.title;
  assert.equal(title({path: 'knowledge/studio/sft-training.mdx'}), '读取文件 · sft-training.mdx');
  assert.equal(title({path: 'public_data/init/runs/uuid/workflow.py'}, true), '读取文件 · workflow.py');
  assert.equal(title({file_path: 'C:\\data\\结果.json'}), '读取文件 · 结果.json');
  assert.equal(title({path: '.agents/skills/research-methodology/SKILL.md'}), '读取文件 · research-methodology/SKILL.md');
  assert.equal(title({path: 'file.py', activity_title: '核对评测实现'}), '核对评测实现');
  assert.equal(title({path: 'file.py', activity_title: 'token=value'}), '读取文件 · file.py');
  for (const path of ['.env', 'a/.env.local', 'https://host/a.txt', 'a?signature=value', 'a\nb', 'a/\u202eb', '/.ssh/id_rsa', 'private.pem', '']) {
    assert.equal(title({path}), '读取文件');
  }
});

test('the collapsed heading keeps completed calls in order and flags failures during a later call', () => {
  const items = ['read', 'read', 'write', 'read', 'terminal'].map((name, index) =>
    operation('tool-' + index, index + 1, 'run', {name, arguments: {command: 'private command'},
      status: index === 2 ? 'failed' : index === 4 ? 'running' : 'completed'}));
  const heading = toolActivityHeading(snapshotToChatEvents(snapshot(items)));
  assert.deepEqual(heading?.finished, [
    {title: '读取文件', count: 2, failed: false},
    {title: '写入文件', count: 1, failed: true},
    {title: '读取文件', count: 1, failed: false},
  ]);
  assert.equal(heading?.failed, 1);
  assert.equal(heading?.active, true);
  assert.equal(heading?.title, '运行命令');
});

test('tool activity changes from a running action to a compact outcome without exposing arguments', () => {
  const completed = ['read', 'read', 'write', 'product_versions'].map((name, index) =>
    operation(`completed-${index}`, index + 1, 'run', { name, status: 'completed',
      arguments: name === 'product_versions' ? { action: 'save', path: 'private' } : { path: 'private' } }));
  const report = operation('report', 5, 'run', { name: 'training_analysis', arguments: '{"operation":"report"}' });
  const failure = operation('failed-tool', 6, 'run', { status: 'failed' });
  const cancelled = operation('cancelled-question', 7, 'run', { name: 'ask_user', status: 'failed',
    details: { user_input: { status: 'cancelled', request_id: 'previous-question' } } });
  const activity = (items: TimelineOperation[]) => summarizeToolActivity(snapshotToChatEvents(snapshot(items)));
  assert.deepEqual(activity([...completed, report]), { text: '正在查询训练报告…', status: 'running' });
  assert.deepEqual(activity([...completed, { ...report, status: 'completed' }, failure, cancelled]),
    { text: '读取文件 2 次 · 写入文件 1 次 · 其他 2 次 · 失败 1 次 · 中断 1 次', status: 'finished' });
  assert.deepEqual(activity([{ ...report, status: 'completed' }]), { text: '查询训练报告 1 次', status: 'finished' });
  assert.deepEqual(activity([failure]), { text: '工具调用失败 1 次', status: 'finished' });
  const waiting = operation('question', 8, 'run', { name: 'ask_user' });
  assert.deepEqual(activity([waiting]), { text: '等待用户回复…', status: 'waiting' });
  assert.equal(activity([waiting, report])?.status, 'running');
  assert.equal(activity([]), null);
});

test('preparation tool calls appear under their direct turn while unbound activity stays in the conversation log', () => {
  const preparation = snapshot([
    { ...message('first-question', 1, 'user', 'one'), turn_id: 'one' },
    { ...message('latest-question', 2, 'user', 'two'), turn_id: 'two' },
    { ...operation('slow-read', 3, 'one', {name: 'read'}), turn_id: 'one' },
    { ...operation('terminal-job', 4, 'two'), turn_id: 'two' },
    operation('unbound', 5, 'automatic'),
  ]);
  const events = snapshotToChatEvents(preparation);
  const tools = visibleExecutionEvents(events).filter(event => event.kind !== 'MessageEvent');
  const { turns, background } = groupEchoMindTurns(publicChatEvents(events), tools, preparation);
  const toolIds = (items: typeof tools) => items.filter(event => event.kind === 'ActionEvent').map(event => event.id);
  assert.deepEqual(turns.map(turn => toolIds(turn.execution)), [['slow-read'], ['terminal-job']]);
  assert.deepEqual(toolIds(background), ['unbound']);
});

test('launching a stage keeps calls in order between reasoning messages on the parent turn', () => {
  const turn_id = 'request';
  const state = snapshot([
    { ...message('user', 1, 'user', 'parent'), turn_id },
    { ...message('first', 2, 'assistant', 'parent'), turn_id, content: [], reasoning: 'First' },
    { ...operation('read', 3, 'parent', { status: 'completed' }), turn_id },
    { ...message('second', 4, 'assistant', 'parent'), turn_id, content: [], reasoning: 'Second' },
    { ...operation('check', 5, 'parent'), turn_id },
    { ...operation('stage-call', 6, 'callback'), turn_id, task_id: 'workflow' },
  ], {
    external_tasks: [{ task_id: 'workflow', run_id: 'parent', status: 'running' }],
    experiment_executions: [{
      run_id: 'stage-run', task_id: 'training', project_id: 'project', stage_id: 'train', task_name: 'Train',
      role_id: 'main', state: 'waiting_platform', report_state: 'not_started', platform_task_id: 'workflow',
      plan_revision: null, fingerprint: null, proposal: null, metrics: null, artifacts: [],
    }],
  });
  const events = snapshotToChatEvents(state);
  const tools = visibleExecutionEvents(events).filter(event => event.kind !== 'MessageEvent');
  const { turns, background } = groupEchoMindTurns(preparationChatEvents(events), tools, state);
  assert.deepEqual([...toolsAfterMessages(turns)].map(([anchor, group]) => [anchor.id, ...group.map(e => e.id)]), [
    ['first', 'read', 'read:observation'],
    ['second', 'check', 'check:observation'],
  ]);
  assert.deepEqual(background.map(e => e.id), ['stage-call', 'stage-call:observation']);
});

test('a project reply or workflow splits a turn without moving later calls back above it', () => {
  const turn_id = 'request';
  for (const boundary of ['reply', 'workflow']) {
    const state = snapshot([
      { ...message('user', 1, 'user', 'run'), turn_id },
      { ...operation('before', 2, 'run', { status: 'completed', name: 'submit_workflow',
        details: { task_id: 'workflow' } }), turn_id },
      ...(boundary === 'reply' ? [{ ...message('reply', 3, 'assistant', 'run'), turn_id, project_reply: 'Update' }] : []),
      { ...operation('after', 4, 'run', { status: 'completed' }), turn_id },
      { ...message('progress', 5, 'assistant', 'run'), turn_id, reasoning: 'Next', content: [] },
      { ...operation('current', 6, 'run'), turn_id },
    ], { active_run_id: 'run' });
    const events = snapshotToChatEvents(state);
    const messages = preparationChatEvents(events);
    const tools = visibleExecutionEvents(events).filter(event => event.kind !== 'MessageEvent');
    const split = splitPreparationTools(messages, tools);
    const entries = mainAgentProjectEntries(events, split.project, mainAgentMessages(events),
      { messages, tools: split.preparation },
      boundary === 'workflow' ? [{ task_id: 'workflow', run_id: 'run', status: 'running' }] : []);
    const { history, live } = mainAgentToolbars(entries, state, state.status);
    assert.deepEqual(history.map(entry => {
      if (entry.kind === 'workflow') return entry.task.task_id;
      if (entry.kind === 'reply') return entry.message.id;
      return (entry.kind === 'conversation' ? entry.events.concat(entry.tools) : entry.events).map(e => e.id);
    }), [['user', 'before', 'before:observation'], boundary, ['after', 'after:observation'], 'progress']);
    assert.deepEqual(live.map(e => e.id), ['current', 'current:observation']);
  }
});

test('only tools directly invoked in the preparation conversation move with its messages', () => {
  const manager = snapshot([
    { ...message('request', 1, 'user', 'prepare'), command_id: 'prepare' },
    { ...operation('preparation-tool', 2, 'prepare'), turn_id: 'prepare' },
    { ...operation('project-stage-tool', 3, 'automatic'), turn_id: 'prepare', task_id: 'project-start' },
    operation('unbound-tool', 4, 'automatic'),
  ]);
  const events = snapshotToChatEvents(manager);
  const tools = events.filter(event => event.kind === 'ActionEvent' || event.kind === 'ObservationEvent');
  const { preparation, project } = splitPreparationTools(publicChatEvents(events), tools);
  const actionIds = (items: typeof preparation) => items.flatMap(event => event.kind === 'ActionEvent' ? [event.id] : []);
  assert.deepEqual(actionIds(preparation), ['preparation-tool']);
  assert.deepEqual(actionIds(project), ['project-stage-tool', 'unbound-tool']);
  assert.equal(preparation.length, 2);
  assert.equal(project.length, 4);
});

test('Main Agent project activity groups related calls and keeps live work separate from earlier turns', () => {
  const manager = snapshot([
    operation('read', 1, 'first', { name: 'read', status: 'completed' }),
    operation('bash', 2, 'first', { name: 'bash', status: 'completed' }),
    { ...message('first-reply', 3, 'assistant', 'first'), project_reply: '完成' },
    operation('another-read', 4, 'second', { name: 'read', status: 'completed' }),
    { ...message('immediate:main-immediate:guidance', 5, 'user', 'second'), command_id: 'main-immediate:guidance' },
    operation('live-command', 6, 'second', { name: 'bash' }),
    { ...message('idle-request', 7, 'user', 'new-run'), command_id: 'main-immediate:idle' },
    message('ordinary-chat', 8, 'user', 'other'),
  ]);
  const events = snapshotToChatEvents(manager);
  const entries = mainAgentProjectEntries(events, visibleExecutionEvents(events), mainAgentMessages(events));
  assert.deepEqual(entries.map(entry => entry.kind === 'reply' ? entry.message.id : summarizeToolActivity(entry.events)), [
    { text: '读取文件 1 次 · 运行命令 1 次', status: 'finished' },
    'first-reply',
    { text: '读取文件 1 次', status: 'finished' },
    'immediate:main-immediate:guidance',
    { text: '正在运行命令…', status: 'running' },
    'idle-request',
  ]);
});

test('Prepare keeps the original text before tools, during callbacks and after reload', () => {
  const first = 'Main Agent 先核对标注。';
  const task_id = 'preparation-evidence:baseline';
  const initial = snapshot([
    message('user', 1, 'user', 'turn'),
    { ...message('progress', 2, 'assistant', 'turn'), preparation_reply: first, content: [{ type: 'text', text: first }] },
    operation('delegate', 3, 'turn', { name: 'platform_agent', status: 'completed' }),
  ], { through_seq: 3 });
  const frame = { schema_version: 1, conversation_id: 'session', task_id, run_id: 'callback',
    occurred_at: '2026-12-03T09:23:44Z', type: 'message.delta' } as const;
  const parts = ['两处漏检。', '建议先核查弱标签，再决定是否训练 `<think>`。'];
  const deltas = parts.map((text, i) => ({ ...frame, seq: 4 + i, event_id: String(i),
    payload: { role: 'assistant', message_id: 'analysis', text, preparation_reply_delta: text } }));
  const partial = { ...projectTimelineEvents(initial, [deltas[0]]), through_seq: 4 };
  const live = projectTimelineEvents(partial, deltas);
  const text = parts.join('');
  const completed = projectTimelineEvents(initial, [...deltas, {
    ...frame, seq: 6, event_id: 'end', type: 'message.completed',
    payload: { role: 'assistant', message_id: 'analysis', content: [{ type: 'text', text }], preparation_reply: text },
  }]);
  const loaded = snapshot([...initial.timeline, {
    ...message('analysis', 4, 'assistant', 'callback'), task_id, content: [{ type: 'text', text }], preparation_reply: text,
  }]);
  for (const state of [partial, live, completed, loaded]) {
    const events = snapshotToChatEvents(state);
    const messages = preparationChatEvents(events);
    const turn = groupEchoMindTurns(messages, visibleExecutionEvents(events), state).turns[0];
    assert.deepEqual(turn.messages.map(e => e.id), ['user', 'progress', 'analysis']);
    assert.deepEqual(turn.messages.slice(1).map(e => e.llm_message.content), [
      [{ type: 'text', text: first }], [{ type: 'text', text: state === partial ? parts[0] : text }],
    ]);
  }
});

test('a public preparation callback ends the turn with a visible assistant message on stream and reload', () => {
  const task = 'preparation-evidence:baseline';
  const initial = snapshot([message('user', 1, 'user', 'turn')], { through_seq: 1 });
  const text = '评分失败，证书链不受信任。';
  const content = [{ type: 'text' as const, text }];
  const live = projectTimelineEvents(initial, [{
    schema_version: 1, event_id: 'completed', conversation_id: 'session', seq: 2,
    occurred_at: '2026-12-03T09:23:44Z', type: 'message.completed', task_id: task, run_id: 'callback',
    payload: { role: 'assistant', message_id: 'reason', content, preparation_reply: text },
  }]);
  const loaded = snapshot([...initial.timeline, {
    ...message('reason', 2, 'assistant', 'callback'), task_id: task, preparation_reply: text, content,
  }]);
  for (const state of [live, loaded]) {
    const messages = preparationChatEvents(snapshotToChatEvents(state));
    assert.deepEqual(groupEchoMindTurns(messages, [], state).turns[0].messages.map(e => e.id), ['user', 'reason']);
  }
});

test('Prepare keeps the evaluation reply without the legacy Studio Init notice', () => {
  const initTask = '2505';
  const projectTask = '2506';
  const state = snapshot([
    message('user', 1, 'user', 'turn'),
    { ...message('external-task:2505:continuation', 2, 'assistant', 'notice'), project_reply: '基模评测失败' },
    { ...message('internal', 3, 'assistant', 'callback:2505:failed:run'), task_id: initTask },
    { ...message('init-reply', 4, 'assistant', 'callback:2505:failed:run'), task_id: initTask, project_reply: '已定位原因' },
    { ...message('project-reply', 5, 'assistant', 'callback:2506:failed:run'), task_id: projectTask, project_reply: '项目任务失败' },
  ], { external_tasks: [
    { task_id: initTask, status: 'failed', correlation: { type: 'main', task_kind: 'evaluation' } },
    { task_id: projectTask, status: 'failed', correlation: {
      type: 'main', task_kind: 'evaluation', execution: { project_id: 'project', plan_sequence: 1, task_id: 'eval' },
    } },
  ] });
  const events = preparationChatEvents(snapshotToChatEvents(state), state.external_tasks);
  assert.deepEqual(events.map(event => event.id), ['user', 'init-reply']);
});

test('Main Agent hides cached runtime workflow notices but keeps the actual reply', () => {
  const project_reply = '评测任务 4472 已完成。Main Agent 已开始处理平台结果。';
  const events = snapshotToChatEvents(snapshot([
    'external-task:4472:continuation', 'external-task:4472:notice', 'execution-notice:studio:4472', 'real-reply',
  ].map((id, index) => ({ ...message(id, index + 1, 'assistant', 'run'), project_reply }))));
  assert.deepEqual(mainAgentEvents(events).map(event => event.id), ['real-reply']);
  assert.deepEqual(publicChatEvents(events).map(event => event.id), ['real-reply']);
});

test('Prepare keeps the standalone Dataset review link on stream and reload without exposing other callbacks', () => {
  const task_id = '819';
  const run_id = 'callback:819:succeeded:run';
  const text = '[打开标注项目](https://portal.example/label_studio/sso?target=/projects/42/data)';
  const content = [{ type: 'text' as const, text }];
  const initial = snapshot([
    message('user', 1, 'user', 'turn'),
    { ...message('internal', 2, 'assistant', run_id), task_id },
    { ...message('other', 3, 'assistant', 'callback:820:succeeded:run'), task_id, project_reply: text },
    { ...message('formal', 4, 'assistant', 'callback:821:succeeded:run'), task_id: '821', project_reply: text },
    { ...message('child', 5, 'assistant', 'callback:822:succeeded:run'), task_id: '822', project_reply: text },
  ], { through_seq: 5, external_tasks: [
    { task_id, status: 'succeeded', correlation: { type: 'main', task_kind: 'data_preparation' } },
    { task_id: '821', status: 'succeeded', correlation: { type: 'main', task_kind: 'data_preparation',
      execution: { project_id: 'p', plan_sequence: 1, task_id: 'dataset' } } },
    { task_id: '822', status: 'succeeded', correlation: { type: 'subagent', task_kind: 'data_preparation' } },
  ] });
  const frame = { schema_version: 1, conversation_id: 'session', task_id, run_id, occurred_at: '2026-12-03T09:23:44Z' };
  const live = projectTimelineEvents(initial, [{ ...frame, seq: 6, event_id: 'link', type: 'message.delta',
    payload: { role: 'assistant', message_id: 'reply', text, project_reply_delta: text } }]);
  const completed = projectTimelineEvents(live, [{ ...frame, seq: 7, event_id: 'end', type: 'message.completed',
    payload: { role: 'assistant', message_id: 'reply', content, project_reply: text } }]);
  const loaded = snapshot([...initial.timeline, { ...message('reply', 6, 'assistant', run_id), task_id,
    content, project_reply: text }], { external_tasks: initial.external_tasks });
  for (const state of [live, completed, loaded]) {
    const messages = preparationChatEvents(snapshotToChatEvents(state), state.external_tasks);
    const turn = groupEchoMindTurns(messages, [], state).turns[0];
    assert.deepEqual(turn.messages.map(event => event.id), ['user', 'reply']);
    assert.deepEqual(turn.messages[1].llm_message.content, content);
  }
});

test('a user follow-up received inside a preparation callback owns its tool failure and final explanation', () => {
  const task_id = 'preparation-evidence:baseline';
  const turn_id = 'follow-up';
  const state = snapshot([
    message('original', 1, 'user', 'first'),
    {...message('steered', 2, 'user', 'callback'), task_id, turn_id, command_id: turn_id},
    {...operation('plan', 3, 'callback', {name: 'set_preparation_plan', status: 'failed'}), task_id, turn_id},
    {...message('explanation', 4, 'assistant', 'callback'), task_id, turn_id, preparation_reply: 'explanation'},
  ]);
  const events = snapshotToChatEvents(state);
  const {turns, background} = groupEchoMindTurns(preparationChatEvents(events), visibleExecutionEvents(events), state);
  assert.deepEqual(turns.at(-1)?.messages.map(e => e.id), ['steered', 'explanation']);
  assert.ok(turns.at(-1)?.execution.some(e => e.id === 'plan'));
  assert.ok(!background.some(e => e.id === 'plan'));
});

test('a preparation callback that stops before replying still shows its error on the user turn', () => {
  const turn_id = 'user-turn';
  const state = snapshot([
    {...message('user', 1, 'user', 'run'), turn_id},
    {kind: 'notice', item_id: 'failure', started_seq: 2, severity: 'error',
      code: 'model_error', message: '模型请求超时', task_id: 'preparation-review:batch', turn_id},
  ]);
  const messages = preparationChatEvents(snapshotToChatEvents(state));
  assert.deepEqual(groupEchoMindTurns(messages, [], state).turns[0].messages.map(e => e.id), ['user', 'failure']);
});

test('answered ask_user renders one confirmation card in preparation and Main Agent history', async () => {
  const asking = { ...operation('confirmation', 2, 'run', {
    name: 'ask_user',
    details: { user_input: {
      request_id: 'input-1', status: 'answered',
      questions: [
        { id: 'route', prompt: '选择训练方案？', options: [{ id: 'sft', label: '采用监督微调' }] },
        { id: 'note', prompt: '还有补充吗？', options: [] },
      ],
      answers: [{ question_id: 'note', text: '固定验证集' }, { question_id: 'route', option_id: 'sft' }],
    } },
  }), task_id: 'preparation-callback' };
  const taskMessage = { ...message('内部进度', 3, 'assistant', 'run'), task_id: asking.task_id };
  const nextReply = message('继续准备', 4, 'assistant', 'run');
  const projectReply = { ...message('已完成', 5, 'assistant', 'run'), project_reply: '已完成' };
  const state = snapshot([
    { ...message('开始准备', 1, 'user', 'run'), turn_id: 'turn' }, asking, taskMessage, nextReply, projectReply,
  ], { through_seq: 5 });
  const completed = projectTimelineEvents(state, [{
    schema_version: 1, type: 'operation.completed', seq: 6, conversation_id: 'session', run_id: 'run',
    event_id: 'answered', occurred_at: '2026-12-01T03:30:00Z',
    payload: { operation_id: asking.item_id, details: { native_status: 'done' } },
  }]);
  const events = snapshotToChatEvents(completed);
  const messages = preparationChatEvents(events);
  const { turns } = groupEchoMindTurns(messages, visibleExecutionEvents(events), completed);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].messages.map(event => event.id), [
    '开始准备', 'confirmation:exchange', '继续准备',
  ]);
  const project = mainAgentProjectEntries(events, visibleExecutionEvents(events), mainAgentMessages(events), {
    messages, tools: [],
  });
  const displayed = project.flatMap(entry => entry.kind === 'reply' ? [entry.message]
    : entry.kind === 'conversation' ? entry.events : []);
  assert.deepEqual(displayed.map(event => event.id), ['开始准备', 'confirmation:exchange', '继续准备', '已完成']);
  const exchange = displayed[1];
  assert.equal(exchange.kind, 'MessageEvent');
  assert.deepEqual(exchange.user_input_exchange, [
    { id: 'route', prompt: '选择训练方案？', answer: '采用监督微调', selectedOption: true, corrections: [] },
    { id: 'note', prompt: '还有补充吗？', answer: '固定验证集', selectedOption: false, corrections: [] },
  ]);
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')}, server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { ChatEventList } = await server.ssrLoadModule('/src/components/ChatPanel.tsx');
    const html = renderToStaticMarkup(createElement(ChatEventList, {events: messages, requestOptions: {}}));
    assert.match(html, /开始准备.*确认记录.*已回答.*选择训练方案？.*已选.*采用监督微调.*还有补充吗？.*回答.*固定验证集.*继续准备/);
    assert.equal(html.match(/aria-label="已回答的确认问题"/g)?.length, 1);
  } finally { await server.close(); }
  const pending = snapshotToChatEvents(snapshot([
    operation('pending', 1, 'run', { name: 'ask_user', details: { user_input: { status: 'pending' } } }),
    operation('old', 2, 'run', { name: 'ask_user', details: { user_input: { status: 'answered' } } }),
  ]));
  assert.equal(publicChatEvents(pending).length, 0);
});

test('chat notices show their severity and keep legacy errors visible', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')}, server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { ChatEventList } = await server.ssrLoadModule('/src/components/ChatPanel.tsx');
    const events = snapshotToChatEvents(snapshot([
      {kind: 'notice', item_id: 'n1', started_seq: 1, severity: 'info', code: 'session_configuration_updated', message: '实验会话已更新'},
      {kind: 'notice', item_id: 'n2', started_seq: 2, severity: 'warning', code: 'retry', message: '正在重试'},
      {kind: 'notice', item_id: 'n3', started_seq: 3, severity: 'error', code: 'model_error', message: '模型调用失败'},
    ]));
    events.push({kind: 'ServerErrorEvent', source: 'environment', code: 'legacy_error', detail: '旧版错误'});
    const html = renderToStaticMarkup(createElement(ChatEventList, {events, requestOptions: {}}));
    assert.match(html, /bg-blue-50.*提示.*实验会话已更新.*bg-amber-50.*警告.*正在重试/);
    assert.match(html, /bg-red-50.*错误.*model_error.*模型调用失败.*bg-red-50.*legacy_error.*旧版错误/);
    assert.equal(html.match(/role="alert"/g)?.length, 2);
    assert.doesNotMatch(html, /Error: session_configuration_updated|Error: retry/);
  } finally { await server.close(); }
});

test('compact tools show individual durations and inline failures without a group timer', async () => {
  const server = await createServer({define: {'window.location.host': JSON.stringify('localhost:5173')}, server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { ChatEventList } = await server.ssrLoadModule('/src/components/ChatPanel.tsx');
    const events = snapshotToChatEvents(snapshot([
      operation('prior', 1, 'run', {
        status: 'completed', output: [{ type: 'text', text: 'runtime checked' }],
        arguments: { command: 'ls -la' },
        started_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-01T00:00:02Z',
      }),
      operation('result', 2, 'run', {
        name: 'validate_workflow_dsl', status: 'failed', arguments: { api_key: 'credential-argument' },
        started_at: '2026-01-01T00:00:01Z', completed_at: '2026-01-01T00:00:02.350Z',
        output: [{ type: 'text', text: 'ValueError: assistant message has no text' }],
      }),
    ]));
    const group = renderToStaticMarkup(createElement(ChatEventList, {
      events, requestOptions: {}, compactTools: true,
    }));
    assert.match(group, /terminal.*运行命令.*执行耗时 2 s.*validate_workflow_dsl.*执行耗时 1.4 s.*失败.*ValueError/);
    assert.doesNotMatch(group, /credential-argument|runtime checked|ls -la/);
    const { ExecutionDetails } = await server.ssrLoadModule('/src/components/ExecutionDetails.tsx');
    const header = renderToStaticMarkup(createElement(ExecutionDetails, {
      label: '执行详情', summary: '调用工具', events, options: {},
    }));
    assert.doesNotMatch(header + group, /工具总耗时|本轮耗时/);
    assert.doesNotMatch(header, /执行耗时/);
    assert.match(header, /工具调用 .*2 次/);
    const { ContextMeter } = await server.ssrLoadModule('/src/components/ContextMeter.tsx');
    const meter = (tokens: number | null) => renderToStaticMarkup(createElement(ContextMeter, {
      usage: { tokens, context_window: 128000 },
    }));
    assert.match(meter(52000), /52,000 \/ 128,000 · 41%/);
    assert.match(meter(null), /128,000 tokens · 占用待更新/);
    assert.doesNotMatch(meter(null), /0%/);
    assert.equal(renderToStaticMarkup(createElement(ContextMeter, {})), '');
  } finally { await server.close(); }
});

test('Main Agent orders repair messages and tools alongside immediate messages and project replies', () => {
  const command_id = 'main-immediate:review';
  const immediateId = 'immediate:' + command_id;
  const manager = snapshot([
    { ...message('prepare', 1, 'user', 'prepare'), turn_id: 'prepare' },
    { ...operation('prepare-read', 2, 'prepare'), turn_id: 'prepare' },
    { ...message('project-reply', 3, 'assistant', 'project'), project_reply: '完成' },
    { ...message('repair-request', 4, 'user', 'consolidation'), turn_id: 'consolidation' },
    { ...operation('repair-read', 5, 'consolidation'), turn_id: 'consolidation' },
    { ...message('repair-progress', 6, 'assistant', 'consolidation'), turn_id: 'consolidation' },
    { ...message(immediateId, 7, 'user', 'consolidation'), command_id, status: 'streaming' },
    { ...message('repair-reply', 8, 'assistant', 'consolidation'), project_reply: '完成' },
  ]);
  const events = snapshotToChatEvents(manager);
  const messages = publicChatEvents(events.filter(event => !isImmediateMessage(event) &&
    (event.kind !== 'MessageEvent' || !event.project_reply)));
  const tools = visibleExecutionEvents(events).filter(event => event.kind === 'ActionEvent' || event.kind === 'ObservationEvent');
  const split = splitPreparationTools(messages, tools);
  const entries = mainAgentProjectEntries(events, split.project, mainAgentMessages(events, 'consolidation', 'running'),
    {messages, tools: split.preparation});
  assert.deepEqual(entries.map(entry => entry.kind === 'reply' ? entry.message.id
    : entry.kind === 'conversation' ? {
      messages: entry.events.flatMap(event => event.kind === 'MessageEvent' ? [event.id] : []),
      actions: entry.tools.flatMap(event => event.kind === 'ActionEvent' ? [event.id] : []),
    } : entry.id), [
    { messages: ['prepare'], actions: ['prepare-read'] },
    'project-reply',
    { messages: ['repair-request', 'repair-progress'], actions: ['repair-read'] },
    immediateId,
    'repair-reply',
  ]);
  const immediate = entries.at(-2);
  assert.ok(immediate?.kind === 'reply' && immediate.message.awaiting_main_agent);
});

test('late notices follow chat arrival order and keep execution details with the original turn', () => {
  const chat = snapshot([
    { ...message('task', 1, 'user', 'a'), turn_id: 'a' },
    { ...message('other', 2, 'user', 'b'), turn_id: 'b' },
    { ...message('reply', 3, 'assistant', 'b'), turn_id: 'b' },
  ], { through_seq: 3 });
  const projected = projectTimelineEvents(chat, [{
    schema_version: 1, conversation_id: chat.conversation_id, event_id: 'notice', seq: 4,
    occurred_at: '2026-11-23T12:00:00Z', type: 'message.completed',
    payload: {
      message_id: 'notice', role: 'assistant', content: [{type: 'text', text: '报告已生成'}],
      execution_notice: {origin_turn_id: 'a'},
    },
  }, {
    schema_version: 1, conversation_id: chat.conversation_id, event_id: 'continuation', seq: 5,
    occurred_at: '2026-11-23T12:00:01Z', type: 'message.completed', turn_id: 'b',
    payload: {message_id: 'continuation', role: 'assistant', content: [{type: 'text', text: '补充回复'}]},
  }]);
  const { entries, turns } = group(projected, snapshot([], {task_origins: {task: 'a'}}));
  assert.deepEqual(entries.map(entry => entry.kind === 'notice'
    ? [entry.message.id, entry.message.execution_notice?.origin_turn_id]
    : entry.messages.map(event => 'id' in event ? event.id : '')), [
    ['task'], ['other', 'reply'], ['notice', 'a'], ['continuation'],
  ]);
  assert.deepEqual(turns.map(turn => [turn.id, turn.progress.length]), [['a', 1], ['b', 0]]);
});

test('interleaved execution and delayed callbacks remain under the originating turn', () => {
  const first = 'requirement:chat:first';
  const second = 'requirement:chat:second';
  const firstRun = `callback:${first}:succeeded:run-a`;
  const secondRun = `callback:${second}:succeeded:run-b`;
  const chat = snapshot([
    message('user-1', 1, 'user', 'shared-chat-run'),
    receipt(first, 2),
    message('reply-1', 3, 'assistant', 'shared-chat-run'),
    message('user-2', 4, 'user', 'shared-chat-run'),
    receipt(second, 5),
    message('reply-2', 6, 'assistant', 'shared-chat-run'),
    message('status-question', 7, 'user', 'status-run'),
    message('status-reply', 8, 'assistant', 'status-run'),
  ]);
  const execution = snapshot([
    message('started-first', 1, 'assistant', firstRun),
    operation('step-second', 2, secondRun),
    operation('step-first', 3, firstRun, { status: 'failed' }),
    message('late-result-first', 4, 'assistant', 'callback:platform-task:succeeded:result-run'),
    operation('unrelated', 5, 'standalone-run'),
  ], {
    external_tasks: [{ task_id: 'platform-task', status: 'succeeded', run_id: firstRun }],
  });
  const { turns, background } = group(chat, execution);
  const eventIds = (events: typeof background) => events.map(event => 'id' in event ? event.id : event.code);
  assert.deepEqual(turns.map(turn => eventIds(turn.messages)),
    [['user-1', 'reply-1'], ['user-2', 'reply-2'], ['status-question', 'status-reply']]);
  assert.deepEqual(turns.map(turn => eventIds(turn.execution)), [
    ['started-first', 'step-first', 'step-first:observation', 'late-result-first'],
    ['step-second', 'step-second:observation'],
    [],
  ]);
  assert.deepEqual(eventIds(background), ['unrelated', 'unrelated:observation']);
});

test('a queued requirement has a status before it has any execution events', () => {
  const taskId = 'requirement:chat:queued';
  const chat = snapshot([message('user', 1, 'user', 'shared-chat-run'), receipt(taskId, 2)]);
  const execution = snapshot([], { experiment_queue: [{ task_id: taskId, kind: 'requirement' }] });
  const { turns } = group(chat, execution);
  assert.equal(turns[0].progress[0].status, '排队中');
  assert.deepEqual(turns[0].execution, []);
});

test('a queued project retry shows its planned task name in conversation progress', () => {
  const taskId = 'project-continue:2:p:train';
  const chat = snapshot([message('user', 1, 'user', 'shared-chat-run'), receipt(taskId, 2)]);
  const project = {project_id: 'p', plan: {stages: [], tasks: [{id: 'train', name: 'LoRA 训练'}]}} as ConversationSnapshot['project'];
  const execution = snapshot([], {project, experiment_queue: [{task_id: taskId, kind: 'project_continue'}]});
  const {turns} = group(chat, execution);
  assert.equal(turns[0].progress[0].id, taskId);
  assert.equal(turns[0].progress[0].title, 'LoRA 训练');
  assert.equal(turns[0].progress[0].status, '排队中');
});

test('server turn ownership joins delayed events without a readable run ID or tool receipt', () => {
  const chat = snapshot([
    { ...message('first-input', 1, 'user', 'shared'), turn_id: 'first' },
    { ...message('second-input', 2, 'user', 'shared'), turn_id: 'second' },
    { ...message('late-first-reply', 3, 'assistant', 'shared'), turn_id: 'first' },
  ]);
  const execution = snapshot([
    { ...operation('late-first-step', 1, 'opaque-parent-run'), task_id: 'source-task' },
    { ...operation('late-platform-step', 2, 'opaque-follow-up'), task_id: 'platform-task' },
    { kind: 'notice', item_id: 'finish-error', started_seq: 3, severity: 'error',
      code: 'runner_exited', message: 'The first run stopped', task_id: 'source-task' },
  ], {
    task_origins: { 'source-task': 'first', 'queued-task': 'second' },
    experiment_queue: [{ task_id: 'queued-task', kind: 'requirement' }],
    external_tasks: [{ task_id: 'platform-task', status: 'succeeded', run_id: 'opaque-parent-run' }],
  });
  const { turns, background } = group(chat, execution);
  assert.deepEqual(turns[0].messages.map(event => 'id' in event ? event.id : ''), ['first-input', 'late-first-reply']);
  assert.equal(turns[0].execution.length, 5);
  assert.equal(turns[1].progress[0].status, '排队中');
  assert.deepEqual(turns[1].execution, []);
  assert.deepEqual(background, []);
});

test('a silent execution updates its original turn from queue through the platform callback', () => {
  const root = 'requirement:chat:one';
  const chat = snapshot([
    { ...message('start', 1, 'user', 'chat-a'), turn_id: 'first' },
    { ...message('check', 2, 'user', 'chat-b'), turn_id: 'second' },
  ]);
  function status(extra: Partial<ConversationSnapshot>) {
    const { turns } = group(chat, snapshot([], { task_origins: { [root]: 'first' }, ...extra }));
    assert.deepEqual(turns[1].progress, []);
    assert.equal(turns[0].progress[0].id, root);
    return turns[0].progress[0];
  }
  const originalRuns = { 'worker-run': { task_id: root, status: 'running' as const, seq: 3 } };
  assert.equal(status({ experiment_queue: [{ task_id: root, kind: 'requirement' }] }).status, '排队中');
  assert.equal(status({ task_runs: originalRuns }).status, '执行中');
  const task = { task_id: 'platform', run_id: 'worker-run', status: 'running' };
  assert.equal(status({ task_runs: originalRuns, external_tasks: [task] }).status, '等待平台结果');
  const ended = { 'worker-run': { ...originalRuns['worker-run'], status: 'idle' as const, seq: 4 } };
  assert.equal(status({ task_runs: ended, external_tasks: [{ ...task, status: 'succeeded' }] }).status,
    '结果已返回 · 等待分析与交付');
  const callback = { ...ended, 'analysis-run': { task_id: 'platform', status: 'idle' as const, seq: 7 } };
  assert.equal(status({ task_runs: callback, external_tasks: [{ ...task, status: 'succeeded' }] }).status,
    '已结束');
  const failure = status({ task_runs: ended, external_tasks: [{ ...task, status: 'failed', error_summary: '数据缺失' }] });
  assert.equal(failure.status, '执行失败');
  assert.equal(failure.reason, '数据缺失');
});

test('a finished requirement and an active project on the same turn have separate labels', () => {
  const chat = snapshot([{ ...message('input', 1, 'user', 'a'), turn_id: 'a' }]);
  const task = 'requirement:chat:one';
  const start = 'project-start:project';
  const execution = snapshot([], {
    task_origins: { [task]: 'a', [start]: 'a' },
    task_runs: {
      request: { task_id: task, status: 'idle', seq: 5 },
      start: { task_id: start, status: 'running', seq: 6 },
    },
  });
  const progress = group(chat, execution).turns[0].progress;
  assert.deepEqual(progress.map(item => [item.title, item.status, !!item.settled]), [
    ['需求处理', '已结束', true], ['项目启动', '执行中', false],
  ]);
});

test('multiple requests on one turn remain individually identifiable', () => {
  const chat = snapshot([{ ...message('input', 1, 'user', 'a'), turn_id: 'a' }]);
  const execution = snapshot([], {
    task_origins: { 'requirement:chat:1': 'a', 'requirement:chat:2': 'a' },
  });
  assert.deepEqual(group(chat, execution).turns[0].progress.map(item => item.title),
    ['需求处理 1', '需求处理 2']);
});

test('project stage callbacks use shared execution status and automatic runs stay in stage history', () => {
  const root = 'requirement:chat:one';
  const chat = snapshot([{ ...message('start', 1, 'user', 'chat'), turn_id: 'first' }]);
  const execution = snapshot([
    operation('automatic', 1, 'project-start'),
    { ...operation('manual-callback', 3, 'receipt-analysis'), task_id: 't-1' },
  ], {
    task_origins: { [root]: 'first' },
    project: { project_id: 'p', conversation_id: 'session', plan_sequence: 1, creation_command_id: 'created',
      plan: { goal: 'Project', stages: ['train', 'eval'].map(stage => ({ id: stage, name: stage, description: '', enabled: true, placeholder: false })),
        constraints: [], resources: [], edges: [], blockers: [], conclusions: [], next_steps: [], status: 'active' } },
    task_runs: { 'work': { task_id: root, status: 'idle', seq: 4 } },
    external_tasks: [
      { task_id: 't-0', run_id: 'work', status: 'failed' },
      { task_id: 't-1', run_id: 'work', status: 'succeeded' },
      { task_id: 't-2', run_id: 'project-start', status: 'succeeded' },
    ],
    experiment_executions: [
      { run_id: 'manual-attempt-1', task_id: 'evaluation', project_id: 'p', stage_id: 'eval', task_name: '评测', role_id: 'main',
        state: 'failed', report_state: 'not_started', waiting_reason: '平台执行失败', platform_task_id: 't-0',
        plan_revision: null, fingerprint: null, proposal: null, metrics: null, artifacts: [] },
      { run_id: 'manual', task_id: 'evaluation', project_id: 'p', stage_id: 'eval', task_name: '评测', role_id: 'main',
        state: 'needs_input', report_state: 'not_started', waiting_reason: '缺少推理回执', platform_task_id: 't-1',
        plan_revision: null, fingerprint: null, proposal: null, metrics: null, artifacts: [] },
      { run_id: 'automatic', task_id: 'training', project_id: 'p', stage_id: 'train', task_name: '训练', role_id: 'main',
        state: 'reported', report_state: 'ready', platform_task_id: 't-2',
        plan_revision: null, fingerprint: null, proposal: null, metrics: null, artifacts: [] },
    ],
    pending_inputs: [{ request_id: 'confirmation', run_id: 'work', questions: [] }],
  });
  const { turns, background } = group(chat, execution);
  assert.deepEqual(background, []);
  assert.equal(turns[0].execution.length, 2);
  assert.equal(turns[0].progress[0].status, '执行受阻');
  assert.equal(turns[0].progress[0].reason, '缺少推理回执');
  assert.deepEqual(turns[0].progress[0].attempts?.map(item => item.status), ['已失败', '执行受阻']);
  assert.equal(turns[0].needsConfirmation, true);
});


test('the main activity view omits model text and tool thoughts, preserving user inputs and errors', () => {
  const privateText = 'private reasoning';
  const execution = snapshot([
    message('original-user-message', 1, 'user', 'run'),
    message(privateText, 2, 'assistant', 'run'),
    operation('visible-tool', 3, 'run', { thought: [{ type:'text', text:privateText }] }),
    { kind: 'notice', item_id: 'failed', started_seq: 4, severity: 'error', code: 'failed', message: '任务失败' },
  ]);
  const visible = visibleExecutionEvents(snapshotToChatEvents(execution));
  assert.deepEqual(visible.map(event => event.kind), ['MessageEvent', 'ActionEvent', 'ObservationEvent', 'ServerErrorEvent']);
  assert.equal(JSON.stringify(visible).includes(privateText), false);
  assert.match(JSON.stringify(visible), /任务失败/);
});

test('Main Agent interleaves public progress and tool events without private reasoning', () => {
  const events = snapshotToChatEvents(snapshot([
    {...message('public-first', 1, 'assistant', 'run'), project_reply: 'progress'},
    operation('completed-tool', 2, 'run', {status: 'completed'}),
    message('private-model-text', 3, 'assistant', 'run'),
    {...message('public-second', 4, 'assistant', 'run'), project_reply: 'progress'},
    operation('running-tool', 5, 'run', {thought: [{type: 'text', text: 'private-tool-thought'}]}),
    {kind: 'notice', item_id: 'failed', started_seq: 6, severity: 'error', code: 'failed', message: '任务失败'},
  ]));
  const visible = mainAgentEvents(events);
  assert.deepEqual(visible.map(event => 'id' in event ? event.id : null), [
    'public-first', 'completed-tool', 'completed-tool:observation', 'public-second',
    'running-tool', 'running-tool:observation', 'failed',
  ]);
  assert.doesNotMatch(JSON.stringify(visible), /private-model-text|private-tool-thought/);
  assert.deepEqual(mainAgentMessages(events).map(event => event.id), ['public-first', 'public-second']);
  assert.equal(events.find(event => event.kind === 'ActionEvent' && event.id === 'running-tool')?.thought?.[0].text,
    'private-tool-thought');
});

test('a late submission receipt shows the actual terminal status of just its own jobs', () => {
  const chat = snapshot(['submitted', 'callback'].map((run, index) => ({
    ...message(run, index + 1, 'assistant', run), execution_notice: { has_result: true },
  })));
  const submit = (id: string, task: string, status: TimelineOperation['status'] = 'completed') =>
    operation(id, 3, 'submitted', { name: 'submit_workflow', status, details: { task_id: task } });
  const manager = snapshot([
    submit('a', '1291'), submit('b', '1291'), submit('c', '1292', 'failed'), submit('d', '1293'),
  ], { external_tasks: [
    { task_id: '1291', status: 'failed' }, { task_id: '1292', status: 'succeeded' },
    { task_id: '1293', status: 'pending' },
  ] });
  const statuses = group(chat, manager).entries.flatMap(entry => entry.kind === 'notice' ? [entry.receiptStatuses] : []);
  assert.deepEqual(statuses, [['平台任务 1291 已失败'], []]);
});

test('recovered milestones keep their original time across an interleaved chat turn', () => {
  const at = (i: number) => new Date(1000 * i).toISOString();
  const chat = snapshot([
    { ...message('question', 1, 'user', 'a'), started_at: at(1) },
    { ...message('other', 2, 'user', 'b'), started_at: at(3) },
    { ...message('final', 3, 'assistant', 'a'), started_at: at(4),
      execution_notice: { source_message_id: 'main-final' } },
    { ...message('report', 4, 'assistant', 'a'), started_at: at(6),
      execution_notice: { source_message_id: 'main-report', history_timestamp: at(2) } },
  ]);
  const rows = group(chat, snapshot([])).entries.flatMap(e =>
    e.kind === 'notice' ? [e.message.id] : e.messages.map(m => 'id' in m ? m.id : ''));
  assert.deepEqual(rows, ['question', 'report', 'other', 'final']);
});

test('adjacent revisions of one report share a notice and keep both targets', () => {
  const notice = (id: string, seq: number, run = 'run') => ({
    ...message(id, seq, 'assistant', run),
    execution_notice: { origin_turn_id: 'a', action: 'report' as const, target_id: id },
  });
  const manager = snapshot(['v255', 'v256', 'v257'].map((id, i) =>
    operation(id, i + 1, 'run', { name: 'product_versions', status: 'completed',
      details: { id, kind: 'report', logical_key: i < 2 ? 'prepare_data/evidence_report' : 'baseline/result', version_no: i + 1 } })));
  const chat = snapshot([notice('v255', 1), notice('v256', 2), notice('v257', 3), notice('v255', 4, 'other')]);
  const { entries } = group(chat, manager);
  assert.deepEqual(entries.map(e => e.kind === 'notice' && e.reports?.map(r => r.id)),
    [['v256', 'v255'], ['v257'], ['v255']]);
  assert.deepEqual(entries.map(e => e.kind === 'notice' && e.messages.map(message => message.id)),
    [['v255', 'v256'], ['v257'], ['v255']]);
});

test('joins preparation and saved chat at their original times, keeping both streams’ message IDs distinct', () => {
  const manager = snapshot([
    { ...message('question', 1, 'user', 'prepare'), started_at: '2026-11-24T12:00:02Z' },
  ]);
  const chat = snapshot([
    { ...message('question', 1, 'user', 'old'), started_at: '2026-11-24T12:00:01Z' },
    { ...message('notice', 2, 'assistant', 'old'), started_at: '2026-11-24T12:00:03Z',
      execution_notice: { public_copy: true } },
    operation('tool', 3, 'old'),
  ]);
  const events = mergeChatHistory(publicChatEvents(snapshotToChatEvents(manager)),
    publicChatEvents(snapshotToChatEvents(chat)));
  assert.deepEqual(events.map(e => 'id' in e ? e.id : null), ['chat:question', 'question', 'chat:notice']);
});
