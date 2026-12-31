import assert from 'node:assert/strict';
import test from 'node:test';
import { pendingTimelineEvents, projectTimelineEvents, receivedUserCommandIds } from '../src/productMessages.ts';
import { groupEchoMindTurns, toolsAfterMessages, mainAgentMessages, mainAgentProjectEntries,
  preparationChatEvents, publicChatEvents, visibleExecutionEvents } from '../src/echomindConversationPresentation.ts';
import { snapshotToChatEvents } from '../src/productSnapshot.ts';
import type { ConversationSnapshot, ProductEvent } from '../src/types.ts';

const snapshot: ConversationSnapshot = {
  schema_version: 1, conversation_id: 'c1', through_seq: 1, status: 'running',
  capabilities: { resume: true, cancel: true, permission_reply: true, partial_message: true, fork: true, workflow_rollback: true, native_workspace_tools: [] },
  timeline: [{ kind: 'message', item_id: 'user', started_seq: 1, completed_seq: 1,
    role: 'user', run_id: 'run', content: [{ type: 'text', text: 'hello' }], status: 'completed' }],
  pending_permissions: [], usage: { input_tokens: 0, output_tokens: 0, cached_tokens: 0 },
};
function event(seq: number, type: string, messageId: string, text = ''): ProductEvent {
  return { schema_version: 1, event_id: `e${seq}`, conversation_id: 'c1', seq, type,
    occurred_at: '', run_id: 'run', payload: { message_id: messageId, role: 'assistant',
      ...(type === 'message.delta' ? { text } : { content: [{ type: 'text', text }] }) } };
}
function texts(value: ConversationSnapshot) {
  return value.timeline.filter((item) => item.kind === 'message').map((item) =>
    item.content.map((block) => block.type === 'text' ? block.text : '').join(''));
}

test('user and multiple assistant messages in one run retain separate identities', () => {
  const result = projectTimelineEvents(snapshot, [
    event(2, 'message.started', 'a1'), event(3, 'message.delta', 'a1', 'before tool'),
    event(4, 'message.completed', 'a1', 'before tool'), event(6, 'message.started', 'a2'),
    event(7, 'message.delta', 'a2', 'final'),
  ]);
  assert.deepEqual(texts(result), ['hello', 'before tool', 'final']);
});

test('reasoning uses its own stream, survives rebasing and never becomes an answer', () => {
  const delta = (seq: number, reasoning_delta: string) => ({
    ...event(seq, 'message.delta', 'a'), payload: { message_id: 'a', text: '', reasoning_delta },
  });
  const first = delta(2, 'one');
  const next = delta(3, ' two');
  const partial = { ...projectTimelineEvents(snapshot, [first]), through_seq: 2 };
  const live = projectTimelineEvents(partial, [next, { ...next, conversation_id: 'other', seq: 4 }, first, next]);
  const end = (reasoning: string) => ({
    ...event(4, 'message.completed', 'a'), payload: { message_id: 'a', role: 'assistant', content: [], reasoning },
  });
  assert.deepEqual(texts(live), ['hello', '']);
  for (const state of [live, projectTimelineEvents(live, [end('one two')])]) {
    const events = snapshotToChatEvents(state);
    const agent = publicChatEvents(events).at(-1);
    assert.ok(agent?.kind === 'MessageEvent');
    assert.equal(agent.reasoning, 'one two');
    assert.deepEqual(agent.llm_message.content, []);
    assert.equal(preparationChatEvents(events).length, 2);
    assert.equal(mainAgentMessages(events).length, 1);
  }
  const cleared = projectTimelineEvents(partial, [next, end('')]);
  assert.equal(publicChatEvents(snapshotToChatEvents(cleared)).length, 1);
});

test('reasoning-only task messages stay between their tools in preparation and project history', () => {
  const task_id = 'preparation-evidence:example';
  const task = { task_id, run_id: 'callback' };
  const tool = (seq: number) => ({ ...event(seq, 'operation.started', ''), ...task,
    payload: { operation_id: 'tool' + seq, name: 'read' } });
  const state = projectTimelineEvents(snapshot, [tool(2), {
    ...event(3, 'message.completed', 'a'), ...task,
    payload: { message_id: 'a', role: 'assistant', reasoning: 'display', content: [] },
  }, tool(4)]);
  const events = snapshotToChatEvents(state);
  const messages = preparationChatEvents(events);
  const tools = visibleExecutionEvents(events).filter(e => e.kind === 'ActionEvent' || e.kind === 'ObservationEvent');
  const { turns, background } = groupEchoMindTurns(messages, tools, state);
  assert.equal(background.length, 0);
  const groups = toolsAfterMessages(turns);
  assert.deepEqual([...groups].map(([anchor, group]) => [anchor.id, group[0].id]), [['user', 'tool2'], ['a', 'tool4']]);
  const entries = mainAgentProjectEntries(events, tools, mainAgentMessages(events), { messages, tools: [] });
  assert.deepEqual(entries.map(e => e.kind), ['conversation', 'tools', 'reply', 'tools']);
});

test('snapshot rebases deltas at its cursor and retains newer text and completion', () => {
  const events = [event(2, 'message.started', 'a'), event(3, 'message.delta', 'a', 'one'),
    event(4, 'message.delta', 'a', ' two'), event(5, 'message.completed', 'a', 'one two!')];
  const partial = { ...projectTimelineEvents(snapshot, events.slice(0, 2)), through_seq: 3 };
  assert.deepEqual(texts(projectTimelineEvents(partial, events.slice(0, 3))), ['hello', 'one two']);
  assert.deepEqual(texts(projectTimelineEvents(partial, events)), ['hello', 'one two!']);
  assert.deepEqual(pendingTimelineEvents(partial, events).map((item) => item.seq), [4, 5]);
  const complete = { ...projectTimelineEvents(partial, events), through_seq: 5 };
  assert.deepEqual(texts(projectTimelineEvents(complete, events)), ['hello', 'one two!']);
});

test('reconnection restores an unfinished snapshot without receiving message.started again', () => {
  const partial = { ...projectTimelineEvents(snapshot, [event(2, 'message.started', 'a'),
    event(3, 'message.delta', 'a', 'one')]), through_seq: 3 };
  const delta = event(4, 'message.delta', 'a', ' two');
  assert.deepEqual(texts(projectTimelineEvents(partial, [delta, delta])), ['hello', 'one two']);
  assert.deepEqual(texts(projectTimelineEvents(partial, [{ ...delta, conversation_id: 'other' }])), ['hello', 'one']);
});

test('completion works without an overlay or REST refresh and keeps operation order', () => {
  const withTool: ConversationSnapshot = { ...snapshot, through_seq: 5, timeline: [
    ...snapshot.timeline,
    { kind: 'operation', item_id: 'tool', started_seq: 5, name: 'read', category: 'tool',
      status: 'running', arguments: {}, output: [], thought: [], details: null },
  ] };
  const result = projectTimelineEvents(withTool, [event(6, 'message.completed', 'final', 'done')]);
  assert.deepEqual(texts(result), ['hello', 'done']);
  assert.deepEqual(result.timeline.map((item) => item.item_id), ['user', 'tool', 'final']);
});

test('tool status is projected from SSE and rebased on the snapshot cursor', () => {
  const start = { ...event(2, 'operation.started', ''), payload: {
    operation_id: 'read-file', name: 'read', category: 'tool', arguments: { path: 'config.json' },
  } };
  const update = { ...event(3, 'operation.progress', ''), payload: {
    operation_id: 'read-file', output: [{ type: 'text', text: 'partial result' }],
  } };
  const fail = { ...event(4, 'operation.failed', ''), payload: {
    operation_id: 'read-file', error_code: 'tool_timeout',
  } };
  const running = { ...projectTimelineEvents(snapshot, [start]), through_seq: 2 };
  assert.equal(running.timeline[1].kind, 'operation');
  assert.equal(running.timeline[1].status, 'running');
  const result = projectTimelineEvents(running, [start, update, fail, fail]);
  const tool = result.timeline[1];
  assert.ok(tool.kind === 'operation');
  assert.equal(tool.status, 'failed');
  assert.equal(tool.started_at, start.occurred_at);
  assert.equal(tool.completed_at, fail.occurred_at);
  assert.equal(tool.completed_seq, 4);
  assert.equal(tool.error_code, 'tool_timeout');
  assert.deepEqual(tool.output, update.payload.output);
  assert.equal(result.timeline.length, 2);
  assert.deepEqual(projectTimelineEvents({ ...result, through_seq: 4 }, [start, fail]).timeline, result.timeline);
});

test('parallel operations retain only their own product text through streaming and replay', () => {
  const label = { type: 'text', text: '正在检查数据清单' };
  const first = { ...event(2, 'operation.started', ''), payload: {
    operation_id: 'a', name: 'read', thought: [{ ...label, private_field: 'omit' }, { type: 'thinking', text: 'omit' }],
  } };
  const second = { ...event(3, 'operation.started', ''), payload: { operation_id: 'b', name: 'read' } };
  const finish = { ...event(4, 'operation.completed', ''), payload: { operation_id: 'b', thought: [label] } };
  const other = { ...first, conversation_id: 'other', payload: { ...first.payload, thought: [] } };
  const frames = [finish, second, first, first, other];
  const partial = { ...projectTimelineEvents(snapshot, [first]), through_seq: 2 };
  const live = projectTimelineEvents(snapshot, frames);
  const actions = snapshotToChatEvents(live).filter(item => item.kind === 'ActionEvent');
  assert.deepEqual(actions.map(item => [item.id, item.thought]), [['a', [label]], ['b', []]]);
  assert.deepEqual(projectTimelineEvents(partial, frames).timeline, live.timeline);
});

test('an operation completed without a start frame appears immediately', () => {
  const finish = { ...event(2, 'operation.completed', ''), turn_id: 'turn', payload: {
    operation_id: 'recover', name: 'read', output: [{ type: 'text', text: 'result' }],
  } };
  const item = projectTimelineEvents(snapshot, [finish]).timeline[1];
  assert.ok(item.kind === 'operation');
  assert.equal(item.category, 'observation');
  assert.equal(item.started_at, undefined);
  assert.equal(item.completed_at, finish.occurred_at);
  assert.equal(item.status, 'completed');
  assert.equal(item.turn_id, 'turn');
  assert.deepEqual(item.output, finish.payload.output);
});


test('callback steering acknowledges commands across SSE replay and refreshed snapshots', () => {
  const updates = ['command-1', 'command-2'].map((commandId, index) => ({
    ...event(index + 2, 'message.completed', `u${index}`, 'same message'),
    run_id: 'callback:graph', payload: { message_id: `u${index}`, role: 'user',
      command_id: commandId, content: [{ type: 'text', text: 'same message' }] },
  }));
  const projected = projectTimelineEvents(snapshot, [...updates, ...updates]);
  assert.deepEqual([...receivedUserCommandIds(projected)], ['run', 'command-1', 'command-2']);
  assert.equal(projected.timeline.filter((item) => item.kind === 'message' && item.role === 'user').length, 3);
  const refreshed = { ...projected, through_seq: 3 };
  assert.deepEqual(projectTimelineEvents(refreshed, updates), refreshed);
  assert.equal(receivedUserCommandIds(refreshed).has('callback:graph'), false);
});

test('streamed messages keep the first event time through completion and snapshot refresh', () => {
  const start = { ...event(2, 'message.started', 'reply'), occurred_at: '2026-11-23T10:05:14Z' };
  const finish = { ...event(3, 'message.completed', 'reply', 'done'), occurred_at: '2026-11-23T10:05:28Z' };
  const streamed = projectTimelineEvents(snapshot, [start, finish]);
  const reply = streamed.timeline[1];
  assert.equal(reply.kind, 'message');
  assert.equal(reply.started_at, start.occurred_at);
  assert.deepEqual(projectTimelineEvents({ ...streamed, through_seq: 3 }, [start, finish]).timeline, streamed.timeline);
});

test('a public preview stays attached to its original turn through reload and completion', () => {
  const first = event(2, 'message.delta', 'public', 'stage');
  const origin = { origin_turn_id: 'older-turn', source_message_id: 'manager-item', public_copy: true };
  first.payload.execution_notice = { ...origin, source_seq: 41 };
  const partial = projectTimelineEvents(snapshot, [first]);
  const row = partial.timeline[1];
  assert.ok(row.kind === 'message');
  assert.equal(row.execution_notice?.origin_turn_id, 'older-turn');
  assert.equal(row.status, 'streaming');
  const done = event(3, 'message.completed', 'public', 'stage result');
  done.payload.execution_notice = { ...origin, has_result: true };
  const result = projectTimelineEvents({ ...partial, through_seq: 2 }, [first, done, done]);
  assert.deepEqual(texts(result), ['hello', 'stage result']);
  assert.ok(result.timeline[1].kind === 'message' && result.timeline[1].execution_notice?.has_result);
});

test('Main Agent public reply is visible before completion and resumes without duplicating text', () => {
  const first = event(2, 'message.delta', 'main-result', '评估');
  const next = event(3, 'message.delta', 'main-result', '完成');
  first.payload.project_reply_delta = '评估';
  next.payload.project_reply_delta = '完成';
  const readMain = (value: ConversationSnapshot) => mainAgentMessages(snapshotToChatEvents(value))
    .flatMap(message => message.llm_message.content).map(block => block.type === 'text' && block.text);
  const partial = { ...projectTimelineEvents(snapshot, [first]), through_seq: 2 };
  assert.deepEqual(readMain(partial), ['评估']);
  const resumed = projectTimelineEvents(partial, [first, next]);
  assert.deepEqual(readMain(resumed), ['评估完成']);
  const withdrawn = event(4, 'message.completed', 'main-result');
  withdrawn.payload.project_reply = null;
  assert.deepEqual(readMain(projectTimelineEvents(partial, [next, withdrawn])), []);
});

test('a public update with no content blocks uses the original reply exactly once and respects withdrawals', () => {
  const text = '已核对训练输入，接下来检查可用 GPU。';
  for (const field of ['preparation_reply', 'project_reply']) {
    const delta = { ...event(2, 'message.delta', 'progress'), payload: { message_id: 'progress', [field + '_delta']: text } };
    const finish = { ...event(3, 'message.completed', 'progress'), payload: { message_id: 'progress', content: [], [field]: text } };
    const read = (state: ConversationSnapshot) => snapshotToChatEvents(state).flatMap(item =>
      item.kind === 'MessageEvent' && item.source === 'agent' ? item.llm_message.content : []);
    const live = projectTimelineEvents(snapshot, [delta]);
    const completed = projectTimelineEvents(snapshot, [delta, finish]);
    assert.deepEqual(read(live), [{ type: 'text', text }]);
    assert.deepEqual(read(completed), read(live));
    assert.deepEqual(read(projectTimelineEvents({ ...completed, through_seq: 3 }, [delta, finish])), read(live));
    assert.deepEqual(read(projectTimelineEvents(snapshot, [delta, {
      ...finish, payload: { message_id: 'progress', [field]: null },
    }])), []);
  }
});

test('delegated tools remain inspectable in a single card after stream or snapshot replay', () => {
  const start = (seq: number, name: string, parent?: string, run = 'run') => ({
    ...event(seq, 'operation.started', ''), run_id: run,
    payload: { operation_id: name, name, parent_operation_id: parent, category: 'tool' },
  });
  const state = projectTimelineEvents(snapshot, [
    start(2, 'delegate'), start(3, 'gpu', 'delegate'), start(4, 'validate', 'delegate'),
    { ...event(5, 'operation.failed', ''), payload: { operation_id: 'validate', error_code: 'invalid' } },
    start(6, 'local'), start(7, 'other', 'delegate', 'unrelated'), start(8, 'orphan', 'absent'),
  ]);
  for (const view of [state, JSON.parse(JSON.stringify(state))]) {
    const actions = snapshotToChatEvents(view).filter(item => item.kind === 'ActionEvent');
    assert.deepEqual(actions.map(action => action.id), ['delegate', 'local', 'other', 'orphan']);
    assert.deepEqual(actions[0].related_operations?.map(row => row.name), ['gpu', 'validate']);
    assert.equal(actions[0].related_operations?.[1].error_code, 'invalid');
  }
});

import { platformProgress } from '../src/platformProgress.ts';

test('platform ownership survives streaming, failure and return without leaking to main', () => {
  const op = (seq: number, type: string, id: string, name: string, agent_role?: string) => ({
    ...event(seq, 'operation.' + type, id), payload: { name, operation_id: id, agent_role },
  });
  const start = projectTimelineEvents(snapshot, [
    op(2, 'started', 'a', 'handoff_to_platform', 'main'), op(3, 'completed', 'a', 'handoff_to_platform'),
    op(4, 'started', 'b', 'read', 'platform'), op(5, 'failed', 'b', 'read'),
    op(6, 'started', 'c', 'read', 'platform'),
  ]);
  assert.deepEqual(platformProgress(start)[0].tools.map(t => [t.agent_role, t.status]),
    [['platform', 'failed'], ['platform', 'running']]);
  const done = projectTimelineEvents(start, [
    op(7, 'completed', 'c', 'read'), op(8, 'started', 'd', 'handoff_to_main', 'platform'),
    op(9, 'completed', 'd', 'handoff_to_main'), op(10, 'started', 'e', 'read', 'main'),
  ]);
  const [group] = platformProgress(done);
  assert.equal(group.returned?.item_id, 'd');
  assert.deepEqual(group.tools.map(t => t.item_id), ['b', 'c']);
  assert.equal(platformProgress(snapshot).length, 0);
});

test('only the bound evaluation callback returns the delegation to Main', () => {
  const op = { kind: 'operation' as const, category: 'tool' as const, status: 'completed' as const,
    thought: [], output: [], details: null, arguments: {} };
  const timeline = [
    {...op, name: 'handoff_to_platform', item_id: 'a', started_seq: 1, run_id: 'run', turn_id: 'turn'},
    {...op, name: 'handoff_to_main', item_id: 'b', started_seq: 8, run_id: 'cb', agent_role: 'platform' as const,
      task_id: 'preparation-evidence:base'},
  ];
  const input = {timeline, preparation: {baseline: {run_id:'base', task_id:'4816'}},
    external_tasks: [{task_id:'4816', run_id:'run', status:'succeeded'}]} as ConversationSnapshot;
  assert.equal(platformProgress(input)[0].returned?.item_id, 'b');
  assert.equal(platformProgress({...input, external_tasks: []})[0].returned, undefined);
});

test('project execution and its workflow callback share one platform activity', () => {
  const op = { kind: 'operation', category: 'tool', status: 'completed', agent_role: 'platform',
    name: 'sdk_query', thought: [], output: [], details: null, arguments: {} };
  const input = {timeline: [
    {...op, item_id:'a', started_seq:1, run_id:'project-start', turn_id:'turn'},
    {...op, item_id:'b', started_seq:4, run_id:'callback', task_id:'4819'},
    {...op, item_id:'c', started_seq:9, run_id:'other', task_id:'unknown'},
  ], external_tasks:[{task_id:'4819', run_id:'project-start', status:'succeeded'}]} as ConversationSnapshot;
  assert.deepEqual(platformProgress(input).map(g => g.tools.map(t => t.item_id)), [['a','b'],['c']]);
});

test('a fresh handoff in a failure callback owns the retry tools', () => {
  const op = {kind:'operation', category:'tool', status:'completed', agent_role:'platform',
    name:'sdk_query', thought:[], output:[], details:null, arguments:{}};
  const callback = {...op, run_id:'retry', task_id:'4856'};
  const input = {timeline: [
    {...op, item_id:'a', started_seq:1, run_id:'original'},
    {...callback, item_id:'b', started_seq:2, name:'handoff_to_main'},
    {...callback, item_id:'c', started_seq:3, name:'handoff_to_platform', agent_role:'main'},
    {...callback, item_id:'d', started_seq:4},
    {...callback, item_id:'e', started_seq:5, name:'handoff_to_main'},
  ], external_tasks:[{task_id:'4856', run_id:'original', status:'failed'}]} as ConversationSnapshot;
  assert.deepEqual(platformProgress(input).map(g => [g.start.item_id, g.tools.map(t => t.item_id), g.returned?.item_id]),
    [['a', ['a'], 'b'], ['c', ['d'], 'e']]);
});

import { platformTimeline } from '../src/platformActivity.ts';
import { elapsedMs } from '../src/toolDuration.ts';

test('an SDK Init success may precede its first preparation.changed event', () => {
  const op = {kind:'operation', category:'tool', status:'completed', run_id:'sdk', thought:[], output:[], arguments:{}};
  function status(result: string, project = false, run_id = 'sdk') {
    const input = {...snapshot, status:'idle', preparation:null,
      external_tasks:[{task_id:'4912', run_id, status:result}],
      timeline:[
        {...op, item_id:'send', started_seq:1, name:'handoff_to_platform', agent_role:'main'},
        {...op, item_id:'submit', started_seq:2, name:'terminal', agent_role:'platform'},
      ]} as ConversationSnapshot;
    const events = snapshotToChatEvents(input);
    const card = platformTimeline(input, events, input.external_tasks!, mainAgentMessages(events), project).events[0];
    assert.ok(card.kind === 'MessageEvent' && card.platformActivity);
    return card.platformActivity.status;
  }
  assert.equal(status('running'), '等待工作流');
  assert.equal(status('succeeded'), '工作流已完成');
  assert.equal(status('failed'), '未收到回传');
  assert.equal(status('succeeded', true), '未收到回传');
  assert.equal(status('succeeded', false, 'unrelated'), '未收到回传');
});

test('a finished Init waits for its own evidence without masking failed or missing returns', () => {
  const op = {kind:'operation', category:'tool', status:'completed', run_id:'r', thought:[], output:[], arguments:{}};
  const pending = {kind:'preparation_evidence', task_id:'preparation-evidence:base'};
  function status(phase: string, queue: typeof pending[] = [], task_id = '123', result = 'succeeded') {
    const input = {...snapshot, status:'idle', experiment_queue:queue,
      preparation:{baseline:{run_id:'base', task_id, status:phase}},
      external_tasks:[{task_id:'123', run_id:'r', status:result}],
      timeline:[
        {...op, item_id:'send', started_seq:1, name:'handoff_to_platform', agent_role:'main'},
        {...op, item_id:'submit', started_seq:2, name:'submit_workflow', agent_role:'platform', details:{task_id:'123'}},
      ]} as ConversationSnapshot;
    const events = snapshotToChatEvents(input);
    const card = platformTimeline(input, events, input.external_tasks!, mainAgentMessages(events), false).events[0];
    assert.ok(card.kind === 'MessageEvent' && card.platformActivity);
    assert.equal(card.platformActivity.running, false);
    return card.platformActivity.status;
  }
  assert.equal(status('submitted'), '等待基线回传');
  assert.equal(status('completed', [pending]), '等待基线回传');
  assert.equal(status('completed'), '未收到回传');
  assert.equal(status('completed', [{...pending, task_id:'preparation-evidence:other'}]), '未收到回传');
  assert.equal(status('submitted', [], 'other'), '未收到回传');
  assert.equal(status('submitted', [], '123', 'failed'), '未收到回传');
  assert.equal(status('failed', [pending]), '未收到回传');
});

test('one delegation spans a callback, excluding workflow time, idle gaps and Main Agent time', () => {
  const at = (clock: string) => '2026-01-01T' + clock + 'Z';
  const op = {kind:'operation', category:'tool', status:'completed', agent_role:'platform',
    run_id:'main', turn_id:'turn', thought:[], output:[], arguments:{}};
  const cb = {...op, run_id:'callback', task_id:'preparation-evidence:base'};
  const input = {...snapshot, status:'idle',
    preparation:{baseline:{run_id:'base', task_id:'123'}},
    run_timings:{
      main:{started_at:at('19:42:46.063'), completed_at:at('19:47:49.179')},
      callback:{started_at:at('19:52:17.581'), completed_at:at('19:58:23.000')},
    },
    external_tasks:[{task_id:'123', run_id:'main', status:'succeeded', submitted_at:at('19:47:41.594'), updated_at:at('19:51:48.381')},
      {task_id:'other', run_id:'other', status:'succeeded'}],
    timeline:[
      {...op, item_id:'start', started_seq:1, name:'handoff_to_platform', agent_role:'main', completed_at:at('19:44:05.055')},
      {...op, item_id:'read', started_seq:2, name:'read'},
      {kind:'message', item_id:'progress', role:'assistant', run_id:'main', started_seq:3, preparation_reply:'已核对',
        content:[{type:'text',text:'[[echomind:reply]] 已核对'}]},
      {...op, item_id:'submit', started_seq:4, name:'submit_workflow', details:{task_id:'123'}},
      {...op, item_id:'pending', started_seq:5, name:'handoff_to_main', status:'failed'},
      {...cb, item_id:'review', started_seq:6, name:'read'},
      {...cb, item_id:'done', started_seq:7, name:'handoff_to_main', completed_at:at('19:53:23.641')},
      {...cb, item_id:'next', started_seq:8, name:'ls', agent_role:'main'},
    ]} as ConversationSnapshot;
  const events = snapshotToChatEvents(input);
  const receipts = input.external_tasks!;
  const visible = preparationChatEvents(events);
  const view = platformTimeline(input, events, receipts, visible, true);
  assert.deepEqual(view.workflows.map(t => t.task_id), ['other']);
  assert.equal(view.events.filter(e => e.kind === 'MessageEvent').length, 1);
  assert.deepEqual(view.events.filter(e => e.kind === 'ActionEvent').map(e => e.id), ['next']);
  const anchor = view.events[0];
  assert.ok(anchor.kind === 'MessageEvent' && anchor.platformActivity);
  const {rows, intervals, status} = anchor.platformActivity;
  assert.equal(status, '已回传');
  assert.deepEqual(rows.map(r => r.kind === 'workflow' ? r.task.task_id : r.id),
    ['read','progress','submit','123','pending','review','done']);
  assert.ok(rows[1].kind === 'MessageEvent');
  assert.deepEqual(rows[1].llm_message.content, [{type:'text', text:'已核对'}]);
  assert.equal(elapsedMs(intervals!, Date.now()), 282599);
  assert.deepEqual(platformTimeline(input, [], receipts, [], true).workflows, receipts);
});

test('Platform owns the first callback message before a tool starts, then releases the same run', () => {
  const cb = {run_id:'callback', task_id:'preparation-evidence:base'};
  const message = {kind:'message', role:'assistant', status:'streaming', content:[], ...cb};
  const tool = {kind:'operation', category:'tool', status:'completed', thought:[], arguments:{}, output:[]};
  const input = {...snapshot, active_run_id:'callback', preparation:{baseline:{run_id:'base', task_id:'123'}},
    external_tasks:[{task_id:'123', run_id:'run', status:'succeeded'}], timeline:[
      {...tool, item_id:'transfer', started_seq:1, name:'handoff_to_platform', run_id:'run', agent_role:'main'},
      {...message, item_id:'p', started_seq:2, reasoning:'Platform'},
    ]} as ConversationSnapshot;
  function render(s: ConversationSnapshot) {
    const events = snapshotToChatEvents(s);
    return platformTimeline(s, events, [], preparationChatEvents(events), false);
  }
  const live = render(input);
  assert.equal(live.events.length, 1);
  const card = live.events[0];
  assert.ok(card.kind === 'MessageEvent' && card.platformActivity);
  assert.equal(card.platformActivity.status, '执行中');
  assert.equal(card.platformActivity.rows.length, 1);
  const returned = render({...input, timeline:[...input.timeline,
    {...cb, ...tool, name:'handoff_to_main', item_id:'back', started_seq:3, agent_role:'platform'},
    {...message, item_id:'m', started_seq:4, reasoning:'Main'},
  ]} as ConversationSnapshot);
  assert.deepEqual(returned.events.map(e => 'id' in e && e.id), ['platform:transfer', 'm']);
  assert.equal(returned.platformRunning, false);
});

test('direct Platform starts own their thoughts even without any tools or prior handoff', () => {
  for (const legacy of [false, true]) {
    const run = legacy ? {task_id:'project-start:p', run_id:'callback:project-start:p:succeeded'} : {run_id:'direct'};
    const input = projectTimelineEvents({...snapshot, timeline:[], active_run_id:run.run_id}, [
      {...event(2,'message.started','a'), ...run, payload:{role:'assistant', message_id:'a', agent_role:legacy ? undefined : 'platform'}},
      {...event(3,'message.delta','a'), ...run, payload:{message_id:'a', reasoning_delta:'Platform'}},
      {...event(4,'message.started','b'), ...run, payload:{role:'assistant', message_id:'b', agent_role:'main'}},
      {...event(5,'message.delta','b'), ...run, payload:{message_id:'b', reasoning_delta:'Main'}},
    ]);
    const events = snapshotToChatEvents(input);
    const view = platformTimeline(input, events, [], mainAgentMessages(events), true);
    assert.deepEqual(view.events.map(e => 'id' in e && e.id), ['platform:a','b']);
    const card = view.events[0];
    assert.ok(card.kind === 'MessageEvent' && card.platformActivity);
    assert.equal(card.platformActivity.rows.length,1);
  }
});

test('Platform draft delivery needs a ready receipt and never implies a Main handoff', () => {
  const receipt = {phase:'ready', approval_required:true};
  const tool = {kind:'operation', category:'tool', run_id:'run', status:'completed', thought:[], arguments:{}, output:[]};
  function status(details: unknown, result = 'completed', run = 'idle', returned = false, checks: string[] = []) {
    const s = {...snapshot, status:run, active_run_id:'run', timeline:[
      {...tool, item_id:'send', started_seq:1, name:'handoff_to_platform', agent_role:'main'},
      {...tool, item_id:'save', started_seq:2, name:'set_iteration_plan', agent_role:'platform', status:result, details},
      ...checks.map((name, i) => ({...tool, item_id:'check'+i, started_seq:3+i, agent_role:'platform', name})),
      ...(returned ? [{...tool, item_id:'back', started_seq:3, name:'handoff_to_main', agent_role:'platform'}] : []),
    ]} as ConversationSnapshot;
    const events = snapshotToChatEvents(s);
    const card = platformTimeline(s, events, [], mainAgentMessages(events), true).events[0];
    assert.ok(card.kind === 'MessageEvent' && card.platformActivity);
    return card.platformActivity.status;
  }
  assert.equal(status(receipt), '计划已保存');
  assert.equal(status(receipt, 'completed', 'idle', false, ['sdk_query', 'get_project_assets']), '计划已保存');
  assert.equal(status(receipt, 'completed', 'idle', false, ['write']), '未收到回传');
  assert.equal(status(receipt, 'failed'), '未收到回传');
  assert.equal(status({phase:'ready'}), '未收到回传');
  assert.equal(status(receipt, 'completed', 'running'), '执行中');
  assert.equal(status(receipt, 'completed', 'error'), '执行中断');
  assert.equal(status(receipt, 'completed', 'idle', true), '已回传');
});

test('a superseding user update ends Platform timing even if Main reuses the run', () => {
  const at = (clock: string) => '2026-12-31T' + clock + 'Z';
  const op = {kind:'operation', category:'tool', status:'completed', agent_role:'platform',
    run_id:'r', turn_id:'turn', thought:[], output:[], arguments:{}};
  const timeline = [
    {...op, item_id:'start', started_seq:1, name:'handoff_to_platform', agent_role:'main', completed_at:at('20:05:13.110')},
    {...op, item_id:'save', started_seq:2, name:'set_preparation_plan', status:'failed', completed_at:at('20:10:37.954')},
    {kind:'message', item_id:'update', role:'user', run_id:'r', started_seq:3, started_at:at('20:10:38.079'),
      content:[{type:'text',text:'correct the plan'}]},
  ];
  for (const complete of [false, true]) {
    const input = {...snapshot, status:complete ? 'idle' : 'running', active_run_id:complete ? null : 'r',
      run_timings:{r:{started_at:at('20:05:01.127'), completed_at:complete ? at('20:14:32.378') : null}},
      timeline:complete ? [...timeline,
        {...op, item_id:'again', started_seq:4, name:'handoff_to_platform', agent_role:'main', completed_at:at('20:10:48.458')},
        {...op, item_id:'done', started_seq:5, name:'handoff_to_main', completed_at:at('20:12:17.470')}] : timeline,
    } as ConversationSnapshot;
    const events = snapshotToChatEvents(input);
    const view = platformTimeline(input, events, [], preparationChatEvents(events), false);
    const first = view.events[0];
    assert.ok(first.kind === 'MessageEvent' && first.platformActivity);
    assert.equal(first.platformActivity.running, false);
    assert.equal(elapsedMs(first.platformActivity.intervals!, Date.now()), 324969);
  }
});
