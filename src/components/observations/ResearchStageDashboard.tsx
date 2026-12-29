import { useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import { dashboardQueryString, type DashboardAuthoringJob, type DashboardQuery } from '../../dashboardContract';
import type { ObservationNode, RunBinding, StageAnalysis } from '../../observationsContract';
import type { ProductClient } from '../../productClient';
import { ArtifactDeliveryNotice } from './ObservationFormSection';
import { awaitingCheckpointSelection, type registeredCheckpointSelection } from '../../observationsPresentation';
import { researchSelection } from '../../dashboardSelection';
import { SelectedModel } from '../RegisteredReportContent';
import { StageDashboardSlot } from './StageDashboardFrame';

export function ResearchStageDashboard({node, bindings, reports, currentReport, checkpoint, client, projectId, options, visible, children, onDeliveryRetry, onRequestDashboard, dashboardDisabledReason, authoringJobs, revision, historicalDatasetRuns}: {
  historicalDatasetRuns?: string[];
  node: ObservationNode; bindings: RunBinding[]; reports: StageAnalysis[]; currentReport?: StageAnalysis;
  checkpoint?: ReturnType<typeof registeredCheckpointSelection>;
  client: ProductClient; projectId: string; options: RequestOptions; visible: boolean; children: ReactNode;
  onDeliveryRetry?: () => void; onRequestDashboard?: (query: DashboardQuery, direction: string) => Promise<DashboardAuthoringJob | false>;
  dashboardDisabledReason?: string;
  revision: string;
  authoringJobs?: Record<string, DashboardAuthoringJob>;
}) {
  const [choice, setChoice] = useState('');
  const {query, choices, selected} = researchSelection(node, bindings, reports, currentReport, choice, historicalDatasetRuns);
  if (!query) return <>{children}<p className="rsi-detail-help">无法唯一确定历史执行，已保留本轮记录。</p></>;
  const currentSelection = query.run_id ? node.current_run_ids.includes(query.run_id)
    : query.report_version_id ? !!node.report_version_ids?.includes(query.report_version_id)
    : query.analysis_job_id ? query.analysis_job_id === currentReport?.job_id : true;
  // An interim checkpoint comparison is replaced when the selected model is registered.
  // Keep reading the live progress panel, but don't poll for a template until a report exists.
  const pendingEvaluation = node.type === 'eval' && (
    !(node.report_version_ids?.length || node.analysis_report_version_ids?.length) ||
    awaitingCheckpointSelection(node)
  );
  const selectionControl = choices.length > 1 && <label className="observation-field">执行／报告
    <select value={selected?.value ?? ''} onChange={event => setChoice(event.target.value)}>
      {choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select>
  </label>;
  const controls = currentSelection && <ArtifactDeliveryNotice {...{node, client, projectId, options}} onRegistered={onDeliveryRetry} />;
  if (!['init', 'dataset', 'train', 'eval'].includes(node.type)) return <>{children}</>;
  return <>{selectionControl}<StageDashboardSlot {...{client, projectId, options, query, visible, controls, revision}}
    preview={currentSelection && !pendingEvaluation && checkpoint && query.report_version_id === checkpoint.reportId &&
      <SelectedModel key={checkpoint.reportId} selection={checkpoint} />}
    automaticGeneration={currentSelection && !pendingEvaluation}
    authoringJob={authoringJobs?.[JSON.stringify([projectId, dashboardQueryString(query)])]}
    dashboardDisabledReason={currentSelection ? dashboardDisabledReason : '历史执行只供回看，请选择当前执行后修订看板。'}
    onRequestDashboard={onRequestDashboard && (direction => onRequestDashboard(query, direction))}
  >{currentSelection ? children : <p className="rsi-detail-help" role="status">
    此历史执行动态看板不可用，可切回当前执行查看标准详情，或使用历史报告链接。
  </p>}</StageDashboardSlot></>;
}
