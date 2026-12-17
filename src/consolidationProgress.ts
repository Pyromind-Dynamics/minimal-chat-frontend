import type { ConsolidationGeneration, ConsolidationJob, ConsolidationReview, ConsolidationStage, ConsolidationTaskIds } from './echomindRuntime';
import type { ConversationSnapshot } from './types';

type ExternalTask = NonNullable<ConversationSnapshot['external_tasks']>[number];
export const CONSOLIDATION_STAGES = ['dataset', 'train', 'eval'] as const;

export function completedSelection(snapshot?: ConversationSnapshot) {
  if (!snapshot?.project?.plan_sequence) return;
  const project = snapshot.project;
  if (project.conversation_id !== snapshot.conversation_id) return;
  const {plan, project_id, plan_sequence} = project;
  const runs = (snapshot.experiment_executions ?? []).filter(run => run.project_id === project_id &&
    run.plan_sequence === plan_sequence && run.role_id === 'main' && run.plan_attempt);
  const latest = runs.filter(run => !runs.some(other => other.task_id === run.task_id && other.plan_attempt! > run.plan_attempt!));
  function unique(kind: string) {
    const candidates = latest.filter(run =>
      plan.stages.some(stage => stage.id === run.stage_id && stage.enabled && !stage.placeholder && stage.kind === kind) &&
      plan.tasks?.some(task => task.id === run.task_id && task.stage_id === run.stage_id) &&
      (kind === 'eval' ? !!run.metrics?.checkpoint_comparison : !!run.platform_task_id));
    return candidates.length === 1 && candidates[0].state === 'succeeded' ? candidates[0] : undefined;
  }
  const dataset = unique('dataset'), train = unique('train'), selection = unique('eval');
  if (!dataset?.platform_task_id || !train?.platform_task_id || dataset.platform_task_id === train.platform_task_id ||
    selection?.report_state !== 'ready') return;
  const dependsOn = (taskId: string, upstream: string) =>
    plan.tasks?.find(task => task.id === taskId)?.inputs?.some(input => input.task_id === upstream);
  if (!dependsOn(train.task_id, dataset.task_id) || !dependsOn(selection.task_id, train.task_id)) return;
  const comparison = selection.metrics?.checkpoint_comparison;
  if (!comparison || typeof comparison !== 'object' ||
    !('selected_step' in comparison) || typeof comparison.selected_step !== 'number' ||
    !('selected_model' in comparison) || typeof comparison.selected_model !== 'string' || !comparison.selected_model) return;
  return {
    projectId: project_id, conversationId: project.conversation_id, plan: plan_sequence,
    dataset: dataset.platform_task_id, train: train.platform_task_id, trainingTask: train.task_id,
    attempt: train.plan_attempt, selectionTask: selection.task_id, step: comparison.selected_step, model: comparison.selected_model,
  };
}

export type CompletedSelection = NonNullable<ReturnType<typeof completedSelection>>;

export function matchesSelection(selection: CompletedSelection, review: ConsolidationReview) {
  const {project_id, evidence} = review.context;
  const native = evidence.eval.native_evaluation;
  return project_id?.replaceAll('-', '') === selection.projectId.replaceAll('-', '') &&
    evidence.conversation_id === selection.conversationId &&
    evidence.dataset.task_id === selection.dataset && evidence.train.task_id === selection.train &&
    evidence.eval.source === 'checkpoint_evaluation' && native?.config.kind === 'checkpoint' &&
    native.project_id === selection.projectId && native.conversation_id === selection.conversationId &&
    native.plan_sequence === selection.plan && native.training_task_id === selection.trainingTask &&
    native.training_attempt === selection.attempt && native.task_id === selection.selectionTask &&
    native.config.step === selection.step && native.model_uri === selection.model &&
    native.run_id > 0 && String(native.run_id) === evidence.eval.task_id;
}

export function canApplyConsolidation(review: ConsolidationReview | null | undefined): boolean {
  return !!review?.draft && !!review.proposal_sha256 && !review.issue && !review.blockers?.length
    && CONSOLIDATION_STAGES.every(stage => review.stages?.some(row => row.stage === stage && row.status === 'ready'));
}

export function restoreConsolidationRequest(serialized: string | null): {
  taskIds: ConsolidationTaskIds; reviewOnly: true; followServingModel?: boolean;
} | null {
  try {
    const saved = JSON.parse(serialized ?? 'null');
    if (!saved || typeof saved.reviewOnly !== 'boolean' || !saved.taskIds
      || typeof saved.taskIds !== 'object' || Array.isArray(saved.taskIds)
      || (saved.followServingModel !== undefined && typeof saved.followServingModel !== 'boolean')
      || !Object.entries(saved.taskIds).every(([stage, id]) => CONSOLIDATION_STAGES.some(name => name === stage) && typeof id === 'string')) return null;
    return {taskIds: saved.taskIds, reviewOnly: true,
      ...(saved.followServingModel === undefined ? {} : {followServingModel: saved.followServingModel})};
  } catch {
    return null;
  }
}

export function consolidationRequestMode(reviewOnly: boolean, serverManaged: boolean | null, disabled: boolean) {
  if (reviewOnly) return 'review';
  if (disabled || serverManaged === null) return null;
  return serverManaged ? 'background' : 'generate';
}

export function repairStage(job: ConsolidationJob | null, repair: ConsolidationGeneration['repair']): ConsolidationStage | undefined {
  if (!job) return repair?.stage;
  if (job.status === 'ready') return;
  const commandStage = /^consolidation-[a-f0-9]{64}-(dataset|train|eval)-/.exec(job.repair_command_id ?? '')?.[1];
  return CONSOLIDATION_STAGES.find(stage => stage === (commandStage ?? job.stage_id));
}

export function repairPlatformTasks(tasks: ExternalTask[] | undefined, commandId: string | null | undefined): ExternalTask[] {
  if (!commandId || !tasks?.length) return [];
  const byId = new Map(tasks.map(task => [task.task_id, task]));
  return tasks.filter(task => {
    let runId = task.run_id;
    const seen = new Set<string>();
    while (runId && !seen.has(runId)) {
      if (runId === commandId) return true;
      seen.add(runId);
      const parent = /^callback:(\d+):/.exec(runId)?.[1];
      runId = parent ? byId.get(parent)?.run_id : undefined;
    }
    return false;
  });
}
