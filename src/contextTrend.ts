import type { ContextSample, ContextUsage } from './types';

export const validUsage = (usage?: ContextUsage | null): usage is ContextUsage =>
  !!usage && Number.isSafeInteger(usage.context_window) && usage.context_window > 0
  && (usage.tokens === null || (Number.isSafeInteger(usage.tokens) && usage.tokens >= 0));

// The x-axis is sample order, not event sequence distance or elapsed time.
// Never join two observations across an unknown measurement or compaction.
export function contextTrend(history: ContextSample[]) {
  const samples = history.filter(sample => validUsage(sample) && Number.isSafeInteger(sample.seq));
  const peak = Math.max(0, ...samples.map(s => s.compacted ? 0 : s.tokens ?? 0));
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, peak / 4)));
  const ceiling = 4 * unit * Math.ceil(Math.max(1, peak) / (4 * unit));
  const points = samples.map((sample, index) => ({
    ...sample,
    x: samples.length === 1 ? 50 : 100 * index / (samples.length - 1),
    y: sample.compacted || sample.tokens === null ? null : 100 * (1 - sample.tokens / ceiling),
  }));
  const segments: string[][] = [];
  for (const [index, point] of points.entries()) {
    if (point.y === null) continue;
    if (points[index - 1]?.y == null) segments.push([]);
    segments.at(-1)!.push(`${point.x.toFixed(3)},${point.y.toFixed(3)}`);
  }
  const lines = segments.map(segment => 'M' + segment.join(' L')).join(' ');
  const area = segments.map(segment =>
    'M' + segment.join(' L') + ' V100 H' + segment[0].split(',')[0] + ' Z').join(' ');
  const singles = points.filter((point, i) =>
    point.y !== null && points[i - 1]?.y == null && points[i + 1]?.y == null);
  const compactions = points.filter(point => point.compacted);
  return { peak, points, ceiling, lines, area, singles, compactions };
}
