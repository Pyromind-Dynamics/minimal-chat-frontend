import { groupSubagentOperations, subagentDisplay } from './subagentPresentation.ts';
import { answeredUserInput } from './userInput.ts';
import { hasMessageContent } from './types.ts';
import type { ExperimentExecution } from './experimentExecutions.ts';
import type {
  ActionEvent,
  BaseObservation,
  ChatEvent,
  CondensationEvent,
  ContentItem,
  ConversationSnapshot,
  MessageEvent,
  ObservationEvent,
  ProductContent,
  TimelineOperation,
} from './types';

export function pausedProjectAction(snapshot: ConversationSnapshot): 'resumeQueue' | 'reask' | 'continue' | 'recheckTrain' | undefined {
  if (!['idle', 'paused'].includes(snapshot.status) || snapshot.capabilities?.read_only
      || snapshot.pending_inputs?.length || snapshot.pending_permissions.length) return;
  if (snapshot.status === 'paused') {
    const last = snapshot.timeline.findLast(item => item.kind === 'operation' || item.kind === 'message');
    if (last?.kind === 'operation' && isObject(last.details)) {
      const input = last.details.user_input;
      if (isObject(input) && input.status === 'interrupted') return 'reask';
    }
    if (snapshot.experiment_queue?.some(task => task.kind === 'requirement')) return 'resumeQueue';
  }
  const project = snapshot.project;
  if (!project || snapshot.experiment_queue?.length || snapshot.external_tasks?.some(task =>
    ['pending', 'running', 'waiting'].includes(task.status))) return;
  const latest = new Map<string, ExperimentExecution>();
  for (const run of snapshot.experiment_executions ?? []) {
    if (run.project_id !== project.project_id || run.plan_sequence !== project.plan_sequence || run.role_id !== 'main') continue;
    const previous = latest.get(run.task_id);
    if (!previous || (run.plan_attempt ?? 0) > (previous.plan_attempt ?? 0)) latest.set(run.task_id, run);
  }
  const unfinished = [...latest.values()].filter(run => ['preparing', 'needs_input'].includes(run.state)
    && !run.platform_task_id && !run.platform_task_ids?.length);
  const [run] = unfinished;
  if (unfinished.length !== 1 || run.state !== 'needs_input' || !run.waiting_reason?.trim()) return;
  if (snapshot.train_recheck_run_id === run.run_id && run.stage_snapshot?.kind === 'train'
      && !snapshot.active_run_id && !run.blockers?.length) return 'recheckTrain';
  if (run.blockers?.includes('unsubmitted_turn_paused')
      || (run.stage_snapshot?.kind === 'dataset' && !run.blockers?.length)) return 'continue';
}

export function snapshotToChatEvents(
  snapshot: ConversationSnapshot,
): ChatEvent[] {
  const events: ChatEvent[] = [];
  const { hidden, related, runs } = groupSubagentOperations(snapshot.timeline.filter((item): item is TimelineOperation => item.kind === 'operation'));
  for (const item of snapshot.timeline) {
    const ownership = { turn_id: item.turn_id, task_id: item.task_id, started_seq: item.started_seq };
    if (item.kind === 'message') {
      const content = item.content.map(toLegacyContent);
      const reply = item.project_reply || item.preparation_reply;
      // Older snapshots retain the routing marker alongside a public reply.
      if (item.role === 'assistant' && reply && content[0]?.type === 'text') {
        content[0] = { ...content[0], text: content[0].text.replace(/^\s*\[\[echomind:reply\]\]\s*/, '') };
      }
      events.push({
        ...ownership,
        kind: 'MessageEvent',
        id: item.item_id,
        timestamp: item.execution_notice?.history_timestamp ?? item.started_at ?? '',
        source: item.role === 'assistant' ? 'agent' : 'user',
        run_id: item.run_id,
        command_id: item.command_id,
        ...(item.role === 'user' && item.command_id && item.item_id === 'immediate:' + item.command_id
          ? {delivery_status: item.status === 'completed' ? 'acknowledged' as const : 'pending' as const} : {}),
        ...(item.agent_role && {agent_role: item.agent_role}),
        preparation_reply: Boolean(item.preparation_reply),
        project_reply: Boolean(item.project_reply),
        ...(item.role === 'assistant' && item.reasoning?.trim() ? { reasoning: item.reasoning } : {}),
        execution_notice: item.execution_notice,
        llm_message: {
          role: item.role,
          content: item.role === 'assistant' && reply && !hasMessageContent(content)
            ? [{ type: 'text', text: reply }] : content,
        },
      });
      continue;
    }
    if (item.kind === 'operation') {
      if (hidden.has(item.item_id)) {
        const exchange = inputExchangeMessage(item);
        if (exchange) events.push({ ...exchange, ...ownership });
        continue;
      }
      const history = runs.get(item.item_id);
      const { action, observation } = operationCard(item, history, related);
      if (item.output_deferred || action.related_operations?.some(child => child.output_deferred)) {
        action.deferredOutputConversationId = snapshot.conversation_id;
      }
      events.push({ ...action, ...ownership }, { ...observation, ...ownership });
      const exchange = inputExchangeMessage(item);
      if (exchange) events.push({ ...exchange, ...ownership });
      continue;
    }
    if (item.kind === 'workflow') {
      events.push({
        ...ownership,
        kind: 'ConversationStateUpdateEvent',
        id: item.item_id,
        timestamp: '',
        source: 'environment',
        key: 'pyromind_workflow',
        value: {
          kind: 'WorkflowFileObservation',
          workflow: item.workflow.dsl,
          xyflow: item.workflow.canvas ?? null,
          path: 'public_data/workflow_canvas/workflow.py',
          name: null,
          summary: null,
          exists: true,
        },
      });
      continue;
    }
    if (item.kind === 'compaction') {
      if (item.status !== 'completed') continue;
      const event: CondensationEvent = {
        kind: 'Condensation',
        id: item.item_id,
        timestamp: '',
        source: 'environment',
        forgotten_event_ids: [],
        summary: item.summary,
        summary_offset: null,
        llm_response_id: item.item_id,
      };
      events.push({ ...event, ...ownership });
      continue;
    }
    if (item.kind === 'notice') {
      if (item.code === 'legacy_harness_retired' && snapshot.capabilities.read_only) continue;
      events.push({
        ...ownership,
        kind: 'ServerErrorEvent',
        id: item.item_id,
        severity: item.severity,
        source: 'environment',
        code: item.code,
        detail: item.message,
      });
    }
  }
  if (snapshot.plan) {
    events.push({
      kind: 'ObservationEvent',
      id: 'product-current-plan',
      timestamp: '',
      source: 'environment',
      tool_name: 'update_plan',
      tool_call_id: 'product-current-plan',
      observation: {
        kind: 'UpdatePlanObservation',
        explanation: snapshot.plan.explanation,
        plan: snapshot.plan.steps,
        is_error: false,
      },
    });
  }
  return events;
}

function inputExchangeMessage(item: TimelineOperation): MessageEvent | undefined {
  if (item.name !== 'ask_user') return;
  const input = answeredUserInput(item.details);
  if (!input) return;
  const answers = new Map(input.answers.map(answer => [answer.question_id, answer]));
  const exchanges = input.questions.flatMap(question => {
    const answer = answers.get(question.id);
    if (!answer) return [];
    const selected = question.options?.find(option => option.id === answer.option_id);
    const value = answer.text ?? selected?.label ?? answer.option_id;
    if (!value) return [];
    const corrections = ('corrections' in answer ? answer.corrections ?? [] : []).map(correction => {
      const label = question.review_fields?.find(field => field.id === correction.field_id)?.label ?? correction.field_id;
      return `${label}（${correction.expected_level}） ${correction.feedback}`;
    });
    return [{ id: question.id, prompt: question.prompt, answer: value, selectedOption: Boolean(answer.option_id), corrections }];
  });
  if (!exchanges.length) return;
  return {
    kind: 'MessageEvent', id: `${item.item_id}:exchange`, timestamp: '', source: 'agent', run_id: item.run_id,
    user_input_exchange: exchanges,
    llm_message: { role: 'assistant', content: exchanges.map(row => ({
      type: 'text', text: [row.prompt, row.answer, ...row.corrections].join('\n'),
    })) },
  };
}

export function operationCard(item: TimelineOperation, history: TimelineOperation[] | undefined,
  related: ReadonlyMap<string, TimelineOperation[]>) {
  const current = history?.at(-1) ?? item;
  const action = { ...toAction(current), id: item.item_id, subagent_runs: history,
    related_operations: (history ?? [item]).flatMap(run => related.get(run.item_id) ?? []) };
  const observation = { ...toObservation(current), id: `${item.item_id}:observation`,
    action_id: item.item_id, tool_call_id: item.item_id };
  return { action, observation };
}

export function toAction(item: TimelineOperation): ActionEvent {
  return {
    kind: 'ActionEvent',
    ...(item.agent_role && { agent_role: item.agent_role }),
    id: item.item_id,
    category: item.category,
    run_id: item.run_id,
    details: item.details,
    timestamp: subagentDisplay(item.details)?.started_at ?? item.started_at ?? '',
    source: 'agent',
    tool_name: item.name,
    thought: item.thought.map(toLegacyContent).filter(isTextContent),
    tool_call: {
      name: item.name,
      arguments: normalizeArguments(item.arguments),
    },
  };
}

export function toObservation(item: TimelineOperation): ObservationEvent {
  const details = isObject(item.details) ? item.details : { result: item.details };
  const observation: BaseObservation = {
    ...details,
    ...(typeof details.error_code !== 'string' && item.error_code
      ? { error_code: item.error_code }
      : {}),
    operation_status: item.status,
    is_error: item.status === 'failed',
    to_llm_content: item.output.map(toLegacyContent),
  };
  return {
    kind: 'ObservationEvent',
    id: `${item.item_id}:observation`,
    run_id: item.run_id,
    timestamp: subagentDisplay(item.details)?.ended_at ?? item.completed_at ?? '',
    source: 'environment',
    tool_name: item.name,
    tool_call_id: item.item_id,
    action_id: item.item_id,
    observation,
  };
}

function toLegacyContent(content: ProductContent): ContentItem {
  if (content.type === 'image_url') {
    return { type: 'image_url', image_url: { url: content.url } };
  }
  return content;
}

function normalizeArguments(value: unknown): Record<string, unknown> | string {
  if (typeof value === 'string') return value;
  return isObject(value) ? value : { value };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextContent(
  content: ContentItem,
): content is Extract<ContentItem, { type: 'text' }> {
  return content.type === 'text';
}
