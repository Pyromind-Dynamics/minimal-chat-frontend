import { useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import type { DashboardQuery } from '../../dashboardContract';
import type { LineageRunDetail } from '../../projectLineage';
import type { ProductClient } from '../../productClient';
import { StageDashboardSlot } from './StageDashboardFrame';

type Node = LineageRunDetail['nodes'][number];
export function FlywheelStageDashboard({client, projectId, options, node, detail, visible, children}: {
  client: ProductClient; projectId: string; options: RequestOptions; node: Node;
  detail: LineageRunDetail; visible: boolean; children: (selected: Node, historical: boolean) => ReactNode;
}) {
  const [choice, setChoice] = useState('');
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
  const controls = choices.length > 1 && <label className="observation-field">执行尝试
    <select value={selected?.value ?? ''} onChange={event => setChoice(event.target.value)}>
      {choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select>
  </label>;
  const selectedAttempt = selected && {...selected.attempt, tasks:selected.taskRunId
    ? selected.attempt.tasks?.filter(task => task.task_run_id === selected.taskRunId) : selected.attempt.tasks};
  const fallbackNode = selectedAttempt ? {...node, attempts:[selectedAttempt]} : node;
  const historical = !!selected && selected.attempt.stage_run_id !== node.attempts.at(-1)?.stage_run_id;
  return <>{controls}<StageDashboardSlot {...{client, projectId, query, options, visible}}
    enabled={['dataset', 'train', 'eval', 'evaluator'].includes(node.node_type)}>{children(fallbackNode, historical)}</StageDashboardSlot></>;
}
