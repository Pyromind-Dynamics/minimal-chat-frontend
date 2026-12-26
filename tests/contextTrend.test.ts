import assert from 'node:assert/strict';
import test from 'node:test';
import { contextTrend } from '../src/contextTrend.ts';

const point = (seq: number, tokens: number | null, compacted = false) =>
  ({ seq, tokens, compacted, context_window: 128000 });

test('the curve uses measured occupancy and preserves gaps at compaction and unknown values', () => {
  const trend = contextTrend([
    point(1, 3000), point(103, 87000), point(104, null, true),
    point(105, 10000), point(110, 14000), point(111, null), point(150, 15000),
  ]);
  assert.equal(trend.peak, 87000);
  assert.deepEqual(trend.compactions.map(p => p.seq), [104]);
  assert.equal(trend.points[2].y, null);
  assert.equal(trend.points[3].x, 50);
  assert.equal(trend.lines.match(/M/g)?.length, 3);
  assert.equal(trend.singles[0].seq, 150);
  assert.equal(trend.points.at(-1)?.tokens, 15000);
});

test('a single reading, zero and unavailable measurements produce no fabricated data', () => {
  const trend = contextTrend([point(1, 0), point(2, -1), point(3, Number.NaN), { ...point(4, 1), context_window: 0 }]);
  assert.deepEqual(trend.points, [{ ...point(1, 0), x: 50, y: 100 }]);
  assert.equal(contextTrend([]).lines, '');
  const waiting = contextTrend([point(1, null, true)]);
  assert.equal(waiting.area, '');
  assert.equal(waiting.compactions.length, 1);
});
