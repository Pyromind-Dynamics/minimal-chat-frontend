import type { ChatEvent, ConversationSnapshot } from './types';

export const workflowLabels: Readonly<Record<string, string>> = {
  pending: '排队中', running: '运行中', waiting: '等待处理',
  succeeded: '已完成', failed: '失败', stopped: '已停止', terminated: '已终止',
};

export function visibleWorkflows(snapshot: ConversationSnapshot | null) {
  if (!snapshot || snapshot.capabilities.read_only) return { workflows: [], waitingForWorkflow: false };
  const project = snapshot.project;
  const outdated = new Set<string>();
  for (const run of snapshot.experiment_executions ?? []) {
    if (!project || (run.project_id === project.project_id && (run.plan_sequence == null || run.plan_sequence === project.plan_sequence))) continue;
    if (run.platform_task_id) outdated.add(run.platform_task_id);
    for (const id of run.platform_task_ids ?? []) outdated.add(id);
  }
  const tasks = (snapshot.external_tasks ?? []).filter(task => {
    if (['historical_experience', 'echomind_debug_repair', 'echomind_resource_repair'].includes(task.kind ?? '')) return false;
    const ref = task.correlation?.execution;
    if (ref && project && (ref.project_id !== project.project_id || ref.plan_sequence !== project.plan_sequence)) return false;
    if (!ref && outdated.has(task.task_id)) return false;
    return Object.hasOwn(workflowLabels, task.status);
  });
  const active = tasks.filter(task => ['pending', 'running', 'waiting'].includes(task.status));
  return { workflows: project ? tasks : active.length ? active : tasks.slice(-1), waitingForWorkflow: active.length > 0 };
}

export type WorkflowTask = NonNullable<ConversationSnapshot['external_tasks']>[number];

export function workflowReceiptId(name: string, details: unknown): string | undefined {
  if (!['submit_workflow', 'df_submit_evaluation', 'df_submit_pipeline'].includes(name)
      || !details || typeof details !== 'object' || !('task_id' in details)) return;
  const id = details.task_id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined;
}

// Direct tool calls carry an exact Studio receipt. SDK submissions run in a
// terminal and can be registered after it returns, before the next reply.
export function workflowPositions(events: ChatEvent[], tasks: WorkflowTask[]) {
  const positions = new Map<number, WorkflowTask[]>();
  if (!tasks.length) return positions;
  const receipts = new Map<string, number>();
  const runs = new Map<string, number>();
  const times: { at: number; index: number }[] = [];
  events.forEach((event, i) => {
    if (event.kind !== 'ActionEvent' && event.kind !== 'MessageEvent') return;
    const at = Date.parse(event.timestamp);
    if (Number.isFinite(at)) times.push({ at, index: i });
    if (event.kind !== 'ActionEvent') return;
    if (event.run_id) runs.set(event.run_id, i + 1);
    const taskId = workflowReceiptId(event.tool_call.name, event.details);
    if (taskId) receipts.set(taskId, i + 1);
  });
  for (const task of tasks) {
    const submitted = Date.parse(task.submitted_at ?? '');
    const position = receipts.get(task.task_id) ?? (Number.isFinite(submitted)
      ? times.find(item => item.at > submitted)?.index
      : task.run_id ? runs.get(task.run_id) : undefined) ?? events.length;
    const group = positions.get(position) ?? [];
    group.push(task);
    positions.set(position, group);
  }
  return positions;
}
