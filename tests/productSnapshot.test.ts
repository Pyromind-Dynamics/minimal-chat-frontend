import assert from 'node:assert/strict';
import test from 'node:test';

import { pausedProjectAction, snapshotToChatEvents } from '../src/productSnapshot.ts';
import { getUserInputInterruption } from '../src/toolErrorPresentation.ts';
import type { ConversationSnapshot, ObservationEvent } from '../src/types.ts';

test('failed operations copy their top-level error code into the observation', () => {
  const snapshot: ConversationSnapshot = {
    schema_version: 1,
    conversation_id: 'conversation-1',
    through_seq: 2,
    status: 'idle',
    capabilities: {
      resume: true,
      cancel: true,
      permission_reply: true,
      partial_message: true,
      fork: true,
      workflow_rollback: true,
      native_workspace_tools: [],
    },
    timeline: [{
      kind: 'operation',
      item_id: 'call-1',
      started_seq: 1,
      completed_seq: 2,
      name: 'preview_dataset',
      category: 'tool',
      status: 'failed',
      thought: [],
      arguments: {},
      output: [{ type: 'text', text: 'Too many samples.' }],
      details: { retryable: true },
      error_code: 'sample_selection_limit',
    }],
    pending_permissions: [],
    usage: { input_tokens: 0, output_tokens: 0, cached_tokens: 0 },
  };

  const observation = snapshotToChatEvents(snapshot)[1] as ObservationEvent;
  assert.equal(observation.observation.is_error, true);
  assert.equal(observation.observation.error_code, 'sample_selection_limit');
  assert.equal(observation.observation.retryable, true);
});

test('workflow cards use the product event id required by fork and rollback', () => {
  const snapshot = {
    timeline: [{ kind: 'workflow', item_id: 'run-finished:workflow', started_seq: 7,
      workflow: { resource_id: 'pyromind_workflow', version: 'workflow-v3', dsl: 'workflow = Final()' } }],
  } as ConversationSnapshot;
  const event = snapshotToChatEvents(snapshot)[0];
  assert.equal(event.kind, 'ConversationStateUpdateEvent');
  assert.equal('id' in event && event.id, 'run-finished:workflow');
});


test('running operations retain progress in place across refreshed snapshots', () => {
  const snapshot = { timeline: [{ kind: 'operation', item_id: 'history:1', started_seq: 1,
    name: '历史经验', category: 'tool', status: 'running', thought: [], arguments: {},
    output: [{ type: 'text', text: '' }], details: { node: 'clean', command: 'python3 clean.py', verdict: null },
  }] } as ConversationSnapshot;
  const first = snapshotToChatEvents(snapshot)[1] as ObservationEvent;
  assert.equal(first.observation.operation_status, 'running');
  assert.equal(first.observation.node, 'clean');
  snapshot.timeline[0] = { ...snapshot.timeline[0], details: { node: 'report', command: null, verdict: null } } as typeof snapshot.timeline[0];
  const next = snapshotToChatEvents(snapshot)[1] as ObservationEvent;
  assert.equal(next.id, first.id);
  assert.equal(next.observation.node, 'report');
  assert.equal(next.observation.command, null);
});

test('resolved input is displayed even when the runner never reported tool completion', () => {
  for (const status of ['cancelled', 'interrupted']) {
    const snapshot = { timeline: [{
      kind: 'operation', item_id: 'ask-1', name: 'ask_user', status: 'running',
      thought: [], arguments: {}, output: [], details: { user_input: { status } },
    }] } as ConversationSnapshot;
    const events = snapshotToChatEvents(snapshot);
    assert.equal(events.length, 2);
    const observation = events[1] as ObservationEvent;
    assert.equal(getUserInputInterruption('ask_user', observation.observation)?.label,
      status === 'cancelled' ? '已取消' : '已中断');
  }
});

test('only a paused, unanswered interruption of the latest question offers to ask again', () => {
  const question = {kind: 'operation', name: 'ask_user', status: 'failed',
    details: {user_input: {status: 'interrupted'}}} as const;
  const snapshot = {status: 'paused', pending_permissions: [], timeline: [question]} as ConversationSnapshot;
  assert.equal(pausedProjectAction(snapshot), 'reask');
  assert.equal(pausedProjectAction({...snapshot, status: 'running'}), undefined);
  assert.equal(pausedProjectAction({...snapshot, pending_inputs: [{request_id: 'new', questions: []}]}), undefined);
  assert.equal(pausedProjectAction({...snapshot, timeline: [...snapshot.timeline,
    {kind: 'message', role: 'user', item_id: 'new-message', started_seq: 10, content: [], status: 'completed'}]}), undefined);
  const queued = { ...snapshot, automatic_turns_suspended: true, experiment_queue: [{task_id: 'retry', kind: 'requirement'}] };
  assert.equal(pausedProjectAction(queued), 'reask');
  assert.equal(pausedProjectAction({...queued, timeline: []}), 'resumeQueue');
  assert.equal(pausedProjectAction({...queued, pending_inputs: [{request_id: 'live', questions: []}]}), undefined);
  const cancelled = { ...question, details: { user_input: { status: 'cancelled' } } };
  assert.equal(pausedProjectAction({ ...snapshot, timeline: [cancelled] } as ConversationSnapshot), undefined);
});

test('archived sessions use the archive banner instead of a server error card', () => {
  const snapshot: ConversationSnapshot = {
    schema_version: 1, conversation_id: 'legacy', through_seq: 1, status: 'closed',
    capabilities: {read_only: true, resume: false, cancel: false, permission_reply: false,
      partial_message: false, fork: false, workflow_rollback: false, native_workspace_tools: []},
    timeline: [{kind: 'notice', item_id: 'archive', started_seq: 1, severity: 'warning',
      code: 'legacy_harness_retired', message: '此会话已归档。'}],
    pending_permissions: [], usage: {input_tokens: 0, output_tokens: 0, cached_tokens: 0},
  };
  assert.deepEqual(snapshotToChatEvents(snapshot), []);
});


test('an idle project offers continuation for a unique paused step or an unsubmitted blocked Dataset', () => {
  const run = {
    run_id: 'p:dataset:1', project_id: 'p', plan_sequence: 2, task_id: 'dataset',
    role_id: 'main', state: 'needs_input', plan_attempt: 1, platform_task_id: null,
    blockers: ['unsubmitted_turn_paused'], waiting_reason: '本轮未提交，可继续当前步骤。',
  };
  const snapshot = {
    status: 'idle', capabilities: {read_only: false}, pending_permissions: [], timeline: [],
    project: {project_id: 'p', plan_sequence: 2}, experiment_executions: [run],
  } as unknown as ConversationSnapshot;
  assert.equal(pausedProjectAction(snapshot), 'continue');
  const blockedDataset = {
    ...run, stage_snapshot: {id: 'dataset', kind: 'dataset', name: 'Dataset'},
    blockers: [], waiting_reason: 'Dataset source verification failed',
  };
  assert.equal(pausedProjectAction({...snapshot, experiment_executions: [blockedDataset]}), 'continue');
  assert.equal(pausedProjectAction({...snapshot, experiment_executions: [
    {...blockedDataset, stage_snapshot: {id: 'train', kind: 'train', name: 'Train'}},
  ]}), undefined);
  assert.equal(pausedProjectAction({...snapshot, status: 'running'}), undefined);
  assert.equal(pausedProjectAction({...snapshot, capabilities: {...snapshot.capabilities, read_only: true}}), undefined);
  assert.equal(pausedProjectAction({...snapshot, pending_permissions: [{}]} as ConversationSnapshot), undefined);
  assert.equal(pausedProjectAction({...snapshot, pending_inputs: [{request_id: 'ask', questions: []}]}), undefined);
  assert.equal(pausedProjectAction({...snapshot, experiment_queue: [{task_id: 'next', kind: 'project_continue'}]} as ConversationSnapshot), undefined);
  assert.equal(pausedProjectAction({...snapshot, external_tasks: [{task_id: '7', status: 'running'}]} as ConversationSnapshot), undefined);
  for (const changed of [
    {...run, blockers: ['business_label_review']}, {...run, platform_task_id: '7'},
    {...run, platform_task_ids: ['7']}, {...run, plan_sequence: 1},
    {...run, project_id: 'other'}, {...run, waiting_reason: null},
  ]) {
    assert.equal(pausedProjectAction({...snapshot, experiment_executions: [changed]} as ConversationSnapshot), undefined);
  }
  assert.equal(pausedProjectAction({...snapshot, experiment_executions: [run,
    {...run, run_id: 'p:other:1', task_id: 'other'}]} as ConversationSnapshot), undefined);
  assert.equal(pausedProjectAction({...snapshot, experiment_executions: [run,
    {...run, run_id: 'p:dataset:2', plan_attempt: 2, state: 'succeeded'}]} as ConversationSnapshot), undefined);
});

test('Train recheck matches the single eligible server attempt and current plan', () => {
  const run = {
    run_id: 'p:train:1', project_id: 'p', plan_sequence: 6, task_id: 'train',
    stage_snapshot: {id: 'train', kind: 'train', name: 'LoRA'},
    role_id: 'main', state: 'needs_input', plan_attempt: 1, platform_task_id: null,
    blockers: [], waiting_reason: 'No first-batch export',
  };
  const snapshot = {
    status: 'idle', capabilities: {read_only: false}, pending_permissions: [], timeline: [],
    project: {project_id: 'p', plan_sequence: 6}, experiment_executions: [run],
    train_recheck_run_id: run.run_id,
  } as unknown as ConversationSnapshot;
  assert.equal(pausedProjectAction(snapshot), 'recheckTrain');
  for (const patch of [
    {train_recheck_run_id: null}, {train_recheck_run_id: 'p:train:2'}, {active_run_id: 'other'},
    {pending_inputs: [{request_id: 'q', questions: []}]}, {pending_permissions: [{}]},
    {external_tasks: [{task_id: 'id', status: 'running'}]}, {capabilities: {read_only: true}},
    {experiment_executions: [{...run, platform_task_ids: ['17']}]},
    {experiment_executions: [{...run, blockers: ['review_required']}]},
    {experiment_executions: [{...run, plan_sequence: 7}]},
    {experiment_executions: [run, {...run, run_id: 'p:other:1', task_id: 'other'}]},
  ]) assert.equal(pausedProjectAction({...snapshot, ...patch} as ConversationSnapshot), undefined);
});
