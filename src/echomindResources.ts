import { productRequest, type RequestOptions } from './api';
import { BACKEND_URL } from './config';
import { PROJECTS_PATH } from './echomindContract';
import { createObservationReads } from './observationReads';
import { isRecord, type GraphRun, type PublishedGraph, type TrainingPlan, type TrainingStrategy } from './echomindRuntime';

export interface RuntimeResourceHealth {
  status: 'unknown' | 'healthy' | 'unhealthy';
  checked_at?: string | null;
  message?: string | null;
}

interface RuntimeResource {
  resource_id?: string | null;
  endpoint?: string | null;
  health: RuntimeResourceHealth;
}

export interface InferenceModelPreparation {
  source_uri: string;
  base_model_uri?: string | null;
  output_uri: string;
  task_name: string;
  task_id?: string | null;
  status: 'preparing' | 'running' | 'succeeded' | 'failed' | 'uncertain';
  submission_pending: boolean;
  attempt: number;
  error?: string | null;
}

export interface RuntimeResourceFailure {
  failure_id: string;
  proposal_digest: string;
  phase: string;
  code: string;
  message: string;
  details: Record<string, unknown>;
  retryable?: boolean;
}

export interface RuntimeResourceRepair {
  failure_id: string;
  command_id?: string | null;
  status: 'pending' | 'working' | 'awaiting_review' | 'blocked';
  message: string;
}

export interface RuntimeModelPreparationPlan {
  workflow_path: string;
  workflow_sha256: string;
  workflow: Record<string, unknown>;
  output_model_path: string;
}

export function isPlatformTracerScript(projectId: string, scriptPath?: string | null): boolean {
  const scriptProjectId = scriptPath?.match(/^\/app\/trigger\/echomind-project-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[0-9a-f]{64}\.sh$/)?.[1];
  return scriptProjectId !== undefined && scriptProjectId.replaceAll('-', '') === projectId.replaceAll('-', '').toLowerCase();
}

export interface ProjectRuntimeSlot {
  status: 'uninitialized' | 'initializing' | 'ready' | 'degraded' | 'failed';
  updated_at: string;
  active_release_id?: string | null;
  batch_execution_available?: boolean;
  serving_inference?: (RuntimeResource & {model_uri?: string | null}) | null;
  serving_inference_create?: ServingInferenceCreateConfig | null;
  serving_inference_submission_pending?: boolean;
  model_preparation?: InferenceModelPreparation | null;
  resource_failure?: RuntimeResourceFailure | null;
  resource_repair?: RuntimeResourceRepair | null;
  tracer_submission_pending?: boolean;
  tracer?: (RuntimeResource & {
    target_inference_resource_id?: string | null;
    custom_runtime_script_path?: string | null;
    buffer_config: {
      batch_size: number;
      trajectory_buffer_size: number;
      time_per_round_seconds: number;
      training_save_path: string;
    };
  }) | null;
  baseline?: {model_uri: string; dataset_uri: string; metrics: Record<string, number>} | null;
  error?: string | null;
}

interface ServingInferenceCreateConfig {
  model_path: string;
  model_name: string;
  gpu_card: string;
  gpu_count: number;
  max_model_len: number;
  framework: string;
}

export interface RuntimeSlotSetup {
  serving_inference_id?: string | null;
  serving_inference_create?: ServingInferenceCreateConfig | null;
  model_preparation?: RuntimeModelPreparationPlan | null;
  tracer: {
    origin_model: string;
    training_model: string;
    training_batch_size: number;
    trajectory_buffer_size: number;
    time_per_round_seconds: number;
    training_rounds: number;
    training_save_path: string;
    execution_mode: 'manual';
  };
  attach_existing_tracer_id?: string;
}

export interface TracerObservationStatus {
  status: 'available' | 'unavailable' | 'not_bound';
  resource_id: string | null;
  checked_at: string | null;
  buffer: {
    held?: number | null;
    capacity?: number | null;
    collected?: number | null;
    batch_size?: number | null;
    ready_count?: number | null;
    inflight_count?: number | null;
    current_batch_index?: number | null;
    batch_mode?: boolean | null;
  } | null;
}

export interface RuntimeResourceCheck {
  name: string;
  status: 'ok' | 'warning' | 'blocked';
  message: string;
}

export interface RuntimeResourceProposal {
  project_id: string;
  release_id: string;
  setup: RuntimeSlotSetup;
  digest: string;
}

export function resourceRepairActive(repair?: RuntimeResourceRepair | null): boolean {
  return repair?.status === 'pending' || repair?.status === 'working';
}

export function resourceProposalCanApply(slot: ProjectRuntimeSlot | null, proposal: RuntimeResourceProposal | null): boolean {
  if (!proposal) return false;
  if (slot?.active_release_id !== proposal.release_id) return true;
  if (slot.resource_failure?.proposal_digest === proposal.digest) return slot.resource_failure.retryable === true;
  if (slot.resource_repair) return slot.resource_repair.status === 'awaiting_review';
  return slot.model_preparation?.status !== 'failed';
}

export interface CollectionSampleSource {
  train_uri: string;
  val_uri: string;
  image_root: string;
}

export interface CollectionSimulation {
  simulation_id: string;
  training_strategy?: TrainingStrategy;
  request_id?: string;
  manual_start?: boolean;
  source?: CollectionSampleSource;
  created_at?: string;
  updated_at?: string;
  status: 'pending' | 'feeding' | 'waiting_batch' | 'graph_started' | 'succeeded' | 'paused' | 'failed' | 'canceled';
  requested_samples: number;
  completed_samples: number;
  failed_samples: number;
  requested_rounds: number;
  completed_rounds: number;
  auto_start_graph_run: boolean;
  batch_ids: string[];
  graph_run_ids: string[];
  error?: string | null;
}

const READ_TIMEOUT_MS = 20_000;

function resourcesUrl(projectId: string, suffix: string): string {
  return `${BACKEND_URL}${PROJECTS_PATH}/${encodeURIComponent(projectId)}/${suffix}`;
}

async function readResource<T>(url: string, options: RequestOptions, signal?: AbortSignal): Promise<T> {
  try {
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
    return await productRequest<T>(url, {signal: signal ? AbortSignal.any([signal, timeout]) : timeout}, options);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error('读取超时，请重新读取。');
    }
    throw error;
  }
}

const runtimeSlots = createObservationReads<ProjectRuntimeSlot>();

export async function getRuntimeSlot(projectId: string, options: RequestOptions, signal?: AbortSignal): Promise<ProjectRuntimeSlot | null> {
  try {
    return await runtimeSlots.read(options, projectId,
      shared => readResource<ProjectRuntimeSlot>(resourcesUrl(projectId, 'runtime-slot'), options, shared), signal);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Request failed: 404 RuntimeSlot not found:')) return null;
    throw error;
  }
}

export function getTracerObservationStatus(projectId: string, options: RequestOptions, signal?: AbortSignal) {
  return readResource<TracerObservationStatus>(resourcesUrl(projectId, 'observations/tracer-status'), options, signal);
}

export function ensureRuntimeSlot(projectId: string, setup: RuntimeSlotSetup, options: RequestOptions) {
  return productRequest<ProjectRuntimeSlot>(resourcesUrl(projectId, 'runtime-slot/ensure'), {
    method: 'POST', body: JSON.stringify(setup),
  }, options);
}

export function getRuntimeResourceProposal(projectId: string, options: RequestOptions) {
  return readResource<RuntimeResourceProposal | null>(resourcesUrl(projectId, 'runtime-slot/proposal'), options);
}

export function preflightRuntimeResources(projectId: string, digest: string, options: RequestOptions, signal?: AbortSignal) {
  const query = new URLSearchParams({expected_digest: digest});
  const url = resourcesUrl(projectId, 'runtime-slot/proposal/preflight');
  return readResource<RuntimeResourceCheck[]>(`${url}?${query}`, options, signal);
}

export function applyRuntimeResourceProposal(projectId: string, digest: string, options: RequestOptions) {
  return productRequest<{status: 'accepted'}>(resourcesUrl(projectId, 'runtime-slot/proposal/apply'), {
    method: 'POST', body: JSON.stringify({expected_digest: digest}),
  }, options);
}

export function requestRuntimeResourceRepair(projectId: string, failureId: string, options: RequestOptions) {
  return productRequest<ProjectRuntimeSlot>(resourcesUrl(projectId, 'runtime-slot/repair'), {
    method: 'POST', body: JSON.stringify({expected_failure_id: failureId}),
  }, options);
}

export function checkRuntimeSlotHealth(projectId: string, options: RequestOptions) {
  return productRequest<ProjectRuntimeSlot>(resourcesUrl(projectId, 'runtime-slot/health'), {method: 'POST'}, options);
}

export function setTracerAdminKey(projectId: string, adminKey: string, options: RequestOptions) {
  return productRequest<ProjectRuntimeSlot>(resourcesUrl(projectId, 'runtime-slot/tracer-admin'), {
    method: 'POST', body: JSON.stringify({admin_key: adminKey}),
  }, options);
}

export function listCollectionSimulations(projectId: string, options: RequestOptions) {
  return readResource<CollectionSimulation[]>(resourcesUrl(projectId, 'collection-simulations'), options);
}

export function getImageCollectionConfig(projectId: string, options: RequestOptions) {
  return readResource<{image_directory: string} | null>(resourcesUrl(projectId, 'demo-collection/config'), options);
}

export function getCollectionSimulation(projectId: string, simulationId: string, options: RequestOptions) {
  return readResource<CollectionSimulation>(resourcesUrl(projectId, `collection-simulations/${encodeURIComponent(simulationId)}`), options);
}

export function resumeCollectionSimulation(projectId: string, simulationId: string, options: RequestOptions) {
  return productRequest<CollectionSimulation>(resourcesUrl(projectId, `collection-simulations/${encodeURIComponent(simulationId)}/resume`), {method: 'POST'}, options);
}

export function startDemoCollection(
  projectId: string, request: {request_id: string; image_directory: string; offset: number; limit: number}, options: RequestOptions,
) {
  return productRequest<CollectionSimulation>(resourcesUrl(projectId, 'demo-collection'), {
    method: 'POST', body: JSON.stringify(request),
  }, options);
}

export function batchSampleSourcePath(published: PublishedGraph | null): string {
  const dataset = published?.nodes.find(node => node.type === 'dataset');
  const binding = dataset?.inputs.source_batch?.binding;
  const defaults = dataset?.config.runtime_input_defaults;
  const source = binding?.kind === 'run_input' && binding.name && isRecord(defaults) ? defaults[binding.name] : undefined;
  return typeof source === 'string' ? source : '';
}

export interface BatchSampleSelection {
  source_path: string;
  limit: number;
  offset: number;
  training_strategy?: TrainingStrategy;
}

export type BatchSampleMode = 'tracer' | 'graph';

export function previewBatchSampleRun(
  projectId: string, sampleCount: number, strategy: TrainingStrategy, options: RequestOptions, signal?: AbortSignal,
) {
  const query = new URLSearchParams({sample_count: String(sampleCount), training_strategy: strategy});
  return readResource<TrainingPlan>(resourcesUrl(projectId, `batch-sample-runs/preview?${query}`), options, signal);
}

export function batchSampleRequest(
  selection: BatchSampleSelection, mode: BatchSampleMode, previous: {params: string; id: string} | null,
): {params: string; id: string} {
  const params = JSON.stringify({mode, ...selection});
  return previous?.params === params ? previous : {params, id: crypto.randomUUID()};
}

export async function startBatchSampleRun(
  projectId: string, requestId: string, selection: BatchSampleSelection, options: RequestOptions,
  tracer?: {directory: string; batchSize: number}, onSampling?: () => void, mode?: BatchSampleMode,
): Promise<GraphRun | CollectionSimulation> {
  if (mode === 'tracer') {
    onSampling?.();
    return productRequest<CollectionSimulation>(resourcesUrl(projectId, 'tracer-collections'), {
      method: 'POST', body: JSON.stringify({request_id: requestId, ...selection}),
    }, options);
  }
  if (mode === undefined && !selection.training_strategy && tracer && selection.limit === tracer.batchSize
    && selection.source_path.replace(/\/+$/, '') === tracer.directory.replace(/\/+$/, '')) {
    return startDemoCollection(projectId, {
      request_id: requestId, image_directory: tracer.directory, offset: selection.offset, limit: selection.limit,
    }, options);
  }
  onSampling?.();
  return productRequest<GraphRun>(resourcesUrl(projectId, 'batch-sample-runs'), {
    method: 'POST', body: JSON.stringify({request_id: requestId, ...selection}),
  }, options);
}

export function startCollectionSimulation(projectId: string, requestId: string, source: CollectionSampleSource, limit: number, runBatch: boolean, options: RequestOptions) {
  return productRequest<CollectionSimulation>(resourcesUrl(projectId, 'collection-simulations'), {
    method: 'POST',
    body: JSON.stringify({request_id: requestId, source, limit, rounds: 1, splits: runBatch ? ['train', 'val'] : ['train'], auto_start_graph_run: runBatch}),
  }, options);
}

export function sameCollectionPause(previous: CollectionSimulation, current: CollectionSimulation): boolean {
  return previous.status === 'paused' && current.status === 'paused'
    && previous.simulation_id === current.simulation_id
    && previous.updated_at === current.updated_at && previous.error === current.error;
}

export function collectionSimulationActive(simulation: CollectionSimulation): boolean {
  if (simulation.status === 'waiting_batch' && !simulation.auto_start_graph_run) {
    return simulation.completed_rounds < simulation.requested_rounds;
  }
  return ['pending', 'feeding', 'waiting_batch', 'graph_started'].includes(simulation.status);
}

export function collectionSimulationStatus(simulation: CollectionSimulation): string {
  if (simulation.status === 'pending' && simulation.manual_start) return '等待手动启动';
  if (simulation.status === 'waiting_batch' && !collectionSimulationActive(simulation)) return '批次已封存';
  return {
    pending: '等待采样', feeding: '正在采样', waiting_batch: '等待批次', graph_started: '已启动执行流程',
    succeeded: '已完成', paused: '已暂停', failed: '失败', canceled: '已取消',
  }[simulation.status];
}
