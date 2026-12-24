import { trainingPlanSummary, type GraphRun } from '../echomindRuntime';

export function TrainingPlanRows({run}: {run: Pick<GraphRun, 'training_plans'>}) {
  return Object.entries(run.training_plans ?? {}).map(([nodeId, plan]) =>
    <p key={nodeId} className="mt-1 break-words text-xs text-slate-600">{nodeId} · {trainingPlanSummary(plan)}</p>);
}
