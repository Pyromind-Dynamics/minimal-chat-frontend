import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mainAgentMessages,
  mainAgentProjectEntries,
  mainAgentToolbars,
} from '../src/echomindConversationPresentation.ts';
import { snapshotToChatEvents } from '../src/productSnapshot.ts';
import type { ConversationSnapshot, TimelineItem, TimelineOperation } from '../src/types.ts';

function operation(
  id: string, seq: number, run = 'current', status: TimelineOperation['status'] = 'completed',
): Extract<TimelineItem, { kind: 'operation' }> {
  return {
    kind: 'operation', item_id: id, started_seq: seq, run_id: run, task_id: `task-${run}`,
    category: 'tool', name: 'terminal', status, arguments: {}, thought: [], details: null,
    output: [{ type: 'text', text: status }],
  };
}

function snapshot(
  timeline: TimelineItem[], status: ConversationSnapshot['status'], activeRun: string | null,
): ConversationSnapshot {
  return {
    schema_version: 1, conversation_id: 'toolbar-test', through_seq: 20,
    status, active_run_id: activeRun, timeline, pending_permissions: [],
    capabilities: {
      resume: true, cancel: true, permission_reply: true, partial_message: true,
      fork: true, workflow_rollback: true, native_workspace_tools: [],
    },
    usage: { input_tokens: 0, output_tokens: 0, cached_tokens: 0 },
  };
}

function present(state: ConversationSnapshot) {
  const events = snapshotToChatEvents(state);
  const messages = mainAgentMessages(events, state.active_run_id, state.status);
  const tools = events.filter(event => event.kind === 'ActionEvent' || event.kind === 'ObservationEvent');
  const entries = mainAgentProjectEntries(events, tools, messages, undefined, state.external_tasks);
  return mainAgentToolbars(entries, state, state.status);
}

function assertToolsOnce(shown: ReturnType<typeof present>, expected: string[]) {
  const events = shown.history.flatMap(entry => entry.kind === 'tools' ? entry.events : []).concat(shown.live);
  assert.deepEqual(events.flatMap(event => event.kind === 'ActionEvent' ? [event.id] : []).toSorted(), expected.toSorted());
  assert.deepEqual(events.flatMap(event => event.kind === 'ObservationEvent' ? [event.tool_call_id] : []).toSorted(), expected.toSorted());
}

test('active tool records remain live when a platform submission switches the run to waiting', () => {
  const timeline = [operation('submitted', 1), operation('follow-up', 2, 'current', 'running')];
  for (const status of ['running', 'waiting_for_external_task'] as const) {
    const shown = present(snapshot(timeline, status, 'current'));
    assertToolsOnce(shown, ['submitted', 'follow-up']);
    assert.equal(shown.live.filter(event => event.kind === 'ActionEvent').length, 2);
  }
});

test('streaming and completed public replies retain every tool exactly once while changing its placement', () => {
  const operations = [operation('prepare', 1), operation('check', 2, 'current', 'failed')];
  for (const status of ['streaming', 'completed'] as const) {
    const state = snapshot([
      ...operations,
      {
        kind: 'message', item_id: 'public-reply', started_seq: 3, role: 'assistant',
        run_id: 'current', status, project_reply: 'Submitted',
        content: [{ type: 'text', text: 'Submitted' }],
      },
    ], 'waiting_for_external_task', 'current');
    const shown = present(state);
    assertToolsOnce(shown, ['prepare', 'check']);
    assert.equal(shown.live.filter(event => event.kind === 'ActionEvent').length, status === 'streaming' ? 2 : 0);
    assert.equal(shown.history.filter(entry => entry.kind === 'reply').length, 1);
  }
});

test('runs without a final reply stay reviewable after ending or when the next run starts', () => {
  const previous = [operation('old-completed', 1, 'previous'), operation('old-pending', 2, 'previous', 'running')];
  const ended = present(snapshot(previous, 'waiting_for_external_task', null));
  assertToolsOnce(ended, ['old-completed', 'old-pending']);
  assert.equal(ended.live.length, 0);

  const next = present(snapshot([...previous, operation('new-pending', 3, 'next', 'running')], 'running', 'next'));
  assertToolsOnce(next, ['old-completed', 'old-pending', 'new-pending']);
  assert.deepEqual(next.live.flatMap(event => event.kind === 'ActionEvent' ? [event.id] : []), ['new-pending']);
});

test('paused and errored runs retain failed and unfinished tool records without a public reply', () => {
  const timeline = [operation('failed', 1, 'current', 'failed'), operation('unfinished', 2, 'current', 'running')];
  for (const status of ['paused', 'error'] as const) {
    const shown = present(snapshot(timeline, status, 'current'));
    assertToolsOnce(shown, ['failed', 'unfinished']);
    assert.equal(shown.live.length, 0);
  }
});


test('SDK workflows stay at submission time between separate tool groups even after completion', () => {
  const state = snapshot([
    {...operation('sdk', 1), started_at: '2026-12-29T06:03:44Z', completed_at: '2026-12-29T06:04:00Z'},
    {...operation('record', 2), name: 'record_plan_task', started_at: '2026-12-29T06:04:10Z'},
    {kind: 'message', item_id: 'reply', started_seq: 3, role: 'assistant', run_id: 'current',
      started_at: '2026-12-29T06:04:21Z', status: 'completed', project_reply: 'Submitted',
      content: [{type: 'text', text: 'Submitted'}]},
  ], 'waiting_for_external_task', null);
  for (const status of ['running', 'succeeded']) {
    state.external_tasks = [{task_id: '4413', status, submitted_at: '2026-12-29T14:04:03+08:00',
      updated_at: '2026-12-29T16:00:00+08:00', run_id: 'current'}];
    const shown = present(state);
    assert.deepEqual(shown.history.map(e => e.kind === 'tools' ? e.id : e.kind), ['sdk', 'workflow', 'record', 'reply']);
    assertToolsOnce(shown, ['sdk', 'record']);
  }
});

test('matched task receipts take priority over a delayed callback and leave later calls live', () => {
  const state = snapshot([
    {...operation('submit', 1), name: 'submit_workflow', details: {task_id: '42'}},
    {...operation('next', 2, 'current', 'running'), started_at: '2026-12-29T06:04:10Z'},
  ], 'running', 'current');
  state.external_tasks = [{task_id: '42', status: 'running', submitted_at: '2026-12-29T06:10:00Z'}];
  const shown = present(state);
  assert.deepEqual(shown.history.map(e => e.kind), ['tools', 'workflow']);
  assert.deepEqual(shown.live.flatMap(e => e.kind === 'ActionEvent' ? [e.id] : []), ['next']);
  assertToolsOnce(shown, ['submit', 'next']);
});
