import { observationsFor } from './toolActivityPresentation.ts';
import type { ChatEvent, ObservationEvent } from './types';

export interface ToolInterval {
  start: number;
  end: number | null;
}

export function toolInterval(timestamp: string, observation?: ObservationEvent): ToolInterval | null {
  const start = Date.parse(timestamp);
  if (!Number.isFinite(start)) return null;
  if (!observation || observation.observation.operation_status === 'running') return { start, end: null };
  const end = Date.parse(observation.timestamp);
  return end >= start ? { start, end } : null;
}

export function toolIntervals(events: ChatEvent[]): (ToolInterval | null)[] {
  const observations = observationsFor(events);
  return events.flatMap(event => event.kind === 'ActionEvent'
    ? [toolInterval(event.timestamp, observations.get(event.id))] : []);
}

// Count the union of active intervals, excluding gaps between calls.
export function elapsedMs(intervals: (ToolInterval | null)[], now: number): number | null {
  if (!intervals.length || intervals.includes(null)) return null;
  const ordered = intervals.filter((item): item is ToolInterval => item !== null)
    .sort((a, b) => a.start - b.start);
  let total = 0;
  let until = -Infinity;
  for (const { start, end } of ordered) {
    const finish = end ?? now;
    total += Math.max(0, finish - Math.max(start, until));
    until = Math.max(until, finish);
  }
  return total;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 59_950) return `${Math.round(ms / 100) / 10} s`;
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (hours ? `${hours} h ` : '') + `${minutes} m ${seconds % 60} s`;
}
