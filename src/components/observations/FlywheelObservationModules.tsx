import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import type { ProductClient } from '../../productClient';
import { defaultEvaluation, metricValue, scoreMetrics, type DashboardRound } from '../../flywheelDashboard';
import { isDirectTrainingGraph } from '../../echomindRuntime';
import type { LineageAttempt, LineageRunDetail } from '../../projectLineage';
import type { PanelConfig, RunBinding } from '../../observationsContract';
import { formatMetric, observationHeadlineMetric } from '../../observationsPresentation';
import { useObservationReport } from '../../hooks/useProjectObservations';
import type { FlywheelResourceObservations } from '../../hooks/useFlywheelResourceObservations';
import { ModuleGrid, ModuleRow } from './ModuleGrid';
import type { BaselineInfo } from './BaselineSummary';
import { DatasetResultPanel } from './DatasetResultPanel';
import { ReportMetrics } from './ReportMetrics';
import { TrainingMetricPanel } from './TrainingMetricPanel';
import { createDashboardReader } from '../../dashboardHostSdk';
import { loadDashboard } from '../../dashboardReads';
import { flywheelSelection } from '../../dashboardSelection';
import { FlywheelStageDashboard } from './FlywheelStageDashboard';
import { InferenceObservationRow, TracerObservationRow } from './FlywheelResourceRows';

type RoundNode = LineageRunDetail['nodes'][number];
type RoundReport = NonNullable<LineageRunDetail['observation_reports']>[string];
type RequestScope = {client: ProductClient; projectId: string; options: RequestOptions};
const stageStatuses = {
  pending: 'pending', clarifying: 'waiting', running: 'running', waiting_external: 'running', waiting_user: 'waiting',
  succeeded: 'completed', failed: 'failed', canceled: 'stopped', paused: 'paused',
} satisfies Record<LineageAttempt['status'], string>;

function stageStatus(nodes: RoundNode[]) {
  const statuses = nodes.map(node => stageStatuses[node.attempts.at(-1)?.status ?? 'pending']);
  if (!statuses.length) return;
  if (statuses.every(status => status === 'completed')) return 'completed';
  return ['failed', 'paused', 'stopped', 'running', 'waiting'].find(status => statuses.includes(status)) ?? 'pending';
}

function DatasetFiles({node, report, graphRunId, ...scope}: RequestScope & {node: RoundNode; report?: RoundReport; graphRunId: string}) {
  const attempt = node.attempts.at(-1);
  const canRead = attempt?.status === 'succeeded' || !!report?.files.length;
  const {report: full, loading, unavailable, retry} = useObservationReport(scope.client, scope.projectId,
    {project_node_id: node.node_id, graph_run_id: canRead ? graphRunId : undefined},
    canRead ? [attempt?.stage_run_id ?? '', ...(report?.files.map(file => file.path) ?? [])] : [], scope.options);
  const files = full?.files.length ? full.files : report?.files ?? [];
  return <>
    {files.length > 0 && <DatasetResultPanel files={files} />}
    {loading && <p role="status" className="rsi-detail-help">正在读取本轮数据集文件</p>}
    {unavailable && <p className="rsi-detail-help">暂时无法读取本轮文件详情 <button type="button" onClick={retry}>重新读取</button></p>}
    {!loading && !unavailable && !files.length && <p className="rsi-detail-help">本轮尚无已登记的数据集文件。</p>}
  </>;
}

function trainingBinding(nodeId: string, attempt: LineageAttempt | undefined): RunBinding | undefined {
  const tasks = attempt?.tasks?.filter(task => task.task_id);
  const task = tasks?.length === 1 ? tasks[0] : undefined;
  if (!task?.task_id || !attempt) return;
  const status = task.status === 'submitted' ? 'running' : task.status === 'canceled' ? 'cancelled' : task.status;
  return {project_node_id: nodeId, run_id: task.task_run_id, task_id: task.task_id, platform_node_id: null,
    business_status: status ?? stageStatuses[attempt.status]};
}

function RoundTraining({node, panel, detail, ...scope}: RequestScope & {node: RoundNode; panel?: PanelConfig; detail: LineageRunDetail}) {
  const [choice, setChoice] = useState('');
  const runs = node.attempts.flatMap(attempt => trainingBinding(node.node_id, attempt) ?? []);
  const binding = runs.find(item => item.run_id === choice) ?? trainingBinding(node.node_id, node.attempts.at(-1));
  return <>
    <h4 className="observation-section-title">训练过程曲线</h4>
    {runs.length > 0 && <label className="observation-field">Task ID
      <select value={binding?.run_id ?? ''} onChange={event => setChoice(event.target.value)}>
        {!binding && <option value="">本次尝试尚无训练任务</option>}
        {runs.map(item => <option key={item.run_id} value={item.run_id}>{item.task_id}</option>)}
      </select>
    </label>}
    {binding && panel && detail.training_config_version
      ? <TrainingMetricPanel {...scope} panel={panel} binding={binding} configVersion={detail.training_config_version} graphRunId={detail.run.run_id} />
      : <p className="rsi-detail-help">{binding ? '本轮未记录训练曲线配置。' : '本次尝试尚无可定位的训练任务。'}</p>}
  </>;
}

export function FlywheelNodeDetails({node, report, detail, historical, ...scope}: RequestScope & {
  node: RoundNode; report?: RoundReport; detail: LineageRunDetail; historical: boolean;
}) {
  const attempt = node.attempts.at(-1);
  if (historical) return <>
    <p className="rsi-detail-help">历史尝试仅显示本次已登记的状态和产物；标准报告详情以最新尝试为准。</p>
    {attempt && <>
      <p>尝试 {attempt.attempt} · {stageStatuses[attempt.status]}</p>
      {attempt.task_ids.length > 0 && <p>平台任务 {attempt.task_ids.join('、')}</p>}
      {attempt.outputs.length > 0 ? <ul>{attempt.outputs.map((asset, index) => <li key={index} className="break-all">
        {asset.role} · {asset.uri}
      </li>)}</ul> : <p className="rsi-detail-help">本次尝试未登记产物。</p>}
    </>}
  </>;
  return <>
    {node.node_type === 'dataset' && <DatasetFiles {...scope} node={node} report={report} graphRunId={detail.run.run_id} />}
    {node.node_type === 'train' && <RoundTraining {...scope} node={node} detail={detail}
      panel={detail.training_panels?.find(panel => panel.project_node_id === node.node_id)} />}
    {report?.summaries?.map((summary, i) => <p key={i}>{summary}</p>)}
    {!!report?.metrics.length && <ReportMetrics metrics={report.metrics} groups={[]} asTable />}
    {['eval', 'evaluator'].includes(node.node_type) && (detail.report_status === 'invalid'
      ? <p role="status" className="rsi-detail-help">本轮评测报告无效。</p>
      : !report?.metrics.length && <p className="rsi-detail-help">本轮尚无已登记的评测指标。</p>)}
  </>;
}

function usePublishedPreviews(detail: LineageRunDetail | null, {client, projectId, options}: RequestScope, visible: boolean) {
  useEffect(() => {
    if (!visible || !detail || !['canceled', 'succeeded', 'failed'].includes(detail.run.status)) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function prepare(node: RoundNode, run: LineageRunDetail) {
      const {query, releaseId, revision} = flywheelSelection(node, run);
      if (!query.stage_run_id) return;
      const target = {client, projectId, options, query, releaseId, revision};
      const view = await loadDashboard(target, signal);
      const context = view.context;
      if (!view.template || signal.aborted) return;
      const read = createDashboardReader({...target, view, context, signal});
      if (context.stage_type === 'train' && context.run_id && context.capabilities.includes('getMetrics')) {
        await read('getMetrics', {});
      } else if (context.report_ready && context.capabilities.includes('getReport')) {
        await read('getReport', {});
      }
    }
    const timer = setTimeout(() => {
      if (document.hidden) return;
      for (const stage of ['train', 'eval']) {
        const node = detail.nodes.find(item => (item.node_type === 'evaluator' ? 'eval' : item.node_type) === stage);
        if (node) void prepare(node, detail).catch(() => {});
      }
    }, 350);
    const onHidden = () => { if (document.hidden) controller.abort(); };
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [detail, client, projectId, options, visible]);
}

export function FlywheelObservationModules({detail, round, evaluationReport, resources, baseline: projectBaseline, inspection, visible = true, ...scope}: RequestScope & {
  detail: LineageRunDetail | null;
  round?: DashboardRound;
  baseline?: BaselineInfo;
  inspection?: {nodeId: string};
  evaluationReport?: ReactNode;
  resources: FlywheelResourceObservations;
  visible?: boolean;
}) {
  usePublishedPreviews(detail, scope, visible);
  const directTraining = isDirectTrainingGraph(detail?.nodes.map(node => ({type: node.node_type})));
  const nodeType = detail?.nodes.find(node => node.node_id === inspection?.nodeId)?.node_type;
  const focus = useMemo(() => {
    if (!inspection) return;
    const stage = nodeType ?? inspection.nodeId;
    return {stage: stage === 'evaluator' ? 'eval' : stage, nodeId: inspection.nodeId};
  }, [inspection, nodeType]);
  return <ModuleGrid focus={focus}>{(module, expanded, toggle) => {
    if (directTraining && module.id === 'dataset') return null;
    if (module.id === 'tracer') return <TracerObservationRow key={module.id} {...{module, expanded, toggle, detail, resources}} />;
    if (module.id === 'inference') return <InferenceObservationRow key={module.id} {...{module, expanded, toggle, detail, resources}} />;
    const baseline = module.id === 'baseline' ? projectBaseline : undefined;
    if (!detail) return <ModuleRow key={module.id} module={module} expanded={expanded} toggle={toggle} metric={null} baseline={baseline}>
      {!baseline && <p className="rsi-detail-help">等待轮次记录。</p>}
    </ModuleRow>;
    const {run} = detail;
    const nodes = detail.nodes.filter(node => (node.node_type === 'evaluator' ? 'eval' : node.node_type) === module.stageType);
    const sample = module.id === (directTraining ? 'train' : 'dataset') ? detail.sample_batch : null;
    const metric = nodes.length === 1 ? observationHeadlineMetric(module.stageType, detail.observation_reports?.[nodes[0].node_id]?.metrics) : undefined;
    const score = module.id === 'eval' && nodes.length === 1 && round ? defaultEvaluation(round) : undefined;
    const definitions = score && round ? scoreMetrics(round, score) : [];
    const primary = definitions.find(definition => definition.primary) ?? definitions[0];
    const tasks = nodes.flatMap(node => node.attempts.flatMap(attempt => attempt.task_ids));
    const count = new Set(tasks).size;
    let keyMetric = null;
    if (module.id === 'eval' && detail.report_status === 'invalid') keyMetric = <strong>报告无效</strong>;
    else if (primary && score) keyMetric = <>
      <strong>{metricValue(primary, score.metrics[primary.key])}</strong>
      <small>{primary.label} · #{score.eval_run_id}</small>
    </>;
    else if (metric) keyMetric = <><strong>{formatMetric(metric.value, metric.unit)}</strong><small>{metric.label}</small></>;
    else if (sample) keyMetric = <><strong>{sample.limit}</strong><small>采集条数</small></>;
    else if (module.id === 'train' && count) keyMetric = <strong>{count} {count === 1 ? 'run' : 'runs'}</strong>;
    else if (module.id === 'dataset' && nodes.length) keyMetric = <strong>{nodes.length} {nodes.length === 1 ? 'node' : 'nodes'}</strong>;
    return <ModuleRow key={module.id} module={module} expanded={expanded} toggle={toggle}
      status={stageStatus(nodes)} metric={keyMetric} baseline={baseline}
      onIntent={visible && nodes.length === 1 && ['dataset', 'train', 'eval'].includes(module.id) ? () => {
        const {query, releaseId, revision} = flywheelSelection(nodes[0], detail);
        void loadDashboard({...scope, query, releaseId, revision}).catch(() => {});
      } : undefined}>
      {sample && <p className="break-all">采集 {sample.limit} 条 · 从第 {sample.offset + 1} 组开始 · {sample.source_path}</p>}
      {!nodes.length && !baseline && <p className="rsi-detail-help">本轮没有 {module.label} 记录。</p>}
      {nodes.map(node => {
        const report = detail.observation_reports?.[node.node_id];
        return <section key={`${run.run_id}:${node.node_id}`} data-node-id={nodes.length > 1 ? node.node_id : undefined} className="observation-card">
          {nodes.length > 1 && <h4>{node.title ?? node.node_id}</h4>}
          <FlywheelStageDashboard {...scope} node={node} detail={detail} visible={visible}>{(selectedNode, historical) =>
            <FlywheelNodeDetails {...scope} node={selectedNode} {...{report, detail, historical}} />
          }</FlywheelStageDashboard>
        </section>;
      })}
      {module.id === 'train' && detail.training_base_uri && <p className="break-all">本轮训练基模 · {detail.training_base_uri}</p>}
      {module.id === 'train' && detail.model_uri && <p className="break-all">本轮候选模型 · {detail.model_uri}</p>}
      {module.id === 'eval' && detail.evaluation_dataset_uri && <p className="break-all">本轮评测数据 · {detail.evaluation_dataset_uri}</p>}
      {module.id === 'eval' && evaluationReport}
    </ModuleRow>;
  }}</ModuleGrid>;
}
