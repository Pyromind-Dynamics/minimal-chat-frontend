import type { ConsolidationGeneration, ConsolidationJob, ConsolidationStage } from './echomindRuntime';
import type { ConversationSnapshot } from './types';

type ExternalTask = NonNullable<ConversationSnapshot['external_tasks']>[number];
export const CONSOLIDATION_STAGES = ['dataset', 'train', 'eval'] as const;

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
