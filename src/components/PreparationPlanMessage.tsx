import type { ConversationSnapshot } from '../types';
import { baselinePresentation, pendingProjectPlan, preparationPlanStatus, rewardApprovals } from '../preparation';
import { WorkflowPlanPreview } from './WorkflowPlanPreview';

const executionScope = '执行时可根据数据和运行结果调整步骤与参数，仍须遵守你明确的限制和已审核的配置。';

const planStatus = {
  input: ['等待补充信息', '请先处理待确认事项。'],
  paused: ['已暂停', '继续执行后即可核对计划。'],
  running: ['正在核对草稿', '本轮执行结束后更新计划状态。'],
  queued: ['等待处理补充需求', '队列处理完后更新计划状态。'],
  ready: ['待确认草稿', '确认此计划后，将排队启动首个任务。'],
  review_required: ['草稿需要重新核对', '本轮执行已结束，当前草稿仍待核对。重新核对后即可确认。'],
  incomplete: ['草稿尚未就绪', '请在对话中补齐计划所需信息。'],
};

export function PreparationPlanMessage({snapshot, busy, onCreate, onReview}: {
  snapshot: ConversationSnapshot; busy: boolean; onCreate: () => void; onReview: () => void;
}) {
  const view = snapshot.preparation;
  const project = snapshot.project;
  const pending = project?.plan_extensions?.filter(item => item.approved === false) ?? [];
  if (project && pending.length) {
    const taskIds = new Set(pending.flatMap(item => [...item.added_task_ids, ...(item.updated_task_ids ?? [])]));
    const tasks = project.plan.tasks?.filter(task => taskIds.has(task.id)) ?? [];
    const ids = new Set(tasks.map(task => task.stage_id));
    const resourceIds = new Set(tasks.flatMap(task => task.inputs.map(input => input.resource_id)));
    const plan = {...project.plan, stages: project.plan.stages.filter(stage => ids.has(stage.id)), tasks,
      resources: project.plan.resources.filter(resource => resourceIds.has(resource.id)),
      edges: project.plan.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target))};
    return <section aria-label="追加轮次计划确认" className="my-4 rounded-xl border border-violet-200 bg-white p-4 shadow-sm">
      <h2 className="font-semibold">workflowPLAN · 本轮待确认</h2>
      {pending.map(item => <p key={item.extension_version} className="mt-2 text-sm">{item.reason}</p>)}
      <WorkflowPlanPreview plan={plan} catalog={view?.policy.workflow_nodes} />
      <p className="mt-3 text-xs text-slate-500">确认后执行本次新增或修订的任务。{executionScope}</p>
      <button type="button" disabled={busy || snapshot.status === 'running'} onClick={onCreate}
        className="mt-3 rounded-lg bg-violet-700 px-4 py-2 text-sm text-white disabled:opacity-50">
        {snapshot.status === 'running' ? '正在准备计划…' : busy ? '正在确认…' : '确认本轮计划并启动'}
      </button>
    </section>;
  }
  const status = preparationPlanStatus(snapshot);
  if (!view?.plan || !status) return null;
  const proposal = pendingProjectPlan(snapshot);
  const revised = proposal === 'revision';
  const replacedRun = revised && view.plan_history?.at(-1)?.replaced_waiting_run_id;
  const previousTaskId = replacedRun && snapshot.experiment_executions?.find(run => run.run_id === replacedRun)?.task_id;
  const previousReader = project?.plan.tasks?.find(task => task.id === previousTaskId)?.training_data;
  const reward = rewardApprovals(snapshot);
  const original = snapshot.project?.baseline;
  const reused = original && original.run_id === view.baseline?.run_id;
  const rescoreTaskId = view.baseline && baselinePresentation(view.baseline).rescoreTaskId;
  const [label, detail] = status === 'ready' && revised
    ? ['本轮修订待确认', '确认后按修订范围执行，保留原计划和已有任务记录。']
    : planStatus[status];
  return <section aria-label="工作流计划草稿" tabIndex={-1} className="my-4 rounded-xl border border-violet-200 bg-white p-4 shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{revised ? '本轮剩余计划' : proposal ? '下一轮计划' : 'workflowPLAN'}</h2><span className="rounded-full bg-violet-50 px-3 py-1 text-xs text-violet-700">{label}</span></div>
    <p className="mt-2 text-xs leading-5 text-slate-500">确认计划前，你可以在对话中调整本轮目标和执行范围。{executionScope}</p>
    {proposal && <div className="mt-2 space-y-1 break-all text-xs leading-5 text-slate-700">
      {reward.active && <p>当前生效的 Reward <code>{reward.active}</code></p>}
      {reward.pending && <p>已批准待切换的 Reward <code>{reward.pending}</code></p>}
      {reused && original.task_id && <p>复用基模预测 · 任务 {original.task_id}
        {rescoreTaskId && rescoreTaskId !== original.scoring?.task_id && <> · 原预测重评分任务 {rescoreTaskId}</>}</p>}
    </div>}
    <WorkflowPlanPreview plan={view.plan} previousReader={previousReader} entryTaskId={view.entry_task?.request_id} catalog={view.policy.workflow_nodes} />
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      <p className="text-xs text-slate-500">{detail}</p>
      {status === 'ready' && <button type="button" disabled={busy} onClick={onCreate} className="rounded-lg bg-violet-700 px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? '正在启动…' : revised ? '确认修订并继续' : '确认计划并启动'}</button>}
      {status === 'review_required' && <button type="button" disabled={busy} onClick={onReview} className="rounded-lg bg-violet-700 px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? '正在提交…' : '重新核对计划'}</button>}
    </div>
  </section>;
}
