import { useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import type { LineageRunDetail } from '../../projectLineage';
import type { ProductClient } from '../../productClient';
import { flywheelSelection } from '../../dashboardSelection';
import { StageDashboardSlot } from './StageDashboardFrame';

type Node = LineageRunDetail['nodes'][number];
export function FlywheelStageDashboard({client, projectId, options, node, detail, visible, children}: {
  client: ProductClient; projectId: string; options: RequestOptions; node: Node;
  detail: LineageRunDetail; visible: boolean; children: (selected: Node, historical: boolean) => ReactNode;
}) {
  const [choice, setChoice] = useState('');
  const {query, choices, selected, revision, releaseId} = flywheelSelection(node, detail, choice);
  const controls = choices.length > 1 && <label className="observation-field">执行尝试
    <select value={selected?.value ?? ''} onChange={event => setChoice(event.target.value)}>
      {choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select>
  </label>;
  const selectedAttempt = selected && {...selected.attempt, tasks:selected.taskRunId
    ? selected.attempt.tasks?.filter(task => task.task_run_id === selected.taskRunId) : selected.attempt.tasks};
  const fallbackNode = selectedAttempt ? {...node, attempts:[selectedAttempt]} : node;
  const historical = !!selected && selected.attempt.stage_run_id !== node.attempts.at(-1)?.stage_run_id;
  return <>{controls}<StageDashboardSlot {...{client, projectId, query, options, visible, revision, releaseId}}
    enabled={['dataset', 'train', 'eval', 'evaluator'].includes(node.node_type)}>{children(fallbackNode, historical)}</StageDashboardSlot></>;
}
