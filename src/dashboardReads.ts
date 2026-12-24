import type { RequestOptions } from './api';
import { dashboardQueryString, type DashboardContext, type DashboardQuery, type DashboardView } from './dashboardContract.ts';
import { createObservationReads } from './observationReads.ts';
import type { SeriesPage } from './observationsContract';
import type { ProductClient } from './productClient';

export interface DashboardTarget {
  client: ProductClient;
  projectId: string;
  options: RequestOptions;
  query: DashboardQuery;
  revision?: string;
  releaseId?: string;
}

const views = createObservationReads<DashboardView>(60_000);
type ReportData = {
  documents?: unknown[];
  documents_unavailable?: {code?: string}[];
  projections?: {preservation?: string}[];
};

export function missingSourceWithReceipt(value: unknown) {
  const data = (value as {data?: ReportData})?.data;
  return !!data?.documents_unavailable?.some(item => item.code === 'report_source_missing') &&
    !!data.projections?.some(item => item.preservation === 'derived');
}

const reports = createObservationReads<unknown>(60_000, value => {
  const data = (value as {data?: ReportData})?.data;
  return missingSourceWithReceipt(value) || (Array.isArray(data?.documents) &&
    data.documents.length > 0 && !data.documents_unavailable?.length);
});
const pages = createObservationReads<SeriesPage>(20_000, page =>
  !page.gap && !page.truncated && !!page.points.length && page.observation_status === 'available');
const states = createObservationReads<{context: DashboardContext}>();
const received = new WeakMap<DashboardView, number>();

function ended(context: DashboardContext) {
  return ['completed', 'succeeded', 'failed', 'canceled', 'cancelled', 'stopped', 'aborted', 'timed_out'].includes(context.execution_status);
}

function stableView(view: DashboardView) {
  const c = view.context;
  return c.phase === 'flywheel' && c.release_id && c.stage_run_id && ended(c) &&
    (c.stage_type === 'train' || c.report_ready);
}

export function recentContext(view: DashboardView) {
  const time = received.get(view);
  return time !== undefined && (stableView(view) || Date.now() - time < 1500);
}

function viewKey({projectId, query, revision, releaseId}: DashboardTarget) {
  return JSON.stringify([projectId, dashboardQueryString(query), releaseId, revision]);
}

export function cachedDashboard(target: DashboardTarget) {
  const view = views.peek(target.options, viewKey(target));
  if (view?.template && recentContext(view)) return view;
}

export function loadDashboard(target: DashboardTarget, signal?: AbortSignal, force = false) {
  const {client, projectId, options, query, releaseId} = target;
  signal?.throwIfAborted();
  const cached = !force && cachedDashboard(target);
  if (cached) return Promise.resolve(cached);
  return views.read(options, viewKey(target), async request => {
    const view = await client.dashboard(projectId, query, options, request);
    const c = view.context;
    if (c.project_id !== projectId || c.phase !== (query.graph_run_id ? 'flywheel' : 'research') ||
      (releaseId && c.release_id !== releaseId) || (view.template && view.template.project_node_id !== query.project_node_id) ||
      (Object.keys(query) as (keyof DashboardQuery)[]).some(key => query[key] && c[key] !== query[key])) {
      throw new Error('看板执行归属不一致。');
    }
    received.set(view, Date.now());
    return view;
  }, signal);
}

export function boundDashboardReads(target: DashboardTarget, c: DashboardContext, templateId?: string) {
  const {client, projectId, query, options} = target;
  const key = JSON.stringify([viewKey(target), c.conversation_id, c.plan_sequence, c.config_version,
    c.release_id, c.evaluation_run_id, templateId, c.task_id, c.execution_status, c.report_ready]);
  let firstReport = true;
  let firstSeries = true;
  return {
    state: (signal: AbortSignal) => states.read(options, key,
      request => client.dashboardState(projectId, query, options, request), signal),
    report(signal: AbortSignal) {
      const cached = firstReport && ended(c) && c.report_ready && (c.candidate_id || c.report_version_id || c.stage_run_id || c.analysis_job_id)
        ? reports.peek(options, key) : null;
      firstReport = false;
      if (cached) return Promise.resolve(cached);
      return reports.read(options, key, request => client.dashboardReport(projectId, query, options, request), signal);
    },
    series(keys: string[], cursor: string | undefined, limit: number, signal: AbortSignal) {
      const pageKey = JSON.stringify([key, keys, cursor, limit]);
      const cached = firstSeries && ended(c) && !cursor ? pages.peek(options, pageKey) : undefined;
      firstSeries = false;
      if (cached) return Promise.resolve(cached);
      return pages.read(options, pageKey, request => client.dashboardSeries(projectId, query, {keys, cursor, limit}, options, request), signal);
    },
  };
}
