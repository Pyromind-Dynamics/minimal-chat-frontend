import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RequestOptions } from '../api';
import { latestGraphConsolidationJob, type ConsolidationGeneration, type ConsolidationJob, type ConsolidationReview, type ConsolidationState, type ConsolidationTaskIds, type DatasetReplayEvidence, type FullProjectInfo, type RuntimeContractUpgradeDraft } from '../echomindRuntime';
import type { ProductClient } from '../productClient';
import { canApplyConsolidation, consolidationRequestMode, consolidationStages, evidenceTaskIds, matchesSelection, repairPlatformTasks, repairStage, restoreConsolidationRequest, type CompletedSelection } from '../consolidationProgress';
import type { ConversationSnapshot } from '../types';

const LABELS = {dataset: 'Dataset', train: 'Train', eval: 'Eval'};
const BUTTON = 'rounded border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50';
const JOB_LABELS: Record<ConsolidationJob['status'], string> = {
  queued: '等待主 Agent 空闲', running: '正在检查与补齐', waiting_external: '等待外部任务或产物',
  waiting_input: '等待用户确认', blocked: '需要处理阻塞项', paused: '已暂停',
  budget_limited: '已达到本次执行限制', ready: '当前检查已通过',
};
const DELIVERY_LABELS = {pending: '待交付', revising: '修正中', verified: '交付已验收', needs_verification: '待复核'};
const ACTIVE_JOB_STATES = new Set<ConsolidationJob['status']>(['queued', 'running', 'waiting_external', 'waiting_input']);

const PLATFORM_STATUS: Record<string, string> = {
  pending: '排队中', running: '执行中', waiting: '等待中', succeeded: '成功', failed: '失败',
  terminated: '已终止', stopped: '已停止', canceled: '已取消',
};

export function ConsolidationProgress({ state, review: reviewProp, repair: repairProp, externalTasks, requestLabel, canApply, recommended, directTraining, disabled, onControl }: {
  state: ConsolidationState | null;
  directTraining?: boolean;
  review?: ConsolidationReview | null;
  repair?: ConsolidationGeneration['repair'];
  externalTasks?: ConversationSnapshot['external_tasks'];
  requestLabel?: string;
  canApply?: boolean;
  recommended?: boolean;
  disabled: boolean;
  onControl: (job: ConsolidationJob, action: 'pause' | 'resume') => void;
}) {
  const job = state && !requestLabel ? latestGraphConsolidationJob(state) : null;
  const review = requestLabel ? null : reviewProp ?? job?.review;
  const direct = directTraining ?? (!!review && !review.context.evidence.dataset);
  const stages = consolidationStages(direct);
  const deliveries = Object.values(state?.stages ?? {}).filter(row => !direct || row.stage_id !== 'dataset');
  const repair = requestLabel ? null : repairProp ?? null;
  const current = repairStage(job, repair);
  const tasks = repairPlatformTasks(externalTasks, job ? job.repair_command_id : repair?.command_id);
  const awaitingTask = tasks.some(task => ['pending', 'running', 'waiting'].includes(task.status));
  const issues = review?.blockers?.length ? review.blockers : job?.blockers ?? [];
  const origin = recommended && !review?.draft && !job && !repair ? review?.context.evidence.eval.native_evaluation : null;
  const staticOnly = canApply && review?.stages?.every(row => row.verification === 'static');
  const status = requestLabel ?? (canApply ? staticOnly ? '静态校验通过，可采用执行方案' : '校验通过，可采用执行方案'
    : review?.issue && (!job || job.status === 'ready') ? '需要处理阻塞项'
    : job ? JOB_LABELS[job.status]
    : repair?.status === 'working' ? (awaitingTask ? '等待平台回调' : repair.command_id ? '正在补齐与复核' : '等待当前会话')
    : repair?.status === 'needs_input' ? '等待用户确认' : repair?.status === 'blocked' || issues.length ? '需要处理阻塞项'
    : origin ? `计划 V${origin.plan_sequence} · 推荐研发来源`
    : review ? '已读取校验结果' : '尚未读取执行方案');
  const reason = job ? job.waiting_reason : repair?.message;
  return <div aria-label="固化任务进度" className="@container space-y-2 rounded border border-blue-100 bg-white/80 p-3 text-xs text-slate-700">
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="mr-auto font-semibold">{current && `${LABELS[current]} · `}{status}</p>
      {job && ACTIVE_JOB_STATES.has(job.status) && <button type="button" disabled={disabled} className={BUTTON} onClick={() => onControl(job, 'pause')}>暂停固化任务</button>}
      {job && ['paused', 'blocked', 'budget_limited'].includes(job.status) && <button type="button" disabled={disabled} className={BUTTON} onClick={() => onControl(job, 'resume')}>继续固化任务</button>}
    </div>
    {staticOnly && <p>方案已完成静态校验，实际执行可在采用后的调试中验证。</p>}
    {reason && reason !== status && !issues.some(issue => issue.message === reason) && <p className="whitespace-pre-line">{reason}</p>}
    {review?.issue && <p role="alert" className="whitespace-pre-line break-words text-amber-900">{review.issue}</p>}
    {(job?.status === 'waiting_input' || (!job && repair?.status === 'needs_input')) && <p>请在当前 Project 的「待确认」中回复 Agent。</p>}
    <ol aria-label={origin ? '推荐研发来源' : '阶段校验结果'}
      className={origin ? direct ? 'grid gap-7 @lg:grid-cols-2' : 'grid gap-7 @lg:grid-cols-3'
        : direct ? 'grid gap-2 sm:grid-cols-2' : 'grid gap-2 sm:grid-cols-3'}>{stages.map((stage, index) => {
      const row = review?.stages?.find(item => item.stage === stage);
      const blockers = issues.filter(item => item.stage === stage);
      const source = review?.context.evidence[stage]?.task_id ?? job?.task_ids[stage];
      const localRunCount = row?.verification_local_run_ids?.length ?? (stage === 'dataset'
        ? review?.assets?.dataset_replay?.local_run_ids?.length ?? 0 : 0);
      const localVerified = row?.status === 'ready' && row.verification === 'replayed' && localRunCount > 0;
      const label = row?.status === 'blocked' || blockers.length ? '待补齐'
        : localVerified ? '已在会话沙箱验证'
        : row?.verification === 'replayed' ? '已用新批次回放验证'
        : row?.verification === 'static' ? '已通过静态校验' : row?.status === 'ready' ? '已通过校验' : '待验证';
      return <li key={stage} aria-current={stage === current ? 'step' : undefined}
        className={`min-w-0 space-y-1 rounded border p-2 ${origin ? 'relative border-blue-200 bg-white p-3' :
          stage === current ? 'border-blue-400 bg-blue-50' : 'border-slate-200'}`}>
        {origin ? <>
          {index > 0 && <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"
            className="absolute -top-6 left-1/2 size-5 -translate-x-1/2 rotate-90 text-blue-500 @lg:top-1/2 @lg:-left-6 @lg:translate-x-0 @lg:-translate-y-1/2 @lg:rotate-0">
            <path d="M1 10h17m-6-6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>}
          <strong className="block break-all text-sm text-slate-900">{LABELS[stage]} {stage === 'eval' ? `run ${source}` : `#${source}`}</strong>
          <p className="break-words text-slate-600">{stage === 'dataset' ? '产出训练数据' : stage === 'train'
            ? '训练并保存 checkpoint' : `验证集选中 checkpoint-${origin.config.step}`}</p>
        </> : <>
          <strong>{LABELS[stage]} · {label}</strong>
          {source && <p>{stage === 'eval' && review?.context.evidence.eval.source === 'checkpoint_evaluation'
            ? `平台 Eval run ${source}` : `研发任务 ${source}`}</p>}
        </>}
        {localVerified && <p>已核验 {localRunCount} 批小样</p>}
        {!!row?.verification_task_ids?.length && <p>回放已核验 · {row.verification_task_ids.join('、')}</p>}
        {stage === current && tasks.length > 0 && <ul aria-label="修复任务">{tasks.map(task =>
          <li key={task.task_id}>平台任务 {task.task_id} · {PLATFORM_STATUS[task.status] ?? '状态待同步'}</li>)}</ul>}
        {blockers.map((item, index) => <p key={`${item.code}:${index}`} className="whitespace-pre-line break-words text-amber-800">{item.message}</p>)}
      </li>;
    })}</ol>
    {origin && <p className="leading-5 text-slate-600">以上为推荐来源。确认后点击「生成执行方案」完成校验，也可手动调整任务。</p>}
    {state && (state.project_goal || deliveries.length > 0) && <details>
      <summary className="cursor-pointer">研发交付记录</summary>
      {state.project_goal && <p className="mt-1">{state.project_goal}</p>}
      <ul aria-label="节点交付状态" className="flex flex-wrap gap-x-4 gap-y-1">{deliveries.map(stage => <li key={stage.stage_id}>
        {LABELS[stage.stage_id as keyof typeof LABELS] ?? stage.stage_id} · {DELIVERY_LABELS[stage.status]}
        {stage.current_revision > 0 && <span className="ml-1 text-slate-500">v{stage.current_revision}</span>}
      </li>)}</ul>
    </details>}
  </div>;
}

interface GenerationRequest {
  taskIds: ConsolidationTaskIds;
  reviewOnly: boolean;
  retryCommandId?: string;
}

function savedRequest(key: string): GenerationRequest | null {
  try {
    return restoreConsolidationRequest(sessionStorage.getItem(key));
  } catch { return null; }
}

function remember(key: string, taskIds: ConsolidationTaskIds | null) {
  try {
    if (taskIds) sessionStorage.setItem(key, JSON.stringify({taskIds, reviewOnly: true}));
    else sessionStorage.removeItem(key);
  } catch { /* Generation can continue when browser storage is disabled. */ }
}

const SOURCE_KIND_LABELS: Record<string, string> = {
  image_directory: '图片目录', record_directory: '批次记录目录（train.jsonl）', jsonl: 'JSONL 文件',
};

export function DatasetReplayPolicy({ replay }: { replay: DatasetReplayEvidence }) {
  const sourceKinds = [...new Set(replay.source_kinds)].map(kind => SOURCE_KIND_LABELS[kind] ?? kind);
  let validation = '未记录';
  if (replay.fixed_validation_path) validation = '固定文件 · ' + replay.fixed_validation_path;
  else if (replay.batch_validation_source === 'none') validation = '本批全部用于训练';
  else if (replay.batch_validation_source === 'batch') validation = '按配方从当前批次切分';
  else if (replay.fixed_validation_path === null) {
    validation = replay.val_rows?.length && replay.val_rows.every(count => count === 0)
      ? '回放批次无训练中验证样本' : '按配方从当前批次切分';
  }
  return <>
    <div><dt className="font-medium">训练标签来源</dt>
      <dd>{replay.batch_label_source === 'dataset' ? '由 Dataset 提供' : replay.batch_label_source === 'collection' ? '由采集侧提供' : '未指定'}</dd></div>
    <div><dt className="font-medium">训练中验证数据</dt><dd>{validation}</dd></div>
    <div><dt className="font-medium">{replay.local_run_ids?.length ? '本地验证的输入形式' : '已回放的输入形式'}</dt>
      <dd>{sourceKinds.join('、') || '未记录'}</dd></div>
  </>;
}

interface Props {
  client: ProductClient;
  directTraining?: boolean;
  selection?: CompletedSelection;
  projectId: string;
  storageKey: string;
  options: RequestOptions;
  disabled: boolean;
  externalTasks?: ConversationSnapshot['external_tasks'];
  onApply: (project: FullProjectInfo) => Promise<void>;
  renderDraft: (draft: RuntimeContractUpgradeDraft) => ReactNode;
}

export function ExecutionPlanConsolidation({ client, projectId, storageKey, options, disabled, externalTasks, selection, directTraining = false, onApply, renderDraft }: Props) {
  const stages = consolidationStages(directTraining);
  const [request, setRequest] = useState<GenerationRequest | null>(() => savedRequest(storageKey));
  const [enteredIds, setTaskIds] = useState<ConsolidationTaskIds>(request?.taskIds ?? {});
  const [preview, setPreview] = useState<{key: string; review: ConsolidationReview | null} | null>(null);
  const [generatedReview, setReview] = useState<ConsolidationReview | null>(null);
  const [repair, setRepair] = useState<ConsolidationGeneration['repair']>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [progressError, setProgressError] = useState('');
  const [goalState, setGoalState] = useState<ConsolidationState | null>(null);
  const [serverManaged, setServerManaged] = useState<boolean | null>(null);
  const [selectionDirty, setSelectionDirty] = useState(false);
  const [controlling, setControlling] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function readProgress() {
      try {
        const state = await client.consolidationJobs(projectId, options, controller.signal);
        if (controller.signal.aborted) return;
        setServerManaged(true);
        if (!request || request.reviewOnly) setGoalState(state);
        setProgressError('');
        const job = latestGraphConsolidationJob(state);
        if (job && !selectionDirty && !request) setTaskIds(job.task_ids);
      } catch (failure) {
        if (controller.signal.aborted) return;
        const message = failure instanceof Error ? failure.message : String(failure);
        if (message.startsWith('Request failed: 404 ')) {
          setServerManaged(false);
          setGoalState(null);
          return;
        }
        setProgressError(message);
      }
      timer = setTimeout(() => void readProgress(), 8_000);
    }
    void readProgress();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, projectId, options, request, selectionDirty]);

  const requestMode = request ? consolidationRequestMode(request.reviewOnly, serverManaged, disabled) : null;
  useEffect(() => {
    if (!request || !requestMode) return;
    const controller = new AbortController();
    let selected = {...request.taskIds};
    if (directTraining) delete selected.dataset;
    let retryId = request.retryCommandId;
    async function check() {
      try {
        const result = requestMode === 'review'
          ? {review: await client.reviewConsolidation(projectId, selected, options, true,
            {readOnly: true, signal: controller.signal}), repair: null}
          : await client.generateConsolidation(projectId, selected, options, retryId, controller.signal, requestMode === 'background');
        if (controller.signal.aborted) return;
        retryId = undefined;
        selected = evidenceTaskIds(result.review);
        setTaskIds(selected);
        setReview(result.review);
        setRepair(result.repair);
        remember(storageKey, selected);
        if (requestMode === 'generate' && (result.repair?.status === 'working' || result.repair?.status === 'needs_input')) {
          timer = setTimeout(() => void check(), 8_000);
        } else {
          setRequest(null);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        remember(storageKey, null);
        setError(failure instanceof Error ? failure.message : String(failure));
        setRequest(null);
      }
    }
    let timer = setTimeout(() => void check(), 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, projectId, storageKey, options, request, requestMode, directTraining]);

  const visibleGoalState = selectionDirty || request && !request.reviewOnly ? null : goalState;
  const currentJob = visibleGoalState ? latestGraphConsolidationJob(visibleGoalState) : null;
  const previewKey = selection && !currentJob && !request && !generatedReview && !selectionDirty && !error &&
    selection.projectId.replaceAll('-', '') === projectId.replaceAll('-', '') && serverManaged !== null
    ? JSON.stringify(selection) : '';
  const checking = !!previewKey && preview?.key !== previewKey;
  useEffect(() => {
    if (!checking || disabled) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void client.reviewConsolidation(projectId, {}, options, true, {readOnly: true, signal}).then(
      review => { if (!signal.aborted) setPreview({key: previewKey, review}); },
      () => { if (!signal.aborted) setPreview({key: previewKey, review: null}); },
    );
    return () => controller.abort();
  }, [checking, client, disabled, options, previewKey, projectId]);

  const suggested = previewKey && preview?.key === previewKey && preview.review && selection &&
    matchesSelection(selection, preview.review) ? preview.review : null;
  const taskIds = suggested ? evidenceTaskIds(suggested) : {...enteredIds};
  if (directTraining) delete taskIds.dataset;
  const review = currentJob ? currentJob.review ?? null : generatedReview ?? suggested;
  const editingBlocked = disabled || !!request || applying || !!currentJob && ACTIVE_JOB_STATES.has(currentJob.status);
  const blocked = editingBlocked || checking;
  const source = review?.context.source_batch ?? review?.context.image_directory;
  const canApply = canApplyConsolidation(review) && directTraining === !review?.context.evidence.dataset &&
    (currentJob ? currentJob.status === 'ready' : !repair);
  const retryCommandId = currentJob ? currentJob.status === 'blocked' && currentJob.repair_command_id || undefined
    : repair?.status === 'blocked' && repair.command_id || undefined;
  const start = () => {
    if (blocked) return;
    const next = {taskIds, reviewOnly: false, retryCommandId};
    setTaskIds(taskIds);
    setSelectionDirty(false);
    remember(storageKey, taskIds);
    setError('');
    setGoalState(null);
    setReview(null);
    setRepair(null);
    setRequest(next);
  };
  const controlJob = async (job: ConsolidationJob, action: 'pause' | 'resume') => {
    setControlling(true);
    setProgressError('');
    try {
      await client.controlConsolidationJob(projectId, job, action, options);
      const state = await client.consolidationJobs(projectId, options);
      if (mounted.current) setGoalState(state);
    } catch (failure) {
      if (mounted.current) setProgressError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (mounted.current) setControlling(false);
    }
  };
  const apply = async () => {
    if (blocked || !canApply || !review?.proposal_sha256) return;
    setApplying(true);
    setError('');
    try {
      const result = await client.applyConsolidation(projectId, taskIds, review.proposal_sha256, options);
      remember(storageKey, null);
      if (mounted.current) await onApply(result);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (mounted.current) setApplying(false);
    }
  };
  const clearReview = () => {
    remember(storageKey, null);
    setSelectionDirty(true);
    setReview(null);
    setRepair(null);
    setError('');
  };

  return <section aria-label="研发成果转执行方案" className="mt-4 space-y-3 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
    <h4 className="text-sm font-semibold">从研发成果生成执行方案</h4>
    {checking && !disabled && <p role="status" className="text-xs text-slate-600">正在核对本轮研发记录…</p>}
    {previewKey && !checking && !suggested && <p className="text-xs text-amber-800">
      未核实唯一且匹配本轮选模的执行记录，请检查研发任务后再生成。
    </p>}
    {directTraining && <p className="text-xs text-slate-600">Train 直接读取每轮带标注的 JSONL 批次，Eval 沿用固定验证集。</p>}
    <ConsolidationProgress directTraining={directTraining} state={visibleGoalState} review={review} recommended={!!suggested} repair={repair} externalTasks={externalTasks}
      requestLabel={request && !review && !repair ? request.reviewOnly ? '正在读取审阅结果' : disabled ? '等待当前操作完成' : '正在核对研发记录和产物' : undefined}
      canApply={!!canApply} disabled={controlling || applying} onControl={(job, action) => void controlJob(job, action)} />
    {progressError && <p role="alert" className="text-xs text-red-800">{progressError}</p>}
    <details className="text-xs">
      <summary className="cursor-pointer text-slate-700">指定研发任务 ID</summary>
      <div className={directTraining ? 'mt-2 grid gap-2 sm:grid-cols-2' : 'mt-2 grid gap-2 sm:grid-cols-3'}>
        {stages.map(stage => <label key={stage}>{directTraining && stage === 'eval' ? 'Eval Run' : LABELS[stage]}
          <input disabled={editingBlocked} inputMode="numeric" placeholder="自动选择" value={taskIds[stage] ?? ''}
            onChange={event => {
              setTaskIds({...taskIds, [stage]: event.target.value});
              clearReview();
            }} className="mt-1 block w-full rounded border bg-white p-1.5" />
        </label>)}
      </div>
    </details>
    {review && <dl className="space-y-1 break-all text-xs text-slate-700">
      <div><dt className="font-medium">{directTraining ? '研发 Train 训练文件' : 'Dataset 本轮输入'}</dt><dd>{source ?? '未记录'}</dd></div>
      {!directTraining && review.assets?.dataset_replay && <DatasetReplayPolicy replay={review.assets.dataset_replay} />}
      <div><dt className="font-medium">研发 Train 基模</dt><dd>{review.context.base_model}</dd></div>
      <div><dt className="font-medium">Eval 固定评测集</dt><dd>{review.context.validation_dataset}</dd></div>
    </dl>}
    {error && <p role="alert" className="text-xs text-red-800">{error}</p>}
    {canApply && review?.draft && <div className="space-y-2">
      {renderDraft(review.draft)}
      <details className="text-xs">
        <summary className="cursor-pointer">查看平台工作流和参数</summary>
        {review.draft.nodes.map(node => <div key={node.id} className="mt-2 min-w-0">
          <p className="font-medium">{node.title}</p>
          <pre className="mt-1 max-h-60 overflow-auto rounded border bg-white p-2">{JSON.stringify(node.config[node.executor], null, 2)}</pre>
        </div>)}
      </details>
    </div>}
    <div className="flex flex-wrap gap-2">
      {canApply
        ? <button type="button" disabled={blocked} className={`${BUTTON} border-blue-700 bg-blue-700 text-white`} onClick={() => void apply()}>{applying ? '正在采用…' : '确认采用执行方案'}</button>
        : <button type="button" disabled={blocked} className={`${BUTTON} bg-white text-blue-800`} onClick={start}>
          {request ? request.reviewOnly ? '正在读取执行方案' : '生成与校验进行中' : retryCommandId ? '重试该节点' : error || repair?.status === 'blocked' ? '重新检查执行方案' : '生成执行方案'}
        </button>}
    </div>
  </section>;
}
