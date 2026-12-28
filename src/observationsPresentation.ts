import type { CheckpointProgress, MetricConfig, MetricPoint, ObservationNode, ObservationOverview, ObservationReportIssue, StageAnalysis } from './observationsContract.ts';
import { isRecord } from './echomindRuntime.ts';
import { executionLabel, type ExperimentExecution } from './experimentExecutions.ts';
import type { ConversationSnapshot } from './types.ts';

export const observationModules = [
  { id: 'baseline', label: 'Baseline', stageType: 'init' },
  { id: 'tracer', label: 'Tracer', stageType: 'tracer' },
  { id: 'dataset', label: 'Dataset', stageType: 'dataset' },
  { id: 'train', label: 'Train', stageType: 'train' },
  { id: 'inference', label: 'Inference', stageType: 'inference' },
  { id: 'eval', label: 'Evaluation', stageType: 'eval' },
] as const;
export type ObservationModule = typeof observationModules[number];

export function observationMessage(value: string | null | undefined): string {
  return value?.trim().replace(/[。．.]+$/u, '') ?? '';
}

export function matchesObservationReportVersions(expected: string[], received?: string[]): boolean {
  return !!received?.length && received.every(id => expected.includes(id));
}

export function observationReportReadError(issues: ObservationReportIssue[]) {
  if (issues.some(issue => issue.code === 'unreadable_report')) return '暂时无法读取已登记的报告';
  if (issues.some(issue => issue.code === 'invalid_report')) return '报告已登记，暂时无法解析报告或指标';
  return '已登记的报告未通过当前执行归属校验';
}

export function awaitingCheckpointSelection(node: Pick<ObservationNode, 'type' | 'business_status' | 'evaluation_progress'>) {
  return node.type === 'eval' && !!node.evaluation_progress?.length &&
    ['waiting_analysis', 'report_ready_pending_analysis'].includes(node.business_status);
}

export interface StageReportLink {
  id: string;
  title: string;
  historical: boolean;
  attribution: boolean;
  href?: string;
}

export function stageReportLinks(projectId: string, node: ObservationNode, subject: string,
  runs: ExperimentExecution[], analyses: StageAnalysis[], currentAnalysis?: StageAnalysis): StageReportLink[] {
  const titles = new Map<string, string>();
  const older = new Set(node.historical_report_version_ids ?? []);
  for (const run of runs) {
    if (run.project_id !== projectId || run.stage_id !== node.id || run.role_id !== 'main' ||
        run.report_state !== 'ready' || (run.stage_snapshot?.kind && run.stage_snapshot.kind !== node.type)) continue;
    for (const artifact of run.artifacts ?? []) {
      if (!artifact.artifact_id) continue;
      titles.set(artifact.artifact_id, run.task_name);
      if (run.report_required && !node.current_run_ids.includes(run.run_id)) older.add(artifact.artifact_id);
    }
  }
  const links = new Map<string, StageReportLink>();
  function add(id: string, title: string, historical = false, attribution = false) {
    if (!links.has(id)) links.set(id, { id, title, historical, attribution });
  }
  for (const id of node.analysis_report_version_ids ?? []) add(id, '查看归因报告', false, true);
  for (const id of node.report_version_ids ?? []) add(id, titles.get(id) || subject + '报告');
  if (currentAnalysis?.status === 'ready' && currentAnalysis.report_version_id) {
    add(currentAnalysis.report_version_id, '阶段汇总报告');
  }
  for (const id of older) add(id, titles.get(id) || subject + '报告', true);
  for (const job of analyses) {
    if (job.stage_id === node.id && job.status === 'ready' && job.report_version_id) {
      add(job.report_version_id, '阶段汇总报告', true);
    }
  }
  const current = new Set<string>();
  const ordered = [...(node.evaluation_attempts ?? [])].reverse()
    .sort((a, b) => Number(b.status === 'completed') - Number(a.status === 'completed'));
  for (const attempt of ordered) {
    const url = attempt.platform_url;
    if (!url || !/^https:\/\//i.test(url)) continue;
    const id = `platform-eval:${url}`;
    if (links.has(id)) continue;
    const key = JSON.stringify([attempt.kind, attempt.step, attempt.model]);
    const historical = current.has(key);
    current.add(key);
    const label = attempt.step == null ? '平台评测' : `平台评测 · Checkpoint ${attempt.step}`;
    const title = historical && attempt.run_id != null ? `${label} · Run ${attempt.run_id}` : label;
    links.set(id, { id, title, href: url, historical, attribution: false });
  }
  return Array.from(links.values());
}

export function evaluationSubmissionBlockers(node: ObservationNode) {
  const latest = new Map<string, NonNullable<ObservationNode['evaluation_attempts']>[number]>();
  for (const attempt of node.evaluation_attempts ?? []) {
    const key = JSON.stringify([attempt.training_run_id, attempt.kind, attempt.step, attempt.model]);
    const previous = latest.get(key);
    if (!previous || previous.attempt <= attempt.attempt) latest.set(key, attempt);
  }
  const blockers = new Map<string, Set<number>>();
  for (const { submission_blocker: reason, step, pilot_step, error } of latest.values()) {
    if (!reason || (pilot_step != null && error === 'awaiting_checkpoint_script_verification')) continue;
    const steps = blockers.get(reason) ?? new Set<number>();
    if (step !== null) steps.add(step);
    blockers.set(reason, steps);
  }
  return Array.from(blockers, ([reason, steps]) => ({ reason, steps: [...steps].sort((a, b) => a - b) }));
}

function workspaceModel(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/workspace/') && value === value.trimEnd() &&
    !/[\\:?#\p{C}]|[^\S ]/u.test(value) &&
    !value.split('/').slice(1).some(part => !part || part === '.' || part === '..');
}

// Mirror the registered model binding. The overview and conversation can refresh
// separately, so never join a new report to a previous execution's selection.
export function registeredCheckpointSelection(
  snapshot: ConversationSnapshot | null | undefined,
  overview: Pick<ObservationOverview, 'project_id' | 'plan_sequence'>, node: ObservationNode,
) {
  if (node.type !== 'eval' || node.business_status !== 'succeeded' || node.delivery_status ||
      node.current_run_ids.length !== 1 || node.report_version_ids?.length !== 1 || node.analysis_report_version_ids?.length ||
      !snapshot?.project || snapshot.project.project_id !== overview.project_id ||
      overview.plan_sequence == null || snapshot.project.plan_sequence !== overview.plan_sequence) return;
  const reportId = node.report_version_ids[0];
  const runs = snapshot.experiment_executions?.filter(run => run.project_id === overview.project_id &&
    run.plan_sequence === overview.plan_sequence && run.stage_id === node.id && run.role_id === 'main') ?? [];
  const run = runs.find(item => item.run_id === node.current_run_ids[0]);
  if (!reportId || !run || snapshot.project.superseded_task_ids?.includes(run.task_id) ||
      runs.some(other => other !== run && (other.run_id === run.run_id ||
        (other.task_id === run.task_id && (other.plan_attempt ?? 1) >= (run.plan_attempt ?? 1))))) return;
  const comparison = run.metrics?.checkpoint_comparison;
  if (run.stage_snapshot?.kind !== 'eval' || run.state !== 'succeeded' ||
      run.report_state !== 'ready' || !run.report_evidence_key || run.artifacts?.length !== 1 ||
      run.artifacts[0].artifact_id !== reportId || !isRecord(comparison)) return;
  const {selected_step: step, selected_model: model} = comparison;
  if (typeof step !== 'number' || !Number.isSafeInteger(step) || step <= 0 || !workspaceModel(model) ||
      !Object.values(run.delivery_outputs ?? {}).includes(model)) return;
  return { step, model, reportId };
}

// Read the persisted winner. Do not re-rank or infer a model from a report summary.
export function checkpointSelection(report: Record<string, unknown>) {
  const {selected_step: step, selected_model: model, selected_checkpoint: checkpoint, training_run: training} = report;
  if (typeof step !== 'number' || !Number.isSafeInteger(step) || step <= 0 ||
      typeof training !== 'string' || !training || typeof checkpoint !== 'string' || !checkpoint ||
      !workspaceModel(model) ||
      report.error || !Array.isArray(report.failed_steps) || report.failed_steps.length ||
      !Array.isArray(report.attempt_ids) || !Array.isArray(report.reports)) return;
  const matches = report.reports.filter(isRecord).filter(row => row.step === step);
  const winner = matches[0];
  if (matches.length !== 1 || winner.status !== 'completed' || winner.model_path !== model ||
      winner.checkpoint !== checkpoint || typeof winner.attempt_id !== 'string' ||
      !report.attempt_ids.includes(winner.attempt_id)) return;
  const identity = winner.verified_execution;
  if (!isRecord(identity) || identity.training_run !== training || identity.step !== step ||
      identity.checkpoint !== checkpoint || identity.model_path !== model ||
      typeof identity.run_id !== 'number' || !Number.isSafeInteger(identity.run_id) || identity.run_id <= 0) return;
  const metrics = isRecord(winner.metrics) ? winner.metrics : {};
  const order = Array.isArray(report.ranking_order) ? report.ranking_order : [];
  const labels = order.slice(0, 3).flatMap(term =>
    typeof term === 'string' ? [term.replace(/^-/, '')] : []);
  const scores = [...new Set([...labels, 'num_samples'])].flatMap(key => {
    if (!key || key.length > 96) return [];
    let value: unknown = metrics;
    for (const part of Object.hasOwn(metrics, key) ? [key] : key.split('.')) {
      if (!part || !isRecord(value) || !Object.hasOwn(value, part)) return [];
      value = value[part];
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) return [];
    const label = key === 'num_samples' ? '样本数' : key === 'micro_f1' ? 'micro-F1' : key;
    const text = key === 'micro_f1' && value >= 0 && value <= 1
      ? (100 * value).toFixed(2) + '%' : formatMetric(value);
    return [{key, label, text}];
  });
  return { step, model, runId: identity.run_id, scores };
}

const checkpointPhases = {
  preflight: '脚本预检', merge: '模型合并', pilot: '等待首评', capacity: '等待评测名额', submission: '提交评测',
  execution: '平台执行', verified: '评分核验', publish: '报告发布',
} as const;

const checkpointReasons: Record<string, string> = {
  gpu_unavailable: '等待评测 GPU',
  'Job submission awaits reconciliation': '确认评测任务是否已创建',
  'Run submission awaits reconciliation': '确认评测是否已启动',
  preflight_authentication: '等待恢复登录',
  preflight_workspace_unavailable: '等待沙箱恢复',
  preflight_storage_unavailable: '等待评测数据可读',
  preflight_model_unavailable: '等待脚本生成服务恢复',
  preflight_generation_retry: '评分脚本生成中断，正在重试',
  preflight_input_invalid: '评测输入校验失败',
  preflight_repair_1: '首次校验未通过，正在自动修复（1/3）',
  preflight_repair_2: '正在自动修复评分脚本（2/3）',
  preflight_repair_3: '正在自动修复评分脚本（3/3）',
  preflight_repair_exhausted: '自动修复 3 次后，脚本预检仍未通过',
  script_validation_failed: '评分脚本校验失败',
  checkpoint_script_repair_required: '首评失败，等待修复',
  checkpoint_save: '检查点保存失败',
  model_preparation: '模型准备失败',
  'Update the platform login to publish the evaluation report': '等待恢复登录',
  'Report HTML validation failed': '等待报告校验重试',
  'ATIF not available': '等待平台轨迹文件',
  'Storage report upload failed': '等待存储恢复',
  'Storage report ready; platform HTML update pending': '等待平台更新报告',
};

export function checkpointDuration(ms: number) {
  return ms < 1000 ? Math.round(ms) + ' 毫秒' : (ms / 1000).toFixed(1) + ' 秒';
}

const studioIntervals = [
  ['start_to_node_18', '开始至节点 18'],
  ['node_18', '节点 18'],
  ['node_18_to_10', '节点间隔'],
  ['node_10', '节点 10'],
  ['node_10_to_finish', '节点 10 结束至任务完成'],
] as const;

export function checkpointStudioTiming(item: CheckpointProgress) {
  const times = item.platform_timings_ms;
  if (!times || item.phase !== 'execution' || item.status !== 'completed') return;
  const measured = (ms?: number): ms is number =>
    ms != null && Number.isSafeInteger(ms) && ms >= 0 && ms <= 604800000;
  if (!measured(times.task)) return;
  const parts = studioIntervals.flatMap(([field, label]) => {
    const ms = times[field];
    return measured(ms) ? [{ label, ms }] : [];
  });
  const covered = parts.reduce((sum, part) => sum + part.ms, 0);
  if (covered > times.task || (parts.length === studioIntervals.length && covered !== times.task)) return;
  return { task: times.task, parts,
    createdToStart: measured(times.created_to_start) ? times.created_to_start : undefined };
}

export function checkpointExecutionParts(item: CheckpointProgress) {
  const times = item.execution_breakdown_ms;
  if (!times || item.phase !== 'execution' || item.status !== 'completed') return [];
  const parts = [
    { label: '进程启动前', ms: times.submit_to_worker },
    { label: '模型推理', ms: times.inference },
    { label: '进程内其他工作', ms: times.worker_other },
    { label: '等待结果回读', ms: times.worker_end_to_completion_observed },
  ];
  if (!parts.every(({ms}) => Number.isSafeInteger(ms) && ms >= 0)) return [];
  const observed = times.finish_to_observed;
  const tail = times.worker_end_to_completion_observed;
  if (observed != null && Number.isSafeInteger(observed) && observed >= 0 && observed <= tail) {
    parts.pop();
    parts.push(
      { label: '进程结束至平台完成', ms: tail - observed },
      { label: '平台完成至回读', ms: observed },
    );
  }
  const total = parts.reduce((sum, part) => sum + part.ms, 0);
  return total ? parts.map(part => ({ ...part, share: part.ms / total })) : [];
}

export function checkpointProgressLabel(item: CheckpointProgress) {
  const title = item.reason === 'model_ready_check' ? '模型就绪检查' : checkpointPhases[item.phase];
  const reason = item.reason && Object.hasOwn(checkpointReasons, item.reason) ? checkpointReasons[item.reason] : '';
  if (item.status === 'failed') return reason || title + '失败';
  if (item.phase === 'preflight' && item.status === 'completed') {
    if (item.reason === 'preflight_worker_revalidated') return '脚本预检完成 · 已复验原脚本';
    if (item.reason === 'preflight_generation_retried') return '脚本预检完成 · 已重试生成';
    const repairs = /^preflight_repaired_([1-3])$/.exec(item.reason ?? '');
    return repairs ? `脚本预检完成 · 自动修复 ${repairs[1]} 次` : '脚本预检完成';
  }
  if (item.phase === 'capacity') return item.status === 'completed' ? '已获得评测名额' : title;
  if (item.status === 'completed') return item.phase === 'verified' ? '评分已核验'
    : item.phase === 'publish' ? '报告已发布' : title + '完成';
  if (item.phase === 'submission' && item.status === 'waiting') return reason || '等待提交评测';
  if (item.phase === 'pilot' && item.pilot_step != null) return reason || '等待第 ' + item.pilot_step + ' 步首评通过';
  if (item.phase === 'publish') return '评分已核验 · ' + (reason || '报告待发布');
  return reason || title + '中';
}

export function checkpointProgressRows(node: ObservationNode) {
  const groups = new Map<string, CheckpointProgress[]>();
  const attempts = node.evaluation_attempts ?? [];
  const events = [...(node.evaluation_progress ?? [])].sort((a, b) => a.started_at - b.started_at);
  for (const item of events) {
    const key = JSON.stringify([item.training_run, item.step]);
    const previous = groups.get(key) ?? [];
    if (!previous.length) groups.set(key, previous);
    previous.push(item);
  }
  const runs = [...new Set(events.map(item => item.training_run))];
  return Array.from(groups, ([key, history]) => {
    const last = history.at(-1)!;
    const current = attempts.filter(attempt => attempt.kind === 'checkpoint' &&
      attempt.training_run_id === last.training_run && attempt.step === last.step)
      .sort((a, b) => b.attempt - a.attempt)[0];
    let label = checkpointProgressLabel(last);
    if (current?.status === 'failed') label = '评测失败';
    else if (current?.status === 'completed') label = '报告已发布';
    else if (current && (current.attempt > last.attempt || last.phase === 'merge')) {
      label = current.run_id != null ? '平台执行中' : '等待提交';
    } else if (current?.phase === 'waiting_report' && !current.scoring_verified) label = '等待评分核验';
    const prefix = runs.length > 1 ? '训练 ' + (runs.indexOf(last.training_run) + 1) + ' · ' : '';
    return { key, history, label, name: prefix + (last.step == null ? '脚本' : 'CK ' + last.step),
      failed: current ? current.status === 'failed' : last.status === 'failed',
      complete: current ? current.status === 'completed'
        : last.status === 'completed' && (last.phase === 'preflight' || last.phase === 'publish'),
      runId: current?.run_id ?? last.run_id };
  });
}

export function checkpointProgressSummary(node: ObservationNode) {
  const rows = checkpointProgressRows(node);
  if (!rows.length) return;
  const latest = rows.at(-1)!.history[0].training_run;
  const current = rows.filter(row => row.history[0].training_run === latest);
  const focus = current.find(row => row.failed) ?? current.find(row => !row.complete) ?? current.at(-1)!;
  const event = focus.history.at(-1)!;
  const count = current.filter(row => row.history[0].step != null && row.complete).length;
  return {
    label: focus.label,
    detail: focus.complete && count ? count + ' 份报告'
      : event.step != null ? focus.name : undefined,
    status: focus.failed ? 'failed' : focus.complete || event.status === 'waiting' ? 'waiting' : 'running',
  };
}

export function observationHeadlineMetric(
  stageType: string, metrics?: NonNullable<StageAnalysis['result']>['metrics'], primaryMetric?: string,
) {
  const available = metrics?.filter(metric => Number.isFinite(metric.value));
  if (stageType === 'eval' && primaryMetric) {
    const matching = available?.filter(metric => metric.label === primaryMetric);
    if (matching?.length === 1) return matching[0];
  }
  const result = available?.find(metric => metric.label === 'result_accuracy');
  if (stageType !== 'init' && stageType !== 'eval') return result ?? available?.[0];
  const headline = result ?? available?.find(metric => metric.label === 'label_accuracy')
    ?? available?.find(metric => metric.label === 'accuracy')
    ?? available?.find(metric => metric.unit !== 'count' && !/^(evaluated_samples|num_samples|sample_count|total_samples)$/.test(metric.label));
  return headline ?? (stageType === 'init' ? undefined : available?.[0]);
}

// The labels and tone groups follow the approved RSI HTML demo.
const statusGroups = {
  running: ['running', 'run', 'serving', 'feeding', 'active', 'busy'],
  success: ['completed', 'succeeded', 'ready', 'healthy', 'ok', 'enabled'],
  error: ['failed', 'error', 'unavailable', 'down', 'unhealthy'],
  warning: ['paused', 'stale', 'degraded', 'dry-run'],
};
export function observationStatusTone(status: string): string {
  return Object.entries(statusGroups).find(([, values]) => values.includes(status))?.[0] ?? 'neutral';
}
export function observationBusinessStatus(status?: string): string {
  if (!status) return 'pending';
  if (['idle', 'pending', 'waiting', 'stopped', 'needs_input', ...Object.values(statusGroups).flat()].includes(status)) return status === 'succeeded' ? 'completed' : status;
  if (['terminated', 'cancelled', 'abandoned', 'rejected'].includes(status)) return 'stopped';
  if (['preparing', 'waiting_platform', 'waiting_receipt', 'submitting', 'analyzing', 'waiting_analysis', 'waiting_artifacts', 'agent_completed', 'cancel_requested'].includes(status)) return 'running';
  if (status === 'reported') return 'completed';
  return 'pending';
}
export function observationStageMessage(subject: string, status?: string): string {
  if (!status) return `正在读取${subject}状态`;
  if (status === 'pending' || status === 'idle') return `${subject}尚未开始`;
  if (status === 'waiting') return `${subject}已开始，等待后续任务`;
  if (status === 'paused') return `${subject}已暂停`;
  if (status === 'cancelled') return `${subject}已取消`;
  if (status === 'stopped') return `${subject}已停止`;
  if (status === 'needs_input') return `${subject}正在等待确认`;
  if (status === 'failed') return `${subject}执行失败`;
  const tone = observationStatusTone(status);
  if (tone === 'running') return `${subject}正在执行`;
  if (tone === 'success') return `${subject}已完成，暂无可展示的结果`;
  return `${subject}状态暂不可用`;
}

export function observationReportMessage(subject: string, businessStatus: string, reportStatus?: StageAnalysis['status']): string {
  if (businessStatus === 'waiting_receipt') return executionLabel(businessStatus);
  if (businessStatus === 'waiting_delivery') return '结果已返回，等待提交报告';
  if (businessStatus === 'report_ready_pending_analysis') return '报告已交付，等待阶段分析';
  if (reportStatus === 'queued') return '正在校验产物并生成报告';
  if (reportStatus === 'failed') return `${subject}已完成，报告生成失败`;
  if (reportStatus === 'ready') return '报告已生成，详情暂不可用';
  if (businessStatus === 'waiting_analysis') return `${subject}结果已返回，等待分析与交付`;
  const status = observationBusinessStatus(businessStatus);
  if (status === 'completed') return `${subject}已完成，等待产物版本登记`;
  return observationStageMessage(subject, businessStatus === 'cancelled' ? businessStatus : status);
}

export function observationNodeStatus(
  overview: ObservationOverview,
  node: ObservationOverview['nodes'][number],
  snapshot?: ConversationSnapshot | null,
): string {
  const status = node.business_status;
  if (status === 'succeeded' || status === 'waiting_analysis') {
    if (node.delivery_status === 'failed') return 'failed';
    if (node.delivery_status === 'registering') return 'waiting_analysis';
    if (node.delivery_status === 'pending') return 'waiting_delivery';
    if (status === 'waiting_analysis' && node.report_version_ids?.length) return 'report_ready_pending_analysis';
  }
  const project = snapshot?.project;
  if (status !== 'running' || !project || project.project_id !== overview.project_id ||
      project.plan_sequence !== overview.plan_sequence || !node.current_run_ids.length) return status;

  const taskIds = new Set(project.plan.tasks?.filter(task => task.stage_id === node.id).map(task => task.id));
  if (!taskIds.size || taskIds.size !== node.current_run_ids.length) return status;

  const latestByTask = new Map<string, ExperimentExecution>();
  const attempt = (runId: string) => Number(runId.slice(runId.lastIndexOf(':') + 1));
  for (const run of snapshot?.experiment_executions ?? []) {
    if (run.project_id !== overview.project_id || run.plan_sequence !== overview.plan_sequence ||
        run.stage_id !== node.id || run.role_id !== 'main' || !taskIds.has(run.task_id)) continue;
    const previous = latestByTask.get(run.task_id);
    if (!previous || attempt(run.run_id) > attempt(previous.run_id)) latestByTask.set(run.task_id, run);
  }
  const runs = [...latestByTask.values()];
  if (runs.length !== taskIds.size || runs.some(run => !node.current_run_ids.includes(run.run_id))) return status;
  if (runs.some(run => run.state === 'waiting_receipt') &&
      runs.every(run => ['waiting_receipt', 'waiting_analysis', 'succeeded'].includes(run.state))) return 'waiting_receipt';
  return runs.some(run => run.state === 'waiting_analysis') &&
    runs.every(run => run.state === 'waiting_analysis' || run.state === 'succeeded')
    ? node.report_version_ids?.length ? 'report_ready_pending_analysis' : 'waiting_analysis' : status;
}

export function observationEvidenceVersion(snapshot: ConversationSnapshot | null | undefined, projectId: string): string {
  if (snapshot?.project?.project_id !== projectId) return '';
  const runs = (snapshot.experiment_executions ?? []).filter(run => run.project_id === projectId && run.role_id === 'main');
  const tasks = (snapshot.external_tasks ?? []).map(task => [task.task_id, task.status]);
  return JSON.stringify([
    snapshot.project.plan_sequence,
    runs.map(run => [run.run_id, run.state, run.report_state, run.platform_task_id,
      run.artifacts?.map(artifact => artifact.artifact_id)]),
    tasks,
    snapshot.stage_analyses?.map(job => [job.job_id, job.status]),
  ]);
}

export function trainingPanelBindings(overview: ObservationOverview | null, projectNodeId: string) {
  return overview?.bindings.filter(binding => binding.project_node_id === projectNodeId) ?? [];
}

export function formatTrainingMetric(value: number | null | undefined, metric: MetricConfig): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const key = metric.key.replace(/^(train|eval)[/_.]/, '');
  if (key === 'loss' && metric.unit === 'number') return value.toFixed(5);
  const display = metric.unit === 'ratio' ? value * 100 : value;
  const suffix = metricUnitSuffix(metric.unit);
  if (key === 'learning_rate') {
    const rounded = Number(display.toPrecision(4));
    const decimal = String(rounded);
    return `${decimal.length > 9 ? rounded.toExponential() : decimal}${suffix}`;
  }
  if (display !== 0 && Math.abs(display) < 0.0001) {
    return `${Number(display.toPrecision(6))}${suffix}`;
  }
  return formatMetric(value, metric.unit);
}

export function formatMetric(value: number | null | undefined, unit: string = 'number'): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const display = unit === 'ratio' ? value * 100 : value;
  return `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(display)}${metricUnitSuffix(unit)}`;
}

function metricUnitSuffix(unit: string): string {
  if (unit === 'ratio' || unit === 'percent') return '%';
  if (unit === 'seconds') return ' s';
  if (!unit || unit === 'number' || unit === 'count') return '';
  return ` ${unit}`;
}
export function pointAxis(point: MetricPoint, metric: MetricConfig): number | null {
  return metric.axis === 'log_step' ? point.log_step : metric.axis === 'training_step' ? point.training_step : point.time;
}
export function trainingCurvePath(points: { x: number; y: number }[]): string {
  if (points.length < 2) return '';
  const slopes = points.slice(1).map((point, index) => {
    const previous = points[index];
    return point.x === previous.x ? 0 : (point.y - previous.y) / (point.x - previous.x);
  });
  // Limit each tangent to the smaller adjacent slope to avoid overshooting either sample.
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1] ?? slopes[index];
    const after = slopes[index] ?? before;
    return Math.sign(before) === Math.sign(after)
      ? Math.sign(before) * Math.min(Math.abs(before), Math.abs(after))
      : 0;
  });
  const segments = points.slice(1).map((point, index) => {
    const previous = points[index];
    const third = (point.x - previous.x) / 3;
    if (third === 0) return `L${point.x} ${point.y}`;
    return `C${previous.x + third} ${previous.y + tangents[index] * third}, ${point.x - third} ${point.y - tangents[index + 1] * third}, ${point.x} ${point.y}`;
  });
  return `M${points[0].x} ${points[0].y} ${segments.join(' ')}`;
}

export function mergePoints(previous: MetricPoint[], incoming: MetricPoint[], limit = 1000): MetricPoint[] {
  const points = new Map(previous.map(point => [point.source_point_id, point]));
  for (const point of incoming) points.set(point.source_point_id, point);
  return [...points.values()].sort((a, b) => a.log_step - b.log_step).slice(-limit);
}
