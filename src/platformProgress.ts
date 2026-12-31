import type { ConversationSnapshot, TimelineOperation } from './types.ts';

export interface Delegation {
  start: TimelineOperation;
  tools: TimelineOperation[];
  returned?: TimelineOperation;
}

// A completed handoff transfers control. An attempted or failed call does not.
export function platformProgress(snapshot: Pick<ConversationSnapshot, 'timeline' | 'preparation' | 'external_tasks' | 'task_origins'>) {
  const groups: Delegation[] = [];
  const active = new Map<string, Delegation>();
  const baseline = snapshot.preparation?.baseline;
  const submissions = new Map(snapshot.external_tasks?.map(task => [task.task_id, task.run_id]));
  const initRun = baseline?.task_id && submissions.get(baseline.task_id);
  for (const item of snapshot.timeline) {
    if (item.kind !== 'operation' || item.category !== 'tool' || item.parent_operation_id) continue;
    // Link callbacks only through an explicit submission or baseline receipt.
    const origin = item.task_id && (snapshot.task_origins?.[item.task_id] ||
      (item.agent_role === 'platform' && submissions.get(item.task_id)) ||
      (baseline && item.task_id === 'preparation-evidence:' + baseline.run_id ? initRun : undefined));
    // An explicit re-delegation during a failure callback owns the retry.
    // The task receipt still points to the original, already finished run.
    const local = item.run_id && active.get(item.run_id);
    const ownHandoff = item.name === 'handoff_to_platform' ||
      (local && !local.returned && local.start.name === 'handoff_to_platform');
    const key = (origin && ownHandoff && item.run_id) || origin || item.turn_id || item.run_id;
    if (!key) continue;
    if (item.name === 'handoff_to_platform') {
      if (item.status === 'completed') {
        const group = { start: item, tools: [] };
        groups.push(group);
        active.set(key, group);
        if (item.run_id) active.set(item.run_id, group);
      }
      continue;
    }
    let group = active.get(key);
    if (group?.returned) group = undefined;
    if (item.agent_role === 'main') {
      active.delete(key);
      continue;
    }
    // Legacy snapshots only establish ownership inside a single run.
    if (!item.agent_role && (!group || group.start.run_id !== item.run_id ||
      item.started_seq <= (group.start.completed_seq ?? group.start.started_seq))) continue;
    if (!group) {
      group = { start: item, tools: [] };
      groups.push(group);
      active.set(key, group);
      if (item.run_id) active.set(item.run_id, group);
    }
    if (item.name === 'handoff_to_main' && item.status === 'completed') {
      group.returned = item;
      active.delete(key);
    } else group.tools.push(item);
  }
  return groups;
}
