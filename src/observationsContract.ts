export type ObservationStatus = 'available' | 'unavailable' | 'not_configured' | 'forbidden';
export interface MetricConfig {
  key: string; title: string; unit: string;
  axis: 'log_step' | 'training_step' | 'time'; axis_key: string | null;
}
export interface PanelConfig {
  project_node_id: string; training_type: string; metrics: MetricConfig[];
  platform_node_id: string | null;
}
export interface ObservationMetricGroup {
  title: string; labels: Record<string, string>;
}
export type ObservationDetailBlock =
  | { type: 'select'; label: string; min_options?: 1 | 2 }
  | { type: 'metrics'; source: 'report' | 'analysis'; groups?: ObservationMetricGroup[]; empty_message?: string | null }
  | { type: 'status'; source: 'report' | 'analysis'; subject: string; loading_message?: string | null; unavailable_message?: string | null }
  | { type: 'dataset_files'; empty_message: string }
  | { type: 'summary' | 'findings' | 'artifacts' | 'analysis_version' | 'training_curves' };
export interface ObservationDetailSection {
  id: string; label: string; selection: 'report_version' | 'analysis_version' | 'task_id';
  blocks: ObservationDetailBlock[];
}
export interface ObservationDetailForm {
  project_node_id: string; sections: ObservationDetailSection[];
}
export interface ObservationsConfig {
  schema_version: 1; panels: PanelConfig[];
  detail_forms?: { schema_version: number; forms: ObservationDetailForm[] } | null;
}
export interface RunBinding {
  project_node_id: string; run_id: string; task_id: string;
  business_status: string; platform_node_id: string | null;
}
export interface StageAnalysis {
  job_id: string;
  stage_id: string;
  plan_sequence: number;
  run_ids: string[];
  status: 'queued' | 'ready' | 'failed';
  report_ids?: string[];
  report_version_id: string | null;
  result: {
    summary: string;
    findings: string[];
    metrics: { label: string; value: number; unit: MetricConfig['unit'] }[];
    artifacts: { artifact_id: string; name: string; kind: string; storage_ref: string }[];
  } | null;
}
export interface PlatformEvaluationAttempt {
  id: string; kind: 'baseline' | 'checkpoint' | 'test'; step: number | null;
  attempt: number; status: string; model: string; dataset: string;
  metrics: Array<{ index: number; name?: string; eval: Record<string, unknown> }>;
  run_id: number | string | null; platform_url: string | null; report_path: string | null; error: string | null;
  training_run_id?: string;
  submission_blocker?: string | null;
  phase?: string | null;
  pilot_step?: number | null;
  scoring_verified?: boolean;
}
export interface CheckpointProgress {
  training_run: string;
  stage: string;
  step: number | null;
  attempt: number;
  phase: 'preflight' | 'merge' | 'pilot' | 'capacity' | 'submission' | 'execution' | 'verified' | 'publish';
  status: 'running' | 'waiting' | 'completed' | 'failed';
  started_at: number;
  ended_at?: number | null;
  reason?: string | null;
  pilot_step?: number | null;
  run_id?: number | null;
  execution_breakdown_ms?: {
    submit_to_worker: number;
    inference: number;
    worker_other: number;
    worker_end_to_completion_observed: number;
    finish_to_observed?: number;
  };
  platform_timings_ms?: {
    task: number;
    created_to_start?: number;
    start_to_node_18?: number;
    node_18?: number;
    node_18_to_10?: number;
    node_10?: number;
    node_10_to_finish?: number;
  };
}
export interface ObservationNode {
  evaluation_attempts?: PlatformEvaluationAttempt[];
  evaluation_progress?: CheckpointProgress[];
  id: string; title: string; type: string; business_status: string; current_run_ids: string[];
  report_version_ids?: string[];
  analysis_report_version_ids?: string[];
  historical_report_version_ids?: string[];
  execution_complete?: boolean;
  delivery_status?: 'pending' | 'registering' | 'failed';
  delivery_error?: string;
  delivery_error_field?: string;
}
export interface ObservationOverview {
  schema_version: 1; project_id: string; config_version: string; record_version: string;
  config: ObservationsConfig; plan_sequence: number | null;
  nodes: ObservationNode[];
  bindings: RunBinding[]; available_runs: RunBinding[];
  stage_analyses: StageAnalysis[];
  observed_at: string;
}
export interface ObservationDatasetFile {
  name: string; path: string; size_bytes: number | null; sample_count: number | null;
  distributions: Record<string, Record<string, number>>;
}
export interface ObservationReportIssue {
  field: string;
  code: 'invalid_metric' | 'invalid_count' | 'invalid_file' | 'invalid_check' | 'truncated' | 'unreadable_report' | 'invalid_report';
}
export interface ObservationReportDetails {
  graph_run_id?: string;
  project_id: string; project_node_id: string; report_version_ids: string[];
  primary_metric?: string;
  metrics: NonNullable<StageAnalysis['result']>['metrics'];
  files: ObservationDatasetFile[];
  summaries?: string[];
  checks?: Record<string, boolean>;
  issues?: ObservationReportIssue[];
}
export interface ObservationReportQuery {
  graph_run_id?: string;
  project_node_id: string; analysis_job_id?: string; report_version_id?: string;
}
export interface MetricPoint {
  key: string; value: number; unit: string; source_point_id: string; source_run_id: string;
  log_step: number; training_step: number | null; epoch?: number | null; time: number | null;
}
export interface TrainingProgress {
  current_step: number; total_steps: number | null; source: 'trainer_state' | 'task_log';
}
export interface SeriesPage {
  graph_run_id?: string;
  project_id: string; project_node_id: string; run_id: string; config_version: string;
  progress?: TrainingProgress;
  points: MetricPoint[]; next_cursor: string | null; truncated: boolean; gap: boolean;
  observation_status: ObservationStatus; analysis_status: 'not_requested';
  observed_at: string; message: string | null;
  ignored_keys?: string[];
}
export interface SeriesQuery {
  graph_run_id?: string;
  project_node_id: string; run_id: string; keys?: string[]; cursor?: string; limit?: number;
}
