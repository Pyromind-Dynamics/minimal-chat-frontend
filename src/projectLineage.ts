import type { ObservationReportDetails, PanelConfig } from './observationsContract';
import type { GraphRunStatus, SampleBatchReceipt, StageRun, TrainingPlan, TrainingStrategy } from './echomindRuntime';

export interface LineageRun {
  run_id: string;
  round_no: number;
  release_id: string;
  execution_mode: string;
  training_strategy?: TrainingStrategy;
  training_plans?: Record<string, TrainingPlan>;
  status: GraphRunStatus;
  created_at: string;
  source_batch_id: string | null;
  source_tracer_resource_id?: string | null;
  archive_status: string;
}

export interface LineageRunPage {
  items: LineageRun[];
  next_cursor: string | null;
  production_release_id: string | null;
}

export interface LineageAsset {
  role: string;
  uri: string;
  preservation: string;
  archive_uri?: string | null;
  sha256?: string | null;
  missing_reason?: string | null;
}

export interface LineageAttempt {
  stage_run_id: string;
  attempt: number;
  status: StageRun['status'];
  task_ids: string[];
  inputs: string[];
  tasks?: {task_run_id: string; task_id?: string | null; status?: string; prepared_status: string; prepared_path: string}[];
  input_bindings?: {port: string; kind: string; producer_node_id?: string; producer_stage_run_id?: string; producer_port?: string; uri?: string}[];
  outputs: LineageAsset[];
}

export interface LineageRunDetail {
  training_panels?: PanelConfig[];
  training_config_version?: string | null;
  observation_reports?: Record<string, Pick<ObservationReportDetails, 'metrics' | 'files' | 'summaries' | 'issues' | 'checks'>>;
  sample_batch?: SampleBatchReceipt | null;
  tracer_batch?: {batch_index: number; status: string; released_at?: string | null} | null;
  run: LineageRun;
  nodes: {
    node_id: string;
    node_type: string;
    title?: string;
    bindings?: Record<string, {kind: string; node_id?: string; port?: string; name?: string}>;
    attempts: LineageAttempt[];
  }[];
  report_candidate_id: string | null;
  report_provider?: 'pyromind.platform.evaluation' | null;
  archive_uri: string | null;
  restore_status?: string;
  report_status?: string | null;
  restore_capabilities?: {outputs_registered: number; outputs_retrievable: number; replay_verified: boolean};
  report_metrics?: Record<string, number>;
  training_base_uri?: string | null;
  evaluation_dataset_uri?: string | null;
  model_uri?: string | null;
  issues: string[];
}

export function mergeRunPages(pages: LineageRunPage[]): LineageRun[] {
  const unique = new Map<string, LineageRun>();
  for (const page of pages) {
    for (const run of page.items) {
      if (run.execution_mode === 'published' && !unique.has(run.run_id)) unique.set(run.run_id, run);
    }
  }
  return [...unique.values()];
}
