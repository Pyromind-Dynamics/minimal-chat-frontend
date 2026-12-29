import test from 'node:test';
import assert from 'node:assert/strict';
import { elapsedMs, formatDuration, toolInterval, turnClock } from '../src/toolDuration.ts';
import type { ChatEvent, ConversationSnapshot, ObservationEvent } from '../src/types';

test('unordered, nested and parallel calls count active time once and exclude idle gaps', () => {
  const intervals = [
    { start: 500, end: null }, { start: 30, end: 50 }, { start: 20, end: 120 },
    { start: 90, end: 130 }, { start: 520, end: null },
  ];
  assert.equal(elapsedMs(intervals, 650), 260);
  assert.equal(elapsedMs(intervals, 1650), 1260);
  assert.equal(elapsedMs([{ start: 2000, end: null }], 1000), 0);
});

test('missing, incomplete and reversed timestamps cannot produce fabricated durations', () => {
  const start = '2026-12-01T00:00:01Z';
  const done = { timestamp: '', observation: { operation_status: 'completed' } } as ObservationEvent;
  assert.equal(toolInterval(''), null);
  assert.equal(toolInterval(start, done), null);
  assert.equal(toolInterval(start, { ...done, timestamp: '2026-12-01T00:00:00Z' }), null);
  assert.equal(elapsedMs([null, { start: 2000, end: 2500 }], 3000), null);
  assert.equal(formatDuration(null), '—');
  assert.equal(formatDuration(0), '0 ms');
  assert.equal(formatDuration(240), '240 ms');
  assert.equal(formatDuration(1250), '1.3 s');
  assert.equal(formatDuration(61000), '1 m 1 s');
  assert.equal(formatDuration(3661000), '1 h 1 m 1 s');
});

const iso = (ms: number) => new Date(ms).toISOString();
const snapshot = {
  status: 'running', active_run_id: 'current', capabilities: {},
  run_timings: {
    old: { started_at: iso(1010), completed_at: iso(150419) },
    current: { started_at: iso(200000) },
  },
} as ConversationSnapshot;

test('the turn includes model time before and after tools and stops at the recorded finish', () => {
  const clock = turnClock(snapshot);
  const events = [
    { kind: 'MessageEvent', llm_message: { role: 'user' }, run_id: 'old', timestamp: iso(1000) },
    { kind: 'ActionEvent', run_id: 'old', timestamp: iso(52000) },
  ] as ChatEvent[];
  assert.deepEqual(clock(events), { start: 1000, end: 150419 });
  assert.deepEqual(clock(events.slice(1)), { start: 1010, end: 150419 });
  assert.deepEqual(clock([], 'old'), { start: 1010, end: 150419 });
  assert.equal(clock([], 'missing'), null);
  assert.equal(turnClock(null)(events), null);
});

test('a live turn ticks before its first tool and through waits without advancing archived runs', () => {
  assert.deepEqual(turnClock(snapshot)([], null, true), { start: 200000, end: null });
  const wait = turnClock({ ...snapshot, status: 'waiting_for_input' });
  assert.equal(elapsedMs([wait([], 'current')], 224000), 24000);
  assert.equal(wait([], 'old')?.end, 150419);
  assert.equal(turnClock({ ...snapshot, automatic_turns_suspended: true })([], 'current'), null);
  const pending = turnClock({ ...snapshot, active_run_id: null, status: 'waiting_for_external_task',
    external_tasks: [{ run_id: 'current', task_id: 'job', status: 'running' }],
  } as ConversationSnapshot);
  assert.deepEqual(pending([], 'current'), { start: 200000, end: null });
});

test('a terminal receipt preserves the wait and never adds unrelated background work', () => {
  const done = turnClock({ ...snapshot, status: 'idle', active_run_id: null, external_tasks: [
    { run_id: 'old', task_id: 'job', status: 'succeeded', updated_at: iso(188000) },
    { run_id: 'old', task_id: 'child', status: 'succeeded', updated_at: iso(250000), correlation: { type: 'subagent' } },
    { run_id: 'old', task_id: 'other', status: 'succeeded', updated_at: iso(260000), graph_run_id: 'graph' },
  ] });
  assert.deepEqual(done([], 'old'), { start: 1010, end: 188000 });
  const wait = turnClock({ ...snapshot, status: 'waiting_for_confirmation', active_run_id: null });
  assert.deepEqual(wait([], 'current'), { start: 200000, end: null });
});

test('direct submissions use the tool receipt when the platform run ID is a request ID', () => {
  const state = {
    ...snapshot, status: 'waiting_for_external_task', active_run_id: null,
    timeline: [{kind: 'operation', name: 'submit_workflow', run_id: 'old', status: 'completed', details: {task_id: '42'}}],
    external_tasks: [{task_id: '42', run_id: 'request', status: 'running'}],
  } as ConversationSnapshot;
  assert.deepEqual(turnClock(state)([], 'old'), {start: 1010, end: null});
  const finished = turnClock({...state, status: 'idle', external_tasks: [
    {task_id: '42', run_id: 'request', status: 'succeeded', updated_at: iso(188000)},
    {task_id: '43', run_id: 'old', status: 'failed', updated_at: iso(170000)},
    {task_id: '44', run_id: 'unrelated', status: 'succeeded', updated_at: iso(300000)},
  ]});
  assert.deepEqual(finished([], 'old'), {start: 1010, end: 188000});
});
