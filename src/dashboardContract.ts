import type { MetricConfig } from './observationsContract';

export interface DashboardQuery {
  project_node_id: string;
  run_id?: string;
  report_version_id?: string;
  analysis_job_id?: string;
  graph_run_id?: string;
  stage_run_id?: string;
  candidate_id?: string;
}

export interface DashboardContext extends Omit<DashboardQuery, 'candidate_id'> {
  project_id: string;
  phase: 'research' | 'flywheel';
  stage_type: string;
  conversation_id: string;
  task_id?: string | null;
  release_id?: string | null;
  plan_sequence?: number | null;
  config_version: string;
  metrics: MetricConfig[];
  capabilities: string[];
  execution_status: string;
  delivery_status?: string | null;
  report_ready: boolean;
  candidate_id?: string | null;
  evaluation_run_id?: string | null;
}

export interface DashboardTemplate {
  id: string;
  project_node_id: string;
  sdk_version: 'rsi-html-v1';
  html: string;
  sha256: string;
}

export interface DashboardView {
  schema_version: 1;
  context: DashboardContext;
  template: DashboardTemplate | null;
  catalog: Record<string, unknown>;
  unavailable_reason?: string | null;
}

export interface DashboardAuthoringJob {
  job_id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'superseded';
  template_id: string | null;
  error_code: string | null;
  presentation_issues?: string[];
}

export function dashboardQueryString(query: DashboardQuery): string {
  const params = new URLSearchParams();
  for (const key of ['project_node_id', 'run_id', 'report_version_id', 'analysis_job_id', 'graph_run_id', 'stage_run_id', 'candidate_id'] as const) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  return params.toString();
}

export function sameDashboardScope(expected: DashboardContext, actual: DashboardContext): boolean {
  const metrics = (context: DashboardContext) => context.metrics.map(metric => [metric.key, metric.title, metric.unit, metric.axis, metric.axis_key]);
  return JSON.stringify(metrics(expected)) === JSON.stringify(metrics(actual)) &&
    ['project_id', 'project_node_id', 'phase', 'config_version', 'release_id', 'plan_sequence', 'run_id', 'graph_run_id', 'stage_run_id', 'report_version_id', 'analysis_job_id', 'candidate_id', 'evaluation_run_id']
    .every(key => (expected[key as keyof DashboardContext] ?? null) === (actual[key as keyof DashboardContext] ?? null));
}

export function requiresStandardTrainingDetails(view: DashboardView): boolean {
  if (view.context.stage_type !== 'train' || !view.template) return false;
  const presentation = view.catalog.presentation as {current_template?: {presentation_issues?: unknown}} | undefined;
  const issues = presentation?.current_template?.presentation_issues;
  return Array.isArray(issues) && issues.some(issue => typeof issue === 'string' &&
    issue.startsWith('train_metrics_reader_not_detected:'));
}
