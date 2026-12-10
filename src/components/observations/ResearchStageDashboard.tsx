import { useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import { dashboardQueryString, type DashboardAuthoringJob, type DashboardQuery } from '../../dashboardContract';
import type { ObservationNode, RunBinding, StageAnalysis } from '../../observationsContract';
import type { ProductClient } from '../../productClient';
import { ArtifactDeliveryNotice } from './ObservationFormSection';
import { StageDashboardSlot } from './StageDashboardFrame';

export function ResearchStageDashboard({node, bindings, reports, currentReport, client, projectId, options, visible, children, onDeliveryRetry, onRequestDashboard, dashboardDisabledReason, authoringJobs}: {
  node: ObservationNode; bindings: RunBinding[]; reports: StageAnalysis[]; currentReport?: StageAnalysis;
  client: ProductClient; projectId: string; options: RequestOptions; visible: boolean; children: ReactNode;
  onDeliveryRetry?: () => void; onRequestDashboard?: (query: DashboardQuery, direction: string) => Promise<DashboardAuthoringJob | false>;
  dashboardDisabledReason?: string;
  authoringJobs?: Record<string, DashboardAuthoringJob>;
}) {
  const [choice, setChoice] = useState('');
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
  const query: DashboardQuery = {project_node_id:node.id, ...selected?.query};
  const currentSelection = query.run_id ? node.current_run_ids.includes(query.run_id)
    : query.report_version_id ? !!node.report_version_ids?.includes(query.report_version_id)
    : query.analysis_job_id ? query.analysis_job_id === currentReport?.job_id : true;
  const selectionControl = choices.length > 1 && <label className="observation-field">执行／报告
    <select value={selected?.value ?? ''} onChange={event => setChoice(event.target.value)}>
      {choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select>
  </label>;
  const controls = currentSelection && <ArtifactDeliveryNotice {...{node, client, projectId, options}} onRegistered={onDeliveryRetry} />;
  if (!['dataset', 'train', 'eval'].includes(node.type)) return <>{children}</>;
  return <>{selectionControl}<StageDashboardSlot {...{client, projectId, options, query, visible, controls}}
    automaticGeneration={currentSelection}
    authoringJob={authoringJobs?.[JSON.stringify([projectId, dashboardQueryString(query)])]}
    dashboardDisabledReason={currentSelection ? dashboardDisabledReason : '历史执行只供回看，请选择当前执行后修订看板。'}
    onRequestDashboard={onRequestDashboard && (direction => onRequestDashboard(query, direction))}
  >{currentSelection ? children : <p className="rsi-detail-help" role="status">
    此历史执行动态看板不可用，可切回当前执行查看标准详情，或使用历史报告链接。
  </p>}</StageDashboardSlot></>;
}
