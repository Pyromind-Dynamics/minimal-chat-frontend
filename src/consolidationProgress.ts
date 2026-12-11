import type { ConsolidationGeneration, ConsolidationJob, ConsolidationReview, ConsolidationStage, ConsolidationTaskIds } from './echomindRuntime';
import type { ConversationSnapshot } from './types';

type ExternalTask = NonNullable<ConversationSnapshot['external_tasks']>[number];
export const CONSOLIDATION_STAGES = ['dataset', 'train', 'eval'] as const;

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
