export interface PlanResource { id: string; name: string; uri?: string | null; storage_path?: string | null; model_registry_id?: string | null; description: string }
export interface ExperimentStage { id: string; kind?: string | null; name: string; description: string; enabled: boolean; placeholder: boolean }
export interface PlanInput { name: string; resource_id: string | null; task_id: string | null; output_name: string | null }
export interface PlanOutput {
  name: string;
  description: string;
  kind?: 'dataset' | 'annotation' | 'code' | 'workflow' | 'config' | 'model' | 'evaluation' | 'trajectory' | 'report' | null;
}
export interface ExperimentTask {
  validated_workflow_sha256?: string | null;
  grpo_zero_signal_steps?: number | null;
  training_data?: {splits: Record<string, string>; train_fields: Record<string, string>; message_media?: 'inline' | 'top_level'; collator_entry?: string | null; allow_train_oversampling?: boolean; split_unit: string} | null;
  kind?: string | null;
  id: string; stage_id: string; name: string; description: string;
  inputs: PlanInput[]; outputs: PlanOutput[];
  completion_conditions: { kind: string; description: string }[];
}
export interface WorkflowContext {
  goal: string;
  constraints: string[];
  resources: PlanResource[];
  stages: ExperimentStage[];
  tasks?: ExperimentTask[];
  edges: { source: string; target: string }[];
  conclusions: string[];
  next_steps: string[];
  blockers: string[];
  status: 'active' | 'completed';
}
