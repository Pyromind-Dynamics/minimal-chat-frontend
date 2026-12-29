import './ProjectOverview.css';
import type { ProjectLineage } from '../../hooks/useProjectLineage';
import { FlywheelLineagePanel, FlywheelRoundSelect } from '../FlywheelLineagePanel';
import { FlywheelDashboard } from '../FlywheelDashboard';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import { dashboardQueryString, type DashboardAuthoringJob, type DashboardQuery } from '../../dashboardContract';
import type { CheckpointProgress, ObservationNode, ObservationOverview } from '../../observationsContract';
import type { ProductClient } from '../../productClient';
import type { ConversationSnapshot } from '../../types';
import { inheritedDatasetPlans, projectAtRound, projectPlanRounds, rewardApprovals } from '../../preparation';
import { executionProgressLabel } from '../../experimentExecutions';
import { useObservationReport, useProjectObservationPlans, useProjectObservations } from '../../hooks/useProjectObservations';
import {
  checkpointDuration,
  checkpointExecutionParts,
  checkpointProgressLabel,
  checkpointProgressRows,
  checkpointProgressSummary,
  checkpointStudioTiming,
  evaluationSubmissionBlockers,
  formatMetric,
  matchesObservationReportVersions,
  observationBusinessStatus,
  observationEvidenceVersion,
  observationHeadlineMetric,
  observationNodeStatus,
  observationModules as modules,
  type ObservationModule as Module,
  registeredCheckpointSelection,
  stageReportLinks,
  trainingPanelBindings,
} from '../../observationsPresentation';
import { observationSections } from '../../observationForms';
import { ModuleGrid, ModuleRow } from './ModuleGrid';
import { BaselineDetails, type BaselineInfo } from './BaselineSummary';
import { BaselineReport } from './BaselineReport';
import { StageDashboardSlot } from './StageDashboardFrame';
import { isDirectTrainingGraph } from '../../echomindRuntime';
import { ObservationFormSection } from './ObservationFormSection';
import { StageReportLinks } from './StageReportLinks';
import { loadDashboard } from '../../dashboardReads';
import { baselineSelection, researchSelection } from '../../dashboardSelection';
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

function projectBaseline(snapshot: Props['snapshot'], projectId: string, client: ProductClient, options: RequestOptions, historical = false): BaselineInfo | undefined {
  if (!snapshot) return;
  const project = snapshot.project;
  if (!project?.baseline || project.project_id.replaceAll('-', '') !== projectId.replaceAll('-', '')) return;
  return {
    run: project.baseline, evidence: project.route_evidence,
    report: <BaselineReport run={project.baseline} conversationId={project.conversation_id ?? snapshot.conversation_id} client={client} options={options} />,
    rewards: historical ? undefined : rewardApprovals(snapshot),
  };
}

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

const phaseClock = new Intl.DateTimeFormat('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
function ExecutionBreakdown({event}: {event: CheckpointProgress}) {
  const parts = checkpointExecutionParts(event);
  const studio = checkpointStudioTiming(event);
  if (!parts.length && !studio) return null;
  return <>
    {parts.length > 0 && <div className="rsi-execution" role="group" aria-label="平台执行耗时估算">
      <div aria-hidden="true">{parts.map(({label, share}) =>
        <i key={label} style={{width: (share * 100) + '%'}} />)}</div>
      <dl>{parts.map(({label, ms}) => <div key={label}><dt>{label}</dt><dd>{checkpointDuration(ms)}</dd></div>)}</dl>
      <small>按回执估算，启动前含调度和推理服务准备。</small>
    </div>}
    {studio && <div className="rsi-studio-timing" role="group" aria-label="Studio 任务计时">
      <strong>Studio 任务计时</strong>
      <dl>
        {studio.createdToStart != null && <div><dt>创建至开始</dt><dd>{checkpointDuration(studio.createdToStart)}</dd></div>}
        <div><dt>任务执行</dt><dd>{checkpointDuration(studio.task)}</dd></div>
        {studio.parts.map(({label, ms}) =>
          <div className="rsi-studio-interval" key={label}><dt>{label}</dt><dd>{checkpointDuration(ms)}</dd></div>)}
      </dl>
      {parts.length > 0 && <small>与上方进程计时有重叠，请勿相加。</small>}
    </div>}
  </>;
}

export function CheckpointProgressList({node}: {node: ObservationNode}) {
  const rows = checkpointProgressRows(node);
  if (!rows.length) return null;
  return <section className="rsi-checkpoints" aria-label="检查点评测进度">
    {rows.map(row => <details key={row.key}>
      <summary data-state={row.failed ? 'failed' : row.complete ? 'complete' : 'active'}>
        <strong>{row.name}</strong><span>{row.label}</span>{row.runId != null && <small>#{row.runId}</small>}
      </summary>
      <ol>{row.history.map(event => <li key={event.phase + '-' + event.attempt}>
        <span>{event.attempt > 1 && '第 ' + event.attempt + ' 次 · '}{checkpointProgressLabel(event)}</span>
        <time>{phaseClock.format(event.started_at * 1000)} – {event.ended_at ? phaseClock.format(event.ended_at * 1000) : '进行中'}
          {event.ended_at != null && event.ended_at >= event.started_at &&
            ' · ' + checkpointDuration((event.ended_at - event.started_at) * 1000)}
        </time>
        <ExecutionBreakdown event={event} />
      </li>)}</ol>
    </details>)}
  </section>;
}

function RegisteredReportMetric({ client, projectId, options, node, historical = false, selectedStep }: {
  client: ProductClient; projectId: string; options: RequestOptions; node: ObservationNode; historical?: boolean;
  selectedStep?: number;
}) {
  const versions = node.report_version_ids ?? [];
  const selected = historical ? versions.at(-1) : undefined;
  const expected = selected ? [selected] : versions;
  const { report } = useObservationReport(client, projectId, { project_node_id: node.id, report_version_id: selected }, expected, options);
  const metric = matchesObservationReportVersions(expected, report?.report_version_ids)
    ? observationHeadlineMetric(node.type, report?.metrics, report?.primary_metric) : undefined;
  if (!metric && node.type === 'eval') {
    if (selectedStep) return <><strong>已选模型</strong><small>CK {selectedStep}</small></>;
    const progress = checkpointProgressSummary(node);
    if (progress?.detail) return <><strong>{progress.label}</strong><small>{progress.detail}</small></>;
  }
  return <><strong>{formatMetric(metric?.value, metric?.unit)}</strong>{metric && <small>{metric.label}</small>}</>;
}

export function ProjectOverview({ hidden, inert, lineage, production = false, ...props }: Props & { inert?: boolean; lineage: ProjectLineage; production?: boolean }) {
  const [expanded, setOpen] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 761px)').matches);
  const [authoringJobs, setAuthoringJobs] = useState<Record<string, DashboardAuthoringJob>>({});
  const requestDashboard = props.onRequestDashboard;
  const onRequestDashboard = requestDashboard && (async (query: DashboardQuery, direction: string) => {
    const job = await requestDashboard(query, direction);
    if (job) setAuthoringJobs(current => ({...current, [JSON.stringify([props.projectId, dashboardQueryString(query)])]: job}));
    return job;
  });
  const visible = !hidden && !inert;
  const toggle = <button type="button" className="rsi-sidebar-toggle" aria-label={expanded ? 'Collapse RSI Overview' : 'Expand RSI Overview'}
    aria-expanded={expanded} title={expanded ? '收起看板' : '展开 RSI Overview'}
    onClick={() => {setOpen(!expanded); lineage.clearInspection();}}>
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16" />
      <path d={expanded ? 'm8 9 3 3-3 3' : 'm11 9-3 3 3 3'} />
    </svg>
    <span className="rsi-mobile-label">{expanded ? '返回工作区' : 'RSI Overview'}</span>
  </button>;
  return <aside className={`rsi-sidebar${expanded ? '' : ' is-collapsed'}`} aria-label="RSI Overview" hidden={hidden} inert={inert}>
    {production ? <ProductionPanels key={props.projectId} {...{lineage, visible, expanded, setOpen, toggle}}>
      <FlywheelLineagePanel projectId={props.projectId} client={props.client} options={props.options} lineage={lineage}
        baseline={projectBaseline(props.snapshot, props.projectId, props.client, props.options)} visible={visible} showRoundSelector={false} />
    </ProductionPanels> : <>
      <header>{expanded && <h2>RSI Overview</h2>}{toggle}</header>
      {expanded && visible && <ProjectObservationContent key={props.projectId} {...props}
        {...{authoringJobs, onRequestDashboard}} visible={visible} />}
    </>}
  </aside>;
}

const panels = [{id:'rsi', label:'RSI Overview'}, {id:'dashboard', label:'飞轮大盘'}] as const;
type Panel = typeof panels[number]['id'];

function ProductionPanels({lineage, visible, expanded, setOpen, toggle, children}: {
  lineage: ProjectLineage; visible: boolean; expanded: boolean; setOpen: (value: boolean) => void;
  toggle: ReactNode; children: ReactNode;
}) {
  const id = useId();
  const [choice, setChoice] = useState<Panel>(panels[0].id);
  const tabs = useRef<HTMLDivElement>(null);
  const loading = lineage.loading && !lineage.error;
  const selected = lineage.inspection ? 'rsi' : choice;
  const setDashboardVisible = lineage.dashboard.setVisible;
  useEffect(() => {
    if (!expanded || !visible || selected !== 'dashboard') return;
    setDashboardVisible(true);
    return () => setDashboardVisible(false);
  }, [expanded, visible, selected, setDashboardVisible]);
  useEffect(() => {
    if (lineage.inspection) {
      setChoice('rsi');
      setOpen(true);
    }
  }, [lineage.inspection, setOpen]);

  function choose(panel: Panel) {
    if (panel === 'dashboard') lineage.clearInspection();
    setChoice(panel);
    setOpen(true);
    tabs.current?.closest('aside')?.scrollTo({top: 0});
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus({preventScroll: true}));
  }

  if (!expanded) return <header className="rsi-shortcuts">
    {panels.map(({id: panel, label}) => <button key={panel} type="button" onClick={() => choose(panel)}
      aria-label={panel === 'rsi' ? 'Expand RSI Overview' : undefined} aria-expanded="false">{label}</button>)}
  </header>;

  return <>
    <header>
      <div className="rsi-panel-tabs" role="tablist" aria-label="生产看板" ref={tabs}>
        {panels.map(({id: panel, label}) => <button key={panel} type="button" role="tab" id={id + panel}
          aria-controls={id} aria-selected={selected === panel} tabIndex={selected === panel ? 0 : -1}
          onClick={() => choose(panel)} onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            if (event.key === 'Home') choose(panels[0].id);
            else if (event.key === 'End') choose(panels[panels.length - 1].id);
            else choose(panel === 'dashboard' ? 'rsi' : 'dashboard');
          }}>{label}</button>)}
      </div>
      {toggle}
    </header>
    {visible && <>
      <div className="rsi-round-picker"><FlywheelRoundSelect lineage={lineage} /></div>
      <div role="tabpanel" id={id} aria-labelledby={id + selected} className={selected === 'dashboard' ? 'rsi-production-dashboard' : undefined}>
        {selected === 'rsi' ? children : lineage.productionReleaseId || loading
          ? <FlywheelDashboard dashboard={lineage.dashboard} runId={lineage.selectedId} collecting={!!lineage.collectionPending}
              onSelect={id => {
                lineage.selectRun(id);
                tabs.current?.closest('aside')?.scrollTo({top: 0});
              }} />
          : <p role="status" className="rsi-detail-help mx-4">{lineage.error
            ? <>{lineage.error} <button type="button" className="text-blue-700" onClick={lineage.retry}>重试</button></>
            : '项目发布后可查看飞轮大盘。'}</p>}
      </div>
    </>}
  </>;
}

function ProjectObservationContent({ client, projectId, snapshot: sourceSnapshot, workspaceRoundId, roundId, onRoundChange, options, visible, onRequestDashboard, dashboardDisabledReason, authoringJobs }: Props & {visible: boolean; authoringJobs: Record<string, DashboardAuthoringJob>}) {
  const [localRoundId, setLocalRoundId] = useState('');
  const rounds = sourceSnapshot?.project ? projectPlanRounds(sourceSnapshot.project, sourceSnapshot.experiment_executions ?? []) : [];
  const round = rounds.find(item => item.id === (workspaceRoundId ?? roundId ?? localRoundId)) ?? rounds.at(-1);
  const planSequence = round?.planSequence;
  const stageIds = round ? new Set(round.stageIds) : undefined;
  const inherited = inheritedDatasetPlans(round);
  const prior = useProjectObservationPlans(client, projectId, options, inherited.map(plan => plan.planSequence));
  const snapshot = sourceSnapshot?.project ? {...sourceSnapshot, project: projectAtRound(sourceSnapshot.project, planSequence)} : sourceSnapshot;
  const { overview, error, refresh } = useProjectObservations(client, projectId, options, observationEvidenceVersion(snapshot, projectId), planSequence);
  const sources = [
    ...prior.map((result, index) => ({...result, ids: new Set(inherited[index].stageIds)})),
    {overview, ids: stageIds, refresh},
  ];
  const currentNodes = overview?.nodes.filter(node => !stageIds || stageIds.has(node.id));
  const directTraining = !inherited.length && isDirectTrainingGraph(currentNodes);
  return <div className="rsi-toolbar project-observations">
    {workspaceRoundId !== undefined && round && <div className="rsi-phase-row"><span>训练轮次</span><strong>{round.name}</strong></div>}
    {workspaceRoundId === undefined && rounds.length > 1 && <label className="observation-field">查看轮次
      <select aria-label="看板训练轮次" value={round?.id} onChange={event => (onRoundChange ?? setLocalRoundId)(event.target.value)}>
        {rounds.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>}
    <div className="rsi-phase-row"><span>Project phase</span><strong>{currentNodes ? projectPhase(currentNodes) : '—'}</strong></div>
    <ModuleGrid notice={(error || prior.some(plan => plan.error)) && <p role="alert" className="observation-error">Unable to load project observations</p>}>
      {(module, expanded, toggle) => {
        if (directTraining && module.id === 'dataset') return null;
        const historical = snapshot?.project?.plan_sequence !== sourceSnapshot?.project?.plan_sequence;
        const baseline = module.id === 'baseline' ? projectBaseline(snapshot, projectId, client, options, historical) : undefined;
        const stages = sources.flatMap(({overview, ids, refresh}) => overview ? overview.nodes
          .filter(stage => stage.type === module.stageType && stage.business_status !== 'superseded' && (!ids || ids.has(stage.id)))
          .map(stage => ({stage, overview, refresh})) : []);
        const details = stages.map(({stage, overview, refresh}) => {
          const status = overview ? observationNodeStatus(overview, stage, snapshot) : stage.business_status;
          const bindings = trainingPanelBindings(overview, stage.id);
          const reports = overview?.stage_analyses.filter(report => report.stage_id === stage.id) ?? [];
          const currentReport = reports.findLast(report => report.plan_sequence === overview?.plan_sequence &&
            stage.current_run_ids.length === report.run_ids.length && report.run_ids.every(runId => stage.current_run_ids.includes(runId)));
          const revision = JSON.stringify([overview.plan_sequence, overview.config_version, stage.business_status, stage.report_version_ids, currentReport?.status]);
          const checkpoint = registeredCheckpointSelection(sourceSnapshot, overview, stage);
          const historicalDataset = stage.type === 'dataset' && sourceSnapshot?.project?.plan_sequence != null &&
            overview.plan_sequence !== sourceSnapshot.project.plan_sequence;
          const historicalDatasetRuns = historicalDataset ? (stage.current_run_ids.length ? stage.current_run_ids :
            (sourceSnapshot?.experiment_executions ?? []).filter(run => run.project_id === overview.project_id &&
              run.plan_sequence === overview.plan_sequence && run.stage_id === stage.id && run.role_id === 'main').map(run => run.run_id)) : undefined;
          return { stage, status, bindings, reports, currentReport, overview, refresh, revision, checkpoint, historicalDatasetRuns };
        });
        const selection = overview && baselineSelection(baseline?.run, historical, details.length > 0);
        const detail = details.length === 1 ? details[0] : undefined;
        const current = detail?.currentReport;
        const metric = module.id !== 'baseline' && current?.status === 'ready' ? observationHeadlineMetric(module.stageType, current.result?.metrics) : undefined;
        const business = overview && (!baseline || details.length) ? moduleStatus(details.map(item => item.status)) : undefined;
        // The first report is provisional. Keep showing outstanding checkpoints
        // while the comparison is waiting for the rest of the training run.
        const progress = module.id === 'eval' && detail &&
          (business === 'pending' || business === 'running' || business === 'waiting')
          ? checkpointProgressSummary(detail.stage) : undefined;
        const status = progress && business !== 'running' ? progress.status : business;
        const runCount = new Set(details.flatMap(detail => detail.bindings.map(binding => binding.task_id))).size;
        let keyMetric = baseline ? null : <><strong>{formatMetric(metric?.value, metric?.unit)}</strong>{metric && <small>{metric.label}</small>}</>;
        if (progress && !metric) {
          keyMetric = <><strong>{progress.label}</strong>{progress.detail && <small>{progress.detail}</small>}</>;
        } else if (module.id === 'dataset' && stages.length) {
          const completed = details.filter(item => observationBusinessStatus(item.status) === 'completed').length;
          keyMetric = inherited.length && stages.length > 1 ? <strong>{completed}/{stages.length} 已完成</strong>
            : <strong>{stages.length} {stages.length === 1 ? 'node' : 'nodes'}</strong>;
        } else if (module.id === 'train' && runCount) {
          keyMetric = <strong>{runCount} {runCount === 1 ? 'run' : 'runs'}</strong>;
        } else if ((module.id === 'baseline' || module.id === 'eval') && !metric &&
          detail?.stage.report_version_ids?.length) {
          keyMetric = <RegisteredReportMetric client={client} projectId={projectId} options={options} node={detail.stage}
            selectedStep={detail.checkpoint?.step} historical={planSequence !== sourceSnapshot?.project?.plan_sequence} />;
        }
        const emptyMessage = error ? '暂时无法读取模块状态'
          : !overview ? '正在读取模块状态'
          : module.id === 'tracer' || module.id === 'inference' ? `${module.label} 资源接口尚未接入，暂无资源状态`
          : `当前计划没有${stageSubjects[module.id]}阶段`;
        return <ModuleRow key={module.id} module={module} status={status} baseline={baseline}
          expanded={expanded} metric={keyMetric} toggle={toggle}
          baselinePanel={expanded && baseline && selection ? <StageDashboardSlot
            {...{client, projectId, options, visible, dashboardDisabledReason, ...selection}} automaticGeneration
            authoringJob={authoringJobs[JSON.stringify([projectId, dashboardQueryString(selection.query)])]}
            onRequestDashboard={onRequestDashboard && (direction => onRequestDashboard(selection.query, direction))}
          ><BaselineDetails {...baseline} /></StageDashboardSlot> : undefined}
          onIntent={visible && detail && ['baseline', 'dataset', 'train', 'eval'].includes(module.id) ? () => {
            const {query} = researchSelection(detail.stage, detail.bindings, detail.reports, detail.currentReport, '', detail.historicalDatasetRuns);
            if (!query) return;
            void loadDashboard({client, projectId, query, options, revision: detail.revision}).catch(() => {});
          } : undefined}>
          {expanded && (details.length && overview ? details.map(({ stage, status, bindings, reports, currentReport, overview, refresh, revision, checkpoint, historicalDatasetRuns }, index) => {
            const panel = overview.config.panels.find(item => item.project_node_id === stage.id);
            const sections = observationSections(overview.config, stage.id, stage.type, module.label, stageSubjects[module.id]);
            return <StageDetails key={`${overview.plan_sequence}:${stage.id}`}
              label={details.length > 1 ? `${stage.title} · ${observationBusinessStatus(status)}` : undefined}
              initialOpen={index === details.length - 1 || observationBusinessStatus(status) !== 'completed'}>
              {stage.type === 'eval' && <EvaluationTaskProgress snapshot={snapshot} stageId={stage.id} />}
              {stage.type === 'eval' && !checkpoint && <CheckpointProgressList key="progress" node={stage} />}
              {evaluationSubmissionBlockers(stage).map(({ reason, steps }) =>
                <p key={reason} className="observation-error" role="alert">
                  <strong>评测提交受阻</strong>{steps.length > 0 && ` · Checkpoint ${steps.join('、')}`}<br />{reason}
                </p>)}
              <ResearchStageDashboard node={stage} revision={revision} historicalDatasetRuns={historicalDatasetRuns} {...{bindings, reports, currentReport, checkpoint, client, projectId, options, visible, onRequestDashboard, dashboardDisabledReason, authoringJobs}}
                onDeliveryRetry={refresh}>
              {sections.map(section => <ObservationFormSection key={`${section.id}:${section.selection}`}
                section={section} node={stage} status={status} reports={reports} currentReport={currentReport}
                bindings={bindings} panel={panel} configVersion={overview.config_version}
                client={client} projectId={projectId} options={options} onDeliveryRetry={refresh} />)}
              </ResearchStageDashboard>
              {checkpoint && <CheckpointProgressList key="progress" node={stage} />}
              <StageReportLinks nodeId={stage.id}
                links={stageReportLinks(projectId, stage, stageSubjects[module.id], snapshot?.experiment_executions?.filter(run => run.plan_sequence === overview.plan_sequence || (run.plan_sequence == null && !sourceSnapshot?.project?.plan_history?.length)) ?? [], reports, currentReport)} />
            </StageDetails>;
          }) : !baseline && <p role="status" className="rsi-detail-help">{emptyMessage}</p>)}
        </ModuleRow>;
      }}
    </ModuleGrid>
  </div>;
}

function StageDetails({label, initialOpen, children}: {label?: string; initialOpen: boolean; children: ReactNode}) {
  const [open, setOpen] = useState(initialOpen);
  if (!label) return <div>{children}</div>;
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label}</summary>
    {open && children}
  </details>;
}
