import { isHandoff, platformProgress, type Delegation } from './platformProgress.ts';
import { conversationIntervals, type ToolInterval } from './toolDuration.ts';
import { workflowPositions, workflowReceiptId, type WorkflowTask } from './workflowStatus.ts';
import type { ChatEvent, ConversationSnapshot } from './types';

type Message = Extract<ChatEvent, {kind: 'MessageEvent'}>;
type Action = Extract<ChatEvent, {kind: 'ActionEvent'}>;
export type PlatformRow = Message | Action | {kind: 'workflow'; task: WorkflowTask};

export type PlatformActivity = {
  delegation: Delegation;
  rows: PlatformRow[];
  workflows: WorkflowTask[];
  intervals: ToolInterval[] | null;
  status: string;
  running: boolean;
  conversationId: string;
};

const time = (value?: string | null) => Date.parse(value ?? '');
const pending = (task: WorkflowTask) => ['running', 'waiting', 'pending'].includes(task.status);

// A successful Init receipt precedes result ingestion and dispatch. Keep the
// original delegation visible until its own evidence is ready to be consumed.
function waitingForBaseline(snapshot: ConversationSnapshot, tasks: WorkflowTask[]) {
  const baseline = snapshot.preparation?.baseline;
  if (!baseline?.task_id || !baseline.run_id || baseline.status === 'failed' ||
      !tasks.some(t => t.task_id === baseline.task_id && t.status === 'succeeded')) return false;
  return baseline.status === 'submitted' || snapshot.experiment_queue?.some(item =>
    item.kind === 'preparation_evidence' && item.task_id === 'preparation-evidence:' + baseline.run_id);
}

// A saved draft ends at the review UI, without a handoff_to_main receipt.
function savedDraft(tools: Delegation['tools']) {
  // Read-only checks after a save can confirm the plan without changing it.
  const run = tools.at(-1)?.run_id;
  let index = tools.length - 1;
  while (index >= 0 && tools[index].status === 'completed' && tools[index].run_id === run
      && ['sdk_query', 'get_project_assets'].includes(tools[index].name)) index--;
  const tool = tools[index];
  if (!tool || tool.run_id !== run || tool.status !== 'completed' ||
      (tool.name !== 'set_preparation_plan' && tool.name !== 'set_iteration_plan')) return false;
  const receipt = tool.details;
  return !!receipt && typeof receipt === 'object' &&
    'phase' in receipt && receipt.phase === 'ready' &&
    'approval_required' in receipt && receipt.approval_required === true;
}

function operations(group: Delegation) {
  const items = [...group.tools];
  if (isHandoff(group.start)) items.unshift(group.start);
  if (group.returned) items.push(group.returned);
  return items;
}

// A delegation can stop for a workflow and continue in a different run.
// Bound each run separately to avoid charging the time before its callback.
function platformIntervals(snapshot: ConversationSnapshot, group: Delegation,
  workflows: WorkflowTask[], running: boolean): ToolInterval[] | null {
  const windows = workflows.flatMap(task => {
    const start = time(task.submitted_at);
    const end = pending(task) ? null : time(task.updated_at);
    return Number.isFinite(start) && (end === null || end >= start) ? [{start, end}] : [];
  });
  const spans = new Map<string | null | undefined, Delegation['start'][]>();
  const history = [...operations(group), ...group.messages].sort((a, b) => a.started_seq - b.started_seq);
  for (const op of history) {
    const items = spans.get(op.run_id) ?? [];
    items.push(op);
    spans.set(op.run_id, items);
  }
  const intervals: ToolInterval[] = [];
  for (const [id, items] of spans) {
    const first = items[0];
    const last = items.at(-1)!;
    const run = id ? snapshot.run_timings?.[id] : undefined;
    const start = isHandoff(first)
      ? time(first.completed_at ?? first.started_at)
      : time(run?.started_at ?? first.started_at);
    const active = running && last === history.at(-1);
    const boundary = group.interruptedBy;
    const end = last === group.returned ? time(group.returned.completed_at)
      : boundary && boundary.run_id === id ? time(boundary.started_at ?? (last.kind === 'operation' ? last.completed_at : undefined))
      : active ? null : time(run?.completed_at ?? (last.kind === 'operation' ? last.completed_at : undefined));
    if (!Number.isFinite(start) || (end !== null && !(end >= start))) return null;
    intervals.push(...conversationIntervals(start, end, [...windows]));
  }
  return intervals.length ? intervals : null;
}

// Match exact receipts first. An SDK submission can be registered after the
// tool returns. Use the run only when ownership can be established uniquely.
function receiptOwner(task: WorkflowTask, groups: Delegation[], snapshot: ConversationSnapshot) {
  if (task.correlation?.type === 'subagent') return;
  const exact = groups.find(group => group.tools.some(t => workflowReceiptId(t.name, t.details) === task.task_id));
  if (exact) return exact;
  const submitted = time(task.submitted_at);
  const candidates = groups.filter(group => {
    const items = operations(group);
    if (task.run_id && !items.some(t => t.run_id === task.run_id)) return false;
    if (!task.run_id && !items.some(t => t.name === 'submit_workflow' || t.name.startsWith('df_submit_'))) return false;
    if (!Number.isFinite(submitted)) return true;
    const first = time(group.start.started_at);
    const last = items.at(-1)!;
    const end = time(group.returned?.completed_at ?? group.interruptedBy?.started_at ?? (last.run_id && snapshot.run_timings?.[last.run_id]?.completed_at));
    return !(first > submitted || end < submitted);
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

// Produce one display-only anchor per handoff. Never modify the persisted
// stream, and only move messages already admitted by the chat's visibility rules.
export function platformTimeline(snapshot: ConversationSnapshot | null, events: ChatEvent[],
  workflows: WorkflowTask[], visible: ChatEvent[], project: boolean) {
  const messages = new Map(visible.flatMap(e => e.kind === 'MessageEvent' ? [[e.id, e] as const] : []));
  const actions = new Set(events.flatMap(e => e.kind === 'ActionEvent' ? [e.id] : []));
  const groups = snapshot ? platformProgress(snapshot).filter(group =>
    operations(group).some(op => actions.has(op.item_id)) || group.messages.some(m => messages.has(m.item_id))) : [];
  if (!snapshot || !groups.length) return { events, workflows, platformRunning: false };
  const owners = new Map<string, Delegation>();
  const bodies = new Map<Delegation, ChatEvent[]>();
  for (const group of groups) {
    bodies.set(group, []);
    for (const message of group.messages) {
      if (messages.has(message.item_id)) owners.set(message.item_id, group);
    }
    for (const op of operations(group)) owners.set(op.item_id, group);
  }
  const assigned = new Map<Delegation, WorkflowTask[]>();
  const remaining = workflows.filter(task => {
    const group = receiptOwner(task, groups, snapshot);
    if (!group) return true;
    const list = assigned.get(group) ?? [];
    if (!list.some(t => t.task_id === task.task_id)) list.push(task);
    assigned.set(group, list);
    return false;
  });
  // Legacy direct executions may have no role or receipt until the first tool.
  const following = new Map<string, Delegation>();
  for (const event of events.toReversed()) {
    if ((event.kind !== 'ActionEvent' && event.kind !== 'MessageEvent') || !event.run_id) continue;
    if (event.kind === 'ActionEvent') {
      const owner = owners.get(event.id);
      if (owner && event.tool_call.name !== 'handoff_to_platform') following.set(event.run_id, owner);
      else following.delete(event.run_id);
    } else if (event.agent_role === 'main' || event.source === 'user' || event.user_input_exchange?.length || event.execution_notice) {
      following.delete(event.run_id);
    } else {
      const owner = following.get(event.run_id);
      if (owner && !owners.has(event.id) && messages.has(event.id)) owners.set(event.id, owner);
    }
  }
  const output: ChatEvent[] = [];
  const anchors = new Map<Delegation, Message>();
  for (const e of events) {
    if (e.kind === 'ObservationEvent' && e.action_id && owners.has(e.action_id)) continue;
    if (e.kind !== 'ActionEvent' && e.kind !== 'MessageEvent') { output.push(e); continue; }
    const owner = owners.get(e.id);
    if (!owner) { output.push(e); continue; }
    if (!anchors.has(owner)) {
      const anchor: Message = {
        kind: 'MessageEvent', id: 'platform:' + owner.start.item_id, timestamp: e.timestamp, source: 'agent',
        started_seq: e.started_seq, run_id: e.run_id, task_id: e.task_id, turn_id: e.turn_id,
        llm_message: {role:'assistant', content:[]}, project_reply: project, preparation_reply: !project,
      };
      anchors.set(owner, anchor);
      output.push(anchor);
    }
    if (e.kind === 'MessageEvent') bodies.get(owner)!.push(messages.get(e.id)!);
    else if (e.tool_call.name !== 'handoff_to_platform') bodies.get(owner)!.push(e);
  }

  let platformRunning = false;
  for (const [group, anchor] of anchors) {
    const tasks = assigned.get(group) ?? [];
    const body = bodies.get(group)!;
    const positions = workflowPositions(body, tasks);
    const rows: PlatformRow[] = [];
    for (let i = 0; i <= body.length; i++) {
      for (const task of positions.get(i) ?? []) rows.push({kind:'workflow', task});
      const e = body[i];
      if (e?.kind === 'MessageEvent' || e?.kind === 'ActionEvent') rows.push(e);
    }
    const last = group.tools.at(-1);
    const latest = group.messages.at(-1);
    const run = latest && latest.started_seq > (last?.started_seq ?? 0) ? latest.run_id : (last ?? group.start).run_id;
    const current = !group.returned && !group.interruptedBy && group === groups.at(-1)
      && (!snapshot.active_run_id || run === snapshot.active_run_id);
    const waiting = current && (snapshot.status === 'waiting_for_input'
      || (last?.name === 'ask_user' && last.status === 'running'));
    const running = current && !waiting && snapshot.status === 'running';
    platformRunning ||= running;
    const status = group.returned ? '已回传' : waiting ? '等待回复' : running ? '执行中'
      : tasks.some(pending) || (current && snapshot.status === 'waiting_for_external_task') ? '等待工作流'
      : current && snapshot.status === 'paused' ? '已暂停'
      : current && snapshot.status === 'error' ? '执行中断'
      : current && snapshot.status.startsWith('waiting_for_') ? '等待确认'
      : current && snapshot.status === 'idle' && waitingForBaseline(snapshot, tasks) ? '等待基线回传'
      : savedDraft(group.tools) ? '计划已保存'
      // Studio can finish before the preparation service binds Init to a
      // baseline. Report only the workflow outcome, never an Agent return.
      : current && !project && snapshot.status === 'idle' && !snapshot.preparation?.baseline
        && !!run && tasks.length === 1 && tasks[0].run_id === run && tasks[0].status === 'succeeded'
        ? '工作流已完成'
      : isHandoff(group.start) ? '未收到回传' : '执行记录';
    anchor.platformActivity = {delegation: group, rows, workflows: tasks, running, status,
      conversationId: snapshot.conversation_id, intervals: platformIntervals(snapshot, group, tasks, running)};
  }
  return {events: output, workflows: remaining, platformRunning};
}
