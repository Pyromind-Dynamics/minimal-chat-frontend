import type { WorkflowContext } from './workflowPlan';
import type { ProjectSummary } from './echomindContract';
import type { ExperimentExecution } from './experimentExecutions';
import type { ChatEvent, ConversationSnapshot, TimelineOperation } from './types';

export type { WorkflowContext } from './workflowPlan';
export interface WorkflowNodeDefinition {
  id: string; name: string; description: string; roles: string[]; max_instances?: number | null;
  tasks: {id: string; description: string; display_name?: string | null; requires_report?: boolean}[];
}
export interface PreparationBaseline {
  run_id: string;
  status: 'preparing' | 'submitted' | 'completed' | 'failed';
  task_id?: string | null;
  output_dir: string;
  sample_ids: string[];
  sample_count?: number | null;
  failed_samples: number;
  scoring?: {run_id?: string; differences?: {case_id: string; reviewed: number; observed: number}[]; error?: string | null; status: PreparationBaseline['status']; task_id?: string | null; reward_manifest_sha256: string} | null;
  error?: string | null;
}

export function baselinePresentation(run: PreparationBaseline) {
  const initial = run.run_id && run.scoring?.run_id === run.run_id;
  return {
    sampleCount: run.sample_count ?? run.sample_ids?.length ?? 0,
    scoringLabel: initial ? '基模评分' : '原预测重评分',
    rescoreTaskId: initial ? undefined : run.scoring?.task_id,
  };
}

export interface PreparationView {
  restart_available?: boolean;
  reward_approval_id?: string | null;
  next_reward_approval_id?: string | null;
  baseline?: PreparationBaseline | null;
  route_evidence?: string | null;
  policy: { allowed_roles: string[]; workflow_nodes: WorkflowNodeDefinition[] };
  revision: number;
  phase: 'collecting' | 'planning' | 'ready' | 'active';
  plan: WorkflowContext | null;
  entry_task?: {request_id: string} | null;
  plan_history?: (ProjectPlanRevision & {entry_task?: {request_id: string}})[];
  review_pending: boolean;
  project_id: string | null;
}
export interface ProjectPlanRevision {
  replaced_waiting_run_id?: string | null;
  replaced_in_round?: boolean;
  baseline?: PreparationBaseline | null;
  route_evidence?: string | null;
  plan_sequence: number;
  plan: WorkflowContext;
  plan_extensions?: ProjectView["plan_extensions"];
  plan_extension_version?: number;
}
export interface ProjectView {
  deleted_rounds?: number[];
  plan_extension_version?: number;
  plan_extensions?: {
    extension_version: number; approved?: boolean; reason: string;
    added_stage_ids: string[]; added_task_ids: string[];
    updated_task_ids?: string[];
    supersedes_task_ids?: string[];
    source_task_id?: string | null;
  }[];
  plan_history?: ProjectPlanRevision[];
  superseded_task_ids?: string[];
  reward_bundle?: {approval_id: string} | null;
  baseline?: PreparationBaseline | null;
  route_evidence?: string | null;
  project_id: string; conversation_id: string; plan_sequence: number;
  plan: WorkflowContext; creation_command_id: string;
  cluster?: string | null;
}
export function projectAtRound(project: ProjectView, sequence = project.plan_sequence): ProjectView {
  if (sequence === project.plan_sequence) return project;
  const revision = project.plan_history?.find(item => item.plan_sequence === sequence);
  if (!revision) throw new Error('所选训练轮次不存在');
  return {...project, plan_sequence: sequence, plan: revision.plan,
    plan_extensions: revision.plan_extensions ?? [], plan_extension_version: revision.plan_extension_version ?? 0,
    baseline: revision.baseline, route_evidence: revision.route_evidence,
    superseded_task_ids: revision.plan_extensions?.filter(item => item.approved !== false)
      .flatMap(item => item.supersedes_task_ids ?? []) ?? [],
    plan_history: project.plan_history?.filter(item => item.plan_sequence < sequence)};
}

export interface ProjectRoundPlan { planSequence: number; stageIds: string[] }
export interface ProjectRound {
  id: string; name: string; planSequence?: number; stageIds: string[];
  preparation?: ProjectRoundPlan;
  revisedDatasets?: ProjectRoundPlan[];
}

export function inheritedDatasetPlans(round?: ProjectRound): ProjectRoundPlan[] {
  const sources = [...(round?.revisedDatasets ?? [])];
  if (round?.preparation) sources.push(round.preparation);
  return sources.filter(source => source.stageIds.length).sort((a, b) => a.planSequence - b.planSequence);
}

function completedDatasets(projectId: string, revision: ProjectPlanRevision, round: ProjectRound,
  executions: ExperimentExecution[]): string[] {
  const superseded = new Set(revision.plan_extensions?.filter(ext => ext.approved !== false)
    .flatMap(ext => ext.supersedes_task_ids ?? []));
  return revision.plan.stages.filter(stage => {
    if (stage.kind !== 'dataset' || !stage.enabled || stage.placeholder || !round.stageIds.includes(stage.id)) return false;
    const latest = new Map<string, ExperimentExecution>();
    for (const run of executions) {
      if (run.project_id !== projectId || run.plan_sequence !== revision.plan_sequence || run.stage_id !== stage.id) continue;
      const previous = latest.get(run.task_id);
      if (!previous || (run.plan_attempt ?? 1) >= (previous.plan_attempt ?? 1)) latest.set(run.task_id, run);
    }
    const tasks = revision.plan.tasks?.filter(task => task.stage_id === stage.id) ?? [];
    const ids = tasks.length ? tasks.filter(task => task.kind !== 'analysis').map(task => task.id) : [...latest.keys()];
    const required = ids.filter(id => !superseded.has(id));
    return required.length > 0 && required.every(id => {
      const state = latest.get(id)?.state;
      return state === 'succeeded' || state === 'reported';
    });
  }).map(stage => stage.id);
}

export function projectPlanRounds(project: ProjectView, executions: ExperimentExecution[] = []): ProjectRound[] {
  const history = project.plan_history ?? [];
  const rounds: ProjectRound[] = [];
  // A revision replaces the last round of its predecessor, not earlier legacy rounds.
  // Carry completed work through consecutive edits until the first surviving round.
  const carried: ProjectRoundPlan[] = [];
  function inheritDatasets(round?: ProjectRound) {
    if (round && carried.length) round.revisedDatasets = carried.splice(0);
  }
  for (const revision of history) {
    const historical = projectPlanRounds({...project, ...revision,
      plan_extensions: revision.plan_extensions ?? [], plan_history: []});
    const replaced = revision.replaced_in_round ? historical.pop() : undefined;
    inheritDatasets(historical[0]);
    if (replaced) {
      const stageIds = completedDatasets(project.project_id, revision, replaced, executions);
      if (stageIds.length) carried.push({planSequence: revision.plan_sequence, stageIds});
    }
    for (const round of historical) {
      rounds.push({...round,
        id: round.id === 'initial' ? `plan-${revision.plan_sequence}` : `plan-${revision.plan_sequence}:${round.id}`,
        name: `第${rounds.length + 1}轮`,
      });
    }
  }
  const extensions = project.plan_extensions ?? [];
  const appended = new Set(extensions.flatMap(item => item.added_stage_ids));
  const initialStageIds = project.plan.stages
    .filter(stage => !appended.has(stage.id))
    .map(stage => stage.id);
  const seqField = project.plan_sequence != null ? { planSequence: project.plan_sequence } : {};
  const currentRounds: ProjectRound[] = [
    {
      id: history.length ? `plan-${project.plan_sequence}` : 'initial',
      name: `第${rounds.length + 1}轮`,
      ...seqField,
      stageIds: initialStageIds,
    },
  ];
  for (const extension of extensions) {
    const stages = project.plan.stages.filter(stage => extension.added_stage_ids.includes(stage.id));
    const training = stages.some(stage => stage.kind === 'train');
    const source = project.plan.tasks?.find(task => task.id === extension.source_task_id);
    let round = !training && source ? currentRounds.find(item => item.stageIds.includes(source.stage_id)) : undefined;
    if (training) {
      round = {
        id: `extension-${extension.extension_version}`,
        name: `第${rounds.length + currentRounds.length + 1}轮`,
        ...seqField,
        stageIds: [],
      };
      currentRounds.push(round);
    }
    (round ?? currentRounds.at(-1)!).stageIds.push(...stages.map(stage => stage.id));
  }
  inheritDatasets(currentRounds[0]);
  const grouped: ProjectRound[] = [];
  const stagesFor = (round: ProjectRound) => projectAtRound(project, round.planSequence).plan.stages
    .filter(stage => round.stageIds.includes(stage.id));
  for (const round of [...rounds, ...currentRounds].filter(item => item.stageIds.length)) {
    const previous = grouped.at(-1);
    const previousStages = previous ? stagesFor(previous) : [];
    const continuesPreparation = previous && previous.planSequence !== round.planSequence
      && previousStages.some(stage => stage.kind === 'dataset' && stage.enabled && !stage.placeholder)
      && previousStages.some(stage => stage.kind === 'train' && stage.placeholder && !stage.enabled)
      && !previousStages.some(stage => stage.kind === 'train' && stage.enabled && !stage.placeholder)
      && stagesFor(round).some(stage => stage.kind === 'train' && stage.enabled && !stage.placeholder);
    if (continuesPreparation && previous.planSequence != null && round.planSequence != null) {
      const stageIds = previousStages.filter(stage => stage.enabled && !stage.placeholder && stage.kind === 'dataset')
        .map(stage => stage.id);
      if (previous.revisedDatasets) round.revisedDatasets = [...previous.revisedDatasets, ...round.revisedDatasets ?? []];
      grouped[grouped.length - 1] = {...round, id: previous.id,
        preparation: {planSequence: previous.planSequence, stageIds}};
    } else grouped.push(round);
  }
  let number = 0;
  return grouped.map(round => {
    do { number += 1; } while (project.deleted_rounds?.includes(number));
    return {...round, name: `第${number}轮`};
  });
}
export interface ExecutionBinding {
  project_id: string; task_run_id: string; stage_id: string; plan_sequence: number;
}
export function pendingProjectPlan({project, preparation}: ConversationSnapshot) {
  const previous = preparation?.plan_history?.at(-1);
  if (!project || !previous || preparation?.phase !== 'ready' || !preparation.plan
    || (preparation.project_id != null && preparation.project_id !== project.project_id)
    || previous.plan_sequence !== project.plan_sequence
    || preparation.revision <= project.plan_sequence) return null;
  return previous.replaced_in_round ? 'revision' : 'iteration';
}

export function rewardApprovals(snapshot: ConversationSnapshot) {
  const {project, preparation} = snapshot;
  const active = project?.reward_bundle?.approval_id;
  const candidate = pendingProjectPlan(snapshot) ? preparation?.reward_approval_id : preparation?.next_reward_approval_id;
  return {active, pending: candidate && candidate !== active ? candidate : undefined};
}

export function canCreateProject(snapshot: ConversationSnapshot): boolean {
  const preparation = snapshot.preparation;
  return !!preparation?.plan && (!snapshot.project || !!pendingProjectPlan(snapshot)) && preparation.phase === 'ready'
    && !preparation.review_pending
    && snapshot.status !== 'running' && !(snapshot.pending_inputs?.length)
    && !snapshot.experiment_queue?.length
    && snapshot.pending_permissions.length === 0;
}

export function canRestartPreparation(snapshot: ConversationSnapshot, project?: ProjectSummary): boolean {
  const id = snapshot.project?.project_id.replaceAll('-', '');
  return !!id && project?.lifecycle === 'development'
    && project.conversation_id === snapshot.conversation_id
    && project.project_id.replaceAll('-', '') === id
    && snapshot.preparation?.phase === 'active'
    && snapshot.preparation.restart_available === true
    && snapshot.preparation.project_id?.replaceAll('-', '') === id
    && !snapshot.capabilities.read_only && snapshot.status === 'idle' && !snapshot.active_run_id
    && !snapshot.pending_permissions.length && !snapshot.pending_inputs?.length
    && !snapshot.experiment_queue?.length && !snapshot.active_subagents?.length
    && !snapshot.stage_analyses?.some(job => job.status === 'queued')
    && !snapshot.external_tasks?.some(task => task.resume_pending || ['pending', 'running', 'waiting'].includes(task.status))
    && !snapshot.experiment_executions?.some(run => run.project_id.replaceAll('-', '') === id
      && (run.plan_sequence == null || run.plan_sequence === snapshot.project?.plan_sequence)
      && !['succeeded', 'failed', 'cancelled', 'needs_input'].includes(run.state));
}

export function preparationPlanStatus(snapshot: ConversationSnapshot | null) {
  const view = snapshot?.preparation;
  if (!snapshot || !view?.plan || (snapshot.project && !pendingProjectPlan(snapshot))) return null;
  if (snapshot.pending_inputs?.length || snapshot.pending_permissions.length) return 'input';
  if (snapshot.automatic_turns_suspended) return 'paused';
  if (snapshot.status === 'running') return 'running';
  if (snapshot.experiment_queue?.length) return 'queued';
  if (snapshot.capabilities?.read_only || snapshot.status === 'deleting' || snapshot.status === 'closed') return null;
  if (canCreateProject(snapshot)) return 'ready';
  return view.review_pending ? 'review_required' : 'incomplete';
}
const platformQueueNames: Readonly<Record<string, string>> = {
  workflow_run: '工作流任务',
  workflow_debug: '工作流调试',
  echomind_debug_repair: '工作流调试修复',
  echomind_resource_repair: '常驻资源方案修订',
  data_preparation: '数据准备',
  data_cleaning: '数据清洗',
  environment_processing: '环境处理',
  environment_processing_render: '环境渲染',
  environment_processing_aggregate: '环境结果汇总',
};

export function projectContinuationTaskId(command: string | null | undefined, projectId: string): string | undefined {
  const parts = command?.match(/^project-continue:(?:[1-9]\d*:)?([^:]+):(.+)$/);
  return parts && parts[1] === projectId ? parts[2] : undefined;
}

export function projectExecutionQueue(snapshot: ConversationSnapshot): { id: string; name: string }[] {
  const project = snapshot.project;
  if (!project) return [];
  const names = new Map(project.plan.tasks?.map(task => [task.id, task.name]));
  const queued = new Map<string, string>();

  // The runtime dispatches approved continuation tasks before other local work.
  const localQueue = (snapshot.experiment_queue ?? []).toSorted(
    (a, b) => Number(b.kind === 'project_continue') - Number(a.kind === 'project_continue'),
  );
  for (const task of localQueue) {
    switch (task.kind) {
      case 'project_start':
        if (task.task_id === `project-start:${project.project_id}`) {
          queued.set(task.task_id, names.get(snapshot.preparation?.entry_task?.request_id ?? '') ?? '启动项目');
        }
        break;
      case 'project_continue': {
        const taskId = projectContinuationTaskId(task.task_id, project.project_id);
        if (taskId) queued.set(task.task_id, names.get(taskId) ?? '继续执行项目');
        break;
      }
      case 'requirement': {
        const firstLine = task.instruction?.trim().split(/\r?\n/, 1)[0]?.trim();
        queued.set(task.task_id, firstLine && firstLine !== task.task_id ? firstLine : '处理项目需求');
        break;
      }
    }
  }

  const bound = new Map<string, string | null>();
  for (const run of snapshot.experiment_executions ?? []) {
    const currentPlan = run.project_id === project.project_id && run.plan_sequence === project.plan_sequence;
    const taskName = names.get(run.task_id) ?? run.task_name;
    for (const id of run.platform_task_ids ?? []) {
      if (currentPlan || !bound.has(id)) bound.set(id, currentPlan ? taskName : null);
    }
    if (run.platform_task_id && (currentPlan || !bound.has(run.platform_task_id))) {
      bound.set(run.platform_task_id, currentPlan ? taskName : null);
    }
  }
  for (const task of snapshot.external_tasks ?? []) {
    if (task.status !== 'pending' || queued.has(task.task_id)) continue;
    const reference = task.correlation?.execution;
    if (reference && (reference.project_id !== project.project_id || reference.plan_sequence !== project.plan_sequence)) continue;
    const boundName = bound.get(task.task_id);
    if (boundName === null && !reference) continue;
    const name = (reference ? names.get(reference.task_id) : boundName)
      ?? (task.kind && Object.hasOwn(platformQueueNames, task.kind) ? platformQueueNames[task.kind] : undefined);
    if (name) queued.set(task.task_id, name);
  }
  return Array.from(queued, ([id, name]) => ({ id, name }));
}

export function researchRounds(project: ProjectView, executions: ExperimentExecution[], preparation?: PreparationView | null) {
  const scoped = executions.filter(run => run.stage_id && (run.project_id === project.project_id ||
    (run.project_id == null && run.plan_sequence == null && project.plan_sequence == null)));
  const current: ExperimentExecution[] = [];
  type Version = {plan?: WorkflowContext; replaced?: boolean; stages: Map<string, ExperimentExecution[]>};
  const history = new Map<number | null, Version>();
  const prepared = preparation?.project_id === project.project_id ? preparation.plan_history ?? [] : [];
  for (const {plan_sequence, plan, replaced_in_round} of [...prepared, ...(project.plan_history ?? [])]) {
    if (plan_sequence >= project.plan_sequence) continue;
    history.set(plan_sequence, {plan, replaced: replaced_in_round, stages: new Map(plan.stages.map(stage => [stage.id, []]))});
  }
  // Only unversioned snapshots can infer membership from the stage ID.
  const versioned = history.size > 0 || scoped.some(run => run.plan_sequence != null);
  for (const run of scoped) {
    const active = run.plan_sequence != null ? run.plan_sequence === project.plan_sequence
      : !versioned && project.plan.stages.some(stage => stage.id === run.stage_id);
    if (active) {
      current.push(run);
      continue;
    }
    const version = run.plan_sequence ?? null;
    const round = history.get(version) ?? {stages: new Map<string, ExperimentExecution[]>()};
    const attempts = round.stages.get(run.stage_id!) ?? [];
    attempts.push(run);
    round.stages.set(run.stage_id!, attempts);
    history.set(version, round);
  }
  return { current, history: Array.from(history).sort(([a], [b]) => (b ?? -1) - (a ?? -1)) };
}

export function stageOperations(snapshot: ConversationSnapshot, stageId: string): TimelineOperation[] {
  return snapshot.timeline.filter((item): item is TimelineOperation => item.kind === 'operation'
    && item.category === 'subagent' && item.execution?.project_id === snapshot.project?.project_id
    && (snapshot.project?.plan_sequence == null || item.execution?.plan_sequence == null ||
      item.execution.plan_sequence === snapshot.project.plan_sequence)
    && item.execution?.stage_id === stageId);
}

export function managerChatEvents(events: ChatEvent[]): ChatEvent[] {
  const children = new Set(events.flatMap(event => event.kind === 'ActionEvent' && event.category === 'subagent' ? [event.id] : []));
  return events.filter(event => event.kind === 'ActionEvent' ? !children.has(event.id)
    : event.kind === 'ObservationEvent' ? !children.has(event.action_id ?? event.tool_call_id ?? '') : true);
}
