import { useEffect, useState, type ReactNode } from 'react';
import type { ProductClient } from '../productClient';
import type { RequestOptions } from '../api';
import type { TrainingProgress } from '../observationsContract';
import { startObservationPolling } from '../observationsPolling';
import { defaultEvaluation, type DashboardRound } from '../flywheelDashboard';
import './ProductionFlywheel.css';
import type { LineageRunDetail } from '../projectLineage';
import {
  cancellationPending,
  stopPendingStage,
  graphRunStatusLabel,
  isRecord,
  pendingArtifactVerificationTask,
  roundLabel,
  stageRunStatusLabel,
  type GraphRun,
  type PublishedGraph,
  type GraphRunDetail,
  type SampleBatchReceipt,
  type StageRun,
  type TaskRun,
} from '../echomindRuntime';
import { collectionSimulationStatus, type CollectionSimulation } from '../echomindResources';
import { PendingStopNotice } from './PendingStopNotice';
import { TrainingPlanRows } from './TrainingPlanRows';

const stagesByType = new Map([
  ['dataset', 'Dataset'], ['train', 'Train'], ['evaluator', 'Eval'], ['eval', 'Eval'],
]);

type Node = LineageRunDetail['nodes'][number];

function executionOrder(nodes: Node[], graph?: PublishedGraph) {
  const ordered: Node[] = [];
  const pending = new Map(nodes.map(node => [node.node_id, node]));
  const rank = ['dataset', 'train', 'evaluator', 'eval'];
  const remaining = [...nodes].sort((a, b) => rank.indexOf(a.node_type) - rank.indexOf(b.node_type));
  while (pending.size) {
    const next = remaining.find(node => pending.has(node.node_id)
      && !graph?.edges?.some(edge => edge.target === node.node_id && pending.has(edge.source))
      && !Object.values(node.bindings ?? {}).some(binding => binding.node_id && pending.has(binding.node_id)));
    if (!next) return [...ordered, ...pending.values()];
    ordered.push(next);
    pending.delete(next.node_id);
  }
  return ordered;
}

interface Step {
  id?: string;
  title: string;
  label: string;
  tone: 'idle' | 'active' | 'waiting' | 'complete' | 'error';
  current?: boolean;
  message?: string | null;
  taskIds?: string[];
  info?: ReactNode;
}

type ProgressSource = {client: ProductClient; projectId: string; options: RequestOptions};

function LiveSteps({source, graphId, nodeId, taskRunId}: {
  source: ProgressSource; graphId: string; nodeId: string; taskRunId: string;
}) {
  const {client, projectId, options} = source;
  const [progress, setProgress] = useState<TrainingProgress>();
  useEffect(() => {
    const poller = startObservationPolling({
      delay: 10000,
      isVisible: () => document.visibilityState !== 'hidden',
      read: signal => client.trainingSeries(projectId, {
        graph_run_id: graphId, project_node_id: nodeId, run_id: taskRunId, limit: 1,
      }, options, signal),
      onData: page => {
        if (page.project_id === projectId && page.graph_run_id === graphId &&
          page.project_node_id === nodeId && page.run_id === taskRunId) setProgress(page.progress);
      },
      onError: () => setProgress(undefined),
    });
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', poller.visibilityChanged);
    };
  }, [client, projectId, options, graphId, nodeId, taskRunId]);
  return progress ? <span>已训练 {progress.current_step}{progress.total_steps ? '/' + progress.total_steps : ''} 步</span> : null;
}

function collectionStep(
  run: GraphRun | undefined, simulation: CollectionSimulation | null,
  receipt: SampleBatchReceipt | null | undefined, sampling: boolean,
): Step {
  if (!run && sampling) return {title: '轨迹采集', label: '正在采集', tone: 'active', current: true};
  if (run && receipt) return {
    title: '轨迹采集', label: '采集完成', tone: 'complete',
    message: `${receipt.limit}/${receipt.limit} 条 · 从第 ${receipt.offset + 1} 组开始`,
  };
  const source = run?.inputs.tracer_batch;
  const fromTracer = isRecord(source) && typeof source.batch_id === 'string' && source.batch_id.trim()
    && typeof source.resource_id === 'string' && source.resource_id.trim() ? source.batch_id : undefined;
  const batchId = run?.source_batch_id
    || fromTracer;
  if (run) {
    if (run.request_id?.startsWith('batch-sample:')) return {title: '轨迹采集', label: '待确认采集记录', tone: 'idle'};
    return batchId || (run.trigger === 'tracer_batch' && run.source_tracer_resource_id)
      ? { title: '轨迹采集', label: '已封批', tone: 'complete', message: batchId }
      : { title: '轨迹采集', label: '使用运行输入', tone: 'idle' };
  }
  if (!simulation) return { title: '轨迹采集', label: '待采集', tone: 'idle' };
  if (simulation.batch_ids.length) {
    const blocked = simulation.status === 'paused' || simulation.status === 'failed';
    return {
      title: '轨迹采集',
      label: blocked ? `已封批 · ${collectionSimulationStatus(simulation)}` : '已封批',
      tone: simulation.status === 'failed' ? 'error' : blocked ? 'waiting' : 'complete',
      current: blocked,
      message: [simulation.batch_ids.join('、'), simulation.error].filter(Boolean).join(' · '),
    };
  }
  return {
    title: '轨迹采集',
    label: collectionSimulationStatus(simulation),
    tone: simulation.status === 'failed' ? 'error' : simulation.status === 'feeding' ? 'active' : 'waiting',
    current: true,
    message: simulation.error || `${simulation.completed_samples}/${simulation.requested_samples} 条`,
  };
}

function stageStep(
  title: string,
  stage: StageRun | undefined,
  run: GraphRun | undefined,
  pendingTask: TaskRun | undefined,
): Step {
  if (!stage) {
    const stopped = run?.status === 'failed' || run?.status === 'canceled';
    return { title, label: stopped ? '未执行' : '待执行', tone: 'idle' };
  }
  const step: Step = {
    title,
    label: stageRunStatusLabel(stage.status),
    tone: 'idle',
    current: run?.current_stage_ids.includes(stage.run_id),
    taskIds: [...new Set(stage.task_runs.flatMap(task => task.provider_run_id ? [task.provider_run_id] : []))],
  };
  if (run && stopPendingStage(run, stage)) return {...step, label: '停止待确认', tone: 'waiting'};
  if (stage.status === 'succeeded') step.tone = 'complete';
  if (stage.status === 'running' || stage.status === 'clarifying') step.tone = 'active';
  if (stage.status === 'failed') {
    step.tone = 'error';
    step.message = stage.error || stage.task_runs.find(task => task.error)?.error || stage.message;
  }
  if (stage.status === 'waiting_user' || stage.status === 'paused' || stage.status === 'waiting_external') {
    step.tone = 'waiting';
    step.message = stage.error || stage.message;
  }
  if (stage.status === 'waiting_external') {
    if (pendingTask && stage.run_id === pendingTask.stage_run_id) {
      if (pendingTask.status === 'submitting') {
        step.label = '等待登录以提交任务';
      } else if (pendingTask.provider_reported_status === 'succeeded') {
        step.label = pendingTask.requires_request_credentials ? '等待登录以校验产物' : '等待校验产物';
        step.message ||= '平台回调已成功';
      } else {
        step.label = '等待登录以查询结果';
      }
    } else if (stage.task_runs.some(task => (task.provider_reported_status ?? task.status) === 'running')) {
      step.label = '平台执行中';
      step.tone = 'active';
    } else if (stage.task_runs.some(task => task.provider_reported_status === 'pending')) {
      step.label = '平台排队中';
    } else if (stage.task_runs.some(task => task.status === 'submitted')) {
      step.label = '已提交平台';
    }
  }
  return step;
}

function resultStep(run: GraphRun | undefined, stages: Step[]): Step {
  const title = '本轮结果';
  if (run?.status === 'succeeded') {
    if (run.training_strategy === 'quick') {
      return { title, label: '验收完成', tone: 'complete', message: '已保留评测报告，验收模型不能上线' };
    }
    const message = run.outcome === 'candidate_recorded'
      ? '已登记候选模型和评测报告，由你选择是否上线'
      : run.promotion_result.reason === 'finalizer_not_configured'
        ? '保留当前线上模型，未配置自动切换'
      : run.outcome === 'baseline_retained' ? '保留当前线上模型'
        : run.outcome === 'promoted' ? '采用候选模型' : undefined;
    return { title, label: '已完成', tone: 'complete', message };
  }
  if (run?.status === 'failed') return { title, label: '失败', tone: 'error' };
  if (run?.status === 'canceled') return { title, label: '已停止', tone: 'idle' };
  if (run?.status === 'paused' && stages.every(stage => !stage.current)) {
    return { title, label: '已暂停', tone: 'waiting', current: true };
  }
  if (run?.status === 'running' && stages.every(stage => stage.tone === 'complete')) {
    return { title, label: '正在处理结果', tone: 'active', current: true };
  }
  return { title, label: '待完成', tone: 'idle' };
}

function FlywheelProgress({ run, simulation, processing, hasDetails, detailError }: {
  run?: GraphRun;
  simulation: CollectionSimulation | null;
  processing: Step[];
  hasDetails: boolean;
  detailError?: string;
}) {
  if (run && !hasDetails) return <p role="status" className="mt-3 text-xs text-slate-600">
    {detailError ? `本轮节点状态读取失败。${detailError}` : '正在读取本轮节点状态…'}
  </p>;
  let total: number, completed: number, summary: string;
  if (run) {
    total = processing.length;
    completed = processing.filter(step => step.tone === 'complete').length;
    const active = processing.filter(step => step.current || step.tone === 'error');
    const status = active.map(step => {
      const tasks = step.taskIds?.length ? ` · 平台任务 ${step.taskIds.join('、')}` : '';
      return `${step.title} ${step.label}${tasks}`;
    }).join('、') || graphRunStatusLabel(run.status);
    summary = run.status === 'canceled' ? '本轮已停止' : `已完成 ${completed}/${total} 个执行节点 · ${status}`;
  } else if (simulation) {
    total = simulation.requested_samples;
    completed = simulation.completed_samples;
    summary = `已采集 ${completed}/${total} 条 · ${collectionSimulationStatus(simulation)}`;
  } else return null;

  return <div className="text-xs text-slate-600">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {run?.status !== 'canceled' && <progress aria-label={run ? '执行节点进度' : '轨迹采集进度'} className="h-1.5 w-28 accent-blue-600"
        value={completed} max={total} />}
      <span role="status">{summary}</span>
    </div>
  </div>;
}

export function ProductionFlywheel({ graph, roundPicker, summary, progressSource, onInspect, run, detail: runDetail, lineageDetail: lineage, detailError, simulation, directTraining, sampling = false, onOpenRun, actions, roundMenu, report, children }: {
  graph?: PublishedGraph;
  roundPicker?: ReactNode;
  summary?: DashboardRound;
  progressSource?: ProgressSource;
  onInspect?: (id: string) => void;
  directTraining?: boolean;
  sampling?: boolean;
  run?: GraphRun;
  detail?: GraphRunDetail;
  lineageDetail?: LineageRunDetail;
  detailError?: string;
  simulation: CollectionSimulation | null;
  onOpenRun: () => void;
  actions?: ReactNode;
  roundMenu?: ReactNode;
  report?: ReactNode;
  children?: ReactNode;
}) {
  const detail = runDetail?.run.run_id === run?.run_id ? runDetail : undefined;
  const lineageDetail = lineage?.run.run_id === run?.run_id ? lineage : undefined;
  const stages = detail?.stage_runs ?? [];
  const pendingTask = detail ? pendingArtifactVerificationTask(detail) : undefined;
  const source: Node[] = lineageDetail?.nodes.length ? lineageDetail.nodes : graph?.nodes?.length
    ? graph.nodes.map(node => ({node_id: node.id, node_type: node.type, title: node.title, attempts: []}))
    : (directTraining ? ['train', 'evaluator'] : ['dataset', 'train', 'evaluator']).map(type =>
      ({node_id: type, node_type: type, attempts: []}));
  const nodes = executionOrder(source, graph);
  const evaluations = summary?.evaluations ?? [];
  const hasEvaluation = evaluations.length > 0;
  const score = defaultEvaluation(summary);
  const plans = Object.values(run?.training_plans ?? {});
  const planned = plans.length === 1 ? plans[0] : undefined;
  const processing: Step[] = nodes.map(node => {
    const kind = stagesByType.get(node.node_type);
    const display = kind ?? node.title ?? node.node_id;
    const title = nodes.filter(other => other.node_type === node.node_type).length > 1 ? node.title || node.node_id : display;
    const latest = node.attempts.at(-1);
    const matches = stages.filter(item => latest ? item.run_id === latest.stage_run_id :
      graph || lineageDetail?.nodes.length ? item.node_id === node.node_id : item.node_type === node.node_type)
      .sort((a, b) => b.attempt - a.attempt || b.created_at.localeCompare(a.created_at));
    const stage = matches.find(item => run?.current_stage_ids.includes(item.run_id)) ?? matches[0];
    const step = stageStep(title, stage, run, pendingTask);
    if (latest && !stage) {
      const tones: Record<StageRun['status'], Step['tone']> = {
        succeeded: 'complete', failed: 'error', running: 'active', clarifying: 'active', pending: 'idle', canceled: 'idle',
        paused: 'waiting', waiting_external: 'waiting', waiting_user: 'waiting',
      };
      step.label = stageRunStatusLabel(latest.status);
      step.tone = tones[latest.status];
      step.taskIds = latest.task_ids;
      step.current = run?.current_stage_ids.includes(latest.stage_run_id);
    }
    if (run?.status === 'canceled' && step.label === '已取消') step.label = '已停止';
    if (hasEvaluation && kind === 'Eval' && run?.status === 'canceled' && step.tone !== 'error') {
      step.label = '已保留评测';
    }
    const ids = (step.taskIds ?? []).filter(id => !id.startsWith('native-evaluation:'));
    if (kind === 'Eval') {
      const progress = summary?.evaluation_progress ?? [];
      const records = [...progress, ...evaluations];
      const workflows = [...new Set(records.flatMap(item => item.workflow_id ? [item.workflow_id] : []))];
      ids.push(...records.flatMap(item => item.task_id ? [item.task_id] : []));
      const done = new Set([
        ...progress.filter(item => item.status === 'completed').map(item => item.step),
        ...evaluations.map(item => item.step ?? 'eval-' + item.eval_run_id),
      ]).size;
      const running = progress.filter(item => item.status === 'running');
      const failed = progress.filter(item => item.status === 'failed');
      step.info = <>
        {!!workflows.length && <span>工作流 {workflows.join('、')}</span>}
        {(done > 0 || progress.length > 0) && <span>已评 {done}{planned?.checkpoints ? '/' + planned.checkpoints : ''} 个检查点</span>}
        {!!running.length && <span>评测中 {running.map(item => 'step ' + item.step).join('、')}</span>}
        {!!failed.length && <span>失败 {failed.length} 个</span>}
        {!hasEvaluation && !progress.length && step.tone === 'active' && <span>等待评测报告</span>}
      </>;
    } else if (kind === 'Train') {
      const plan = run?.training_plans?.[node.node_id];
      const live = step.tone === 'active' && stage?.task_runs.find(task =>
        task.provider_run_id && (task.status === 'running' || task.provider_reported_status === 'running'));
      step.info = <>
        {plan && <span>{plan.algorithm} · {plan.sample_count} 条</span>}
        {plan?.steps != null && <span>计划 {plan.steps} 步</span>}
        {live && progressSource && run && <LiveSteps key={live.task_run_id} source={progressSource}
          graphId={run.run_id} nodeId={node.node_id} taskRunId={live.task_run_id} />}
      </>;
    } else if (stage?.output_refs?.length) {
      step.info = <span>已生成 {stage.output_refs.length} 份产物</span>;
    }
    return {...step, taskIds: [...new Set(ids)], id: lineageDetail?.nodes.length ? node.node_id : node.node_type};
  });
  const sampleBatch = detail?.sample_batch ?? lineageDetail?.sample_batch;
  const result = resultStep(run, processing);
  const count = summary?.collection_count ?? sampleBatch?.limit;
  const collection = collectionStep(run, simulation, sampleBatch, sampling);
  const steps: Step[] = [
    {...collection, id: 'tracer', info: <>
      {count != null && <span>已采集 {count} 条</span>}
      {run?.source_batch_id && <span>{run.source_batch_id}</span>}
      {!run && simulation && <span>{simulation.completed_samples}/{simulation.requested_samples} 条</span>}
    </>},
    ...processing,
    {...result, id: 'inference', info: score ? <>
      {score.step != null && <span>checkpoint-{score.step}</span>}
      <span>评测 #{score.eval_run_id}</span>
      {run?.training_strategy === 'quick' && <span>仅验收</span>}
    </> : result.message},
  ];
  const message = steps.find(step => (step.current || step.tone === 'error') && step.message)?.message
    ?? (score ? result.message : undefined);

  return <section aria-label="生产飞轮" className="fw-panel fw-flow">
    <div className="fw-head">
      <h3>运行工作流</h3>
      {roundPicker}
      {run && <span title={run.run_id}>{!roundPicker && roundLabel(run) + ' · '}{run.status === 'canceled' ? '已停止' : graphRunStatusLabel(run.status)}</span>}
      <div className="fw-actions">{actions}</div>
    </div>
    {run && <PendingStopNotice run={run} detail={detail} />}
    {children}
    <div className="fw-track">
        <ol aria-label="生产飞轮节点">
          {steps.map((step, index) => <li key={index} aria-current={step.current ? 'step' : undefined} data-tone={step.tone}>
            <button type="button" disabled={!onInspect} onClick={() => step.id && onInspect?.(step.id)}
              title={[step.title, step.label, step.taskIds?.join('、'), step.message].filter(Boolean).join(' · ')}>
              <strong>{step.title}</strong>
              <span className="fw-state">{step.label}</span>
              {!!step.taskIds?.length && <span className="fw-id">平台任务 {step.taskIds.join('、')}</span>}
              {step.info && <span className="fw-facts">{step.info}</span>}
              {step.message && <span className="sr-only">{step.message}</span>}
            </button>
          </li>)}
        </ol>
    </div>
    <div className="fw-footer">
      {sampling && !run && <progress aria-label="轨迹采集进度" className="h-1.5 w-28 accent-blue-600" />}
      <FlywheelProgress run={run} hasDetails={!!(detail || lineageDetail)} detailError={detailError} simulation={simulation} processing={processing} />
      {run && <details><summary>本轮参数 · {run.run_id.slice(0, 8)}</summary>
        <span>运行 ID </span><code>{run.run_id}</code><TrainingPlanRows run={run} />
      </details>}
      {run && <div className="fw-actions">
        <button type="button" onClick={onOpenRun} className="fw-link">查看执行记录</button>
        {roundMenu}
      </div>}
    </div>
    {message && !(run && cancellationPending(run)) && <p className="fw-note">{message}</p>}
    {run?.failure?.message && !cancellationPending(run) && !steps.some(step => step.message === run.failure?.message) && <p
      className="mt-3 break-words rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800"
    >{run.failure.message}</p>}
    {report}
  </section>;
}
