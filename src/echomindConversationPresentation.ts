import { hasMessageContent, type ChatEvent, type ConversationSnapshot, type MessageEvent } from './types.ts';
import { executionProgressLabel, type ExperimentExecution } from './experimentExecutions.ts';
import { projectContinuationTaskId } from './preparation.ts';
import { workflowPositions } from './workflowStatus.ts';
import { observationsFor } from './toolActivityPresentation.ts';

export const ECHOMIND_MESSAGE_PLACEHOLDER = '向 EchoMind 描述任务或补充需求…';
export const IMMEDIATE_COMMAND_PREFIX = 'main-immediate:';

export function isImmediateMessage(event: ChatEvent): event is MessageEvent & { command_id: string } {
  return event.kind === 'MessageEvent' && event.source === 'user'
    && typeof event.command_id === 'string'
    && (event.command_id.startsWith(IMMEDIATE_COMMAND_PREFIX) || event.id === 'immediate:' + event.command_id);
}

export function hasVisibleMessage(event: ChatEvent): event is MessageEvent {
  if (event.kind !== 'MessageEvent') return false;
  if (event.platformActivity) return true;
  // Cached snapshots from older runtimes may still carry workflow notices.
  if (event.source === 'agent' && (event.id.startsWith('execution-notice:studio:')
    || /^external-task:.+:(continuation|notice)$/.test(event.id))) return false;
  return hasMessageContent(event.llm_message.content)
    || (event.llm_message.role === 'assistant' && Boolean(event.reasoning?.trim()));
}

function isReasoningOnly(event: ChatEvent) {
  return event.kind === 'MessageEvent' && Boolean(event.reasoning?.trim())
    && !hasMessageContent(event.llm_message.content);
}

export function presentEchoMindMessage<T extends ChatEvent>(event: T): T {
  if (event.kind !== 'MessageEvent' || event.source !== 'agent' || event.preparation_reply) return event;
  return {
    ...event,
    llm_message: {
      ...event.llm_message,
      content: event.llm_message.content.map(item => item.type === 'text' ? {
        ...item,
        text: item.text
          .replace(/(?:EchoMind\s+)?(?:Main\s+Agent|Manager(?:\s+Agent)?|执行\s*Agent|主\s*Agent)\s*(?:的\s*)?队列/gi, '执行队列')
          .replace(/\b(?:EchoMind\s+Manager|(?:EchoMind\s+)?(?:Manager|Main|Chat)\s+Agent)\b|(?:对话|执行|主)\s*Agent/gi, 'EchoMind'),
      } : item),
    },
  };
}

// Older Chat snapshots can contain notices copied from the Main Agent.
export function projectChatEvents(events: ChatEvent[]): ChatEvent[] {
  return events.filter(event => event.kind !== 'MessageEvent' || (!event.execution_notice && !isImmediateMessage(event)));
}

export function publicChatEvents(events: ChatEvent[]): ChatEvent[] {
  return withRecoveredMessages(events).filter(event => event.kind === 'ServerErrorEvent' || (
    hasVisibleMessage(event)
    && (event.llm_message.role === 'user' || event.llm_message.role === 'assistant')
  )).map(presentEchoMindMessage);
}

export function preparationChatEvents(events: ChatEvent[], externalTasks: ExternalTask[] = []): ChatEvent[] {
  const preparationTasks = new Set(externalTasks.filter(({ correlation }) => correlation?.type === 'main'
    && !correlation.execution && (correlation.task_kind === 'evaluation' || correlation.task_kind === 'data_preparation'))
    .map(task => task.task_id));
  return publicChatEvents(events.filter(event => {
    if (event.kind === 'MessageEvent' && (event.user_input_exchange?.length || event.preparation_reply)) return true;
    if (event.kind === 'MessageEvent' && (event.project_reply || isReasoningOnly(event)) && !event.execution_notice
      && event.task_id && preparationTasks.has(event.task_id)
      && event.run_id?.startsWith(`callback:${event.task_id}:`)) return true;
    if (isImmediateMessage(event)) return false;
    if (event.task_id) {
      const callback = event.task_id.startsWith('preparation-');
      return callback && (isReasoningOnly(event)
        || (event.kind === 'MessageEvent' && event.source === 'user' && Boolean(event.command_id))
        || (event.kind === 'ServerErrorEvent' && event.severity === 'error'));
    }
    return event.kind !== 'MessageEvent' || !event.project_reply;
  }));
}

type MainAgentMessage = Extract<ChatEvent, { kind: 'MessageEvent' }>;

function isMainAgentMessage(event: ChatEvent): event is MainAgentMessage {
  return hasVisibleMessage(event) && (Boolean(event.user_input_exchange?.length) || isImmediateMessage(event)
    || (event.source === 'agent' && (event.project_reply === true || isReasoningOnly(event))));
}

export function mainAgentMessages(events: ChatEvent[], activeRunId?: string | null, status?: ConversationSnapshot['status']): MainAgentMessage[] {
  return events.filter(isMainAgentMessage).map(message => {
    if (!isImmediateMessage(message)) return message;
    const ended = activeRunId ? message.run_id !== activeRunId
      : !!status && ['paused', 'error', 'finished', 'idle', 'closed'].includes(status);
    return { ...message, awaiting_main_agent: message.delivery_status === 'pending' && !ended };
  });
}

export function mainAgentEvents(events: ChatEvent[]): ChatEvent[] {
  return events.filter(event => isMainAgentMessage(event)
    || event.kind === 'ActionEvent' || event.kind === 'ObservationEvent' || event.kind === 'ServerErrorEvent')
    .map(event => event.kind === 'ActionEvent' && event.thought?.length
      ? { ...event, thought: [] } : event);
}

type MainAgentConversationEntry = { kind: 'conversation'; id: string; events: ChatEvent[]; tools: ChatEvent[] };

type MainAgentEntry =
  | { kind: 'reply'; message: MainAgentMessage }
  | { kind: 'tools'; id: string; run: string; events: ChatEvent[]; submitted?: boolean }
  | { kind: 'workflow'; task: ExternalTask }
  | MainAgentConversationEntry;

export function mainAgentProjectEntries(
  events: ChatEvent[],
  tools: ChatEvent[],
  replies: MainAgentMessage[],
  preparation?: { messages: ChatEvent[]; tools: ChatEvent[] },
  workflows: ExternalTask[] = [],
): MainAgentEntry[] {
  const visibleReplies = new Map(replies.map(message => [message.id, message]));
  const keyFor = (event: ChatEvent) => 'id' in event && event.id ? event.id : event;
  const conversationMessages = new Map(preparation?.messages.map(message => [keyFor(message), message]));
  const turns = new Set<string>();
  const allTools = preparation?.tools.length ? tools.concat(preparation.tools) : tools;
  const actions = new Map(allTools.flatMap(event => event.kind === 'ActionEvent' ? [[event.id, event] as const] : []));
  const observations = observationsFor(allTools);
  const entries: MainAgentEntry[] = [];
  const ordered = withRecoveredMessages(events);
  const positions = workflowPositions(ordered, workflows);
  const addWorkflows = (index: number) => {
    const tasks = positions.get(index);
    if (!tasks) return;
    const previous = entries.at(-1);
    if (previous?.kind === 'tools') previous.submitted = true;
    for (const task of tasks) entries.push({ kind: 'workflow', task });
  };
  for (const [index, event] of ordered.entries()) {
    addWorkflows(index);
    const key = keyFor(event);
    const conversation = conversationMessages.get(key);
    // A project reply or workflow can split a single turn. Only attach tools
    // to the current conversation segment, never to one above that boundary.
    const previous = entries.at(-1);
    const inPreparation = previous?.kind === 'conversation' && !event.task_id
      && event.turn_id && turns.has(event.turn_id);
    if (conversation && (!isReasoningOnly(conversation) || inPreparation)) {
      let group = entries.at(-1);
      if (group?.kind !== 'conversation') {
        turns.clear();
        group = { kind: 'conversation', id: typeof key === 'string' ? key : `notice:${entries.length}`, events: [], tools: [] };
        entries.push(group);
      }
      group.events.push(conversation);
      if (conversation.kind === 'MessageEvent' && conversation.llm_message.role === 'user') {
        const turn = conversation.turn_id ?? conversation.command_id ?? conversation.id;
        turns.add(turn);
      }
    } else if (event.kind === 'MessageEvent') {
      const message = visibleReplies.get(event.id);
      if (message) entries.push({ kind: 'reply', message });
    } else if (event.kind === 'ActionEvent') {
      const action = actions.get(event.id);
      if (!action) continue;
      const observation = observations.get(action.id);
      if (inPreparation) {
        previous.tools.push(action);
        if (observation) previous.tools.push(observation);
        continue;
      }
      const run = action.run_id ?? action.task_id ?? action.turn_id ?? action.id;
      let group = entries.at(-1);
      const prior = group?.kind === 'tools' && group.events.findLast(e => e.kind === 'ActionEvent');
      if (group?.kind !== 'tools' || group.run !== run || (prior && (
        prior.agent_role !== action.agent_role || prior.turn_id !== action.turn_id || prior.task_id !== action.task_id
        || prior.tool_call.name.startsWith('handoff_to_')))) {
        group = { kind: 'tools', id: action.id, run, events: [] };
        entries.push(group);
      }
      group.events.push(action);
      if (observation) group.events.push(observation);
    }
  }
  addWorkflows(ordered.length);
  return entries;
}

function sentMessageKeys() {
  const runs = new Set<string>();
  const tasks = new Set<string>();
  const turns = new Set<string>();
  return {
    add(message: MainAgentMessage) {
      if (message.run_id) runs.add(message.run_id);
      else if (message.task_id) tasks.add(message.task_id);
      if (message.turn_id) turns.add(message.turn_id);
    },
    matches(action: Extract<ChatEvent, { kind: 'ActionEvent' }>) {
      return Boolean((action.run_id && runs.has(action.run_id))
        || (action.task_id && tasks.has(action.task_id))
        || (action.turn_id && turns.has(action.turn_id)));
    },
  };
}

export function mainAgentToolbars(
  entries: MainAgentEntry[], snapshot: ConversationSnapshot | null, status: ConversationSnapshot['status'],
) {
  const settledMessages = new Map(snapshot?.timeline.flatMap(item => item.kind === 'message'
    ? [[item.item_id, item.status] as const] : []));
  const isSent = (message: MainAgentMessage) => message.delivery_status !== 'pending'
    && (settledMessages.get(message.id) ?? 'completed') === 'completed';
  const laterReplies = sentMessageKeys();
  const history: MainAgentEntry[] = [];
  const live: ChatEvent[][] = [];
  const run = snapshot?.active_run_id;
  const active = !snapshot?.capabilities.read_only
    && ['running', 'waiting_for_input', 'waiting_for_confirmation', 'waiting_for_external_task'].includes(status)
    && (status !== 'waiting_for_external_task' || Boolean(run));
  const task = run ? snapshot?.task_runs?.[run]?.task_id : undefined;

  for (const entry of entries.toReversed()) {
    if (entry.kind !== 'tools') {
      history.push(entry);
      if (entry.kind === 'reply' && entry.message.source === 'agent'
        && (entry.message.reasoning || isSent(entry.message))) laterReplies.add(entry.message);
      continue;
    }
    const observations = observationsFor(entry.events);
    const archived: ChatEvent[] = [];
    const current: ChatEvent[] = [];
    for (const action of entry.events) {
      if (action.kind !== 'ActionEvent') continue;
      const observation = observations.get(action.id);
      const completed = observation && observation.observation.operation_status !== 'running';
      const belongsToActiveRun = active && (!run || action.run_id === run || (!action.run_id && task && action.task_id === task));
      const destination = belongsToActiveRun && (!completed || (run && !entry.submitted && !laterReplies.matches(action))) ? current : archived;
      destination.push(action);
      if (observation) destination?.push(observation);
    }
    if (archived.length) history.push({ ...entry, events: archived });
    if (current.length) live.push(current);
  }
  return { history: history.reverse(), live: live.reverse().flat() };
}

// Each stream owns its event IDs. Compare timestamps only across streams,
// keeping the recorded order within each stream (including undated notices).
export function mergeChatHistory(manager: ChatEvent[], chat: ChatEvent[]): ChatEvent[] {
  const result: ChatEvent[] = [];
  let index = 0;
  for (const event of chat) {
    const time = 'timestamp' in event ? Date.parse(event.timestamp) : NaN;
    while (index < manager.length) {
      const next = manager[index];
      if ('timestamp' in next && Date.parse(next.timestamp) > time) break;
      result.push(next);
      index++;
    }
    result.push('id' in event && event.id ? { ...event, id: 'chat:' + event.id, started_seq: undefined } : event);
  }
  return result.concat(manager.slice(index));
}

export function visibleExecutionEvents(events: ChatEvent[]): ChatEvent[] {
  return events.filter(event => event.kind !== 'MessageEvent'
    || (event.llm_message.role === 'user' && hasVisibleMessage(event)))
    .map(event => event.kind === 'ActionEvent' && event.thought?.length
      ? { ...event, thought: [] }
      : event);
}

export function splitPreparationTools(messages: ChatEvent[], tools: ChatEvent[]) {
  const turns = new Set(messages.flatMap(event =>
    event.kind === 'MessageEvent' && event.llm_message.role === 'user'
      ? [event.turn_id ?? event.command_id ?? event.id] : []));
  const preparation: ChatEvent[] = [];
  const project: ChatEvent[] = [];
  for (const event of tools) {
    if (!event.task_id && event.turn_id && turns.has(event.turn_id)) preparation.push(event);
    else project.push(event);
  }
  return { preparation, project };
}

export interface EchoMindTurn {
  id: string;
  messages: ChatEvent[];
  execution: ChatEvent[];
  progress: TurnProgress[];
  needsConfirmation: boolean;
}

// Chat and tools arrive as separate lists. Order calls by when they started,
// keeping late observations with their call even across a new reply.
export function toolsAfterMessages(turns: EchoMindTurn[]) {
  const groups = new Map<ChatEvent, ChatEvent[]>();
  for (const turn of turns) {
    if (!turn.execution.length) continue;
    const anchors = turn.messages.filter(message => message.kind === 'MessageEvent'
      && !message.id.startsWith('chat:') && message.started_seq !== undefined);
    let anchor = turn.messages[0];
    let next = 0;
    const observations = observationsFor(turn.execution);
    for (const event of turn.execution) {
      if (event.kind === 'ObservationEvent') continue;
      const seq = event.started_seq;
      while (seq !== undefined && next < anchors.length && (anchors[next].started_seq ?? Infinity) < seq) {
        anchor = anchors[next++];
      }
      if (!anchor) continue;
      const group = groups.get(anchor) ?? [];
      group.push(event);
      const result = event.kind === 'ActionEvent' && observations.get(event.id);
      if (result) group.push(result);
      groups.set(anchor, group);
    }
  }
  return groups;
}

interface ReportVersion {
  id: string;
  logicalKey: string;
  version: number;
}

function reportVersions(snapshot: ConversationSnapshot | null) {
  const versions = new Map<string, ReportVersion>();
  for (const item of snapshot?.timeline ?? []) {
    if (item.kind !== 'operation' || item.name !== 'product_versions' || item.status !== 'completed') continue;
    const value = item.details;
    if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'report'
      || !('id' in value) || typeof value.id !== 'string'
      || !('logical_key' in value) || typeof value.logical_key !== 'string' || !value.logical_key
      || !('version_no' in value) || typeof value.version_no !== 'number') continue;
    versions.set(value.id, { id: value.id, logicalKey: value.logical_key, version: value.version_no });
  }
  return versions;
}

type ConversationEntry =
  | { kind: 'messages'; id: string; turn?: EchoMindTurn; messages: ChatEvent[] }
  | { kind: 'notice'; message: MessageEvent; messages: MessageEvent[]; receiptStatuses: string[]; reports?: ReportVersion[] };

interface TurnProgress {
  id: string;
  title: string;
  stage?: string;
  status: string;
  reason?: string | null;
  needsAttention?: boolean;
  settled?: boolean;
  reportReady?: boolean;
  attempts?: { id: string; status: string; reason?: string | null }[];
}

type ExternalTask = NonNullable<ConversationSnapshot['external_tasks']>[number];
type TaskRun = NonNullable<ConversationSnapshot['task_runs']>[string];

function terminalSubmissionStatuses(snapshot: ConversationSnapshot | null) {
  const statusLabels: Record<string, string> = {
    failed: '已失败', succeeded: '已成功', stopped: '已停止', terminated: '已终止',
  };
  const platform = new Map(snapshot?.external_tasks?.map(task => [task.task_id, task]));
  const byRun = new Map<string, Map<string, string>>();
  for (const op of snapshot?.timeline ?? []) {
    if (op.kind !== 'operation' || op.status !== 'completed' || !op.run_id
      || !['submit_workflow', 'df_submit_evaluation'].includes(op.name)
      || !op.details || typeof op.details !== 'object' || !('task_id' in op.details)) continue;
    const task = typeof op.details.task_id === 'string' ? platform.get(op.details.task_id) : undefined;
    if (!task || !Object.hasOwn(statusLabels, task.status)) continue;
    const labels = byRun.get(op.run_id) ?? new Map<string, string>();
    labels.set(task.task_id, `平台任务 ${task.task_id} ${statusLabels[task.status]}`);
    byRun.set(op.run_id, labels);
  }
  return byRun;
}

function legacyQueuedRequirement(event: ChatEvent): string | undefined {
  if (event.kind !== 'ObservationEvent' || event.tool_name !== 'queue_echomind_requirement'
    || event.observation.operation_status !== 'completed') return undefined;
  const output = event.observation.to_llm_content?.find(block => block.type === 'text');
  if (!output) return undefined;
  try {
    const result = JSON.parse(output.text);
    if (result?.status === 'queued' && typeof result.task_id === 'string') return result.task_id;
  } catch {
    // Older tool results may have no structured task receipt.
  }
  return undefined;
}

// Insert messages recovered on upgrade at their original time. Live events
// retain chat arrival order even when another user turn is already active.
function withRecoveredMessages(events: ChatEvent[]): ChatEvent[] {
  const restored = events.flatMap(event => {
    const time = event.kind === 'MessageEvent' && event.execution_notice?.history_timestamp;
    return time ? [{ event, time: Date.parse(time) }] : [];
  }).sort((a, b) => a.time - b.time);
  if (!restored.length) return events;
  const recovered = new Set<ChatEvent>(restored.map(item => item.event));
  const ordered: ChatEvent[] = [];
  let index = 0;
  for (const event of events) {
    if (recovered.has(event)) continue;
    const time = 'timestamp' in event ? Date.parse(event.timestamp ?? '') : NaN;
    while (index < restored.length && restored[index].time < time) {
      ordered.push(restored[index++].event);
    }
    ordered.push(event);
  }
  return ordered.concat(restored.slice(index).map(item => item.event));
}

export function groupEchoMindTurns(
  chatEvents: ChatEvent[],
  executionEvents: ChatEvent[],
  executionSnapshot: ConversationSnapshot | null,
  projectChat = false,
) {
  const turns: EchoMindTurn[] = [];
  const entries: ConversationEntry[] = [];
  const leading: ChatEvent[] = [];
  const background: ChatEvent[] = [];
  const queuedTasks = new Set(executionSnapshot?.experiment_queue?.map(task => task.task_id));
  const taskOrigins = new Map(Object.entries(executionSnapshot?.task_origins ?? {}));
  const turnsById = new Map<string, EchoMindTurn>();
  const reasoningTurns = new Map<string, EchoMindTurn>();
  for (const event of chatEvents) {
    if (!hasVisibleMessage(event) || event.llm_message.role !== 'user') continue;
    const id = event.turn_id ?? event.command_id ?? event.id;
    if (turnsById.has(id)) continue;
    const turn = { id, messages: [], execution: [], progress: [], needsConfirmation: false };
    turnsById.set(id, turn);
    turns.push(turn);
  }

  const versions = reportVersions(executionSnapshot);
  const submissionStatuses = terminalSubmissionStatuses(executionSnapshot);
  let current: EchoMindTurn | undefined;
  for (const event of withRecoveredMessages(chatEvents)) {
    if (hasVisibleMessage(event) && event.llm_message.role === 'user') {
      current = turnsById.get(event.turn_id ?? event.command_id ?? event.id);
    }
    const owner = event.turn_id ? turnsById.get(event.turn_id) : current;
    if ((hasVisibleMessage(event) && event.llm_message.role !== 'system') || event.kind === 'ServerErrorEvent') {
      if (event.kind === 'MessageEvent' && event.execution_notice) {
        const message = presentEchoMindMessage(event);
        const statuses = event.execution_notice.has_result && event.run_id
          ? submissionStatuses.get(event.run_id) : undefined;
        const text = event.llm_message.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(' ');
        const receiptStatuses = [...(statuses ?? [])].filter(([id]) =>
          !event.execution_notice?.source_message_id || text.split(/[^\w-]+/u).includes(id)
        ).map(([, label]) => label);
        const link = event.execution_notice;
        const report = link.action === 'report' && link.target_id ? versions.get(link.target_id) : undefined;
        const last = entries.at(-1);
        if (report && event.run_id && link.origin_turn_id && last?.kind === 'notice'
          && last.reports?.[0]?.logicalKey === report.logicalKey && last.message.run_id === event.run_id
          && last.message.execution_notice?.origin_turn_id === link.origin_turn_id) {
          last.messages.push(message);
          if (!last.reports.some(item => item.id === report.id)) {
            last.reports.push(report);
            last.reports.sort((a, b) => b.version - a.version);
          }
          continue;
        }
        entries.push({ kind: 'notice', message, messages: [message], receiptStatuses, ...(report ? { reports: [report] } : {}) });
        continue;
      }
      const message = presentEchoMindMessage(event);
      if (owner && message.kind === 'MessageEvent' && message.reasoning && message.run_id
        && message.started_seq !== undefined && !message.turn_id) {
        reasoningTurns.set(message.run_id, owner);
      }
      (owner?.messages ?? leading).push(message);
      const last = entries.at(-1);
      if (last?.kind === 'messages' && last.turn === owner) last.messages.push(message);
      else entries.push({ kind: 'messages', id: ('id' in event && event.id) || String(entries.length),
        turn: owner, messages: [message] });
      continue;
    }
    if (projectChat) {
      if (event.kind === 'ActionEvent') {
        (owner?.execution ?? background).push({ ...event, thought: [] });
      } else if (event.kind === 'ObservationEvent') {
        (owner?.execution ?? background).push(event);
      }
      continue;
    }
    // Previously saved conversations recorded the binding only in the tool result.
    const taskId = !event.turn_id ? legacyQueuedRequirement(event) : undefined;
    if (owner && taskId && !taskOrigins.has(taskId)) taskOrigins.set(taskId, owner.id);
  }
  if (projectChat) return { leading, turns, background, entries };
  const lineage = executionLineage(executionSnapshot);
  const parentRunsByTask = new Map(executionSnapshot?.external_tasks?.map(task => [task.task_id, task.run_id]));
  const roots = new Map<string, string | undefined>();

  function rootForTask(taskId: string | undefined): string | undefined {
    if (!taskId) return undefined;
    if (roots.has(taskId)) return roots.get(taskId);
    const visited = new Set<string>();
    let currentTask: string | undefined = taskId;
    while (currentTask && !visited.has(currentTask) && !taskOrigins.has(currentTask)) {
      visited.add(currentTask);
      const parentRun = parentRunsByTask.get(currentTask);
      currentTask = parentRun ? lineage.taskForRun(parentRun) : undefined;
    }
    const root = currentTask && taskOrigins.has(currentTask) ? currentTask : undefined;
    for (const task of visited) roots.set(task, root);
    return root;
  }

  const progress = new Map<string, {
    turn: EchoMindTurn;
    runs: Map<string, ExperimentExecution[]>;
    external: ExternalTask[];
    latest?: TaskRun;
    hasActivity: boolean;
    reason?: string;
  }>();
  for (const [taskId, turnId] of taskOrigins) {
    const turn = turnsById.get(turnId);
    if (!turn) continue;
    progress.set(taskId, { turn, runs: new Map(), external: [], hasActivity: false });
  }

  for (const run of Object.values(executionSnapshot?.task_runs ?? {})) {
    const state = progress.get(rootForTask(run.task_id) ?? '');
    if (state && (!state.latest || run.seq > state.latest.seq)) state.latest = run;
  }
  for (const task of executionSnapshot?.external_tasks ?? []) {
    progress.get(rootForTask(task.task_id) ?? '')?.external.push(task);
  }
  for (const run of executionSnapshot?.experiment_executions ?? []) {
    const taskId = run.platform_task_id ?? lineage.taskByExperiment.get(run.run_id);
    const state = progress.get(rootForTask(taskId) ?? '');
    if (!state) continue;
    const attempts = state.runs.get(run.task_id) ?? [];
    attempts.push(run);
    state.runs.set(run.task_id, attempts);
  }

  const stages = new Map(executionSnapshot?.project?.plan.stages.map(stage => [stage.id, stage.name]));
  for (const event of executionEvents) {
    const run = lineage.experimentForEvent(event);
    const root = rootForTask(lineage.taskForEvent(event)) ?? rootForTask(run?.platform_task_id ?? undefined);
    const state = progress.get(root ?? '');
    const directTurn = !run?.stage_id && event.turn_id ? turnsById.get(event.turn_id)
      : !event.turn_id && 'run_id' in event && event.run_id ? reasoningTurns.get(event.run_id) : undefined;
    if (state) {
      state.turn.execution.push(event);
      state.hasActivity = true;
      if (event.kind === 'ServerErrorEvent' && event.severity === 'error') state.reason = event.detail;
    } else if (directTurn) {
      directTurn.execution.push(event);
    } else if (!executionSnapshot?.project || !run?.stage_id || (!stages.has(run.stage_id) && !run.stage_snapshot)) {
      background.push(event);
    }
  }

  for (const request of executionSnapshot?.pending_inputs ?? []) {
    const run = request.task_run_id ? lineage.experiments.get(request.task_run_id) : undefined;
    const taskId = request.run_id ? lineage.taskForRun(request.run_id) : undefined;
    const state = progress.get(rootForTask(taskId ?? run?.platform_task_id ?? undefined) ?? '');
    if (state) state.turn.needsConfirmation = true;
  }
  for (const permission of executionSnapshot?.pending_permissions ?? []) {
    for (const itemId of permission.operation_ids) {
      const item = lineage.items.get(itemId);
      const taskId = item?.task_id ?? (item && 'run_id' in item && item.run_id ? lineage.taskForRun(item.run_id) : undefined);
      const state = progress.get(rootForTask(taskId) ?? '');
      if (state) state.turn.needsConfirmation = true;
    }
  }

  const fallbackTitles = new Map<EchoMindTurn, Map<string, TurnProgress[]>>();
  for (const [taskId, state] of progress) {
    const { turn } = state;
    if (state.runs.size) {
      for (const attempts of state.runs.values()) {
        const run = attempts[attempts.length - 1];
        const stage = (run.stage_id && stages.get(run.stage_id)) || run.stage_snapshot?.name;
        turn.progress.push({
          id: `${taskId}/${run.task_id}`, title: run.task_name, stage,
          status: run.report_state === 'registration_failed' ? '产物登记失败' : executionProgressLabel(run),
          reason: run.waiting_reason,
          needsAttention: ['failed', 'needs_input', 'waiting_authorization'].includes(run.state)
            || ['failed', 'registration_failed'].includes(run.report_state),
          settled: ['reported', 'failed', 'cancelled', 'rejected', 'abandoned'].includes(run.state)
            || (run.state === 'succeeded' && ['not_started', 'ready', 'failed'].includes(run.report_state)),
          reportReady: run.state === 'reported' || (run.state === 'succeeded' && run.report_state === 'ready'),
          attempts: attempts.length > 1 ? attempts.map(attempt => ({ id: attempt.run_id,
            status: executionProgressLabel(attempt), reason: attempt.waiting_reason })) : undefined,
        });
      }
    } else {
      const title = taskProgressTitle(taskId, executionSnapshot?.project);
      const item = { id: taskId, title, ...requirementProgress(queuedTasks.has(taskId), state) };
      turn.progress.push(item);
      const titles = fallbackTitles.get(turn) ?? new Map<string, TurnProgress[]>();
      const siblings = titles.get(title) ?? [];
      siblings.push(item);
      if (siblings.length === 2) siblings[0].title = `${title} 1`;
      if (siblings.length > 1) item.title = `${title} ${siblings.length}`;
      titles.set(title, siblings);
      fallbackTitles.set(turn, titles);
    }
  }
  return { leading, turns, background, entries };
}

function taskProgressTitle(taskId: string, project: ConversationSnapshot['project']): string {
  if (taskId.startsWith('requirement:chat:')) return '需求处理';
  if (taskId.startsWith('project-start:')) return '项目启动';
  if (taskId.startsWith('project-continue:')) {
    const plannedTaskId = project && projectContinuationTaskId(taskId, project.project_id);
    const task = project?.plan.tasks?.find(item => item.id === plannedTaskId);
    return task?.name || '后续任务';
  }
  return '任务执行';
}

function requirementProgress(queued: boolean, { latest, external, hasActivity, reason }: {
  latest?: TaskRun; external: ExternalTask[]; hasActivity: boolean; reason?: string;
}): Omit<TurnProgress, 'id' | 'title'> {
  if (queued) return { status: '排队中' };
  if (latest?.status === 'error' || latest?.status === 'stuck') {
    return { status: '执行失败', reason, needsAttention: true, settled: true };
  }
  if (latest?.status === 'paused') return { status: '已暂停' };
  if (external.some(task => ['pending', 'running', 'waiting'].includes(task.status))) {
    return { status: '等待平台结果' };
  }
  const task = external.at(-1);
  if (task?.status === 'failed') return { status: '执行失败', reason: task.error_summary, needsAttention: true };
  if (task?.status === 'terminated' || task?.status === 'stopped') return { status: '已取消', settled: true };
  if (latest?.status === 'running') return { status: '执行中' };
  if (task?.status === 'succeeded' && task.resume_auto_run !== false && latest?.task_id !== task.task_id) {
    return { status: '结果已返回 · 等待分析与交付' };
  }
  if (latest?.status === 'idle' || latest?.status === 'finished' || task?.status === 'succeeded') {
    return { status: '已结束', settled: true };
  }
  return { status: hasActivity ? '已开始执行' : '准备执行' };
}

export function executionLineage(snapshot: ConversationSnapshot | null) {
  const items = new Map(snapshot?.timeline.map(item => [item.item_id, item]));
  const tasksByRun = new Map(Object.entries(snapshot?.task_runs ?? {}).map(([runId, run]) => [runId, run.task_id]));
  for (const item of items.values()) {
    if ('run_id' in item && item.run_id && item.task_id && !tasksByRun.has(item.run_id)) {
      tasksByRun.set(item.run_id, item.task_id);
    }
  }
  const taskForRun = (runId: string) => tasksByRun.get(runId) ?? legacyCallbackTaskId(runId);
  const itemForEvent = (event: ChatEvent) => {
    const id = event.kind === 'ObservationEvent' ? event.action_id ?? event.id : 'id' in event ? event.id : undefined;
    return id ? items.get(id) : undefined;
  };
  const taskForEvent = (event: ChatEvent) => {
    const item = itemForEvent(event);
    const runId = (event.kind === 'MessageEvent' ? event.run_id : undefined)
      ?? (item && 'run_id' in item ? item.run_id : undefined);
    return event.task_id ?? (runId ? taskForRun(runId) : undefined);
  };

  const experiments = new Map(snapshot?.experiment_executions?.map(run => [run.run_id, run]));
  const byPlatformTask = new Map<string, ExperimentExecution>();
  const byParentRun = new Map<string, ExperimentExecution | null>();
  const parentRuns = new Map(snapshot?.external_tasks?.map(task => [task.task_id, task.run_id]));
  const taskByExperiment = new Map<string, string>();
  for (const run of experiments.values()) {
    if (!run.platform_task_id) continue;
    byPlatformTask.set(run.platform_task_id, run);
    const parent = parentRuns.get(run.platform_task_id);
    if (parent) byParentRun.set(parent, byParentRun.has(parent) ? null : run);
  }
  for (const item of items.values()) {
    if (item.kind === 'operation' && item.execution && item.task_id && !taskByExperiment.has(item.execution.task_run_id)) {
      taskByExperiment.set(item.execution.task_run_id, item.task_id);
    }
  }
  const experimentForEvent = (event: ChatEvent) => {
    const item = itemForEvent(event);
    if (item?.kind === 'operation' && item.execution) return experiments.get(item.execution.task_run_id);
    const taskId = taskForEvent(event);
    const runId = item && 'run_id' in item ? item.run_id : undefined;
    // Launching a stage does not transfer the parent turn's own tools into it.
    const parent = runId && !(event.turn_id && !event.task_id) ? byParentRun.get(runId) : undefined;
    return (taskId ? byPlatformTask.get(taskId) : undefined)
      ?? (runId ? experiments.get(runId) : undefined) ?? parent ?? undefined;
  };
  return { items, taskForRun, taskForEvent, experiments, taskByExperiment, experimentForEvent };
}

// Compatibility for snapshots written before task IDs were attached to execution items.
function legacyCallbackTaskId(runId: string): string {
  return /^callback:(.+):(?:succeeded|failed|terminated|stopped)(?::[^:]+)?$/.exec(runId)?.[1] ?? runId;
}
