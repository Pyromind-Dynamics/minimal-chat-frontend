import './ProjectOverview.css';
import type { ProjectLineage } from '../../hooks/useProjectLineage';
import { FlywheelLineagePanel } from '../FlywheelLineagePanel';
import { useState } from 'react';
import type { RequestOptions } from '../../api';
import { dashboardQueryString, type DashboardAuthoringJob, type DashboardQuery } from '../../dashboardContract';
import type { ObservationNode, ObservationOverview } from '../../observationsContract';
import type { ProductClient } from '../../productClient';
import type { ConversationSnapshot } from '../../types';
import { projectAtRound, projectPlanRounds } from '../../preparation';
import { executionProgressLabel } from '../../experimentExecutions';
import { useObservationReport, useProjectObservations } from '../../hooks/useProjectObservations';
import {
  evaluationSubmissionBlockers,
  formatMetric,
  matchesObservationReportVersions,
  observationBusinessStatus,
  observationEvidenceVersion,
  observationHeadlineMetric,
  observationNodeStatus,
  observationModules as modules,
  type ObservationModule as Module,
  stageReportLinks,
  trainingPanelBindings,
} from '../../observationsPresentation';
import { observationSections } from '../../observationForms';
import { ModuleGrid, ModuleRow } from './ModuleGrid';
import { ObservationFormSection } from './ObservationFormSection';
import { StageReportLinks } from './StageReportLinks';
import { ResearchStageDashboard } from './ResearchStageDashboard';

type Props = {
  client: ProductClient;
  projectId: string;
  roundId?: string;
  onRoundChange?: (id: string) => void;
  snapshot?: ConversationSnapshot | null;
  workspaceRoundId?: string;
  options: RequestOptions;
  hidden?: boolean;
  onRequestDashboard?: (query: DashboardQuery, direction: string) => Promise<DashboardAuthoringJob | false>;
  dashboardDisabledReason?: string;
};
const stageSubjects: Record<Module['id'], string> = {
  baseline: '基线评估', tracer: 'Tracer', dataset: '数据准备',
  train: '训练', inference: '推理', eval: '评估',
};

function projectPhase(stages: ObservationOverview['nodes']): string {
  stages = stages.filter(stage => stage.business_status !== 'superseded');
  if (stages.length && stages.every(stage => stage.business_status === 'succeeded' && !stage.delivery_status)) return 'Completed';
  const active = stages.find(stage => stage.business_status === 'running' || stage.business_status === 'needs_input');
  const stage = active ?? stages.findLast(item => item.business_status !== 'queued');
  if (!stage) return 'Not started';
  if (stage.business_status === 'needs_input') return 'Confirmation';
  if (observationBusinessStatus(stage.business_status) === 'stopped') return 'Stopped';
  if (stage.type === 'train') return 'Training';
  if (stage.type === 'init') return 'Baseline';
  return modules.find(module => module.stageType === stage.type)?.label ?? 'In progress';
}

function moduleStatus(businessStatuses: string[]): string {
  const statuses = businessStatuses.map(status =>
    ['waiting_receipt', 'waiting_analysis', 'waiting_delivery', 'report_ready_pending_analysis'].includes(status)
      ? 'waiting' : observationBusinessStatus(status));
  if (statuses.length && statuses.every(status => status === 'completed')) return 'completed';
  return ['failed', 'stopped', 'needs_input', 'running', 'waiting'].find(status => statuses.includes(status)) ?? 'pending';
}

export function EvaluationTaskProgress({snapshot, stageId}: {snapshot?: ConversationSnapshot | null; stageId: string}) {
  const project = snapshot?.project;
  const tasks = project?.plan.tasks?.filter(task => task.stage_id === stageId && !project.superseded_task_ids?.includes(task.id)) ?? [];
  if (!tasks.length) return null;
  return <ul aria-label="评测任务进度" className="space-y-2 text-xs">
    {tasks.map(task => {
      const run = snapshot?.experiment_executions?.filter(run => run.project_id === project?.project_id && run.plan_sequence === project?.plan_sequence && run.task_id === task.id && run.role_id === 'main')
        .sort((a, b) => (b.plan_attempt ?? 1) - (a.plan_attempt ?? 1))[0];
      return <li key={task.id}><strong>{task.name}</strong> · {run ? executionProgressLabel(run) : '待执行'}</li>;
    })}
  </ul>;
}

function RegisteredReportMetric({ client, projectId, options, node, historical = false }: {
  client: ProductClient; projectId: string; options: RequestOptions; node: ObservationNode; historical?: boolean;
}) {
  const versions = node.report_version_ids ?? [];
  const selected = historical ? versions.at(-1) : undefined;
  const expected = selected ? [selected] : versions;
  const { report } = useObservationReport(client, projectId, { project_node_id: node.id, report_version_id: selected }, expected, options);
  const metric = matchesObservationReportVersions(expected, report?.report_version_ids)
    ? observationHeadlineMetric(node.type, report?.metrics) : undefined;
  return <><strong>{formatMetric(metric?.value, metric?.unit)}</strong>{metric && <small>{metric.label}</small>}</>;
}

export function ProjectOverview({ hidden, inert, lineage, ...props }: Props & { inert?: boolean; lineage: ProjectLineage }) {
  const [open, setOpen] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 761px)').matches);
  const [authoringJobs, setAuthoringJobs] = useState<Record<string, DashboardAuthoringJob>>({});
  const requestDashboard = props.onRequestDashboard;
  const onRequestDashboard = requestDashboard && (async (query: DashboardQuery, direction: string) => {
    const job = await requestDashboard(query, direction);
    if (job) setAuthoringJobs(current => ({...current, [JSON.stringify([props.projectId, dashboardQueryString(query)])]: job}));
    return job;
  });
  return <aside className={`rsi-sidebar${open ? '' : ' is-collapsed'}`} aria-label="RSI Overview" hidden={hidden} inert={inert}>
    <header>
      <button type="button" className="rsi-sidebar-toggle" aria-label={open ? 'Collapse RSI Overview' : 'Expand RSI Overview'} aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span className="rsi-desktop-label">{open ? '⇥' : '⇤'}</span>
        <span className="rsi-mobile-label">{open ? 'Back to workspace' : 'RSI Overview'}</span>
      </button>
      {open && <><h2>RSI Overview</h2><div role="group" aria-label="看板视图" className="flex rounded border p-0.5 text-xs">
        {(['research', 'flywheel'] as const).map(view => <button key={view} type="button" aria-pressed={lineage.view === view} onClick={() => lineage.selectView(view)}
          className={`rounded px-2.5 py-1.5 ${lineage.view === view ? 'bg-violet-100 text-violet-800' : 'text-slate-600'}`}>
          {view === 'research' ? '研发' : '飞轮'}
        </button>)}
      </div></>}
    </header>
    {open && (lineage.view === 'flywheel' ?
      <FlywheelLineagePanel key={props.projectId} projectId={props.projectId} client={props.client} options={props.options} lineage={lineage} visible={!hidden && !inert} /> :
      <ProjectObservationContent key={props.projectId} {...props} {...{authoringJobs, onRequestDashboard}} visible={!hidden && !inert} />)}
  </aside>;
}

function ProjectObservationContent({ client, projectId, snapshot: sourceSnapshot, workspaceRoundId, roundId, onRoundChange, options, visible, onRequestDashboard, dashboardDisabledReason, authoringJobs }: Props & {visible: boolean; authoringJobs: Record<string, DashboardAuthoringJob>}) {
  const [localRoundId, setLocalRoundId] = useState('');
  const rounds = sourceSnapshot?.project ? projectPlanRounds(sourceSnapshot.project) : [];
  const round = rounds.find(item => item.id === (workspaceRoundId ?? roundId ?? localRoundId)) ?? rounds.at(-1);
  const planSequence = round?.planSequence;
  const stageIds = round ? new Set(round.stageIds) : undefined;
  const prep = round?.preparation;
  const prior = useProjectObservations(client, projectId, options, '', prep?.planSequence, !!prep?.stageIds.length);
  const snapshot = sourceSnapshot?.project ? {...sourceSnapshot, project: projectAtRound(sourceSnapshot.project, planSequence)} : sourceSnapshot;
  const { overview, error, refresh } = useProjectObservations(client, projectId, options, observationEvidenceVersion(snapshot, projectId), planSequence);
  return <div className="rsi-toolbar project-observations">
    {workspaceRoundId !== undefined && round && <div className="rsi-phase-row"><span>训练轮次</span><strong>{round.name}</strong></div>}
    {workspaceRoundId === undefined && rounds.length > 1 && <label className="observation-field">查看轮次
      <select aria-label="看板训练轮次" value={round?.id} onChange={event => (onRoundChange ?? setLocalRoundId)(event.target.value)}>
        {rounds.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>}
    <div className="rsi-phase-row"><span>Project phase</span><strong>{overview ? projectPhase(overview.nodes.filter(node => !stageIds || stageIds.has(node.id))) : '—'}</strong></div>
    <ModuleGrid notice={(error || (prep && prior.error)) && <p role="alert" className="observation-error">Unable to load project observations</p>}>
      {(module, expanded, toggle) => {
        const sources = [
          {overview: prior.overview, ids: new Set(prep?.stageIds), refresh: prior.refresh},
          {overview, ids: stageIds, refresh},
        ];
        const stages = sources.flatMap(({overview, ids, refresh}) => overview ? overview.nodes
          .filter(stage => stage.type === module.stageType && stage.business_status !== 'superseded' && (!ids || ids.has(stage.id)))
          .map(stage => ({stage, overview, refresh})) : []);
        const details = stages.map(({stage, overview, refresh}) => {
          const status = overview ? observationNodeStatus(overview, stage, snapshot) : stage.business_status;
          const bindings = trainingPanelBindings(overview, stage.id);
          const reports = overview?.stage_analyses.filter(report => report.stage_id === stage.id) ?? [];
          const currentReport = reports.findLast(report => report.plan_sequence === overview?.plan_sequence &&
            stage.current_run_ids.length === report.run_ids.length && report.run_ids.every(runId => stage.current_run_ids.includes(runId)));
          return { stage, status, bindings, reports, currentReport, overview, refresh };
        });
        const detail = details.length === 1 ? details[0] : undefined;
        const current = detail?.currentReport;
        const metric = module.id !== 'baseline' && current?.status === 'ready' ? observationHeadlineMetric(module.stageType, current.result?.metrics) : undefined;
        const status = overview ? moduleStatus(details.map(item => item.status)) : undefined;
        const runCount = new Set(details.flatMap(detail => detail.bindings.map(binding => binding.task_id))).size;
        let keyMetric = <><strong>{formatMetric(metric?.value, metric?.unit)}</strong>{metric && <small>{metric.label}</small>}</>;
        if (module.id === 'dataset' && stages.length) {
          const completed = details.filter(item => observationBusinessStatus(item.status) === 'completed').length;
          keyMetric = prep && stages.length > 1 ? <strong>{completed}/{stages.length} 已完成</strong>
            : <strong>{stages.length} {stages.length === 1 ? 'node' : 'nodes'}</strong>;
        } else if (module.id === 'train' && runCount) {
          keyMetric = <strong>{runCount} {runCount === 1 ? 'run' : 'runs'}</strong>;
        } else if ((module.id === 'baseline' || module.id === 'eval') && !metric &&
          detail?.stage.report_version_ids?.length) {
          keyMetric = <RegisteredReportMetric client={client} projectId={projectId} options={options} node={detail.stage} historical={planSequence !== sourceSnapshot?.project?.plan_sequence} />;
        }
        const emptyMessage = error ? '暂时无法读取模块状态'
          : !overview ? '正在读取模块状态'
          : module.id === 'tracer' || module.id === 'inference' ? `${module.label} 资源接口尚未接入，暂无资源状态`
          : `当前计划没有${stageSubjects[module.id]}阶段`;
        return <ModuleRow key={module.id} module={module} status={status}
          expanded={expanded} metric={keyMetric} toggle={toggle}>
          {details.length && overview ? details.map(({ stage, status, bindings, reports, currentReport, overview, refresh }, index) => {
            const panel = overview.config.panels.find(item => item.project_node_id === stage.id);
            const sections = observationSections(overview.config, stage.id, stage.type, module.label, stageSubjects[module.id]);
            const Wrapper = details.length > 1 ? 'details' : 'div';
            return <Wrapper key={`${overview.plan_sequence}:${stage.id}`} {...(details.length > 1 ? {open: index === details.length - 1 || observationBusinessStatus(status) !== 'completed'} : {})}>
              {details.length > 1 && <summary>{stage.title} · {observationBusinessStatus(status)}</summary>}
              {stage.type === 'eval' && <EvaluationTaskProgress snapshot={snapshot} stageId={stage.id} />}
              {evaluationSubmissionBlockers(stage).map(({ reason, steps }) =>
                <p key={reason} className="observation-error" role="alert">
                  <strong>评测提交受阻</strong>{steps.length > 0 && ` · Checkpoint ${steps.join('、')}`}<br />{reason}
                </p>)}
              <ResearchStageDashboard node={stage} {...{bindings, reports, currentReport, client, projectId, options, visible, onRequestDashboard, dashboardDisabledReason, authoringJobs}}
                onDeliveryRetry={refresh}>
              {sections.map(section => <ObservationFormSection key={`${section.id}:${section.selection}`}
                section={section} node={stage} status={status} reports={reports} currentReport={currentReport}
                bindings={bindings} panel={panel} configVersion={overview.config_version}
                client={client} projectId={projectId} options={options} onDeliveryRetry={refresh} />)}
              </ResearchStageDashboard>
              <StageReportLinks nodeId={stage.id}
                links={stageReportLinks(projectId, stage, stageSubjects[module.id], snapshot?.experiment_executions?.filter(run => run.plan_sequence === overview.plan_sequence || (run.plan_sequence == null && !sourceSnapshot?.project?.plan_history?.length)) ?? [], reports, currentReport)} />
            </Wrapper>;
          }) : <p role="status" className="rsi-detail-help">{emptyMessage}</p>}
        </ModuleRow>;
      }}
    </ModuleGrid>
  </div>;
}
