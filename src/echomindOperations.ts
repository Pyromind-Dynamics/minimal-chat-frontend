import { productBlobRequest, productRequest, type RequestOptions } from './api';
import type { DashboardRound, FlywheelDashboardData } from './flywheelDashboard';
import { BACKEND_URL } from './config';
import { createObservationReads } from './observationReads';
import type { ProjectRuntimeSlot } from './echomindResources';
import { roundLabel, type PublishedGraph, type TrainingStrategy } from './echomindRuntime';

export interface EvaluationRubric {
  name: string;
  criterion: string;
  weight: number;
  required: boolean;
}

export interface ModelEvaluationRecord {
  candidate_id: string;
  project_id: string;
  run_id: string;
  release_id: string;
  round_no: number;
  execution_mode: 'debug' | 'published';
  training_strategy?: TrainingStrategy;
  source_batch_id: string | null;
  model_uri: string;
  deployment_model_uri: string | null;
  training_base_uri: string | null;
  report_uri: string | null;
  checkpoint_step?: number | null;
  checkpoint_status?: 'waiting' | 'running' | 'completed' | 'failed' | 'canceled' | null;
  checkpoint_attempt?: number | null;
  provider?: 'pyromind.platform.evaluation' | null;
  metrics_uri?: string | null;
  report_html_uri: string | null;
  evaluation_dataset_uri: string | null;
  created_at: string;
  report_status: 'pending' | 'ready' | 'invalid' | 'unavailable';
  evaluation_status: string | null;
  metrics: Record<string, number>;
  dataset_sha256: string | null;
  evaluation_config_sha256: string | null;
  comparison_group: string | null;
  rubrics: EvaluationRubric[];
  pass_threshold: number | null;
  issues: string[];
}

export interface ModelReportCatalog {
  project_id: string;
  candidates: ModelEvaluationRecord[];
}

export interface EvaluationCase {
  id: string;
  status: string;
  input: unknown;
  reference: unknown;
  prediction: unknown;
  overall_score: number | null;
  error: string | null;
  media: {media_id?: string; caption?: string}[];
  rubric_items: {name: string; criterion: string; passed: boolean; score: number; failure_reason?: string}[];
}

export interface EvaluationCasePage {
  items: EvaluationCase[];
  next_cursor: string | null;
  total: number;
  filtered_total: number;
}

export interface StorageBinding {
  project_id: string;
  cluster: string;
  config: {sandbox_id: string; mount_root: string};
  status: 'ready' | 'blocked';
  last_error: string | null;
  last_checked_at: string | null;
}

export interface BatchScheduleConfig {
  enabled: boolean;
  poll_interval_seconds: number;
  source_manifest_uri: string | null;
  validation_dataset_uri: string | null;
}

export interface BatchScheduleState {
  project_id: string;
  config: BatchScheduleConfig;
  status: 'disabled' | 'idle' | 'running' | 'blocked';
  last_checked_at: string | null;
  last_error: string | null;
  receipts: { batch_id: string; run_id: string | null; status: string }[];
}

export type DeploymentStatus = 'submitting' | 'submission_unknown' | 'waiting_inference'
  | 'tracer_submitting' | 'tracer_submission_unknown' | 'waiting_tracer'
  | 'switching' | 'verifying' | 'rolling_back' | 'rollback_verifying' | 'succeeded' | 'failed';
export interface DeploymentTarget {
  resource_id: string;
  model_uri: string;
  endpoint: string | null;
  tracer_resource_id?: string | null;
}
export interface DeploymentRecord {
  deployment_id: string;
  project_id: string;
  mode?: 'paired';
  request?: {rollback_deployment_id?: string | null};
  candidate_id: string | null;
  model_uri: string;
  previous: DeploymentTarget;
  target: DeploymentTarget | null;
  status: DeploymentStatus;
  error: string | null;
  cleanup_target?: DeploymentTarget | null;
  cleanup_status: 'not_required' | 'pending' | 'released';
  cleanup_error: string | null;
  created_at: string;
  updated_at: string;
}

function request<T>(projectId: string, suffix: string, options: RequestOptions, body?: object, method?: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(body ? 90_000 : 20_000);
  return productRequest<T>(`${BACKEND_URL}/api/echomind/projects/${encodeURIComponent(projectId)}/${suffix}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    body: body ? JSON.stringify(body) : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }, options);
}

export const flywheelDashboard = (id: string, options: RequestOptions, signal: AbortSignal) =>
  request<FlywheelDashboardData>(id, 'flywheel-dashboard', options, undefined, 'GET', signal);
export const modelReports = (id: string, options: RequestOptions, signal?: AbortSignal) =>
  request<ModelReportCatalog>(id, 'model-reports', options, undefined, 'GET', signal);
export const refreshModelReport = (id: string, candidate: string, options: RequestOptions) =>
  request<ModelEvaluationRecord>(id, `model-reports/${encodeURIComponent(candidate)}/refresh`, options, {});
export const modelReportDocument = (id: string, candidate: string, options: RequestOptions) =>
  request<{html: string}>(id, `model-reports/${encodeURIComponent(candidate)}/document`, options);
export const modelReportCases = (id: string, candidate: string, cursor: string | null, query: string, options: RequestOptions) =>
  request<EvaluationCasePage>(id, `model-reports/${encodeURIComponent(candidate)}/cases?${new URLSearchParams({limit: '20', ...(cursor ? {cursor} : {}), query})}`, options);
export const modelReportMedia = (id: string, candidate: string, mediaId: string, options: RequestOptions) =>
  productBlobRequest(`${BACKEND_URL}/api/echomind/projects/${encodeURIComponent(id)}/model-reports/${encodeURIComponent(candidate)}/media/${encodeURIComponent(mediaId)}`, options);
export const storageBinding = (id: string, options: RequestOptions) => request<StorageBinding | null>(id, 'storage-binding', options);
export const saveStorageBinding = (id: string, sandboxId: string, options: RequestOptions) =>
  request<StorageBinding>(id, 'storage-binding', options, {sandbox_id: sandboxId, mount_root: '/workspace'}, 'PUT');
export const refreshStorageBinding = (id: string, options: RequestOptions) =>
  request<StorageBinding>(id, 'storage-binding/refresh', options, {});
export const batchSchedule = (id: string, options: RequestOptions) => request<BatchScheduleState>(id, 'batch-schedule', options);
export const saveBatchSchedule = (id: string, config: BatchScheduleConfig, options: RequestOptions) =>
  request<BatchScheduleState>(id, 'batch-schedule', options, config, 'PUT');
const deployments = createObservationReads<DeploymentRecord[]>();
export const deploymentHistory = (id: string, options: RequestOptions, signal?: AbortSignal) =>
  deployments.read(options, id, shared => request<DeploymentRecord[]>(id, 'deployments', options, undefined, undefined, shared), signal);
export const startDeployment = (id: string, target: {candidate_id: string} | {rollback_deployment_id: string}, requestId: string, options: RequestOptions) =>
  request<DeploymentRecord>(id, 'deployments', options, {request_id: requestId, ...target});
export const advanceDeployment = (id: string, deploymentId: string, options: RequestOptions) =>
  request<DeploymentRecord>(id, `deployments/${encodeURIComponent(deploymentId)}/advance`, options, {});

export const deploymentActive = (record: DeploymentRecord) => !['succeeded', 'failed'].includes(record.status);
export const deploymentStatusLabel: Record<DeploymentStatus, string> = {
  submitting: '创建候选 Inference', submission_unknown: '核对候选 Inference 提交结果',
  waiting_inference: '等待候选 Inference 就绪', tracer_submitting: '创建候选 Tracer',
  tracer_submission_unknown: '核对候选 Tracer 提交结果', waiting_tracer: '等待候选 Tracer 就绪并验证转发',
  switching: '更新路由', verifying: '验证 Tracer 转发', rolling_back: '恢复原模型',
  rollback_verifying: '验证回滚后的 Tracer 转发', succeeded: '部署完成', failed: '部署失败',
};

type DeploymentRelease = Pick<PublishedGraph, 'publication_mode' | 'release_id' | 'nodes'>;

export function servingModelEnabled(publication: DeploymentRelease | null): boolean {
  const binding = publication?.nodes.find(node => node.type === 'train')?.inputs.base_model?.binding;
  return publication?.publication_mode === 'production' && binding?.kind === 'runtime_slot'
    && binding.name === 'serving_model';
}

export function modelSwitchReady(publication: DeploymentRelease | null, slot: ProjectRuntimeSlot | null): boolean {
  return publication?.publication_mode === 'production' && slot?.active_release_id === publication.release_id
    && slot?.status === 'ready' && !!slot.serving_inference?.resource_id
    && !!slot.serving_inference.model_uri?.trim() && !!slot.tracer?.resource_id;
}

export function sameServingModel(left?: string | null, right?: string | null): boolean {
  const path = (value?: string | null) => value?.trim().replace(/\/+$/, '');
  return !!path(left) && path(left) === path(right);
}

export function servingDeployment(records: DeploymentRecord[], slot: ProjectRuntimeSlot | null) {
  const serving = slot?.serving_inference;
  return records.reduce<DeploymentRecord | undefined>((latest, item) =>
    item.status === 'succeeded' && item.target && serving?.resource_id === item.target.resource_id
      && sameServingModel(serving.model_uri, item.target.model_uri)
      && (item.mode !== 'paired' || (!!item.target.tracer_resource_id && item.target.tracer_resource_id === slot?.tracer?.resource_id))
      && (!latest || item.updated_at > latest.updated_at) ? item : latest, undefined);
}

export function comparable(left: ModelEvaluationRecord, right: ModelEvaluationRecord): boolean {
  return hasComparisonEvidence(left) && hasComparisonEvidence(right)
    && left.project_id === right.project_id && left.comparison_group === right.comparison_group;
}

export function candidateRanking(candidates: ModelEvaluationRecord[], group: string,
  rounds: DashboardRound[], publication: PublishedGraph | null, preferred?: string) {
  const records = candidates.filter(item => item.comparison_group === group && hasComparisonEvidence(item));
  const keys = new Set(records.flatMap(item => Object.keys(item.metrics).filter(key => Number.isFinite(item.metrics[key]))));
  const runs = new Set(records.map(item => item.run_id));
  const definitions = rounds.filter(round => runs.has(round.run_id)).sort((a, b) => b.round_no - a.round_no)
    .flatMap(round => round.dashboard_metrics).filter(definition => keys.has(definition.key));
  const policy = records.some(item => item.release_id === publication?.release_id) ? publication?.promotion_policy : null;
  const metrics = [...new Set([...definitions.map(item => item.key), ...keys])];
  const metric = preferred && keys.has(preferred) ? preferred
    : definitions.find(item => item.primary)?.key ?? (policy && keys.has(policy.metric) ? policy.metric : metrics[0] ?? '');
  const definition = definitions.find(item => item.key === metric);
  const direction = definition?.direction ?? (policy?.metric === metric ? policy.direction : null);
  return {metrics, metric, direction};
}

export function rankCandidates(candidates: ModelEvaluationRecord[], group: string, metric: string, ascending = false): ModelEvaluationRecord[] {
  if (!group) return [];
  return candidates.filter(item => hasComparisonEvidence(item) && item.comparison_group === group && Number.isFinite(item.metrics[metric]))
    .sort((a, b) => (ascending ? 1 : -1) * (a.metrics[metric] - b.metrics[metric]));
}

function hasComparisonEvidence(candidate: ModelEvaluationRecord): boolean {
  return evaluationCompleted(candidate)
    && !!candidate.comparison_group && !!candidate.dataset_sha256 && !!candidate.evaluation_config_sha256;
}

export function deployable(candidate: ModelEvaluationRecord): boolean {
  return evaluationCompleted(candidate)
    && candidate.training_strategy !== 'quick'
    && candidate.execution_mode === 'published' && !!candidate.deployment_model_uri?.trim();
}

function evaluationCompleted(candidate: ModelEvaluationRecord): boolean {
  const status = candidate.provider === 'pyromind.platform.evaluation' ? 'completed' : 'validated';
  return (!candidate.checkpoint_status || candidate.checkpoint_status === 'completed')
    && candidate.report_status === 'ready' && candidate.evaluation_status === status;
}

export function candidateLabel(candidate: ModelEvaluationRecord): string {
  return `${roundLabel(candidate)} · ${candidate.checkpoint_step == null
    ? candidate.candidate_id.slice(0, 8) : `checkpoint-${candidate.checkpoint_step}`}`;
}

export function formatModelMetric(value: number | undefined): string {
  return value === undefined ? '—' : Number.isInteger(value) ? String(value) : value.toFixed(4);
}

export function readableReport(candidate: ModelEvaluationRecord): boolean {
  return (!candidate.checkpoint_status || candidate.checkpoint_status === 'completed')
    && !!candidate.report_uri && (candidate.provider !== 'pyromind.platform.evaluation' || !!candidate.metrics_uri);
}
