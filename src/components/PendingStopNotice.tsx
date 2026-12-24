import { cancellationPending, isRecord, type GraphRun, type GraphRunDetail } from '../echomindRuntime';

function pendingTasks(run: GraphRun, detail?: GraphRunDetail) {
  const facts = run.failure?.details;
  const tasks = new Map<string, boolean>();
  if (Array.isArray(facts?.pending_tasks)) {
    for (const item of facts.pending_tasks) {
      if (isRecord(item) && typeof item.task_id === 'string' && item.task_id.trim()) {
        tasks.set(item.task_id.trim(), item.reason === 'waiting');
      }
    }
  }
  if (tasks.size || !detail || detail.run.run_id !== run.run_id || detail.run.project_id !== run.project_id) return tasks;
  const stages = detail.stage_runs.filter(stage =>
    (!stage.graph_run_id || stage.graph_run_id === run.run_id)
    && (run.current_stage_ids.length ? run.current_stage_ids.includes(stage.run_id) : stage.node_id === facts?.node_id));
  for (const stage of stages) {
    if (stage.status === 'succeeded' || stage.status === 'canceled') continue;
    if (!run.current_stage_ids.length && stages.some(other => other.attempt > stage.attempt)) continue;
    const candidates = stage.task_runs.length ? stage.task_runs : detail.task_runs.filter(task => task.stage_run_id === stage.run_id);
    const active = candidates.filter(task => (!task.stage_run_id || task.stage_run_id === stage.run_id)
      && ['submitting', 'submitted', 'running', 'unknown'].includes(task.status));
    const latest = active.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (latest?.provider_run_id) tasks.set(latest.provider_run_id, false);
  }
  return tasks;
}

export function PendingStopNotice({run, detail}: {run: GraphRun; detail?: GraphRunDetail}) {
  if (!cancellationPending(run)) return null;
  const tasks = pendingTasks(run, detail);
  return <div role="status" aria-label="停止待确认" className="mt-3 space-y-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
    <strong>停止待确认</strong>
    {[...tasks].map(([id, waiting]) => <p key={id} className="break-words">
      平台任务 <strong>{id}</strong> · {waiting ? '停止请求已提交，正在等待平台确认最终状态。' : '暂时无法确认停止结果。'}
    </p>)}
    <p>平台尚未确认所有任务都已停止。请核对任务状态后重试停止。</p>
  </div>;
}
