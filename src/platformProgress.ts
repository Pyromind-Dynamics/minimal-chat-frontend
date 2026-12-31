import type { ConversationSnapshot, TimelineMessage, TimelineOperation } from './types.ts';

export interface Delegation {
  start: TimelineOperation | TimelineMessage;
  tools: TimelineOperation[];
  messages: TimelineMessage[];
  returned?: TimelineOperation;
  interruptedBy?: TimelineMessage | TimelineOperation;
}

export function isHandoff(start: Delegation['start']): start is TimelineOperation & {name: 'handoff_to_platform'} {
  return start.kind === 'operation' && start.name === 'handoff_to_platform';
}

// Resolve the owner at message start, before any tool or reasoning delta appears.
export function platformProgress(snapshot: Pick<ConversationSnapshot, 'timeline' | 'preparation' | 'external_tasks' | 'task_origins'>) {
  const groups: Delegation[] = [];
  const active = new Map<string, Delegation>();
  const closed = new Set<string>();
  // A user update or a new handoff may reuse the original run. Do not let
  // its eventual completion extend an earlier delegation without a return.
  const interrupt = (key: string, boundary: Delegation['start']) => {
    const previous = active.get(key);
    if (previous && !previous.returned) previous.interruptedBy ??= boundary;
    active.delete(key);
    closed.add(key);
  };
  const baseline = snapshot.preparation?.baseline;
  const submissions = new Map(snapshot.external_tasks?.map(task => [task.task_id, task.run_id]));
  const initRun = baseline?.task_id && submissions.get(baseline.task_id);
  for (const item of snapshot.timeline) {
    if (item.kind !== 'message' && item.kind !== 'operation') continue;
    if (item.kind === 'operation' && (item.category !== 'tool' || item.parent_operation_id)) continue;
    const run = item.run_id;
    if (item.kind === 'message' && (item.role !== 'assistant' || item.execution_notice)) {
      if (run && item.role === 'user') interrupt(run, item);
      continue;
    }
    const key = run || item.turn_id;
    if (!key) continue;
    const local = active.get(key);
    const handoff = item.kind === 'operation' && item.name === 'handoff_to_platform';
    if (handoff && item.status !== 'completed') continue;
    if (!handoff && item.agent_role === 'main') {
      if (run) interrupt(run, item);
      continue;
    }
    // A new handoff in a callback supersedes the receipt for the previous attempt.
    const origin = item.task_id && (snapshot.task_origins?.[item.task_id] ||
      submissions.get(item.task_id) ||
      (baseline && item.task_id === 'preparation-evidence:' + baseline.run_id ? initRun : undefined));
    let group = local ?? (!closed.has(key) && origin ? active.get(origin) : undefined);
    if (handoff && local) interrupt(key, item);
    if (group?.returned || group?.interruptedBy || handoff) group = undefined;
    if (!handoff && !item.agent_role) {
      // Old project launches enter Platform directly, without a handoff tool.
      const launch = item.kind === 'message' && !closed.has(key)
        && item.task_id?.startsWith('project-start:') && run?.startsWith('callback:' + item.task_id + ':');
      if (!group && !launch) continue;
      if (group && item.kind === 'operation' && (group.start.run_id !== run ||
        item.started_seq <= (group.start.completed_seq ?? group.start.started_seq))) continue;
    }
    if (!group) {
      group = { start: item, tools: [], messages: [] };
      groups.push(group);
    }
    active.set(key, group);
    closed.delete(key);
    if (handoff) continue;
    if (item.kind === 'message') group.messages.push(item);
    else if (item.name === 'handoff_to_main' && item.status === 'completed') {
      group.returned = item;
      active.delete(key);
      closed.add(key);
    } else group.tools.push(item);
  }
  return groups;
}
