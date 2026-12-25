import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { RequestOptions } from '../api';
import { isDirectTrainingGraph, type GraphRun, type PublishedGraph } from '../echomindRuntime';
import { ProjectStorageBinding } from './ProjectStorageBinding';
import { BatchSampleCollection } from './BatchSampleCollection';
import {
  applyRuntimeResourceProposal,
  checkRuntimeSlotHealth,
  collectionSimulationActive,
  collectionSimulationStatus,
  batchSampleSourcePath,
  ensureRuntimeSlot,
  getCollectionSimulation,
  getImageCollectionConfig,
  getRuntimeSlot,
  getRuntimeResourceProposal,
  isPlatformTracerScript,
  listCollectionSimulations,
  preflightRuntimeResources,
  requestRuntimeResourceRepair,
  resourceProposalCanApply,
  resourceRepairActive,
  resumeCollectionSimulation,
  sameCollectionPause,
  setTracerAdminKey,
  startBatchSampleRun,
  type BatchSampleMode,
  type BatchSampleSelection,
  type CollectionSimulation,
  type InferenceModelPreparation,
  type ProjectRuntimeSlot,
  type RuntimeResourceCheck,
  type RuntimeResourceHealth,
  type RuntimeResourceProposal,
  type RuntimeResourceRepair,
} from '../echomindResources';

const SLOT_STATUS = {
  uninitialized: '待配置', initializing: '正在配置', ready: '已就绪', degraded: '健康检查异常', failed: '配置失败',
} satisfies Record<ProjectRuntimeSlot['status'], string>;

const HEALTH_STATUS = {
  unknown: '待检查', healthy: '健康', unhealthy: '异常',
} satisfies Record<RuntimeResourceHealth['status'], string>;

const MODEL_PREPARATION_STATUS = {
  preparing: '正在准备权重合并', running: '正在合并模型权重', succeeded: '模型权重合并完成',
  failed: '模型权重合并失败', uncertain: '正在确认权重合并任务',
} satisfies Record<InferenceModelPreparation['status'], string>;

const inputClass = 'mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-xs disabled:bg-slate-50';
const buttonClass = 'rounded border px-3 py-1.5 text-xs font-medium disabled:opacity-40';
export const RESOURCE_PROPOSAL_REQUEST = [
  "请为当前 Project 准备常驻 Inference 和 Tracer 的搭建方案。先用 propose_runtime_resources(action='inspect') 核对当前资源和 tracer_batch_recommendation。",
  '常驻 Inference 默认使用已批准的基模，省略 model_path。仅当我在主对话明确指定 Train 模型时才使用该训练模型。如为 LoRA adapter，请先准备模型合并工作流，用 validate_workflow_dsl 校验，将验证图路径 workflow_path 和完整模型输出 output_model_path 写入 model_preparation。',
  '新建 Tracer 时，优先采用我明确指定的每批条数。否则优先采用 tracer_batch_recommendation.batch_size，目标是按发布版训练参数每批训练到一个保存间隔（save_steps），约一个 checkpoint。结合 reason 说明推荐依据和筛选对实际训练量的影响。若数据包的 recommended_training_batch_size 不同，请对比说明。绑定已有 Tracer 时沿用其实际封批设置。',
  "用 propose_runtime_resources(action='propose') 保存方案，显式传入选定的 batch_size。沿用已确认的模型名和 GPU 规格，缺少的参数请向我确认。方案交给我审阅，确认后由系统搭建，无需直接通过 SDK 创建平台任务或另建 Eval。",
].join('\n');

export function ModelPreparationStatus({ preparation }: {preparation?: InferenceModelPreparation | null}) {
  if (!preparation) return null;
  return <div className="mt-2 rounded border border-slate-200 p-2 text-xs text-slate-600">
    <p role="status" className="font-medium">{MODEL_PREPARATION_STATUS[preparation.status]}{preparation.task_id ? ` · 任务 ${preparation.task_id}` : ''}</p>
    <p className="mt-1 break-all">训练产物 {preparation.source_uri}</p>
    {preparation.base_model_uri && <p className="mt-1 break-all">Project 基模 {preparation.base_model_uri}</p>}
    <p className="mt-1 break-all">合并输出 {preparation.output_uri}</p>
    {preparation.error && <p role="alert" className="mt-1 break-words text-amber-800">{preparation.error}</p>}
  </div>;
}

export function ResourceRepairStatus({ repair, disabled = false, onRetry }: {
  repair?: RuntimeResourceRepair | null;
  disabled?: boolean;
  onRetry?: () => void;
}) {
  if (!repair) return null;
  return <div className="mt-2 rounded border border-blue-200 bg-blue-50 p-3 text-xs text-slate-700">
    <p role="status" className="font-medium">{repair.status === 'awaiting_review'
      ? '资源修订方案待确认' : repair.status === 'blocked' ? '资源修订需要处理'
        : repair.status === 'pending' ? '已交给 Main Agent 修订资源方案' : 'Main Agent 正在修订资源方案'}</p>
    <p className="mt-1 break-words">{repair.message}</p>
    {repair.status === 'blocked' && onRetry && <button type="button" className={`${buttonClass} mt-2`}
      disabled={disabled} onClick={onRetry}>让 Agent 修订资源方案</button>}
  </div>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formText(data: FormData, name: string): string {
  return String(data.get(name) ?? '').trim();
}

function ResourcePreflight({projectId, digest, requestOptions}: {
  projectId: string;
  digest: string;
  requestOptions: RequestOptions;
}) {
  const [checks, setChecks] = useState<RuntimeResourceCheck[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void preflightRuntimeResources(projectId, digest, requestOptions, controller.signal)
      .then(result => { if (!controller.signal.aborted) setChecks(result); })
      .catch(() => {
        if (!controller.signal.aborted) {
          setChecks([{name: '平台', status: 'warning', message: '预检暂不可用，请刷新状态。确认时会再次检查。'}]);
        }
      });
    return () => controller.abort();
  }, [projectId, digest, requestOptions]);
  return <div aria-live="polite" className="mt-2 space-y-1 rounded bg-slate-50 p-2">
    <p className="font-medium">{checks ? '搭建前检查' : '正在检查平台资源…'}</p>
    {checks?.filter(check => check.name !== '后台 Storage'
      || (check.status !== 'ok' && !check.message.includes('首次 Tracer JSONL 采集'))).map(check => <p key={check.name} className={check.status === 'blocked' ? 'text-red-700' : check.status === 'warning' ? 'text-amber-800' : 'text-slate-700'}>
      {check.name} · {check.status === 'blocked' && '暂不能搭建 · '}{check.message}
    </p>)}
    <ProjectStorageBinding projectId={projectId} requestOptions={requestOptions}
      issue={checks?.find(check => check.name === '后台 Storage' && check.status !== 'ok')?.message} />
  </div>;
}

export function ProjectRuntimeResources({
  projectId, requestOptions, published, stagingReleaseId, verifiedServingSlot, canRunCollectionBatch = false, graphRunActive = false,
  onGraphRunStarted, onSlot, onResourcesReady, onCollectionChanged, onSamplingChanged, onRequestResourceProposal, managerWorkbenchHref, resourceProposalDisabled = false,
}: {
  projectId: string;
  requestOptions: RequestOptions;
  published: PublishedGraph | null;
  stagingReleaseId?: string | null;
  verifiedServingSlot?: ProjectRuntimeSlot | null;
  canRunCollectionBatch?: boolean;
  graphRunActive?: boolean;
  onGraphRunStarted?: (id: string, run?: GraphRun) => void;
  onSlot?: (slot: ProjectRuntimeSlot | null) => void;
  onResourcesReady?: (id: string | null) => void;
  onCollectionChanged?: (simulation: CollectionSimulation | null) => void;
  onSamplingChanged?: (pending: boolean) => void;
  onRequestResourceProposal?: (text: string) => Promise<boolean>;
  managerWorkbenchHref?: string;
  resourceProposalDisabled?: boolean;
}) {
  const publishedReleaseId = published?.publication_mode === 'production' ? published.release_id : null;
  const releaseId = publishedReleaseId ?? stagingReleaseId;
  const [loadedSlot, setSlot] = useState<ProjectRuntimeSlot | null>(null);
  const slot = verifiedServingSlot && verifiedServingSlot.active_release_id === releaseId
    && (!loadedSlot || Date.parse(verifiedServingSlot.updated_at) >= Date.parse(loadedSlot.updated_at))
    ? verifiedServingSlot : loadedSlot;
  const [simulation, setSimulation] = useState<CollectionSimulation | null>(null);
  const [resumeWait, setResumeWait] = useState<{previous: CollectionSimulation; deadline: number} | null>(null);
  const [verifiedTracer, setVerifiedTracer] = useState<string>();
  const [submittedRun, setSubmittedRun] = useState<GraphRun | null>(null);
  const [demoSeed, setDemoSeed] = useState<CollectionSimulation | null>(null);
  const [imageDirectory, setImageDirectory] = useState<string | null>(null);
  const [proposal, setProposal] = useState<RuntimeResourceProposal | null>(null);
  const [setupAttempt, setSetupAttempt] = useState<{previousSlotUpdatedAt?: string} | null>(null);
  const [setupPollExpired, setSetupPollExpired] = useState(false);
  const [proposalPending, setProposalPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedRelease, setLoadedRelease] = useState<string | null>(null);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'setup' | 'repair' | 'health' | 'admin' | 'collection' | null>(null);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    setBusy(null);
    setResumeWait(null);
    setSetupAttempt(null);
    setSetupPollExpired(false);
    return () => { generation.current += 1; };
  }, [projectId, releaseId]);
  const reportedRun = useRef<string | null>(null);

  const matchesRelease = slot?.active_release_id === releaseId;
  const modelPreparation = matchesRelease ? slot?.model_preparation : null;
  const modelPreparationPending = !!modelPreparation && ['preparing', 'running', 'uncertain'].includes(modelPreparation.status);
  const resourceRepair = matchesRelease ? slot?.resource_repair : null;
  const repairPending = resourceRepairActive(resourceRepair);
  const ready = !!releaseId && matchesRelease && slot?.status === 'ready' && !modelPreparationPending && !resourceRepair;
  const currentProposal = proposal?.release_id === releaseId ? proposal : null;
  const canApplyProposal = resourceProposalCanApply(slot, currentProposal);
  const repairPolling = repairPending || (resourceRepair?.status === 'awaiting_review' && !canApplyProposal);
  const setupPending = setupAttempt !== null;
  const readyForPublication = ready && loadedRelease === releaseId && !loading && busy !== 'health';
  const setupInitializing = matchesRelease && slot?.status === 'initializing';
  const slotStatusLabel = slot?.status === 'degraded' && (!slot.tracer || !slot.serving_inference)
    ? '待继续搭建'
    : slot ? SLOT_STATUS[slot.status] : SLOT_STATUS.uninitialized;
  const batchSize = slot?.tracer?.buffer_config.batch_size ?? demoSeed?.requested_samples ?? 10;
  const platformBatchTrigger = isPlatformTracerScript(projectId, slot?.tracer?.custom_runtime_script_path);
  const batchExecutionAvailable = canRunCollectionBatch && slot?.batch_execution_available === true;
  const seedRoot = demoSeed?.source?.image_root.replace(/\/+$/, '');
  const tracerDirectory = imageDirectory ?? (seedRoot ? (seedRoot.endsWith('/images') ? seedRoot : seedRoot + '/images') : undefined);
  const directTraining = isDirectTrainingGraph(published?.nodes);
  const defaultSourcePath = directTraining ? '' : batchSampleSourcePath(published) || tracerDirectory || '';
  const resuming = !!resumeWait && simulation?.simulation_id === resumeWait.previous.simulation_id;
  const active = resuming || (!!simulation && collectionSimulationActive(simulation) && !(simulation.manual_start && simulation.status === 'pending'));
  const activeSimulationId = publishedReleaseId && active ? simulation?.simulation_id : undefined;
  const newRunId = simulation?.graph_run_ids[0];
  const paused = !resuming && busy !== 'collection' && simulation?.status === 'paused';
  const pausedError = paused ? simulation.error : null;
  const tracerBlock = !ready || !slot?.tracer?.resource_id ? '请先检查当前发布版本的 Tracer 是否就绪。'
    : !platformBatchTrigger ? 'JSONL 采集需要平台 Tracer。可切换为直接运行已发布流程，跳过采集。'
      : !batchExecutionAvailable ? '平台 Tracer 封批权限尚未确认，请点击「检查健康」自动校验。' : undefined;
  const batchAccessError = /Tracer batch admin (access|API)/i.test(collectionError || pausedError || '');
  const previousRelease = simulation && 'release_id' in simulation && typeof simulation.release_id === 'string'
    && simulation.release_id !== publishedReleaseId;
  const labeled = simulation?.source && 'input_format' in simulation.source && simulation.source.input_format === 'labeled_jsonl';
  const needsLegacyAccess = ready && canRunCollectionBatch && !platformBatchTrigger && !!slot?.tracer?.resource_id
    && paused && simulation.auto_start_graph_run && !labeled && !previousRelease
    && (!batchExecutionAvailable || (batchAccessError && verifiedTracer !== slot.tracer.resource_id));
  const collectionMessage = (message: string) => platformBatchTrigger && /Tracer batch admin (access|API)/i.test(message)
    ? '平台 Tracer 封批权限未通过校验，请点「检查健康」后继续采集。' : message;

  useEffect(() => {
    onSlot?.(slot);
    onResourcesReady?.(readyForPublication && releaseId ? releaseId : null);
  }, [onResourcesReady, readyForPublication, releaseId, slot, onSlot]);

  useEffect(() => {
    onCollectionChanged?.(publishedReleaseId ? simulation : null);
  }, [onCollectionChanged, publishedReleaseId, simulation]);

  useEffect(() => {
    if (!releaseId) return;
    let disposed = false;
    setLoading(true);
    setLoadedRelease(null);
    setResourceError(null);
    setCollectionError(null);
    const collectionConfig = publishedReleaseId && !directTraining ? getImageCollectionConfig(projectId, requestOptions).then(config => {
      if (!disposed) setImageDirectory(config?.image_directory ?? null);
    }).catch(error => { if (!disposed) setCollectionError(messageOf(error)); }) : Promise.resolve();
    const resources = getRuntimeSlot(projectId, requestOptions).then(value => {
      if (disposed) return;
      setSlot(value);
      setLoadedRelease(releaseId);
      if (value?.active_release_id === releaseId && value.status === 'ready' && !value.resource_repair) return;
      return getRuntimeResourceProposal(projectId, requestOptions).then(proposal => {
        if (!disposed && proposal?.release_id === releaseId) {
          setProposal(proposal);
          setProposalPending(false);
        }
      });
    }).catch(error => { if (!disposed) setResourceError(messageOf(error)); });
    const collections = !publishedReleaseId ? Promise.resolve() : listCollectionSimulations(projectId, requestOptions).then(items => {
      if (!disposed) {
        setSimulation(items[0] ?? null);
        setDemoSeed(items.find(item => item.manual_start && item.auto_start_graph_run) ?? null);
      }
    }).catch(error => { if (!disposed) setCollectionError(messageOf(error)); });
    void Promise.all([resources, collections, collectionConfig]).then(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [projectId, releaseId, publishedReleaseId, reload, requestOptions, directTraining]);

  useEffect(() => {
    if (!releaseId || !proposalPending || proposal?.release_id === releaseId) return;
    let disposed = false;
    let timer: number | undefined;
    const deadline = Date.now() + 120_000;
    const poll = async () => {
      try {
        const value = await getRuntimeResourceProposal(projectId, requestOptions);
        if (disposed) return;
        if (value?.release_id === releaseId) {
          setProposal(value);
          setProposalPending(false);
          return;
        }
        if (Date.now() < deadline) timer = window.setTimeout(() => void poll(), 3000);
        else {
          setProposalPending(false);
          setResourceError('暂未收到搭建方案，请查看主对话是否在等待补充信息。');
        }
      } catch (error) {
        if (!disposed) {
          setProposalPending(false);
          setResourceError(messageOf(error));
        }
      }
    };
    timer = window.setTimeout(() => void poll(), 1500);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [projectId, proposal?.release_id, proposalPending, releaseId, requestOptions]);

  useEffect(() => {
    if (!releaseId || setupPollExpired || (!setupPending && !setupInitializing)) return;
    let disposed = false;
    let timer: number | undefined;
    const started = Date.now();
    const deadline = started + 360_000;
    const poll = async () => {
      try {
        const value = await getRuntimeSlot(projectId, requestOptions);
        if (disposed) return;
        const previousAttempt = setupAttempt?.previousSlotUpdatedAt
          && value?.active_release_id === releaseId
          && value.updated_at === setupAttempt.previousSlotUpdatedAt;
        if (!previousAttempt) setSlot(value);
        if (value?.active_release_id === releaseId && !previousAttempt) {
          setLoadedRelease(releaseId);
          if (value.status === 'ready' && publishedReleaseId && canRunCollectionBatch && !value.batch_execution_available && setupPending && Date.now() < started + 20_000) {
            timer = window.setTimeout(() => void poll(), 2000);
            return;
          }
          if (value.status === 'ready' || value.status === 'degraded' || value.status === 'failed') {
            setSetupAttempt(null);
            return;
          }
        }
        if (Date.now() < deadline) timer = window.setTimeout(() => void poll(), 3000);
        else {
          setSetupAttempt(null);
          setSetupPollExpired(true);
        }
      } catch (error) {
        if (!disposed) {
          setSetupAttempt(null);
          setResourceError(messageOf(error));
        }
      }
    };
    timer = window.setTimeout(() => void poll(), 1500);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [canRunCollectionBatch, projectId, publishedReleaseId, releaseId, requestOptions, setupAttempt, setupInitializing, setupPending, setupPollExpired]);

  useEffect(() => {
    if (!releaseId || !repairPolling) return;
    let disposed = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const [nextSlot, nextProposal] = await Promise.all([
          getRuntimeSlot(projectId, requestOptions), getRuntimeResourceProposal(projectId, requestOptions),
        ]);
        if (disposed) return;
        if (nextSlot?.active_release_id !== releaseId) return;
        setSlot(nextSlot);
        setLoadedRelease(releaseId);
        const matchingProposal = nextProposal?.release_id === releaseId ? nextProposal : null;
        setProposal(matchingProposal);
        if (resourceRepairActive(nextSlot.resource_repair)
          || (nextSlot.resource_repair?.status === 'awaiting_review' && !resourceProposalCanApply(nextSlot, matchingProposal))) {
          timer = window.setTimeout(() => void poll(), 3000);
        }
      } catch (error) {
        if (!disposed) setResourceError(messageOf(error));
      }
    };
    timer = window.setTimeout(() => void poll(), 1500);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [projectId, releaseId, repairPolling, resourceRepair?.failure_id, reload, requestOptions]);

  useEffect(() => {
    if (!activeSimulationId) return;
    let disposed = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const result = await getCollectionSimulation(projectId, activeSimulationId, requestOptions);
        if (disposed) return;
        if (resumeWait && sameCollectionPause(resumeWait.previous, result)) {
          if (Date.now() < resumeWait.deadline) {
            timer = window.setTimeout(() => void poll(), 3000);
            return;
          }
          setCollectionError('尚未确认恢复结果，请刷新状态后再操作。');
        }
        setResumeWait(null);
        setSimulation(result);
        if (collectionSimulationActive(result)) timer = window.setTimeout(() => void poll(), 3000);
      } catch (error) {
        if (!disposed) {
          setResumeWait(null);
          setCollectionError(messageOf(error));
        }
      }
    };
    timer = window.setTimeout(() => void poll(), 3000);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [activeSimulationId, projectId, reload, requestOptions, resumeWait]);

  useEffect(() => {
    if (!newRunId || !onGraphRunStarted || reportedRun.current === newRunId) return;
    reportedRun.current = newRunId;
    onGraphRunStarted(newRunId);
  }, [newRunId, onGraphRunStarted]);

  async function setupResources(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const batchSize = Number(formText(data, 'batch_size'));
    const capacity = Number(formText(data, 'capacity'));
    if (capacity <= batchSize) {
      setResourceError('轨迹缓冲容量必须大于每批样本数。');
      return;
    }
    const existingTracer = slot?.tracer?.resource_id || formText(data, 'tracer_id');
    const model = formText(data, 'origin_model');
    setBusy('setup');
    setResourceError(null);
    try {
      setSlot(await ensureRuntimeSlot(projectId, {
        serving_inference_id: slot?.tracer && slot.serving_inference?.resource_id || formText(data, 'inference_id'),
        tracer: {
          origin_model: model,
          training_model: model,
          training_batch_size: batchSize,
          trajectory_buffer_size: capacity,
          time_per_round_seconds: 60,
          training_rounds: 1,
          training_save_path: formText(data, 'save_path'),
          execution_mode: 'manual',
        },
        ...(existingTracer ? {attach_existing_tracer_id: existingTracer} : {}),
      }, requestOptions));
    } catch (error) {
      setResourceError(messageOf(error));
    } finally {
      setBusy(null);
    }
  }

  async function applyProposal() {
    if (!currentProposal || !canApplyProposal) return;
    const epoch = generation.current;
    setBusy('setup');
    setResourceError(null);
    try {
      await applyRuntimeResourceProposal(projectId, currentProposal.digest, requestOptions);
      if (generation.current !== epoch) return;
      setSetupPollExpired(false);
      setSetupAttempt({previousSlotUpdatedAt: matchesRelease ? slot?.updated_at : undefined});
    } catch (error) {
      if (generation.current === epoch) {
        setResourceError(messageOf(error));
        setReload(value => value + 1);
      }
    } finally {
      if (generation.current === epoch) setBusy(null);
    }
  }

  async function requestResourceRepair() {
    if (!resourceRepair || busy !== null || repairPending) return;
    const epoch = generation.current;
    setBusy('repair');
    setResourceError(null);
    try {
      const nextSlot = await requestRuntimeResourceRepair(projectId, resourceRepair.failure_id, requestOptions);
      if (generation.current === epoch) {
        setSlot(nextSlot);
        setSetupAttempt(null);
      }
    } catch (error) {
      if (generation.current === epoch) setResourceError(messageOf(error));
    } finally {
      if (generation.current === epoch) setBusy(null);
    }
  }

  async function requestProposal() {
    if (!onRequestResourceProposal || proposalPending || repairPending) return;
    setResourceError(null);
    setProposalPending(true);
    if (!await onRequestResourceProposal(RESOURCE_PROPOSAL_REQUEST)) {
      setProposalPending(false);
      setResourceError('搭建请求未发给 Agent，请查看对话提示后重试。');
    }
  }

  async function checkHealth() {
    setBusy('health');
    setResourceError(null);
    try {
      const checked = await checkRuntimeSlotHealth(projectId, requestOptions);
      setSlot(checked);
      if (!batchExecutionAvailable && checked.batch_execution_available) {
        setVerifiedTracer(checked.tracer?.resource_id ?? undefined);
        if (batchAccessError) setCollectionError(null);
      }
      setLoadedRelease(releaseId ?? null);
    } catch (error) {
      setLoadedRelease(null);
      setResourceError(messageOf(error));
    } finally {
      setBusy(null);
    }
  }

  async function configureTracerAdmin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = formText(new FormData(form), 'admin_key');
    if (!key || !needsLegacyAccess || busy) return;
    form.reset();
    setBusy('admin');
    setResourceError(null);
    try {
      const verified = await setTracerAdminKey(projectId, key, requestOptions);
      setSlot(verified);
      setVerifiedTracer(verified.tracer?.resource_id ?? undefined);
      setCollectionError(null);
    } catch (error) {
      setResourceError(messageOf(error));
    } finally {
      setBusy(null);
    }
  }

  async function collect(selection: BatchSampleSelection, requestId: string, mode: BatchSampleMode) {
    const epoch = generation.current;
    setCollectionError(null);
    try {
      const result = await startBatchSampleRun(projectId, requestId, selection, requestOptions, undefined, () => onSamplingChanged?.(true), mode);
      if (generation.current !== epoch) return;
      if ('run_id' in result) {
        setSubmittedRun(result);
        onGraphRunStarted?.(result.run_id, result);
      } else {
        setSubmittedRun(null);
        setSimulation(result);
      }
    } finally {
      if (generation.current === epoch) onSamplingChanged?.(false);
    }
  }

  async function resumeCollection() {
    if (!simulation || busy || resuming) return;
    const epoch = generation.current;
    setVerifiedTracer(undefined);
    setBusy('collection');
    setCollectionError(null);
    try {
      const result = await resumeCollectionSimulation(projectId, simulation.simulation_id, requestOptions);
      if (generation.current !== epoch) return;
      setSimulation(result);
      // A 202 may still contain the pause observed before the worker starts.
      if (sameCollectionPause(simulation, result)) {
        setResumeWait({previous: simulation, deadline: Date.now() + 60_000});
      }
    } catch (error) {
      if (generation.current === epoch) setCollectionError(messageOf(error));
    } finally {
      if (generation.current === epoch) setBusy(null);
    }
  }

  return <section id="project-runtime-resources" tabIndex={-1} aria-label="常驻资源" className="min-w-0 rounded-lg border bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">常驻资源</h3>
      {releaseId && <button type="button" className={buttonClass} disabled={loading || busy !== null} onClick={() => setReload(value => value + 1)}>刷新状态</button>}
    </div>
    {!ready && !currentProposal && managerWorkbenchHref && <div className="mt-3 rounded border border-slate-200 p-3 text-xs text-slate-700">
      <p>请在原 Project 采用通过的调试方案，再让 Agent 搭建 Inference 和 Tracer。</p>
      <a href={managerWorkbenchHref} className={`${buttonClass} mt-2 inline-block border-blue-700 bg-blue-700 text-white`}>到原 Project 采用并搭建</a>
    </div>}
    {!releaseId ? !managerWorkbenchHref && <p className="mt-2 text-xs text-slate-600">请先检查执行方案，确认当前方案支持搭建 Inference 和 Tracer。</p> : <>
      {loading && <p role="status" className="mt-2 text-xs text-slate-500">正在读取资源状态…</p>}
      {resourceError && <p role="alert" className="mt-2 break-words text-xs text-red-700">{resourceError}</p>}
      {!setupPending && slot?.error && <p className="mt-2 break-words text-xs text-amber-800">{slot.error}</p>}
      <ResourceRepairStatus repair={resourceRepair} disabled={busy !== null} onRetry={() => void requestResourceRepair()} />
      {setupPending && !repairPending && <p role="status" className="mt-2 text-xs text-slate-600">{modelPreparationPending
        ? `${MODEL_PREPARATION_STATUS[modelPreparation.status]}，完成后继续搭建 Inference 和 Tracer。`
        : '正在搭建 Inference 和 Tracer，可稍后回来查看。'}</p>}
      {!ready && (currentProposal || onRequestResourceProposal) && <div className="mt-3 rounded border border-slate-200 p-3 text-xs text-slate-700">
        {currentProposal ? <>
          <h4 className="font-semibold">Agent 的资源搭建方案</h4>
          <p className="mt-1 break-words">{currentProposal.setup.serving_inference_create
            ? `${currentProposal.setup.serving_inference_create.model_name} · ${currentProposal.setup.serving_inference_create.model_path} · ${currentProposal.setup.serving_inference_create.gpu_count} × ${currentProposal.setup.serving_inference_create.gpu_card}`
            : `绑定 Inference ${currentProposal.setup.serving_inference_id}`}</p>
          <p className="mt-1">{currentProposal.setup.attach_existing_tracer_id ? `绑定 Tracer ${currentProposal.setup.attach_existing_tracer_id}` : '创建 Tracer'} · <strong>每批 {currentProposal.setup.tracer.training_batch_size} 条</strong> · 缓冲容量 {currentProposal.setup.tracer.trajectory_buffer_size} 条</p>
          <p className="mt-1 text-slate-600">每次封批启动一轮独立训练。启用「跟随线上模型」的方案会使用本轮启动时的 Inference 模型，后续切换由你手动确认。</p>
          {!loading && !setupPending && !repairPending && <ResourcePreflight
            key={`${projectId}:${currentProposal.digest}:${reload}`} projectId={projectId}
            digest={currentProposal.digest} requestOptions={requestOptions} />}
          {currentProposal.setup.model_preparation && <div className="mt-2 break-all text-slate-600">
            <p>模型准备工作流 {currentProposal.setup.model_preparation.workflow_path}</p>
            <p className="mt-1">完整模型输出 {currentProposal.setup.model_preparation.output_model_path}</p>
          </div>}
          <button type="button" className={`${buttonClass} mt-2 border-emerald-700 bg-emerald-700 text-white`}
            disabled={busy !== null || setupPending || !canApplyProposal} onClick={() => void applyProposal()}>{resourceRepair?.status === 'awaiting_review'
              ? '采用修订并继续' : setupInitializing || setupPollExpired || slot?.status === 'degraded' || slot?.status === 'failed' ? '继续搭建资源' : '确认并搭建资源'}</button>
        </> : <>
          <p role={proposalPending || resourceProposalDisabled ? 'status' : undefined}>{proposalPending
            ? resourceProposalDisabled ? '正在发送搭建请求…' : '已请 Agent 准备资源方案。若需要确认模型或 GPU，Agent 会在当前对话询问。'
            : resourceProposalDisabled ? '对话正在加载或发送消息，稍后可发起搭建。'
              : '常驻 Inference 默认使用已批准的基模。如需 Train 模型，请在主对话明确指定。Agent 会准备必要的权重合并工作流并推荐 Tracer 每批条数，确认后由系统搭建。'}</p>
          {!proposalPending && <button type="button" className={`${buttonClass} mt-2 border-blue-700 bg-blue-700 text-white`}
            disabled={resourceProposalDisabled || busy !== null || repairPending} onClick={() => void requestProposal()}>让 Agent 准备搭建方案</button>}
        </>}
      </div>}
      {slot && <>
        <p className="mt-2 text-xs font-medium text-slate-600">{modelPreparationPending ? MODEL_PREPARATION_STATUS[modelPreparation.status] : setupPending ? SLOT_STATUS.initializing : matchesRelease ? slotStatusLabel : '资源尚未绑定当前执行方案'}</p>
        <ModelPreparationStatus preparation={modelPreparation} />
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <ResourceSummary title="在线推理 Inference" id={slot.serving_inference?.resource_id} health={slot.serving_inference?.health}
            detail={slot.serving_inference?.model_uri} endpoint={slot.serving_inference?.endpoint} />
          <ResourceSummary title="轨迹采集 Tracer" id={slot.tracer?.resource_id} health={slot.tracer?.health} endpoint={slot.tracer?.endpoint} />
        </div>
        {slot.baseline && <p className="mt-2 break-words text-xs text-slate-600">评测基线 {slot.baseline.dataset_uri} · {Object.entries(slot.baseline.metrics).map(([key, value]) => `${key} ${value}`).join(' · ')}</p>}
        {slot.tracer && slot.serving_inference && <button type="button" disabled={busy !== null || loading} onClick={() => void checkHealth()} className={`${buttonClass} mt-2`}>{busy === 'health' ? '正在检查…' : '检查健康'}</button>}
        {matchesRelease && platformBatchTrigger && slot.batch_execution_available && <p className="mt-2 text-xs text-slate-600">平台 EchoMind 每采满 {batchSize} 条自动封批。</p>}
      </>}
      {!loading && !ready && !setupPending && !setupInitializing && !repairPending && loadedRelease === releaseId && <details className="mt-3 rounded border border-slate-200 p-3 text-xs">
        <summary className="cursor-pointer font-medium">绑定已有资源</summary>
        <form onSubmit={event => void setupResources(event)} key={slot?.tracer?.resource_id ?? 'new'} className="mt-3 space-y-3">
        <p className="text-xs text-slate-600">绑定已部署的 Inference。可使用已指向它的 Tracer，也可为当前 Project 创建 Tracer。</p>
        <fieldset disabled={busy !== null} className="grid gap-2 sm:grid-cols-2">
          <ResourceField name="inference_id" label="Inference 任务 ID" required maxLength={128} defaultValue={slot?.serving_inference?.resource_id ?? ''} readOnly={!!slot?.tracer} />
          <ResourceField name="tracer_id" label="现有 Tracer 任务 ID（可选）" maxLength={128} defaultValue={slot?.tracer?.resource_id ?? ''} readOnly={!!slot?.tracer} />
          <ResourceField name="origin_model" label="推理模型名称" required maxLength={256} />
          <ResourceField name="save_path" label="Tracer 保存路径" required maxLength={2000} defaultValue={slot?.tracer?.buffer_config.training_save_path ?? ''} />
          <ResourceField name="batch_size" label="每批样本数" type="number" required min={1} defaultValue={slot?.tracer?.buffer_config.batch_size ?? 10} />
          <ResourceField name="capacity" label="轨迹缓冲容量" type="number" required min={2} defaultValue={slot?.tracer?.buffer_config.trajectory_buffer_size ?? 30} />
        </fieldset>
        <button type="submit" className={`${buttonClass} border-emerald-700 bg-emerald-700 text-white`} disabled={busy !== null}>{busy === 'setup' ? '正在绑定并探活…' : '绑定资源并检查健康'}</button>
      </form></details>}
      {publishedReleaseId && <div className="mt-4 border-t pt-3">
        <h4 className="text-xs font-semibold">小批量采集验收</h4>
        {collectionError && <p role="alert" className="mt-2 break-words text-xs text-red-700">{collectionMessage(collectionError)}</p>}
        {simulation && <div className="mt-2 space-y-1 text-xs text-slate-600" role="status">
          <p>{simulation.training_strategy === 'quick' && '快速验收 · '}{resuming || busy === 'collection' ? '正在恢复采集' : collectionSimulationStatus(simulation)} · {simulation.completed_samples}/{simulation.requested_samples} 条{simulation.failed_samples > 0 ? ` · ${simulation.failed_samples} 条失败` : ''}</p>
          {simulation.batch_ids.length > 0 && <p className="break-words">批次 {simulation.batch_ids.join('、')}</p>}
          {simulation.graph_run_ids.length > 0 && <p className="break-words">运行 {simulation.graph_run_ids.join('、')}</p>}
          {!resuming && busy !== 'collection' && simulation.error && <p className="break-words text-amber-800">{collectionMessage(simulation.error)}</p>}
          {ready && paused && (previousRelease ? <p>采集所属的发布快照已变更，请按当前版本重新发起采集。</p>
            : <button type="button" className={buttonClass} onClick={() => void resumeCollection()}
              disabled={busy !== null || needsLegacyAccess || (simulation.auto_start_graph_run && !batchExecutionAvailable)
                || (!!labeled && !platformBatchTrigger)}>继续本次采集</button>)}
        </div>}
        <ProjectStorageBinding projectId={projectId} requestOptions={requestOptions}
          issue={collectionError || (!previousRelease && (paused || simulation?.status === 'failed') ? simulation?.error : null)} />
        {needsLegacyAccess && <LegacyTracerAccess key={slot?.tracer?.resource_id}
          disabled={busy !== null} onVerify={configureTracerAdmin} />}
        {submittedRun && <p role="status" className="mt-2 break-words text-xs text-slate-600">已提交第 {submittedRun.round_no} 轮 · {submittedRun.run_id}</p>}
        {graphRunActive && <p role="status" className="mt-2 text-xs text-amber-800">已有未结束的飞轮轮次。可先预览训练量，待该轮完成或取消后再提交验收。</p>}
        <BatchSampleCollection key={`${projectId}:${publishedReleaseId}`} projectId={projectId} requestOptions={requestOptions}
          sourcePath={defaultSourcePath} batchSize={batchSize} directTraining={directTraining}
          tracerBlock={loading ? undefined : tracerBlock} onFailure={setCollectionError}
          disabled={loading || busy !== null || !canRunCollectionBatch || active || graphRunActive} onStart={collect} />
      </div>}
    </>}
  </section>;
}

export function LegacyTracerAccess({disabled, onVerify}: {
  disabled: boolean; onVerify: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [manual, setManual] = useState(false);
  return <div className="mt-2 space-y-2 text-xs text-slate-700">
    <p>此旧版 Tracer 缺少恢复采集所需的批次管理权限。请先点「检查健康」，由平台尝试自动验证。</p>
    {manual ? <form className="space-y-2" onSubmit={onVerify}>
      <p>仅使用此 Tracer 管理员提供的批次管理密钥。推理凭据无法用于批次管理。</p>
      <ResourceField name="admin_key" label="Tracer 批次管理密钥" type="password" autoComplete="off" required maxLength={2048} disabled={disabled} />
      <button type="submit" className={buttonClass} disabled={disabled}>验证并保存</button>
      <button type="button" className={buttonClass} disabled={disabled} onClick={() => setManual(false)}>取消</button>
    </form> : <button type="button" className={buttonClass} disabled={disabled} onClick={() => setManual(true)}>使用已有的管理员授权</button>}
  </div>;
}

function ResourceSummary({title, id, health, detail, endpoint}: {
  title: string;
  id?: string | null;
  health?: RuntimeResourceHealth;
  detail?: string | null;
  endpoint?: string | null;
}) {
  return <article className="min-w-0 rounded border bg-slate-50 p-2 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h4 className="font-semibold">{title}</h4>
      <span className={health?.status === 'healthy' ? 'text-emerald-700' : 'text-slate-600'}>{id ? HEALTH_STATUS[health?.status ?? 'unknown'] : '未绑定'}</span>
    </div>
    {id && <p className="mt-1 break-all font-mono text-slate-600">{id}</p>}
    {detail && <p className="mt-1 break-all text-slate-500">{detail}</p>}
    {endpoint && <p className="mt-1 break-all text-slate-500">服务地址 {endpoint}</p>}
    {health?.checked_at && <p className="mt-1 text-slate-500">检查于 {new Date(health.checked_at).toLocaleString()}</p>}
    {health?.message && <p className="mt-1 break-words text-amber-800">{health.message}</p>}
  </article>;
}

function ResourceField({label, ...props}: React.ComponentPropsWithoutRef<'input'> & {label: string}) {
  return <label className="text-xs text-slate-700">{label}<input {...props} className={inputClass} /></label>;
}
