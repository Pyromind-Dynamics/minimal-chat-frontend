import type { ReactNode } from 'react';
import { baselinePresentation, type rewardApprovals, type PreparationBaseline } from '../../preparation';

const statuses = {preparing: '正在准备', submitted: '已提交', completed: '已完成', failed: '失败'};

export type BaselineInfo = {
  run: PreparationBaseline;
  report?: ReactNode;
  evidence?: string | null;
  rewards?: ReturnType<typeof rewardApprovals>;
};

export function BaselineTitle({run: baseline, rewards}: BaselineInfo) {
  const {scoringLabel, rescoreTaskId} = baselinePresentation(baseline);
  return <>
    基模推理 · {statuses[baseline.status]}{baseline.task_id && ` · 任务 ${baseline.task_id}`}
    {rescoreTaskId && ` · ${scoringLabel} ${rescoreTaskId}`}
    {baseline.scoring?.status === 'failed' && <span className="text-red-700">{rescoreTaskId ? ' 失败' : ` · ${scoringLabel}失败`}</span>}
    {rewards?.pending && <span className="ml-2 text-amber-800">新版 Reward 已批准待切换</span>}
  </>;
}

export function BaselineDetails({run: baseline, evidence, rewards}: BaselineInfo) {
  const {sampleCount, scoringLabel, rescoreTaskId} = baselinePresentation(baseline);
  return <section aria-label="基模推理详情" className="space-y-1 [overflow-wrap:anywhere]">
    {baseline.status === 'completed' && <p>共 {sampleCount} 条样本，{baseline.failed_samples ?? 0} 条生成失败。</p>}
    {baseline.error && <p className="text-red-700">{baseline.error}</p>}
    <p>产物目录 <code className="select-all">/workspace{baseline.output_dir}</code></p>
    {baseline.scoring && <p>{scoringLabel} · {statuses[baseline.scoring.status]}{rescoreTaskId && ` · 任务 ${rescoreTaskId}`} · <code>{baseline.scoring.reward_manifest_sha256}</code></p>}
    {baseline.scoring?.differences?.map(row => <p key={row.case_id}>{row.case_id} · 校准 {row.reviewed} → 复评 {row.observed}</p>)}
    {baseline.scoring?.error && <p role="status" className="text-red-700">{baseline.scoring.error}</p>}
    {rewards?.active && <p>当前生效的 Reward <code>{rewards.active}</code></p>}
    {rewards?.pending && <p>已批准待切换的 Reward <code>{rewards.pending}</code></p>}
    {evidence && <p>路线依据：{evidence}</p>}
  </section>;
}

export function BaselineSummary(props: BaselineInfo) {
  return <div className="mx-4 my-2 shrink-0 rounded-lg border bg-white px-3 py-2 text-sm">
    <details>
      <summary><BaselineTitle {...props} /></summary>
      <BaselineDetails {...props} />
    </details>
    {props.report}
  </div>;
}
