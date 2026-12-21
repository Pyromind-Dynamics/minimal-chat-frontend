import test from 'node:test';
import assert from 'node:assert/strict';
import { elapsedMs, formatDuration, toolInterval } from '../src/toolDuration.ts';
import type { ObservationEvent } from '../src/types';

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
