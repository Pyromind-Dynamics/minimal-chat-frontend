import type { PreparationBaseline } from './preparation';
import type { DashboardQuery } from './dashboardContract';
import type { LineageRunDetail } from './projectLineage';
import type { ObservationNode, RunBinding, StageAnalysis } from './observationsContract';

type Node = LineageRunDetail['nodes'][number];

export function baselineSelection(run: PreparationBaseline | undefined, historical: boolean, hasInit: boolean) {
  if (historical || hasInit || run?.status !== 'completed' || !run.run_id) return;
  return {
    query: {project_node_id: `baseline:${run.run_id}`},
    revision: JSON.stringify([run.run_id, run.scoring?.run_id, run.scoring?.status, run.scoring?.reward_manifest_sha256]),
  };
}

export function researchSelection(node: ObservationNode, bindings: RunBinding[], reports: StageAnalysis[], currentReport?: StageAnalysis, choice = '', historicalDatasetRuns?: string[]) {
  const runs = Array.from(new Map(bindings.map(binding => [binding.run_id, binding])).values());
  const reportIds = [...new Set([...(node.report_version_ids ?? []), ...(node.historical_report_version_ids ?? [])])];
  const choices = [
    ...runs.map(run => ({value:`run:${run.run_id}`, label:`任务 ${run.task_id}`, query:{run_id:run.run_id}})),
    ...reportIds.map(id => ({value:`report:${id}`, label:`报告 ${id}`, query:{report_version_id:id}})),
    ...reports.filter(report => report.status === 'ready').toReversed().map(report => ({value:`analysis:${report.job_id}`,
      label:`分析 ${report.report_version_id ?? report.job_id}`, query:{analysis_job_id:report.job_id}})),
  ];
  const preferred = node.type === 'train' && runs.length ? `run:${runs.at(-1)!.run_id}`
    : currentReport?.status === 'ready' ? `analysis:${currentReport.job_id}`
    : reportIds[0] ? `report:${reportIds[0]}` : choices[0]?.value ?? '';
  const selected = choices.find(item => item.value === (choice || preferred)) ?? choices.find(item => item.value === preferred);
  // A node-only request resolves to the active plan, even in a historical panel.
  if (!selected && historicalDatasetRuns && historicalDatasetRuns.length !== 1) {
    return {query: undefined, choices, selected};
  }
  const query: DashboardQuery = {project_node_id: node.id, ...selected?.query};
  if (!selected && historicalDatasetRuns) query.run_id = historicalDatasetRuns[0];
  return {query, choices, selected};
}

export function flywheelSelection(node: Node, detail: LineageRunDetail, choice = '') {
  const choices = node.attempts.flatMap<{value:string; label:string; attempt:Node['attempts'][number]; taskRunId:string | undefined}>(attempt => {
    const tasks = attempt.tasks?.filter(task => task.task_id) ?? [];
    return node.node_type === 'train' && tasks.length ? tasks.map(task => ({
      value:`${attempt.stage_run_id}:${task.task_run_id}`, label:`尝试 ${attempt.attempt} · Task ${task.task_id}`,
      attempt, taskRunId:task.task_run_id,
    })) : [{value:attempt.stage_run_id, label:`尝试 ${attempt.attempt}`, attempt, taskRunId:undefined}];
  });
  const selected = choices.find(item => item.value === choice) ?? choices.at(-1);
  const query: DashboardQuery = {project_node_id:node.node_id, graph_run_id:detail.run.run_id,
    stage_run_id:selected?.attempt.stage_run_id, run_id:selected?.taskRunId};
  const revision = JSON.stringify([selected?.attempt.status, detail.run.archive_status,
    node.node_type === 'train' ? null : [detail.report_status, detail.report_candidate_id]]);
  return {query, choices, selected, revision, releaseId: detail.run.release_id};
}
