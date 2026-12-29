import { useEffect, useRef, useState } from 'react';
import type { ConversationSnapshot } from '../types';
import { executionProgressLabel, type ExperimentExecution } from '../experimentExecutions';
import { inheritedDatasetPlans, projectAtRound, projectContinuationTaskId, projectPlanRounds, researchRounds, stageOperations } from '../preparation';
import { LifecycleAction, type LifecycleControl } from './LifecycleAction';
import { WorkflowStageRow } from './WorkflowPlanPreview';

const BASELINE_ANALYSIS_TITLE = '基线解读与 badcase 归因';

function baselineAnalysisTurnStatus(snapshot: ConversationSnapshot, taskId: string): string | undefined {
  const projectId = snapshot.project?.project_id;
  if (!projectId) return;
  const matchesTask = (command: string | null | undefined) => projectContinuationTaskId(command, projectId) === taskId;
  if (snapshot.experiment_queue?.some(task => matchesTask(task.task_id))) return '排队中';
  const activeRunId = snapshot.active_run_id;
  if (snapshot.status === 'running' && activeRunId && (
    matchesTask(snapshot.task_runs?.[activeRunId]?.task_id) ||
    snapshot.timeline.some(item => 'run_id' in item && item.run_id === activeRunId && matchesTask(item.task_id))
  )) return '正在分析';
  const latestTask = snapshot.timeline.findLast(item => item.task_id)?.task_id;
  return snapshot.status === 'paused' && matchesTask(latestTask) ? '已暂停' : undefined;
}

function statusLabel(run: ExperimentExecution) {
  if (run.report_evidence_key && run.state === 'succeeded') return '执行已完成';
  if (run.report_required || run.state === 'waiting_analysis') return executionProgressLabel(run);
  return run.state === 'succeeded' || run.state === 'reported' ? '已完成' : executionProgressLabel(run);
}

function deliveryLabel(run: ExperimentExecution) {
  if (run.state !== 'succeeded' && run.state !== 'reported' && run.state !== 'waiting_analysis') return null;
  switch (run.report_state) {
    case 'ready': return '报告已就绪';
    case 'registering': return '正在登记产物';
    case 'registration_failed': return '产物登记失败';
    case 'failed': return '报告生成失败';
    case 'not_started': return null;
    case 'queued': return '等待生成报告';
    case 'running': return '正在生成报告';
    default: return `报告状态：${run.report_state}`;
  }
}

function ReportLink({id, title}: {id: string; title: string}) {
  return <a href={`#echomind-report=${encodeURIComponent(id)}&view=readable`}
    className="break-all text-xs font-medium text-violet-700 underline underline-offset-2">{title} · {id}</a>;
}

function RunReports({run}: {run?: ExperimentExecution}) {
  if (run?.report_state !== 'ready') return null;
  return run.artifacts?.map(artifact => artifact.artifact_id &&
    <ReportLink key={artifact.artifact_id} id={artifact.artifact_id} title="查看报告" />);
}

function stageSummaries(analyses: ConversationSnapshot['stage_analyses'], sequence: number | null,
  stageId: string, attempts: ExperimentExecution[]) {
  return analyses?.filter(item => item.plan_sequence === sequence && item.stage_id === stageId &&
    item.status === 'ready' && item.report_version_id && item.run_ids.length > 0 &&
    item.run_ids.every(runId => attempts.some(run => run.run_id === runId)));
}

export function ResearchHistory({history, analyses, initialSequence, selectedSequence, activeSequence, onClose}: {
  history: ReturnType<typeof researchRounds>['history'];
  analyses: ConversationSnapshot['stage_analyses'];
  initialSequence?: number;
  selectedSequence?: number;
  activeSequence?: number;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [version, setVersion] = useState(String(initialSequence ?? selectedSequence ?? history[0][0]));
  const [sequence, {plan, stages}] = history.find(([id]) => String(id) === version) ?? history[0];
  const planned = new Map(plan?.stages.map(stage => [stage.id, stage]));
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} onCancel={onClose} aria-label="计划版本记录"
    className="fixed inset-0 m-auto max-h-[86dvh] w-[min(1120px,94vw)] overflow-auto rounded-xl bg-slate-50 p-5 text-slate-800 shadow-xl backdrop:bg-slate-900/40">
    <header className="mb-4 flex flex-wrap items-center gap-3">
      <h2 className="font-semibold">计划版本记录</h2>
      <select aria-label="研发计划版本" value={String(sequence)} onChange={event => setVersion(event.target.value)}
        className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm">
        {history.map(([id, revision]) => <option key={String(id)} value={String(id)}>
          {id == null ? '未标注版本' : `计划 V${id}`}{revision.replaced && ' · 已替换'}
        </option>)}
      </select>
      <span className="text-xs text-slate-500">只读 · {stages.size} 个阶段</span>
      {activeSequence != null && <span className="text-xs text-slate-500">当前生效 V{activeSequence}</span>}
      <button type="button" className="ml-auto rounded-md border bg-white px-3 py-1.5 text-sm" onClick={onClose}>返回工作台</button>
    </header>
    {plan && <div className="mb-4 text-sm leading-6 text-slate-700">
      <p>{plan.goal}</p>
      {plan.edges.length > 0 && <p className="mt-1 text-xs text-slate-500">
        {plan.edges.map(edge => `${planned.get(edge.source)?.name ?? edge.source} → ${planned.get(edge.target)?.name ?? edge.target}`).join('　·　')}
      </p>}
    </div>}
    <div className="grid items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(270px,100%),1fr))]">
      {Array.from(stages, ([id, attempts]) => {
        const stage = planned.get(id) ?? attempts.find(run => run.stage_snapshot)?.stage_snapshot;
        const summaries = stageSummaries(analyses, sequence, id, attempts);
        return <section key={id} className="min-w-0 break-words rounded-lg border border-slate-200 bg-white p-4">
          <h3 className="text-sm font-semibold">{stage?.name || id}</h3>
          {!attempts.length && <p className="mt-2 text-xs text-slate-500">{planned.get(id)?.enabled ? '无执行记录' : '未启用'}</p>}
          {attempts.map(run => <article key={run.run_id} className="mt-3 grid gap-1.5 border-t pt-3 text-xs">
            <h4 className="font-medium">{run.task_name}{run.plan_attempt != null && ` · 第 ${run.plan_attempt} 次`}</h4>
            <p className="text-slate-600">{statusLabel(run)}{run.platform_task_id && ` · Studio 任务 #${run.platform_task_id}`}</p>
            {run.waiting_reason && <p className="text-amber-800">{run.waiting_reason}</p>}
            <RunReports run={run} />
          </article>)}
          {summaries?.map(item => <div className="mt-3 border-t pt-2" key={item.job_id}>
            <ReportLink id={item.report_version_id!} title="阶段汇总" />
          </div>)}
        </section>;
      })}
    </div>
  </dialog>;
}

export function StageWorkspace({ snapshot, roundId, onRoundChange, onOpenRuntime, cleanup }: {
  cleanup?: LifecycleControl;
  snapshot: ConversationSnapshot; roundId: string; onRoundChange: (id: string) => void; onOpenRuntime?: () => void;
}) {
  const [selectedRuns, setSelectedRuns] = useState<Record<string, string>>({});
  const [historyProject, setHistoryProject] = useState<string | null>(null);
  const currentProject = snapshot.project;
  if (!currentProject) return null;
  const rounds = projectPlanRounds(currentProject, snapshot.experiment_executions ?? []);
  const latestRound = rounds.at(-1);
  const round = rounds.find(item => item.id === roundId) ?? latestRound;
  const isLatest = round === latestRound;
  const project = projectAtRound(currentProject, round?.planSequence);
  const inherited = inheritedDatasetPlans(round).flatMap(({planSequence, stageIds}) => {
    const source = projectAtRound(currentProject, planSequence);
    return source.plan.stages.filter(stage => stageIds.includes(stage.id))
      .map(stage => ({stage, source, key: `history:${planSequence}:${stage.id}`}));
  });
  const {current: executions, history} = researchRounds(currentProject, snapshot.experiment_executions ?? [], snapshot.preparation);
  const archived = new Map(history);
  const catalog = snapshot.preparation?.policy.workflow_nodes;
  const known = new Set(project.plan.stages.map(stage => stage.id));
  const showHistorical = !inherited.length && rounds.length <= 1 && !history.length;
  const historical = !showHistorical ? [] : executions.filter(run => run.stage_id && !known.has(run.stage_id) && run.stage_snapshot)
    .filter((run, index, all) => all.findIndex(other => other.stage_id === run.stage_id) === index)
    .map(run => ({ id: run.stage_id!, kind: run.stage_snapshot!.kind, name: run.stage_snapshot!.name, description: '历史阶段', enabled: false, placeholder: false }));
  const roundIds = round && new Set(round.stageIds);
  const currentStages = showHistorical ? [...project.plan.stages, ...historical]
    : project.plan.stages.filter(stage => roundIds?.has(stage.id));
  const stages = [...inherited, ...currentStages.map(stage => ({stage, source: project, key: stage.id}))];
  const stageActivity = new Map(stages.map(({stage, source, key}) => {
    const stageRuns = source === currentProject
      ? executions.filter(run => run.stage_id === stage.id)
      : archived.get(source.plan_sequence)?.stages.get(stage.id) ?? [];
    const supersededTasks = new Set(source.superseded_task_ids ?? []);
    const pendingTasks = new Set(source.plan_extensions?.filter(item => item.approved === false).flatMap(item => [...item.added_task_ids, ...(item.updated_task_ids ?? [])]));
    const tasks = (source.plan.tasks ?? []).filter(task => task.stage_id === stage.id);
    const replaced = tasks.length > 0 && tasks.every(task => supersededTasks.has(task.id));
    const separateAnalysis = stage.kind === 'init' || (tasks.some(task => task.kind !== 'analysis') &&
      stageRuns.some(run => run.report_evidence_key));
    const analysisTasks = separateAnalysis ? tasks.filter(task => task.kind === 'analysis') : [];
    const analysisTaskIds = new Set(analysisTasks.map(task => task.id));
    const runs = stageRuns.filter(run => !analysisTaskIds.has(run.task_id));
    const operations = stageOperations({...snapshot, project: source}, stage.id);
    const lastActivity = new Map<string, number>();
    for (const operation of operations) {
      const runId = operation.execution!.task_run_id;
      const seq = operation.completed_seq ?? operation.started_seq;
      lastActivity.set(runId, Math.max(lastActivity.get(runId) ?? 0, seq));
    }
    const currentRuns = runs.filter(run => run.plan_attempt == null || !runs.some(other =>
      other.task_id === run.task_id && (other.plan_attempt ?? 1) > run.plan_attempt!));
    const last = currentRuns.at(-1);
    // A newly queued execution may not have produced any agent activity yet.
    const latest = last && lastActivity.has(last.run_id)
      ? currentRuns.reduce((current, run) =>
        (lastActivity.get(run.run_id) ?? -1) > (lastActivity.get(current.run_id) ?? -1) ? run : current, last)
      : last;
    const byTask = new Map<string, typeof runs>();
    for (const run of runs) {
      const attempts = byTask.get(run.task_id) ?? [];
      attempts.push(run);
      byTask.set(run.task_id, attempts);
    }
    const planned = tasks.filter(task => !analysisTaskIds.has(task.id) && !supersededTasks.has(task.id));
    const current = planned.map(task => currentRuns.filter(run => run.task_id === task.id)
      .sort((a, b) => (a.plan_attempt ?? 1) - (b.plan_attempt ?? 1)).at(-1));
    const isComplete = (run?: ExperimentExecution) => run?.state === 'succeeded' || run?.state === 'reported';
    const unfinished = current.find(run => run && !isComplete(run));
    const pendingDelivery = current.find(run => run?.report_required &&
      isComplete(run) && run.report_state !== 'ready');
    const executionRuns = current.filter((_, index) => planned[index].kind !== 'analysis');
    const waitingForAnalysis = !pendingDelivery && executionRuns.length > 0 && executionRuns.every(isComplete) &&
      executionRuns.some(run => run?.report_state === 'ready') && current.some((run, index) =>
        planned[index].kind === 'analysis' && (!run || ['queued', 'preparing', 'analyzing', 'waiting_analysis'].includes(run.state)));
    let status = latest ? statusLabel(latest) : '待执行';
    if (planned.length > 1 && latest) {
      if (waitingForAnalysis) status = '报告已交付 · 等待阶段分析';
      else if (unfinished) status = statusLabel(unfinished);
      else if (pendingDelivery) status = statusLabel(pendingDelivery);
      else if (current.some(run => !run)) status = '部分完成';
    }
    const analysis = analysisTasks.map(task => {
      const run = stageRuns.filter(run => run.task_id === task.id)
        .sort((a, b) => (a.plan_attempt ?? 1) - (b.plan_attempt ?? 1)).at(-1);
      const blocked = run && ['failed', 'cancelled', 'needs_input'].includes(run.state);
      const requiresReport = run?.report_required || task.outputs?.some(output => output.kind === 'report');
      const registered = run?.report_state === 'ready' && run.artifacts?.some(item => item.artifact_id);
      const awaitingReport = requiresReport && !registered;
      const delivery = run && (awaitingReport && (run.report_state === 'ready' || run.report_state === 'not_started')
        ? '待校验登记' : deliveryLabel(run));
      const label = blocked ? statusLabel(run) : delivery
        ?? (source === currentProject ? baselineAnalysisTurnStatus(snapshot, task.id) : undefined) ?? (run ? statusLabel(run) : '待执行');
      return {id: task.id, run, title: stage.kind === 'init' && analysisTasks.length === 1 ? BASELINE_ANALYSIS_TITLE : task.name,
        label, awaitingReport, failed: blocked || run?.report_state === 'registration_failed' || run?.report_state === 'failed'};
    });
    if (executionRuns.length && executionRuns.every(isComplete) && !pendingDelivery) {
      const outstanding = analysis.filter(item => item.awaitingReport);
      if (outstanding.length) status = outstanding.find(item => item.failed)?.label ?? '报告已交付 · 等待阶段分析';
    }
    if (replaced) status = '已替代';
    else if (tasks.length && tasks.every(task => pendingTasks.has(task.id))) status = '待用户确认';
    const summaries = stageSummaries(snapshot.stage_analyses, source.plan_sequence, stage.id, stageRuns);
    return [key, { runs, latest, byTask, status, analysis, replaced, summaries, source }];
  }));
  const visibleStages = stages.map(({stage, key}) => ({...stage, id: key,
    // Keep the actual names when preparation and extra data work share a catalog label.
    kind: inherited.length && stage.kind === 'dataset' ? undefined : stage.kind}));
  const edges = project.plan.edges.filter(edge => currentStages.some(stage => stage.id === edge.source)
    && currentStages.some(stage => stage.id === edge.target));
  const stageWidth = 360;
  const columns = { gridTemplateColumns: `repeat(${stages.length}, ${stageWidth}px)` };
  return <section aria-label="阶段工作台" className="min-w-0 shrink-0 px-4 py-4 sm:px-5">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2>workflowPLAN · 阶段状态</h2>
        {rounds.length > 1 && <label className="flex items-center gap-2 text-xs text-slate-600">训练轮次
          <select aria-label="训练轮次" value={round?.id} onChange={event => onRoundChange(event.target.value === latestRound?.id ? '' : event.target.value)}
            className="rounded-md border border-violet-200 bg-violet-50 px-2 py-1 font-medium text-violet-900">
            {rounds.map(item => <option key={item.id} value={item.id}>{item.name}{item === latestRound && '（当前）'}</option>)}
          </select>
        </label>}
        {cleanup && round?.planSequence != null
          ? <LifecycleAction key={round.planSequence} control={cleanup}
            kind="development" target={String(round.planSequence)} label={'研发' + round.name} />
          : null}
        <span className="text-xs text-slate-500">{stages.length} 个阶段</span>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          {project.plan_sequence != null && <span>{project === currentProject ? '当前计划' : '历史计划'} V{project.plan_sequence}</span>}
          {!isLatest && <span>只读</span>}
          {history.length > 0 && <button type="button" aria-haspopup="dialog" onClick={() => setHistoryProject(project.project_id)}
            className="py-1 text-violet-700 underline-offset-4 hover:underline">版本记录</button>}
        </div>
        {isLatest && onOpenRuntime && <button type="button" onClick={onOpenRuntime} className="rounded bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white">调试与发布</button>}
      </div>
      <span className="font-mono text-xs text-slate-500" title={project.project_id}>Project {project.project_id.slice(0, 12)}</span>
    </header>
    {historyProject === project.project_id && history.length > 0 &&
      <ResearchHistory history={history} analyses={snapshot.stage_analyses}
        initialSequence={project.plan_sequence} activeSequence={currentProject.plan_sequence}
        onClose={() => setHistoryProject(null)} />}
    {stages.length > 0 && <div role="region" aria-label="工作流阶段与执行详情" tabIndex={0}
      className="stage-workspace-track mt-2 overflow-x-auto pb-3">
      <WorkflowStageRow plan={{...project.plan, stages: visibleStages, edges}} columnWidth={stageWidth} catalog={catalog}
        status={stage => historical.some(item => item.id === stage.id) ? '历史阶段'
          : !stage.enabled ? '未启用' : stageActivity.get(stage.id)!.status} />
      <div className="mt-3 grid w-max items-start gap-3" style={columns}>
        {visibleStages.map(stage => {
          const { runs, latest, byTask, analysis, replaced, summaries, source } = stageActivity.get(stage.id)!;
          const selectionKey = `${project.project_id}:${project.plan_sequence}:${stage.id}`;
          const selected = runs.find(run => run.run_id === selectedRuns[selectionKey]) ?? latest;
          const delivery = selected && deliveryLabel(selected);
          return <div key={stage.id} className="grid min-w-0 gap-2">
            <section data-stage-id={stage.id} aria-label={`阶段 ${stage.name}`}
              className="min-w-0 break-words rounded-lg border bg-white p-3">
              {source !== project && <p className="mb-2 text-xs font-medium text-violet-700">
                Dataset · 来自本轮计划 V{source.plan_sequence}
              </p>}
              {replaced && <p className="text-xs text-slate-500">已由后续任务替代，以下保留历史记录。</p>}
              {runs.length === 0 && !replaced && <p className="my-6 text-center text-xs text-slate-400">{stage.enabled ? '尚未执行' : '此阶段未启用'}</p>}
              {runs.length === 1 && selected && <p className="text-xs text-slate-700">{selected.task_name} · {statusLabel(selected)}</p>}
              {runs.length > 1 && <label className="mt-3 block text-xs text-slate-500">执行历史
                <select aria-label={`${stage.name} 的执行记录`} value={selected?.run_id} onChange={event => setSelectedRuns(current => ({...current, [selectionKey]: event.target.value}))} className="mt-1 block w-full rounded border bg-white p-2 text-xs text-slate-700">
                  {runs.map(run => {
                    const attempts = byTask.get(run.task_id)!;
                    const attempt = attempts.length > 1 ? `第 ${run.plan_attempt ?? attempts.indexOf(run) + 1} 次 · ` : '';
                    return <option key={run.run_id} value={run.run_id}>{attempt}{run.task_name} · {statusLabel(run)}</option>;
                  })}
                </select>
              </label>}
              {selected?.platform_task_id && <p className="mt-1 text-xs text-slate-500">Studio 任务 #{selected.platform_task_id}</p>}
              {delivery && <p className="mt-1 text-xs text-slate-500">{selected?.report_evidence_key && 'Subagent · '}{delivery}</p>}
              <div className="flex flex-wrap gap-x-3 break-all">
                <RunReports run={selected} />
                {summaries?.filter(item => !selected || item.run_ids.includes(selected.run_id))
                  .map(item => <ReportLink key={item.job_id} id={item.report_version_id!} title="阶段汇总" />)}
              </div>
              {selected?.waiting_reason && (replaced
                ? <details className="mt-2 text-xs text-slate-500"><summary>历史阻塞原因</summary>{selected.waiting_reason}</details>
                : <p role={selected.report_state === 'failed' ? 'alert' : 'status'} className="mt-2 break-words whitespace-pre-wrap text-xs text-amber-800">{selected.waiting_reason}</p>)}
            </section>
            {stage.enabled && analysis.map(task => <div key={task.id}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <span className="min-w-0 text-slate-700">{task.title}</span>
              <span className="shrink-0 text-slate-500">{task.label}</span>
              <RunReports run={task.run} />
            </div>)}
          </div>;
        })}
      </div>
    </div>}
  </section>;
}
