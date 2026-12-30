import { dashboardQueryString, type DashboardQuery, type DashboardView, type DashboardContext, type DashboardAuthoringJob } from './dashboardContract';
import type { DebugSettings, PublicationHistory, ReleaseDraft, ReleaseReview } from './echomindPublication';
import type { LineageRunDetail, LineageRunPage } from './projectLineage';
import type { ObservationOverview, ObservationReportDetails, ObservationReportQuery, SeriesPage, SeriesQuery } from './observationsContract';
import { ProductApiError, productRequest, type RequestOptions } from './api';
import { BACKEND_URL, LLM_API_KEY, LLM_BASE_URL, LLM_MODEL } from './config';
import { ECHOMIND_CONVERSATIONS_PATH, PROJECTS_PATH, type ProjectSummary } from './echomindContract';
import type {
  ConsolidationGeneration,
  ConsolidationJob,
  ConsolidationReview,
  ConsolidationState,
  ConsolidationTaskIds,
  DebugExecutionAdoptionPreview,
  DebugExecutionCandidate,
  FullProjectInfo,
  GraphRepairProposal,
  GraphRun,
  GraphRunDetail,
  PublicationPreflight,
  PublishedGraph,
  PublishedGraphDraft,
  ReviewedRuntimeContract,
  RuntimeContractApplication,
  RuntimeContractUpgradeDraft,
  RuntimeImplementationAdoption,
} from './echomindRuntime';
import type { CommandReceipt, ConversationSnapshot, ConversationSummary, TimelineOperation } from './types';

export interface ExecutionResource { kind: string; resource_id: string; cluster: string }

const READ_TIMEOUT_MS = 20_000;
// Generation may recheck two Sandbox batches for up to three minutes each.
const CONSOLIDATION_TIMEOUT_MS = 10 * 60_000;

function waitForGateway(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, {once: true});
  });
}

function readProduct<T>(url: string, options: RequestOptions, label: string, signal?: AbortSignal, retryGateway = false): Promise<T> {
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  async function read(): Promise<T> {
    for (let retry = 0; ; retry++) {
      requestSignal.throwIfAborted();
      try {
        return await productRequest<T>(url, {signal: requestSignal}, options);
      } catch (error) {
        if (!retryGateway || retry >= 4 || !(error instanceof ProductApiError) || ![502, 503, 504].includes(error.status)) throw error;
        await waitForGateway(1000 * 2 ** retry, requestSignal);
      }
    }
  }
  return read().catch(error => {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error(`读取${label}超时，请重试。`);
    }
    throw error;
  });
}

export type LifecycleKind = 'development' | 'flywheel' | 'offline';
export interface CleanupPreview {
  confirmation: string;
  resources: string[];
  online: boolean;
  estimated_bytes?: number | null;
  blocked?: string | null;
  delete_paths: string[];
  retained_paths?: string[];
  unknown_paths: string[];
}
export interface ConversationStorageInventory extends Partial<CleanupPreview> {
  workspace: string;
  registered_in_workspace: string[];
  registered_outside_workspace: string[];
  plan_input_paths: string[];
  referenced_by_other_plans: string[];
}

export interface StorageCleanupItem {
  path: string;
  kind: string;
  action: 'delete' | 'retain';
  status: 'pending' | 'deleted' | 'cleared' | 'retained' | 'unverified' | 'failed';
  reason?: string | null;
  error?: string | null;
}

export interface ConversationStorageCleanupStatus {
  conversation_id: string;
  status: 'pending' | 'running' | 'failed' | 'completed';
  deleted_count: number;
  cleared_count?: number;
  retained_count: number;
  unverified_count: number;
  failed_count: number;
  pending_count: number;
  error?: string | null;
  local_cleaned: boolean;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
  items: StorageCleanupItem[];
}

export function readEchoMindOperation(id: string, operationId: string, options: RequestOptions, signal: AbortSignal) {
  const url = `${BACKEND_URL}${ECHOMIND_CONVERSATIONS_PATH}/${encodeURIComponent(id)}/operation`;
  return readProduct<TimelineOperation>(`${url}?operation_id=${encodeURIComponent(operationId)}`, options, '工具详情', signal);
}

async function sendCommand(url: string, command: Record<string, unknown>, options: RequestOptions) {
  const body = JSON.stringify(command);
  const send = () => productRequest<CommandReceipt>(url, { method: 'POST', body }, options);
  try {
    return await send();
  } catch (error) {
    if (command.type !== 'user_message' || !command.command_id ||
        !(error instanceof TypeError || error instanceof SyntaxError ||
          (error instanceof ProductApiError && [502, 503, 504].includes(error.status)))) throw error;
    // Only reconcile the exact intent whose acknowledgement was lost.
    await new Promise(resolve => window.setTimeout(resolve, 1000));
    return send();
  }
}

export type ModelChoice = { model: string; base_url: string; key_ref?: string };
export type ConnectionResult = { ok: boolean; message: string; latency_ms: number };
export type ConversationModel = { model: string; base_url: string | null; api_key_configured: boolean };
export type ModelSettings = { default: ModelChoice; gateways: string[]; requires_api_key?: string[] };

export function savedModel(key: string): ModelChoice | undefined {
  try {
    const item = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof item?.model === 'string' && typeof item?.base_url === 'string') {
      return { model: item.model, base_url: item.base_url,
        ...(typeof item.key_ref === 'string' ? {key_ref: item.key_ref} : {}) };
    }
  } catch { /* Ignore invalid browser preferences. */ }
}

function modelBody(choice: ModelChoice, apiKey?: string) {
  return JSON.stringify({model: choice.model, base_url: choice.base_url,
    ...(apiKey ? {api_key: apiKey} : {key_ref: choice.key_ref})});
}

export function createProductClient(path: string) {
  const base = `${BACKEND_URL}${path}`;
  const retryManagerReads = path === ECHOMIND_CONVERSATIONS_PATH;
  const projectBase = (projectId: string) => `${BACKEND_URL}${PROJECTS_PATH}/${encodeURIComponent(projectId)}`;
  const analysisReportUrl = (projectId: string, nodeId: string, reportId: string) => {
    const params = new URLSearchParams({project_node_id: nodeId, report_version_id: reportId, include_task_source: 'true'});
    return `${projectBase(projectId)}/observations/analysis-report?${params}`;
  };
  const graphRunBase = (projectId: string, runId?: string) => {
    const runs = `${projectBase(projectId)}/graph-runs`;
    return runId ? `${runs}/${encodeURIComponent(runId)}` : runs;
  };
  return {
    conversationModel: (id: string, options: RequestOptions, signal: AbortSignal) =>
      productRequest<ConversationModel>(`${base}/${encodeURIComponent(id)}/model-settings`, { signal, cache: 'no-store' }, options),
    modelSettings: (options: RequestOptions, signal: AbortSignal) =>
      productRequest<ModelSettings>(base + '/model-settings', { signal, cache: 'no-store' }, options),
    testModelConnection: (choice: ModelChoice, options: RequestOptions, apiKey: string, signal: AbortSignal) =>
      productRequest<ConnectionResult>(base + '/model-settings/test', {
        method: 'POST', body: modelBody(choice, apiKey), signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      }, options),
    prepareModel: (choice: ModelChoice, options: RequestOptions, apiKey?: string) =>
      productRequest<ModelChoice>(base + '/model-settings', {
        method: 'PUT',
        body: modelBody(choice, apiKey),
      }, options),
    create: (options: RequestOptions, choice?: ModelChoice) => productRequest<ConversationSnapshot>(base, {
      method: 'POST', body: JSON.stringify({ llm: choice ? { ...choice, use_gateway: true } : path === ECHOMIND_CONVERSATIONS_PATH ? {} : { model: LLM_MODEL || undefined, api_key: LLM_API_KEY || undefined, base_url: LLM_BASE_URL || undefined }, extra: {} }),
    }, options),
    list: (options: RequestOptions, signal?: AbortSignal) => readProduct<ConversationSummary[]>(`${base}/summaries`, options, '对话列表', signal, retryManagerReads),
    snapshot: (id: string, options: RequestOptions, signal?: AbortSignal) => readProduct<ConversationSnapshot>(`${base}/${encodeURIComponent(id)}/snapshot?compact_tools=true`, options, '对话', signal, retryManagerReads),
    baselineReport: (id: string, runId: string, options: RequestOptions, signal: AbortSignal) =>
      productRequest<{run_id: string; html: string; scored: boolean; layout_revision?: number}>(
        `${base}/${encodeURIComponent(id)}/preparation/baseline-report?run_id=${encodeURIComponent(runId)}`,
        {method: 'GET', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)])}, options),
    deleteConversation: (id: string, options: RequestOptions) =>
      productRequest<{ deleted: boolean }>(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' }, options),
    previewConversationDeletion: (id: string, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<ConversationStorageInventory>(`${base}/${encodeURIComponent(id)}/deletion/preview`, options, '清理清单预览', signal),
    lifecycle: (id: string, kind: LifecycleKind, target: string, options: RequestOptions, confirmation?: string) =>
      productRequest<CleanupPreview>(`${base}/${encodeURIComponent(id)}/lifecycle/${kind}/${encodeURIComponent(target)}`,
        confirmation ? {method: 'POST', headers: {'X-Cleanup-Confirmation': confirmation}} : {cache: 'no-store'}, options),
    deleteConversationWithStorage: (id: string, options: RequestOptions, confirmation?: string) =>
      productRequest<ConversationStorageCleanupStatus>(`${base}/${encodeURIComponent(id)}?cleanup=storage`, { method: 'DELETE', headers: confirmation ? {'X-Cleanup-Confirmation': confirmation} : {} }, options),
    getConversationDeletionStatus: (id: string, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<ConversationStorageCleanupStatus>(`${base}/${encodeURIComponent(id)}/deletion`, options, '清理进度', signal),
    project: (id: string, options: RequestOptions, signal?: AbortSignal) => productRequest<{ project: Pick<ProjectSummary, 'project_id' | 'conversation_id' | 'cluster'> }>(`${BACKEND_URL}${PROJECTS_PATH}/${encodeURIComponent(id)}`, { signal }, options),
    command: (id: string, command: Record<string, unknown>, options: RequestOptions) => sendCommand(`${base}/${encodeURIComponent(id)}/commands`, command, options),
    recovery: (id: string, action: Record<string, unknown>, options: RequestOptions) => productRequest(`${base}/${encodeURIComponent(id)}/recovery`, { method: 'POST', body: JSON.stringify(action) }, options),
    listProjects: (options: RequestOptions, signal?: AbortSignal) => readProduct<ProjectSummary[]>(`${BACKEND_URL}${PROJECTS_PATH}`, options, '项目列表', signal),
    getProject: (projectId: string, options: RequestOptions, signal?: AbortSignal) => readProduct<FullProjectInfo>(projectBase(projectId), options, '项目', signal),
    runtimeContractDraft: (projectId: string, options: RequestOptions, validationProjectId?: string) => {
      const query = validationProjectId ? `?validation_project_id=${encodeURIComponent(validationProjectId)}` : '';
      return readProduct<RuntimeContractUpgradeDraft>(`${projectBase(projectId)}/runtime-contract/draft${query}`, options, '执行方案');
    },
    reviewConsolidation: (projectId: string, taskIds: ConsolidationTaskIds, options: RequestOptions, scriptOnly = false,
      preview?: {readOnly: true; signal?: AbortSignal}) => {
      const query = new URLSearchParams();
      for (const [stage, id] of Object.entries(taskIds)) {
        if (id.trim()) query.set(`${stage}_task_id`, id.trim());
      }
      if (scriptOnly) query.set('script_only', 'true');
      if (preview?.readOnly) query.set('read_only', 'true');
      const suffix = query.size ? `?${query}` : '';
      return readProduct<ConsolidationReview>(`${projectBase(projectId)}/runtime-contract/consolidation${suffix}`, options, '研发执行记录', preview?.signal);
    },
    prepareConsolidation: (projectId: string, taskIds: ConsolidationTaskIds, options: RequestOptions, reviewNote?: string) =>
      productRequest<{ command_id: string; proposal_path: string }>(`${projectBase(projectId)}/runtime-contract/consolidation`, {
        method: 'POST', body: JSON.stringify({ task_ids: taskIds, review_note: reviewNote }),
      }, options),
    compileConsolidation: (projectId: string, taskIds: ConsolidationTaskIds, options: RequestOptions, recipePath?: string, followServingModel?: boolean) => {
      const selected = Object.fromEntries(
        Object.entries(taskIds).map(([stage, id]) => [stage, id.trim()]).filter(([, id]) => id),
      );
      return productRequest<ConsolidationReview>(`${projectBase(projectId)}/runtime-contract/consolidation/compile`, {
        method: 'POST', body: JSON.stringify({ task_ids: selected, recipe_path: recipePath?.trim() || undefined,
          ...(followServingModel === undefined ? {} : {follow_serving_model: followServingModel}) }),
      }, options);
    },
    generateConsolidation: (projectId: string, taskIds: ConsolidationTaskIds, options: RequestOptions, retryCommandId?: string, signal?: AbortSignal, background = false, followServingModel?: boolean) => {
      const selected = Object.fromEntries(
        Object.entries(taskIds).map(([stage, id]) => [stage, id.trim()]).filter(([, id]) => id),
      );
      const timeout = AbortSignal.timeout(CONSOLIDATION_TIMEOUT_MS);
      return productRequest<ConsolidationGeneration>(`${projectBase(projectId)}/runtime-contract/consolidation/generate`, {
        method: 'POST', body: JSON.stringify({ task_ids: selected, retry_command_id: retryCommandId, ...(background ? {background: true} : {}),
          ...(followServingModel === undefined ? {} : {follow_serving_model: followServingModel}) }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }, options);
    },
    consolidationJobs: (projectId: string, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<ConsolidationState>(`${projectBase(projectId)}/consolidation-jobs`, options, '执行方案进度', signal),
    controlConsolidationJob: (projectId: string, job: ConsolidationJob, action: 'pause' | 'resume', options: RequestOptions) =>
      productRequest<ConsolidationJob>(`${projectBase(projectId)}/consolidation-jobs/${encodeURIComponent(job.job_id)}/${action}`, {
        method: 'POST', body: JSON.stringify({command_id: crypto.randomUUID(), expected_revision: job.revision}),
      }, options),
    applyConsolidation: (projectId: string, taskIds: ConsolidationTaskIds, proposalSha: string, options: RequestOptions) =>
      productRequest<FullProjectInfo>(`${projectBase(projectId)}/runtime-contract/consolidation/apply`, {
        method: 'POST', body: JSON.stringify({ task_ids: taskIds, proposal_sha256: proposalSha }),
      }, options),
    listDebugExecutionCandidates: (projectId: string, options: RequestOptions) =>
      readProduct<DebugExecutionCandidate[]>(`${projectBase(projectId)}/runtime-contract/debug-candidates`, options, '通过的调试'),
    previewDebugExecutionAdoption: (projectId: string, sourceProjectId: string, runId: string, options: RequestOptions) => {
      const query = new URLSearchParams({ source_project_id: sourceProjectId, run_id: runId });
      return readProduct<DebugExecutionAdoptionPreview>(`${projectBase(projectId)}/runtime-contract/debug-adoption?${query}`, options, '方案变更');
    },
    adoptDebugExecution: (projectId: string, preview: DebugExecutionAdoptionPreview, options: RequestOptions) =>
      productRequest<RuntimeContractUpgradeDraft>(`${projectBase(projectId)}/runtime-contract/debug-adoption`, {
        method: 'POST',
        body: JSON.stringify({
          source_project_id: preview.source.source_project_id,
          run_id: preview.source.run_id,
          expected_preview_sha256: preview.content_sha256,
        }),
      }, options),
    applyRuntimeContract: (projectId: string, expectedDraftSha256: string, options: RequestOptions, validationProjectId?: string) => productRequest<RuntimeContractApplication>(`${projectBase(projectId)}/runtime-contract/apply`, {
      method: 'POST',
      body: JSON.stringify({ expected_draft_sha256: expectedDraftSha256, validation_project_id: validationProjectId }),
    }, options),
    adoptRuntimeImplementation: (projectId: string, options: RequestOptions) => productRequest<RuntimeImplementationAdoption>(`${projectBase(projectId)}/runtime-implementation/adopt`, {
      method: 'POST',
      body: JSON.stringify({}),
    }, options),
    publicationPreflight: (projectId: string, options: RequestOptions) => productRequest<PublicationPreflight>(`${projectBase(projectId)}/publication/preflight?publication_mode=production`, {}, options),
    compilePublication: (projectId: string, options: RequestOptions) => productRequest<PublishedGraphDraft>(`${projectBase(projectId)}/publication/compile?publication_mode=production`, { method: 'POST' }, options),
    publicationHistory: (id: string, options: RequestOptions, signal?: AbortSignal, {includeRuns = true} = {}) =>
      readProduct<PublicationHistory>(`${projectBase(id)}/publication/versions${includeRuns ? '' : '?include_runs=false'}`, options, '版本记录', signal),
    publicationVersion: (id: string, version: number, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<PublishedGraph>(`${projectBase(id)}/publication/versions/${version}`, options, '历史版本', signal),
    createPublicationDraft: (id: string, base: number, source: number | undefined, options: RequestOptions) =>
      productRequest<ReleaseDraft>(`${projectBase(id)}/publication/draft`, {
        method: 'POST', body: JSON.stringify({base_version: base, source_version: source}),
      }, options),
    schedulePublication: (id: string, review: ReleaseReview, options: RequestOptions) =>
      productRequest<ReleaseDraft>(`${projectBase(id)}/publication/schedule`, {
        method: 'POST', body: JSON.stringify({publication_mode: 'production', ...review}),
      }, options),
    savePublicationDraft: (id: string, patch: Pick<ReleaseDraft, 'draft_id' | 'step' | 'summary'>, options: RequestOptions) =>
      productRequest<ReleaseDraft>(`${projectBase(id)}/publication/draft`, {
        method: 'PATCH', body: JSON.stringify(patch),
      }, options),
    discardPublicationDraft: (id: string, draftId: string, options: RequestOptions) =>
      productRequest<{discarded: true}>(`${projectBase(id)}/publication/draft?draft_id=${encodeURIComponent(draftId)}`,
        {method: 'DELETE'}, options),
    publishProject: (projectId: string, options: RequestOptions, reviewed?: string | ReleaseReview) => productRequest<PublishedGraph>(`${projectBase(projectId)}/publish`, {
      method: 'POST',
      body: JSON.stringify({
        publication_mode: 'production',
        ...(typeof reviewed === 'string' ? { expected_draft_sha256: reviewed } : reviewed),
      }),
    }, options),
    getPublication: (projectId: string, options: RequestOptions) => readProduct<PublishedGraph>(`${projectBase(projectId)}/publication`, options, '已发布流程'),
    reopenProject: (projectId: string, options: RequestOptions) => productRequest<FullProjectInfo>(`${projectBase(projectId)}/reopen`, { method: 'POST' }, options),
    lineageResources: (id: string, options: RequestOptions, signal: AbortSignal) =>
      readProduct<{ items: ExecutionResource[] }>(`${projectBase(id)}/lineage/resources`, options, '资源血缘', signal),
    lineageRuns: (id: string, options: RequestOptions, cursor: string | null = null, signal?: AbortSignal) => {
      const params = new URLSearchParams({limit: '25', ...(cursor ? {cursor} : {})});
      return readProduct<LineageRunPage>(`${projectBase(id)}/lineage/runs?${params}`, options, '轮次目录', signal);
    },
    lineageRun: (id: string, runId: string, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<LineageRunDetail>(`${projectBase(id)}/lineage/runs/${encodeURIComponent(runId)}`, options, '轮次归档', signal),
    listGraphRuns: (projectId: string, options: RequestOptions, signal?: AbortSignal) => readProduct<GraphRun[]>(graphRunBase(projectId), options, '运行历史', signal),
    startGraphRun: (projectId: string, requestId: string, inputs: Record<string, unknown>, options: RequestOptions) => productRequest<GraphRun>(graphRunBase(projectId), {
      method: 'POST',
      body: JSON.stringify({ request_id: requestId, inputs }),
    }, options),
    startDebugGraphRun: (projectId: string, requestId: string, inputs: Record<string, unknown>, reviewed: ReviewedRuntimeContract & DebugSettings, options: RequestOptions) => productRequest<GraphRun>(`${graphRunBase(projectId)}/debug`, {
      method: 'POST',
      body: JSON.stringify({ request_id: requestId, inputs, ...reviewed }),
    }, options),
    getGraphRun: (projectId: string, runId: string, options: RequestOptions) => readProduct<GraphRunDetail>(graphRunBase(projectId, runId), options, '运行详情'),
    requestGraphRepair: (projectId: string, runId: string, options: RequestOptions, reviseInvalidProposal = false) => productRequest<unknown>(`${graphRunBase(projectId, runId)}/repair`, {
      method: 'POST',
      body: reviseInvalidProposal ? JSON.stringify({ revise_invalid_proposal: true }) : undefined,
    }, options),
    getGraphRepairProposal: (projectId: string, runId: string, options: RequestOptions) => readProduct<GraphRepairProposal | null>(`${graphRunBase(projectId, runId)}/repair/proposal`, options, '修复提案'),
    startGraphRepairDebug: (projectId: string, runId: string, proposalDigest: string, options: RequestOptions) => productRequest<GraphRun>(`${graphRunBase(projectId, runId)}/repair/debug`, {
      method: 'POST', body: JSON.stringify({ expected_proposal_sha256: proposalDigest }),
    }, options),
    advanceGraphRun: (projectId: string, runId: string, options: RequestOptions) => productRequest<GraphRun>(`${graphRunBase(projectId, runId)}/advance`, { method: 'POST' }, options),
    pauseGraphRun: (projectId: string, runId: string, options: RequestOptions) => productRequest<GraphRun>(`${graphRunBase(projectId, runId)}/pause`, { method: 'POST' }, options),
    resumeGraphRun: (projectId: string, runId: string, options: RequestOptions) => productRequest<GraphRun>(`${graphRunBase(projectId, runId)}/resume`, { method: 'POST' }, options),
    retryGraphRun: (projectId: string, runId: string, inputs: Record<string, unknown> | undefined, options: RequestOptions) => productRequest<GraphRun>(`${graphRunBase(projectId, runId)}/retry`, {
      method: 'POST',
      body: JSON.stringify({ inputs }),
    }, options),
    cancelGraphRun: (projectId: string, runId: string, options: RequestOptions) => productRequest<GraphRun>(`${graphRunBase(projectId, runId)}/cancel`, { method: 'POST' }, options),
    inputHtml: (id: string, requestId: string, options: RequestOptions, questionId?: string) => productRequest<{html: string}>(`${base}/${encodeURIComponent(id)}/pending-inputs/${encodeURIComponent(requestId)}/html${questionId ? `?question_id=${encodeURIComponent(questionId)}` : ''}`, {}, options),
    inputMedia: (id: string, requestId: string, contentIndex: number, imageIndex: number, options: RequestOptions) => productRequest<{url: string}>(`${base}/${encodeURIComponent(id)}/pending-inputs/${encodeURIComponent(requestId)}/media/${contentIndex}/${imageIndex}`, {}, options),
    dashboard: (id: string, query: DashboardQuery, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<DashboardView>(`${projectBase(id)}/observations/dashboard?${dashboardQueryString(query)}`, options, '阶段看板', signal),
    requestDashboardAuthoring: (id: string, query: DashboardQuery, direction: string, requestId: string, options: RequestOptions) =>
      productRequest<DashboardAuthoringJob>(`${projectBase(id)}/observations/dashboard-authoring`, {
        method: 'POST', body: JSON.stringify({...query, direction, request_id: requestId}),
      }, options),
    dashboardAuthoringJob: (id: string, jobId: string, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<DashboardAuthoringJob>(`${projectBase(id)}/observations/dashboard-authoring/${encodeURIComponent(jobId)}`, options, '展示调整进度', signal),
    dashboardState: (id: string, query: DashboardQuery, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<{context: DashboardContext}>(`${projectBase(id)}/observations/dashboard-state?${dashboardQueryString(query)}`, options, '节点状态', signal),
    dashboardSeries: (id: string, query: DashboardQuery, metrics: {keys?: string[]; cursor?: string; limit?: number}, options: RequestOptions, signal?: AbortSignal) => {
      const params = new URLSearchParams(dashboardQueryString(query));
      for (const key of metrics.keys ?? []) params.append('keys', key);
      if (metrics.cursor) params.set('cursor', metrics.cursor);
      params.set('limit', String(metrics.limit ?? 1000));
      return productRequest<SeriesPage>(`${projectBase(id)}/observations/dashboard-series?${params}`, {signal, cache:'no-store'}, options);
    },
    dashboardReport: (id: string, query: DashboardQuery, options: RequestOptions, signal?: AbortSignal) =>
      readProduct<unknown>(`${projectBase(id)}/observations/dashboard-report?${dashboardQueryString(query)}`, options, '阶段报告', signal),
    observations: (id: string, options: RequestOptions, signal?: AbortSignal, planSequence?: number) => productRequest<ObservationOverview>(`${BACKEND_URL}${PROJECTS_PATH}/${encodeURIComponent(id)}/observations/overview${planSequence === undefined ? "" : `?plan_sequence=${planSequence}`}`, { signal, cache: 'no-store' }, options),
    retryArtifactDelivery: (id: string, nodeId: string, options: RequestOptions, reportVersionId?: string) =>
      productRequest<{ status: 'accepted'; report_version_id?: string }>(`${BACKEND_URL}${PROJECTS_PATH}/${encodeURIComponent(id)}/observations/retry-artifact-delivery`, {
        method: 'POST', body: JSON.stringify({ project_node_id: nodeId, report_version_id: reportVersionId }),
      }, options),
    observationReport: (id: string, query: ObservationReportQuery, options: RequestOptions, signal?: AbortSignal) => {
      const params = new URLSearchParams({ project_node_id: query.project_node_id });
      if (query.graph_run_id) params.set('graph_run_id', query.graph_run_id);
      if (query.analysis_job_id) params.set('analysis_job_id', query.analysis_job_id);
      if (query.report_version_id) params.set('report_version_id', query.report_version_id);
      return productRequest<ObservationReportDetails>(`${BACKEND_URL}${PROJECTS_PATH}/${encodeURIComponent(id)}/observations/report-details?${params}`, { signal, cache: 'no-store' }, options);
    },
    analysisReportUrl,
    observationAnalysisReport: (projectId: string, nodeId: string, reportId: string, options: RequestOptions, signal?: AbortSignal) =>
      productRequest<{filename: string; text: string; task_source_text?: string; task_source_markdown?: string}>(analysisReportUrl(projectId, nodeId, reportId), {signal, cache: 'no-store'}, options),
    trainingSeries: (id: string, query: SeriesQuery, options: RequestOptions, signal?: AbortSignal) => {
      const params = new URLSearchParams({ project_node_id: query.project_node_id, run_id: query.run_id, limit: String(query.limit ?? 1000) });
      if (query.graph_run_id) params.set('graph_run_id', query.graph_run_id);
      for (const key of query.keys ?? []) params.append('keys', key);
      if (query.cursor) params.set('cursor', query.cursor);
      return productRequest<SeriesPage>(`${BACKEND_URL}${PROJECTS_PATH}/${encodeURIComponent(id)}/observations/series?${params}`, { signal, cache: 'no-store' }, options);
    },
    eventsUrl: (id: string, afterSeq: number) => `${base}/${encodeURIComponent(id)}/events?afterSeq=${afterSeq}`,
  };
}

export type ProductClient = ReturnType<typeof createProductClient>;

export function createEchoMindChatClient(path: string) {
  const chatUrl = (id: string) => `${BACKEND_URL}${path}/${encodeURIComponent(id)}/chat`;
  return {
    open: (id: string, options: RequestOptions) => productRequest<ConversationSnapshot>(chatUrl(id), {
      method: 'POST',
      body: JSON.stringify({}),
    }, options),
    snapshot: (id: string, options: RequestOptions, signal?: AbortSignal) => readProduct<ConversationSnapshot | null>(`${chatUrl(id)}/snapshot`, options, '聊天记录', signal),
    reportFile: (id: string, report: string, file: string, options: RequestOptions, signal?: AbortSignal) => productRequest<{url: string}>(
      `${chatUrl(id)}/reports/${encodeURIComponent(report)}/files/${encodeURIComponent(file)}/preview`, {signal, cache: 'no-store'}, options,
    ),
    report: (id: string, artifactId: string, options: RequestOptions, signal?: AbortSignal) => productRequest<{text: string}>(
      `${chatUrl(id)}/reports/${encodeURIComponent(artifactId)}`, { signal, cache: 'no-store' }, options,
    ),
    command: (id: string, command: Record<string, unknown>, options: RequestOptions) => sendCommand(`${chatUrl(id)}/commands`, command, options),
    recovery: (id: string, action: Record<string, unknown>, options: RequestOptions) => productRequest(`${chatUrl(id)}/recovery`, { method: 'POST', body: JSON.stringify(action) }, options),
    eventsUrl: (id: string, afterSeq: number) => `${chatUrl(id)}/events?afterSeq=${afterSeq}`,
  };
}

export type EchoMindChatClient = ReturnType<typeof createEchoMindChatClient>;
