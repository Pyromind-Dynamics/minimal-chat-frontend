// Minimal event types based on agent-server event model

export interface TextContent {
  type: 'text';
  text: string;
}

export interface ImageContent {
  type: 'image';
  image_urls: string[];
}

export interface OpenAIImageContent {
  type: 'image_url';
  image_url: { url: string };
}

export type ContentItem = TextContent | ImageContent | OpenAIImageContent;

export function hasMessageContent(content: ContentItem[]): boolean {
  return content.some(item => {
    if (item.type === 'text') return Boolean(item.text.trim());
    if (item.type === 'image') return item.image_urls.some(url => url.trim().length > 0);
    return item.type === 'image_url' && Boolean(item.image_url.url.trim());
  });
}

export interface ExecutionNoticeLink {
  source_message_id?: string;
  source_seq?: number;
  public_copy?: boolean;
  history_timestamp?: string;
  has_result?: boolean;
  origin_turn_id?: string;
  action?: 'plan' | 'confirmation' | 'report';
  target_id?: string;
}

// Message from user or agent
export interface MessageEvent {
  platformActivity?: import('./platformActivity').PlatformActivity;
  kind: 'MessageEvent';
  id: string;
  timestamp: string;
  source: 'user' | 'agent';
  run_id?: string | null;
  command_id?: string | null;
  preparation_reply?: boolean;
  project_reply?: boolean;
  agent_role?: TimelineOperation['agent_role'];
  reasoning?: string | null;
  user_input_exchange?: UserInputExchange[];
  delivery_status?: PendingOutboundMessage['status'];
  awaiting_main_agent?: boolean;
  execution_notice?: ExecutionNoticeLink;
  llm_message: {
    role: string;
    content: ContentItem[];
  };
}

// Tool call (action) from the agent
export interface ActionEvent {
  agent_role?: TimelineOperation['agent_role'];
  deferredOutputConversationId?: string;
  run_id?: string | null;
  kind: 'ActionEvent';
  category?: TimelineOperation['category'];
  details?: unknown;
  related_operations?: TimelineOperation[];
  subagent_runs?: TimelineOperation[];
  id: string;
  timestamp: string;
  source: 'agent';
  tool_name?: string;
  thought?: TextContent[];
  tool_call: {
    name: string;
    arguments: Record<string, unknown> | string;
  };
}

export interface BaseObservation {
  operation_status?: 'running' | 'completed' | 'failed';
  node?: string | null;
  command?: string | null;
  verdict?: string | null;
  user_input?: { status: string; request_id?: string };
  kind?: string;
  content?: ContentItem[] | string;
  is_error?: boolean;
  error_code?: string | null;
  error_message?: string | null;
  retryable?: boolean | null;
  suggestion?: string | null;
  context?: Record<string, unknown>;
  name?: string | null;
  result?: Record<string, unknown>;
  to_llm_content?: ContentItem[];
  path?: string | null;
  old_content?: string | null;
  new_content?: string | null;
}

export type SubAgentType = 'search' | 'general_purpose';

export interface SubAgentObservation extends BaseObservation {
  kind: 'SubAgentObservation';
  task_id: string;
  status: string;
  type: SubAgentType;
  child_conversation_id?: string | null;
}

export type PlanStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanStep {
  step: string;
  status: PlanStatus;
}

export interface UpdatePlanObservation extends BaseObservation {
  explanation?: string | null;
  plan: PlanStep[];
}

export interface WorkflowFileObservation extends BaseObservation {
  kind: 'WorkflowFileObservation';
  workflow: string;
  xyflow?: Record<string, unknown> | null;
  path: string;
  name: string | null;
  summary: string | null;
  exists: boolean;
}

// Tool execution result
export interface ObservationEvent {
  kind: 'ObservationEvent';
  id: string;
  run_id?: string | null;
  timestamp: string;
  source: 'environment';
  tool_name?: string;
  tool_call_id?: string;
  action_id?: string;
  observation:
    | BaseObservation
    | WorkflowFileObservation
    | UpdatePlanObservation
    | SubAgentObservation;
}

// Conversation state changes
// State updates use `key`; `field` remains optional for older payloads.
export interface ConversationStateUpdateEvent {
  kind: 'ConversationStateUpdateEvent';
  id: string;
  timestamp: string;
  source: 'environment';
  key?: string;
  field?: string;
  value: unknown;
}

export type ContextCondensationStatus =
  | 'started'
  | 'completed'
  | 'skipped'
  | 'failed';

export interface ContextCondensationState {
  status: ContextCondensationStatus;
  requirement?: 'soft' | 'hard';
  condensation_id?: string;
}

export interface CondensationEvent {
  kind: 'Condensation';
  id: string;
  timestamp: string;
  source: 'environment';
  forgotten_event_ids: string[];
  summary?: string | null;
  summary_offset?: number | null;
  llm_response_id: string;
}

// Server error
export interface ServerErrorEvent {
  kind: 'ServerErrorEvent';
  id?: string;
  severity?: 'info' | 'warning' | 'error';
  source: 'environment';
  code: string;
  detail: string;
}

export type ChatEvent = (
  | MessageEvent
  | ActionEvent
  | ObservationEvent
  | CondensationEvent
  | ConversationStateUpdateEvent
  | ServerErrorEvent
) & { turn_id?: string | null; task_id?: string | null; started_seq?: number };

// Conversation info returned from POST /api/conversations
export interface ConversationInfo {
  id: string;
  created_at: string;
  updated_at: string;
  execution_status: string;
  title?: string | null;
  user_id?: string | null;
}

export interface ConversationPage {
  items: ConversationInfo[];
  next_page_id: string | null;
}

export interface EventPage {
  items: ChatEvent[];
  next_page_id: string | null;
}

export interface PyromindForkAtEventResult {
  conversationId: string;
  sourceConversationId: string;
  forkedAtEventId: string;
  workflowVersionId: string;
  conversation: ConversationInfo;
}

// Agent execution status
export type ExecutionStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'waiting_for_confirmation'
  | 'waiting_for_input'
  | 'waiting_for_external_task'
  | 'finished'
  | 'error'
  | 'stuck'
  | 'deleting'
  | 'closed';

export interface HarnessCapabilities {
  read_only?: boolean;
  user_input_reply?: boolean;
  resume: boolean;
  cancel: boolean;
  permission_reply: boolean;
  partial_message: boolean;
  fork: boolean;
  workflow_rollback: boolean;
  native_workspace_tools: string[];
}

export interface ProductTextContent {
  type: 'text';
  text: string;
}

export interface ProductImageContent {
  type: 'image';
  image_urls: string[];
}

export interface ProductImageUrlContent {
  type: 'image_url';
  url: string;
}

export type ProductContent =
  | ProductTextContent
  | ProductImageContent
  | ProductImageUrlContent;

export interface TimelineMessage {
  kind: 'message';
  command_id?: string | null;
  preparation_reply?: string | null;
  project_reply?: string | null;
  agent_role?: TimelineOperation['agent_role'];
  reasoning?: string | null;
  execution_notice?: ExecutionNoticeLink;
  item_id: string;
  started_seq: number;
  started_at?: string | null;
  completed_seq?: number | null;
  role: 'user' | 'assistant' | 'system';
  content: ProductContent[];
  status: 'streaming' | 'completed' | 'failed';
  run_id?: string | null;
}

export interface TimelineOperation {
  agent_role?: 'main' | 'platform';
  parent_operation_id?: string | null;
  activity?: {items: (TimelineMessage | TimelineOperation)[]; truncated: boolean} | null;
  execution?: import('./preparation').ExecutionBinding | null;
  kind: 'operation';
  item_id: string;
  started_seq: number;
  started_at?: string | null;
  completed_at?: string | null;
  completed_seq?: number | null;
  name: string;
  category: 'tool' | 'subagent' | 'observation';
  status: 'running' | 'completed' | 'failed';
  thought: ProductContent[];
  arguments: unknown;
  output: ProductContent[];
  output_deferred?: boolean;
  details: unknown;
  error_code?: string | null;
  run_id?: string | null;
}

export interface ProductWorkflowState {
  resource_id: string;
  version: string;
  dsl: string;
  canvas?: Record<string, unknown> | null;
}

export interface TimelineWorkflow {
  kind: 'workflow';
  item_id: string;
  started_seq: number;
  workflow: ProductWorkflowState;
}

export interface TimelineCompaction {
  kind: 'compaction';
  item_id: string;
  started_seq: number;
  status: 'started' | 'completed' | 'skipped' | 'failed';
  summary?: string | null;
}

export interface TimelineNotice {
  kind: 'notice';
  item_id: string;
  started_seq: number;
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
}

export type TimelineItem = (
  | TimelineMessage
  | TimelineOperation
  | TimelineWorkflow
  | TimelineCompaction
  | TimelineNotice
) & { turn_id?: string | null; task_id?: string | null };

export interface ProductPlanState {
  explanation?: string | null;
  steps: PlanStep[];
}

export interface ProductPermission {
  permission_id: string;
  operation_ids: string[];
  description: string;
  choices: Array<'allow_once' | 'deny'>;
}

export interface ProductUsage {
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cost_usd?: number | null;
}

export interface ReviewField { id: string; label: string; levels: string[]; machine_level: string; previous_level?: string; reason: string }
export interface FieldCorrection { field_id: string; expected_level: string; feedback: string }
export interface UserInputQuestion {
  submit_if_all?: string;
  evidence?: {path: string; sha256: string};
  review_revision?: string;
  overall_score?: number;
  previous_score?: number;
  review_fields?: ReviewField[];
  id: string;
  prompt: string;
  options: { id: string; label: string; description?: string | null }[];
}

export type ReadInputHtml = (requestId: string, questionId?: string) => Promise<{html: string}>;

export interface RubricPreview {
  expected_output?: string;
  rationale?: string;
  aggregation: string;
  items: {id: string; label?: string; criterion: string; weight: number; hard_constraint: boolean}[];
}

export interface UserInputPresentation {
  rubric_preview?: RubricPreview;
  html_artifact?: {path: string; sha256: string};
  title?: string | null;
  content: ProductContent[];
}

export type ReadInputMedia = (requestId: string, contentIndex: number, imageIndex: number) => Promise<{url: string}>;

export interface PendingUserInput {
  task_run_id?: string | null;
  presentation?: UserInputPresentation | null;
  checkpoint?: { run_id: string; checkpoint_id: string } | null;
  request_id: string;
  run_id?: string | null;
  questions: UserInputQuestion[];
}

export type UserInputAnswer =
  | { question_id: string; option_id: string; corrections?: FieldCorrection[]; text?: never }
  | { question_id: string; text: string; option_id?: never };

export interface UserInputExchange {
  id: string;
  prompt: string;
  answer: string;
  selectedOption: boolean;
  corrections: string[];
}

export type RespondToUserInput = (
  requestId: string,
  status: 'answered' | 'cancelled',
  answers: UserInputAnswer[],
  commandId: string,
) => Promise<void>;

export interface ConversationSummary {
  cleanup_pending?: boolean;
  conversation_id: string;
  status: ExecutionStatus;
  through_seq: number;
  created_at?: string | null;
  updated_at: string | null;
  last_message_at?: string | null;
  title: string | null;
  project_id: string | null;
  cluster: string | null;
}

export interface SubagentActivity {
  started_at?: string | null;
  job_id: string;
  role: string;
  task_name: string;
  phase: 'delivery' | 'analysis';
  tool?: string | null;
  tool_started_at?: string | null;
}

export interface ContextUsage {
  context_window: number;
  tokens: number | null;
}

export interface ContextSample extends ContextUsage {
  seq: number;
  compacted: boolean;
}

export interface ConversationSnapshot {
  recovery?: {
    recovery_id: string;
    revision: number;
    attempt: number;
    phase: string;
    reason_code: string;
    step: string;
    next_retry_at: string | null;
    actions: ('recheck' | 'stop')[];
  } | null;
  train_recheck_run_id?: string | null;
  project_identity?: { project_id: string; name: string | null; cluster: string | null } | null;
  preparation?: import('./preparation').PreparationView | null;
  project?: import('./preparation').ProjectView | null;
  schema_version: number;
  conversation_id: string;
  through_seq: number;
  created_at?: string | null;
  updated_at?: string | null;
  last_message_at?: string | null;
  status: ExecutionStatus;
  active_run_id?: string | null;
  capabilities: HarnessCapabilities;
  timeline: TimelineItem[];
  current_workflow?: ProductWorkflowState | null;
  plan?: ProductPlanState | null;
  active_subagents?: SubagentActivity[];
  stage_analyses?: import('./observationsContract').StageAnalysis[];
  experiment_executions?: import('./experimentExecutions').ExperimentExecution[] | null;
  experiment_queue?: { task_id: string; kind: string; instruction?: string }[] | null;
  task_origins?: Record<string, string>;
  task_runs?: Record<string, { task_id: string; status: ExecutionStatus; seq: number }>;
  external_tasks?: {
    workflow_name?: string | null; submitted_at?: string;
    task_id: string; status: string; run_id?: string | null; kind?: string; graph_run_id?: string | null; updated_at?: string;
    correlation?: {
      type?: 'main' | 'subagent';
      task_kind?: string;
      execution?: { project_id: string; plan_sequence: number; task_id: string } | null;
    } | null;
    error_summary?: string | null; resume_auto_run?: boolean; resume_pending?: boolean;
  }[];
  pending_permissions: ProductPermission[];
  pending_inputs?: PendingUserInput[];
  automatic_turns_suspended?: boolean;
  compaction_status?: 'started' | 'completed' | 'skipped' | 'failed' | null;
  context_usage?: ContextUsage | null;
  context_history?: ContextSample[];
  run_timings?: Record<string, { started_at: string; completed_at?: string | null }>;
  usage: ProductUsage;
}

export interface ProductEvent {
  schema_version: number;
  event_id: string;
  conversation_id: string;
  seq: number;
  occurred_at: string;
  type: string;
  run_id?: string | null;
  turn_id?: string | null;
  task_id?: string | null;
  payload: Record<string, unknown>;
  source_event_id?: string | null;
}

export interface PendingOutboundMessage {
  commandId: string;
  text: string;
  timestamp: string;
  status: 'pending' | 'acknowledged' | 'failed';
}

export interface CommandReceipt {
  command_id: string;
  status: 'accepted' | 'completed' | 'failed';
  response: Record<string, unknown>;
  recorded_at: string;
}

export type GuidanceStatus =
  | 'waiting'
  | 'context'
  | 'processing'
  | 'failed';

export const CONTEXT_CONDENSATION_STATE_KEY = 'context_condensation';

export function getContextCondensationState(
  event: ChatEvent,
): ContextCondensationState | null {
  if (
    event.kind !== 'ConversationStateUpdateEvent'
    || (event.key ?? event.field) !== CONTEXT_CONDENSATION_STATE_KEY
    || typeof event.value !== 'object'
    || event.value === null
  ) {
    return null;
  }

  const status = (event.value as { status?: unknown }).status;
  if (
    status !== 'started'
    && status !== 'completed'
    && status !== 'skipped'
    && status !== 'failed'
  ) {
    return null;
  }
  return event.value as ContextCondensationState;
}

// Key identifying workflow file updates in historical state events.
const WORKFLOW_EVENT_KEY = 'pyromind_workflow';

function isWorkflowFileObservationValue(
  value: unknown,
): value is WorkflowFileObservation {
  return (
    typeof value === 'object'
    && value !== null
    && (value as { kind?: string }).kind === 'WorkflowFileObservation'
  );
}

export function isWorkflowFileObservationEvent(
  event: ChatEvent | undefined,
): event is ObservationEvent & { observation: WorkflowFileObservation } {
  return (
    event?.kind === 'ObservationEvent'
    && event.observation.kind === 'WorkflowFileObservation'
  );
}

export function getWorkflowFileObservation(
  event: ChatEvent | undefined,
): WorkflowFileObservation | null {
  if (isWorkflowFileObservationEvent(event)) {
    return event.observation;
  }

  if (event?.kind === 'ConversationStateUpdateEvent') {
    const key = event.key ?? event.field;
    if (key === WORKFLOW_EVENT_KEY && isWorkflowFileObservationValue(event.value)) {
      return event.value;
    }
  }

  return null;
}

export function getLatestPlan(events: ChatEvent[]): UpdatePlanObservation | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (
      event.kind === 'ObservationEvent'
      && event.tool_name === 'update_plan'
      && !event.observation.is_error
      && Array.isArray((event.observation as UpdatePlanObservation).plan)
    ) {
      return event.observation as UpdatePlanObservation;
    }
  }
  return null;
}

export type StreamConnectionState = 'connecting' | 'open' | 'closed';
