import { workflowReceiptId } from './workflowStatus.ts';
import { observationsFor } from './toolActivityPresentation.ts';
import type { ChatEvent, ConversationSnapshot, ObservationEvent } from './types';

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

// Keep only the portions of this turn outside the union of its workflow windows.
export function conversationIntervals(start: number, end: number | null, workflows: ToolInterval[]): ToolInterval[] {
  const parts: ToolInterval[] = [];
  const limit = end ?? Infinity;
  let cursor = start;
  for (const job of workflows.sort((a, b) => a.start - b.start)) {
    if (job.start >= limit) break;
    if (job.start > cursor) parts.push({start: cursor, end: job.start});
    cursor = Math.max(cursor, job.end ?? Infinity);
    if (cursor >= limit) break;
  }
  if (cursor < limit) parts.push({start: cursor, end});
  return parts.length ? parts : [{start, end: start}];
}

export function turnClock(snapshot: ConversationSnapshot | null) {
  const runs = snapshot?.run_timings ?? {};
  const active = !snapshot?.capabilities.read_only && !snapshot?.automatic_turns_suspended;
  // Guidance starts a new turn without changing the run. Stop the earlier
  // clock only after that user message has actually been accepted.
  const submissions = new Map<string, {run: string; at: number}>();
  const previous = new Map<string, string>();
  const nextStart = new Map<string, number>();
  for (const item of snapshot?.timeline ?? []) {
    if (item.kind === 'operation' && item.run_id && item.status === 'completed') {
      const taskId = workflowReceiptId(item.name, item.details);
      if (taskId) submissions.set(taskId, {run: item.run_id, at: Date.parse(item.completed_at ?? '')});
    }
    if (item.kind !== 'message' || item.role !== 'user' || item.status !== 'completed'
        || !item.run_id || !item.started_at) continue;
    const at = Date.parse(item.started_at);
    if (!Number.isFinite(at)) continue;
    const prior = previous.get(item.run_id);
    if (prior) nextStart.set(prior, at);
    previous.set(item.run_id, item.item_id);
  }
  const workflows = new Map<string, ToolInterval[]>();
  for (const task of snapshot?.external_tasks ?? []) {
    if (task.correlation?.type === 'subagent' ||
        ['historical_experience', 'echomind_debug_repair', 'echomind_resource_repair'].includes(task.kind ?? '')) continue;
    const receipt = submissions.get(task.task_id);
    const id = task.run_id && runs[task.run_id] ? task.run_id : receipt?.run;
    if (!id) continue;
    const submitted = Date.parse(task.submitted_at ?? '');
    const start = Number.isFinite(submitted) ? submitted : receipt?.at;
    if (start === undefined || !Number.isFinite(start)) continue;
    const end = ['pending', 'running', 'waiting'].includes(task.status) ? null : Date.parse(task.updated_at ?? '');
    if (end !== null && (!Number.isFinite(end) || end < start)) continue;
    const windows = workflows.get(id) ?? [];
    windows.push({start, end});
    workflows.set(id, windows);
  }
  const status = snapshot?.status;
  const foreground = snapshot?.active_run_id
    ?? (status === 'waiting_for_input' ? snapshot?.pending_inputs?.[0]?.run_id : undefined)
    ?? (status === 'waiting_for_confirmation' ? Object.keys(runs).findLast(id => !runs[id].completed_at) : undefined);
  return (events: ChatEvent[], fallback?: string | null, live = false): ToolInterval[] | null => {
    const user = events.find(e => e.kind === 'MessageEvent' && e.llm_message.role === 'user');
    const ids = new Set<string>();
    for (const event of events) {
      if ((event.kind === 'ActionEvent' || event.kind === 'MessageEvent') && event.run_id) ids.add(event.run_id);
    }
    if (fallback && !ids.size) ids.add(fallback);
    if (live && foreground) ids.add(foreground);
    const times = [...ids].flatMap(id => runs[id] ? [runs[id]] : []);
    const userStart = user && 'timestamp' in user ? Date.parse(user.timestamp) : NaN;
    const starts = times.map(t => Date.parse(t.started_at)).filter(Number.isFinite);
    const start = Number.isFinite(userStart) ? userStart : Math.min(...starts);
    if (!Number.isFinite(start)) return null;
    const windows = [...ids].flatMap(id => workflows.get(id) ?? []);
    const next = user?.kind === 'MessageEvent' ? nextStart.get(user.id) : undefined;
    if (next !== undefined && next >= start) return conversationIntervals(start, next, windows);
    if (active && ((foreground && ids.has(foreground)) || (live && !foreground))
        && ['running', 'waiting_for_confirmation', 'waiting_for_input'].includes(status ?? '')) {
      return conversationIntervals(start, null, windows);
    }
    const ends = times.flatMap(t => t.completed_at ? [Date.parse(t.completed_at)] : []);
    const end = Math.max(...ends);
    if (end >= start) return conversationIntervals(start, end, windows);
    if (windows.some(job => job.end === null)) return conversationIntervals(start, null, windows);
    return null;
  };
}
