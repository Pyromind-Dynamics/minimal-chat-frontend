import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { compactModel } from '../flywheelDashboard';
import type { RequestOptions } from '../api';
import type { ConversationSnapshot } from '../types';
import { modelReports, type ModelEvaluationRecord } from '../echomindOperations';
import { collectionSimulationActive, getRuntimeSlot, type CollectionSimulation, type ProjectRuntimeSlot } from '../echomindResources';
import { indexPublishedRounds, supportsQuickDebug, type PublicationHistory, type PublicationStep, type ReleaseDraft } from '../echomindPublication';
import {
  button, primary, DebugStrategy, DraftResources, PlanSummary, PublicationSteps, PublicationVersions, VersionReview,
} from './ProjectPublication';
import type { ProductClient } from '../productClient';
import { DebugExecutionAdoption } from './DebugExecutionAdoption';
import { ExecutionPlanConsolidation } from './ExecutionPlanConsolidation';
import type { CompletedSelection } from '../consolidationProgress';
import { ProductionFlywheel } from './ProductionFlywheel';
import { PendingStopNotice } from './PendingStopNotice';
import { TrainingPlanRows } from './TrainingPlanRows';
import { LifecycleAction } from './LifecycleAction';
import type { ProjectLineage } from '../hooks/useProjectLineage';
import { ProjectReportViewer } from './ProjectReportViewer';
import { ProjectRuntimeResources } from './ProjectRuntimeResources';
import { ProjectModelOperations } from './ProjectModelOperations';
import {
  ACTIVE_GRAPH_RUN_STATUSES,
  cancellationPending,
  stopPendingStage,
  collectRunInputs,
  graphRunKind,
  graphRunStatusLabel,
  isDirectTrainingGraph,
  pendingArtifactVerificationTask,
  reconcileRunInputs,
  roundLabel,
  selectProductionRun,
  stageRunStatusLabel,
  type DebugExecutionAdoptionPreview,
  type FullProjectInfo,
  type GraphRepairProposal,
  type GraphRun,
  type GraphRunDetail,
  type PublicationIssue,
  type PublishedGraph,
  type RuntimeContractUpgradeDraft,
  type TaskRun,
  type TrainingStrategy,
} from '../echomindRuntime';

const INPUT_LABELS: Record<string, string> = {
  data: '数据目录',
  source_batch: '图片或已确认批次目录',
  base_model: '基础模型',
};

const DEBUG_EXECUTORS = new Set(['contract_probe', 'artifact_replay']);
const ACTIVE_RUN_POLL_INTERVAL_MS = 2500;
const VERIFY_ARTIFACT_RETRY_MS = 15000;
const PROVIDER_STATUS_LABELS = {
  pending: '排队中',
  running: '执行中',
  succeeded: '已成功',
  failed: '已失败',
  canceled: '已取消',
} satisfies Record<NonNullable<TaskRun['provider_reported_status']>, string>;

type RunDetailState = { detail?: GraphRunDetail; error?: string };

function needsRuntimeBinding(draft: RuntimeContractUpgradeDraft): boolean {
  return draft.nodes.some(node => DEBUG_EXECUTORS.has(node.executor)
    || (node.type === 'dataset' && !node.config.dataset_runtime));
}

type WorkbenchProps = {
  headerActions?: HTMLDivElement | null;
  onProductionVersion?: (version: number | null) => void;
  onRegisterExit?: (exit: (() => void) | null) => void;
  client: ProductClient;
  projectId: string;
  projectName: string;
  requestOptions: RequestOptions;
  onClose: () => void;
  onProjectChanged: () => void | Promise<void>;
  onRequestResourceProposal?: (text: string) => Promise<boolean>;
  managerWorkbenchHref?: (preferredDebugRunId?: string) => string;
  preferredDebugRunId?: string;
  externalTasks?: ConversationSnapshot['external_tasks'];
  selection?: CompletedSelection;
  planSequence?: number;
  lineage: ProjectLineage;
  canSwitchModel?: boolean;
  resourceProposalDisabled?: boolean;
};

interface InitialWorkspace {
  project: FullProjectInfo;
  runs: Promise<GraphRun[] | Error>;
}

export function ProjectRuntimeWorkbench(props: WorkbenchProps) {
  const {client, projectId, projectName, requestOptions, onClose} = props;
  const [initial, setInitial] = useState<InitialWorkspace>();
  const [history, setHistory] = useState<PublicationHistory>();
  const {onProductionVersion} = props;
  useEffect(() => {
    if (history) onProductionVersion?.(history.active_version);
  }, [history, onProductionVersion]);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setHistory(undefined);
    setEditing(false);
    const {signal} = controller;
    const runs = client.listGraphRuns(projectId, requestOptions, signal).catch(cause => new Error(messageOf(cause)));
    void Promise.all([
      client.publicationHistory(projectId, requestOptions, signal, {includeRuns: false}),
      client.getProject(projectId, requestOptions, signal),
    ]).then(([result, project]) => {
      if (signal.aborted) return;
      setInitial({project, runs});
      setHistory(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(messageOf(cause));
    });
    return () => controller.abort();
  }, [client, projectId, requestOptions, revision]);

  const scheduled = history?.draft?.scheduled_at;
  useEffect(() => {
    if (!scheduled || editing) return;
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        if (!document.hidden) {
          const next = await client.publicationHistory(projectId, requestOptions, controller.signal, {includeRuns: false});
          if (controller.signal.aborted) return;
          if (next.active_version !== history?.active_version || next.draft?.scheduled_at !== scheduled) {
            setMessage(next.active_version !== history?.active_version ? `版本 V${next.active_version} 已生效。` : '');
            setRevision(value => value + 1);
            return;
          }
          setError('');
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(messageOf(cause));
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 12000);
    };
    timer = window.setTimeout(refresh, 12000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [scheduled, editing, client, history?.active_version, projectId, requestOptions]);

  const draft = editing ? history?.draft : null;
  const options = useMemo(() => draft?.draft_id ? {...requestOptions, draftId: draft.draft_id} : requestOptions,
    [requestOptions, draft?.draft_id]);

  async function changeDraft(action: 'start' | 'discard', source?: number) {
    if (!history?.active_version || busy || (scheduled && action === 'start')) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      if (action === 'start') {
        if (history.draft && source !== undefined) throw new Error('请先处理已有草稿。');
        const result = history.draft ?? await client.createPublicationDraft(projectId, history.active_version, source, requestOptions);
        setHistory({...history, draft: result});
        setEditing(true);
      } else if (history.draft) {
        await client.discardPublicationDraft(projectId, history.draft.draft_id, requestOptions);
        setMessage(scheduled ? '已取消待发布版本，当前版本保持运行。' : '已放弃草稿，当前生产版本保持不变。');
        setRevision(value => value + 1);
      }
    } catch (cause) {
      setError(messageOf(cause));
    } finally { setBusy(false); }
  }

  if (!history || !initial) return <section aria-label="调试与发布" className="shrink-0 border-b bg-slate-50 p-4 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">调试与发布 · {projectName}</h2>
      <button type="button" className={button} onClick={onClose}>返回研发</button>
    </div>
    <p className="mt-2 text-slate-500">Project {projectId}</p>
    {error ? <p role="alert" className="mt-2 text-red-800">项目或版本记录读取失败。{error}
      <button type="button" className={button} onClick={() => setRevision(value => value + 1)}>重试</button></p>
      : <p role="status" className="mt-2">正在读取版本记录…</p>}
  </section>;

  return <RuntimeWorkspace {...props} key={draft?.draft_id ?? 'active'} requestOptions={options}
    initial={initial} history={history} onHistory={setHistory} edit={draft ?? null} productionOptions={requestOptions} changing={busy} draftError={error}
    publicationNotice={message}
    onStart={source => void changeDraft('start', source)} onDiscard={() => void changeDraft('discard')}
    onReturn={notice => {
      setMessage(notice ?? '');
      setRevision(value => value + 1);
      props.lineage?.retry();
    }} />;
}

const tabs = {overview: '运行概览', rounds: '飞轮轮次', versions: '版本管理', models: '模型管理', resources: '常驻资源与验收'};
type Page = keyof typeof tabs;

function initialProgress(key: string, edit: ReleaseDraft | null, preferredRun?: string) {
  if (edit) return {step: edit.step, summary: edit.summary};
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { /* Storage disabled. */ }
  const step: PublicationStep = preferredRun ? 2 : [1, 2, 3, 4].includes(saved?.step) ? saved.step : 1;
  return {step, summary: typeof saved?.summary === 'string' ? String(saved.summary).slice(0, 500) : ''};
}

function RuntimeWorkspace({
  client,
  projectId,
  projectName,
  requestOptions,
  onClose,
  onProjectChanged,
  onRequestResourceProposal,
  managerWorkbenchHref,
  preferredDebugRunId,
  externalTasks,
  selection,
  planSequence,
  lineage,
  headerActions, onRegisterExit,
  canSwitchModel = true,
  resourceProposalDisabled = false,
  initial, history, onHistory, edit, productionOptions, changing, draftError, publicationNotice, onStart, onDiscard, onReturn,
}: WorkbenchProps & {
  initial: InitialWorkspace; history: PublicationHistory; onHistory: (value: PublicationHistory) => void; edit: ReleaseDraft | null; productionOptions: RequestOptions; changing: boolean;
  draftError: string; publicationNotice: string; onStart: (source?: number) => void; onDiscard: () => void;
  onReturn: (notice?: string) => void;
}) {
  const [selectedPage, setPage] = useState<Page>('overview');
  const page = !canSwitchModel && selectedPage === 'models' ? 'overview' : selectedPage;
  const body = useRef<HTMLDivElement>(null);
  const formId = useId();
  const [preview, setPreview] = useState<DebugExecutionAdoptionPreview | null>(null);
  const [regenerate, setRegenerate] = useState(false);
  const [planSource, setPlanSource] = useState<PublishedGraph | null>(null);
  const [sourceError, setSourceError] = useState('');
  const [resourceSlot, setResourceSlot] = useState<ProjectRuntimeSlot | null>(null);
  const [debugMode, setDebugMode] = useState<TrainingStrategy>('quick');
  const [sampleEdit, setSampleEdit] = useState<{digest?: string; value: string}>();
  const progressKey = 'echomind-publication:' + JSON.stringify([
    requestOptions.userId, requestOptions.xCluster, projectId, planSequence,
  ]);
  const [progress, setProgress] = useState(() => initialProgress(progressKey, edit, preferredDebugRunId));
  const [saveStatus, setSaveStatus] = useState('');
  const [saveError, setSaveError] = useState('');
  const latestSave = useRef(Promise.resolve(true));
  const saveTimer = useRef<number | undefined>(undefined);
  const [publishing, setPublishing] = useState(false);

  function saveProgress(next: typeof progress) {
    setProgress(next);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    setSaveError('');
    if (!edit) {
      try {
        localStorage.setItem(progressKey, JSON.stringify(next));
        setSaveStatus('已在此浏览器保存进度');
      } catch { setSaveError('浏览器无法保存草稿进度。'); }
      return;
    }
    setSaveStatus('正在保存…');
    const save = latestSave.current.then(async () => {
      try {
        await client.savePublicationDraft(projectId, {draft_id: edit.draft_id, ...next}, productionOptions);
        if (latestSave.current === save) setSaveStatus('草稿已保存');
        return true;
      } catch (failure) {
        if (latestSave.current === save) { setSaveError(messageOf(failure)); setSaveStatus(''); }
        return false;
      }
    });
    latestSave.current = save;
  }

  function updateSummary(summary: string) {
    const next = {...progress, summary};
    if (!edit) return saveProgress(next);
    setProgress(next);
    setSaveStatus('正在保存…');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => saveProgress(next), 450);
  }

  async function flushProgress() {
    if (saveTimer.current !== undefined || saveError) saveProgress(progress);
    return latestSave.current;
  }

  async function leaveDraft(close: boolean) {
    if (edit && !await flushProgress()) return;
    if (close) onClose();
    else onReturn();
  }

  useEffect(() => {
    if (!edit) return;
    let disposed = false;
    void client.getPublication(projectId, productionOptions).then(graph => {
      if (!disposed) {
        if (graph.release_id !== history.active_release_id) setSourceError('当前线上版本已变化，请返回正式飞轮并刷新。');
        else setPlanSource(graph);
      }
    }).catch(failure => { if (!disposed) setSourceError(messageOf(failure)); });
    return () => { disposed = true; };
  }, [client, edit, projectId, productionOptions, history.active_release_id]);
  const generation = useRef(0);
  const runDetailsSection = useRef<HTMLElement>(null);
  const manualActionRevision = useRef(0);
  const artifactVerification = useRef<{
    runId: string;
    taskId: string;
    retryAt: number;
    inFlight: boolean;
  } | null>(null);
  const [draft, setDraft] = useState<RuntimeContractUpgradeDraft | null>(null);
  const [project, setProject] = useState<FullProjectInfo | null>(null);
  const [publication, setPublication] = useState<PublishedGraph | null>(null);
  const [runs, setRuns] = useState<GraphRun[]>([]);
  const rounds = useMemo(() => indexPublishedRounds(history.versions, runs), [history.versions, runs]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const historyRunId = lineage?.pin ?? '';
  const [openReportId, setOpenReportId] = useState<string | null>(null);
  const [reportCatalog, setReportCatalog] = useState<{reports: ModelEvaluationRecord[]; error: string; loading: boolean} | null>(null);
  const [verifiedServingSlot, setVerifiedServingSlot] = useState<ProjectRuntimeSlot | null>(null);
  const onReportsChanged = useCallback((reports: ModelEvaluationRecord[], error: string, loading: boolean) => {
    setReportCatalog({reports, error, loading});
  }, []);
  const [runDetails, setRunDetails] = useState<Record<string, RunDetailState>>({});
  const [collection, setCollection] = useState<CollectionSimulation | null>(null);
  const [samplingReleaseId, setSamplingReleaseId] = useState<string | null>(null);
  const [repairProposal, setRepairProposal] = useState<GraphRepairProposal | null>(null);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [repairRefresh, setRepairRefresh] = useState(0);
  const [runInputs, setRunInputs] = useState<Record<string, string>>({});
  const [cleanupRevision, setCleanupRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [contractError, setContractError] = useState<string | null>(null);
  const [runHistoryError, setRunHistoryError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [readyResourceReleaseId, setReadyResourceReleaseId] = useState<string | null>(null);

  const runInputDefinitions = useMemo(
    () => collectRunInputs(publication?.nodes ?? draft?.nodes ?? []),
    [publication, draft],
  );
  const isFrozen = project?.project.lifecycle === 'frozen';
  const directTraining = isDirectTrainingGraph(publication?.nodes ?? draft?.nodes);
  const activeRun = runs.find(run => ACTIVE_GRAPH_RUN_STATUSES.has(run.status)) ?? null;
  const consolidationScope = 'echomind-generation:' + JSON.stringify([
    project?.project.owner_user_id, requestOptions.userId, project?.project.cluster, requestOptions.xCluster, projectId,
    ...(planSequence == null ? [] : [planSequence]), ...(edit ? [edit.draft_id] : []),
  ]);
  const needsBinding = draft !== null && needsRuntimeBinding(draft);
  const adoptedPlanStale = draft?.issues.some(issue => issue.code === 'adopted_debug_execution_stale');
  const reviewedContract = draft && !needsBinding && !draft.issues.length ? {
    expected_contract_sha256: draft.content_sha256,
    validation_project_id: draft.validation_project_id ?? undefined,
  } : null;
  const resourceReleaseId = reviewedContract ? draft?.resource_release_id ?? null : null;
  const resourcesReady = edit
    ? resourceSlot?.active_release_id === history.active_release_id && resourceSlot?.status === 'ready'
    : !!resourceReleaseId && readyResourceReleaseId === resourceReleaseId;
  const step: PublicationStep = !reviewedContract && !loading && !preferredDebugRunId ? 1
    : progress.step === 4 && !resourcesReady ? 3 : progress.step;
  const quickSupported = supportsQuickDebug(draft?.nodes ?? []);
  const strategy = quickSupported ? debugMode : 'published';
  const sampleLimit = sampleEdit && sampleEdit.digest === draft?.content_sha256
    ? sampleEdit.value : String(draft?.quick_sample_limit ?? 20);
  const validLimit = strategy !== 'quick' ||
    (Number.isInteger(Number(sampleLimit)) && Number(sampleLimit) > 0 && Number(sampleLimit) <= 1000);
  const nextVersion = (history.versions.at(-1)?.version ?? 0) + 1;
  const disabled = changing || !!busyAction || publishing;
  useEffect(() => {
    onRegisterExit?.(() => { if (!disabled) void leaveDraft(true); });
    return () => onRegisterExit?.(null);
  });

  const goStep = (target: PublicationStep) => {
    saveProgress({...progress, step: target});
    body.current?.scrollTo({top: 0});
    setNotice(null);
  };
  const navigate = (target: Page) => {
    setPage(target);
    body.current?.scrollTo({top: 0});
    setNotice(null);
  };
  const activeRunId = activeRun?.run_id;
  const productionReleaseId = publication?.publication_mode === 'production' ? publication.release_id : undefined;
  const sampling = !!productionReleaseId && samplingReleaseId === productionReleaseId;
  const productionRun = productionReleaseId ? selectProductionRun(runs, productionReleaseId) : undefined;
  useEffect(() => {
    if (!productionReleaseId || productionReleaseId === history.active_release_id) return;
    const controller = new AbortController();
    void client.publicationHistory(projectId, productionOptions, controller.signal, {includeRuns: false}).then(next => {
      if (controller.signal.aborted) return;
      if (next.active_release_id === productionReleaseId) onHistory(next);
      else setError('生产版本已更新，请重新进入正式飞轮。');
    }).catch(cause => { if (!controller.signal.aborted) setError(messageOf(cause)); });
    return () => controller.abort();
  }, [client, productionReleaseId, history.active_release_id, projectId, productionOptions, onHistory]);

  const collectionBeforeRun = collection?.auto_start_graph_run
    && !collection.graph_run_ids.some(id => runs.some(run => run.run_id === id))
    && (!productionRun || (!ACTIVE_GRAPH_RUN_STATUSES.has(productionRun.status)
      && collection.created_at && collection.created_at > productionRun.created_at)) ? collection : null;
  const productionHistory = runs.filter(run => run.execution_mode !== 'debug');
  const historicalRun = productionHistory.find(run => run.run_id === historyRunId);
  const markCollectionPending = lineage?.markCollectionPending;
  useEffect(() => {
    markCollectionPending?.(sampling || !!collectionBeforeRun);
    return () => markCollectionPending?.(false);
  }, [markCollectionPending, collectionBeforeRun, sampling]);

  const currentProductionRun = productionRun && ACTIVE_GRAPH_RUN_STATUSES.has(productionRun.status) ? productionRun
    : productionHistory.find(run => run.run_id === lineage?.selectedId) ?? productionRun;
  const flywheelRun = historyRunId ? historicalRun : sampling || collectionBeforeRun ? undefined : currentProductionRun;
  const scoredRound = lineage.dashboard?.data?.rounds.find(row => row.run_id === flywheelRun?.run_id);
  const flywheelDetail = flywheelRun ? runDetails[flywheelRun.run_id] : undefined;
  useEffect(() => setOpenReportId(null), [flywheelRun?.run_id]);
  const sharedEvidence = lineage?.detail?.run.run_id === flywheelRun?.run_id ? lineage?.detail : null;
  const reportCandidateId = sharedEvidence?.report_candidate_id ?? (flywheelRun && reportCatalog?.reports.find(report =>
    report.run_id === flywheelRun.run_id,
  )?.candidate_id);
  useEffect(() => {
    if (!productionReleaseId || (page !== 'overview' && page !== 'versions')) return;
    const controller = new AbortController();
    void modelReports(projectId, productionOptions, controller.signal).then(result => {
      if (!controller.signal.aborted) setReportCatalog({reports: result.candidates, error: '', loading: false});
    }).catch(failure => {
      if (!controller.signal.aborted) setReportCatalog({reports: [], error: messageOf(failure), loading: false});
    });
    return () => controller.abort();
  }, [page, productionReleaseId, projectId, productionOptions, productionRun?.status, productionRun?.run_id]);

  useEffect(() => {
    if (!productionReleaseId || page !== 'overview') return;
    const controller = new AbortController();
    void getRuntimeSlot(projectId, productionOptions, controller.signal).then(slot => {
      if (!controller.signal.aborted) setResourceSlot(slot);
    }).catch(() => { if (!controller.signal.aborted) setResourceSlot(null); });
    return () => controller.abort();
  }, [page, productionReleaseId, projectId, productionOptions]);

  const selectedDetail = selectedRunId ? runDetails[selectedRunId] : undefined;
  const runDetail = selectedDetail?.detail;
  const missingSelectedDetail = selectedRunId && selectedRunId !== activeRunId && !selectedDetail ? selectedRunId : null;
  const missingFlywheelDetail = page === 'overview' && flywheelRun && flywheelRun.run_id !== activeRunId && !flywheelDetail
    ? flywheelRun.run_id : null;
  const selectedRun = runDetail?.run;
  const debugRunToAdopt = draft?.adopted_debug_run?.run_id
    ?? (selectedRun?.execution_mode === 'debug' && selectedRun.status === 'succeeded' ? selectedRun.run_id : undefined)
    ?? runs.find(run => run.execution_mode === 'debug' && run.status === 'succeeded')?.run_id;
  const repairingRunId = selectedRun?.status === 'paused' && selectedRun.repair_handoffs?.some(
    handoff => handoff.delivered_at && selectedRun.current_stage_ids.includes(handoff.stage_run_id),
  ) ? selectedRun.run_id : null;

  const loadRunDetail = useCallback(async (runId: string) => {
    const epoch = generation.current;
    const detail = await client.getGraphRun(projectId, runId, requestOptions);
    if (generation.current !== epoch) return;
    setSelectedRunId(runId);
    setRunDetails(current => ({ ...current, [runId]: {detail} }));
  }, [client, projectId, requestOptions]);

  const refreshStartedRun = useCallback((runId: string, started?: GraphRun) => {
    if (started) {
      setRuns(current => [started, ...current.filter(run => run.run_id !== runId)]);
      setSelectedRunId(runId);
      lineage?.retry();
      return;
    }
    if (runs.some(run => run.run_id === runId)) return;
    const epoch = generation.current;
    void client.listGraphRuns(projectId, requestOptions).then(nextRuns => {
      if (generation.current !== epoch) return;
      setRuns(nextRuns);
      const newest = nextRuns.find(run => ACTIVE_GRAPH_RUN_STATUSES.has(run.status)) ?? nextRuns[0];
      setSelectedRunId(current => current ?? newest?.run_id ?? null);
    }).catch(failure => {
      if (generation.current === epoch) setRunHistoryError(messageOf(failure));
    });
  }, [client, projectId, requestOptions, runs, lineage]);

  const loadProject = useCallback(async (
    nextProject: FullProjectInfo, epoch = generation.current, preserveRunContext = false, initialRuns?: InitialWorkspace['runs'],
  ) => {
    const id = nextProject.project.project_id;
    const frozen = nextProject.project.lifecycle === 'frozen';
    if (generation.current !== epoch) return;
    setProject(nextProject);
    setContractError(null);
    setRunHistoryError(null);
    const loadContract = async () => {
      const [nextDraft, nextPublication] = await Promise.all([
        frozen ? null : client.runtimeContractDraft(id, requestOptions),
        frozen ? client.getPublication(id, requestOptions) : null,
      ]);
      if (generation.current !== epoch) return;
      setDraft(nextDraft);
      setPublication(nextPublication);
      setRunInputs(current => {
        const values = preserveRunContext ? current : {};
        if (nextPublication && isDirectTrainingGraph(nextPublication.nodes)) {
          return reconcileRunInputs(nextPublication.nodes, {source_batch: '', ...values});
        }
        return reconcileRunInputs(nextPublication?.nodes ?? nextDraft?.nodes ?? [], values);
      });
    };
    const loadHistory = async () => {
      const nextRuns = await (initialRuns ?? client.listGraphRuns(id, requestOptions));
      if (nextRuns instanceof Error) throw nextRuns;
      if (generation.current !== epoch) return;
      setRuns(nextRuns);
      const selectable = frozen ? nextRuns : nextRuns.filter(run => run.execution_mode === 'debug');
      const firstRun = selectable.find(run => ACTIVE_GRAPH_RUN_STATUSES.has(run.status)) ?? selectable[0];
      setSelectedRunId(current => preserveRunContext && nextRuns.some(run => run.run_id === current)
        ? current : firstRun?.run_id ?? null);
    };
    await Promise.all([
      loadContract().catch(failure => {
        if (generation.current === epoch) setContractError(messageOf(failure));
      }),
      loadHistory().catch(failure => {
        if (generation.current === epoch) setRunHistoryError(messageOf(failure));
      }),
    ]);
  }, [client, requestOptions]);

  useEffect(() => {
    const epoch = ++generation.current;
    setLoading(true);
    setError(null);
    setNotice(null);
    setDraft(null);
    setProject(null);
    setPublication(null);
    setRuns([]);
    setSelectedRunId(null);
    setOpenReportId(null);
    setReportCatalog(null);
    setVerifiedServingSlot(null);
    setRunDetails({});
    setCollection(null);
    setSamplingReleaseId(null);
    void (async () => {
      const opening = !edit && cleanupRevision === 0 ? initial : undefined;
      const project = edit?.project ?? opening?.project ?? await client.getProject(projectId, requestOptions);
      if (generation.current === epoch) await loadProject(project, epoch, false, opening?.runs);
    })().catch(failure => {
      if (generation.current === epoch) setError(messageOf(failure));
    }).finally(() => {
      if (generation.current === epoch) setLoading(false);
    });
    return () => {
      generation.current += 1;
    };
  }, [client, loadProject, projectId, requestOptions, cleanupRevision, edit, initial]);
  const cleanup = project && {client, options: requestOptions, conversationId: project.project.conversation_id,
    onDone: () => {
      lineage.selectRun('');
      lineage.retry();
      setReadyResourceReleaseId(null);
      setCleanupRevision(value => value + 1);
    }};

  useEffect(() => {
    if (!productionReleaseId || !verifiedServingSlot?.active_release_id
      || verifiedServingSlot.active_release_id === productionReleaseId) return;
    const epoch = generation.current;
    let disposed = false;
    void client.getProject(projectId, requestOptions).then(nextProject => {
      if (!disposed && epoch === generation.current) return loadProject(nextProject, epoch, true);
    }).catch(failure => {
      if (!disposed && epoch === generation.current) setContractError(messageOf(failure));
    });
    return () => { disposed = true; };
  }, [client, loadProject, projectId, productionReleaseId, requestOptions, verifiedServingSlot]);

  useEffect(() => {
    if (busyAction) return;
    const runIds = [...new Set([missingSelectedDetail, missingFlywheelDetail])].filter(id => id !== null);
    if (!runIds.length) return;
    let disposed = false;
    const epoch = generation.current;
    void Promise.allSettled(runIds.map(id => client.getGraphRun(projectId, id, requestOptions))).then(results => {
      if (disposed || generation.current !== epoch) return;
      const details = Object.fromEntries(results.map((result, index) => [runIds[index],
        result.status === 'fulfilled' ? {detail: result.value} : {error: messageOf(result.reason)},
      ]));
      setRunDetails(current => ({ ...current, ...details }));
    });
    return () => { disposed = true; };
  }, [busyAction, client, missingFlywheelDetail, missingSelectedDetail, projectId, requestOptions]);

  useEffect(() => {
    if (!activeRunId || busyAction) return;

    let cancelled = false;
    let requestInFlight = false;
    const epoch = generation.current;
    const actionRevision = manualActionRevision.current;
    const isCurrent = () => !cancelled && generation.current === epoch
      && manualActionRevision.current === actionRevision;
    const refreshActiveRun = async () => {
      if (requestInFlight || !isCurrent()) return;
      requestInFlight = true;
      try {
        const detail = await client.getGraphRun(projectId, activeRunId, requestOptions);
        if (!isCurrent()) return;
        setRunDetails(current => ({ ...current, [activeRunId]: {detail} }));
        setRuns(current => current.map(
          run => run.run_id === detail.run.run_id ? detail.run : run,
        ));
        if (edit && detail.run.execution_mode === 'published') return;
        const task = pendingArtifactVerificationTask(detail);
        const previous = artifactVerification.current;
        if (!task || (previous?.runId === activeRunId && (
          previous.inFlight || (previous.taskId === task.task_run_id && previous.retryAt > Date.now())
        ))) return;
        const attempt = {runId: activeRunId, taskId: task.task_run_id, retryAt: 0, inFlight: true};
        artifactVerification.current = attempt;
        try {
          await client.advanceGraphRun(projectId, activeRunId, requestOptions);
        } finally {
          attempt.inFlight = false;
          attempt.retryAt = Date.now() + VERIFY_ARTIFACT_RETRY_MS;
        }
      } catch (failure) {
        if (isCurrent()) setRunDetails(current => current[activeRunId]?.detail
          ? current : { ...current, [activeRunId]: {error: messageOf(failure)} });
      } finally {
        requestInFlight = false;
      }
    };

    void refreshActiveRun();
    const timer = window.setInterval(() => {
      void refreshActiveRun();
    }, ACTIVE_RUN_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    activeRunId,
    edit,
    busyAction,
    client,
    projectId,
    requestOptions,
  ]);

  useEffect(() => {
    setRepairProposal(null);
    setRepairError(null);
    if (!repairingRunId) return;
    let cancelled = false;
    let timer: number | undefined;
    const refreshProposal = async () => {
      try {
        const proposal = await client.getGraphRepairProposal(projectId, repairingRunId, requestOptions);
        if (!cancelled) {
          setRepairProposal(proposal);
          setRepairError(null);
          if (!proposal) timer = window.setTimeout(() => void refreshProposal(), 5000);
        }
      } catch (failure) {
        if (!cancelled) setRepairError(messageOf(failure));
      }
    };
    void refreshProposal();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [client, projectId, repairingRunId, repairRefresh, requestOptions]);

  const runAction = async (name: string, action: () => Promise<void>) => {
    if (busyAction) return;
    manualActionRevision.current += 1;
    setBusyAction(name);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusyAction(null);
    }
  };

  const reviewRecipe = (validationProjectId?: string) => runAction('draft', async () => {
    const nextDraft = await client.runtimeContractDraft(projectId, requestOptions, validationProjectId);
    setDraft(nextDraft);
    setRunInputs(current => reconcileRunInputs(
      nextDraft.nodes, current, draft?.validation_project_id !== nextDraft.validation_project_id,
    ));
  });

  const adoptDebugExecution = (preview: DebugExecutionAdoptionPreview) => runAction('adopt-debug', async () => {
    const adopted = await client.adoptDebugExecution(projectId, preview, requestOptions);
    setDraft(adopted);
    setRunInputs(current => reconcileRunInputs(adopted.nodes, current, true));
    if (adopted.resource_release_id || edit) goStep(3);
    setNotice(`已采用调试 ${preview.source.run_id.slice(0, 8)} 的执行方案。`);
  });

  const canSchedule = !!edit && activeRun?.execution_mode === 'published';
  const publishProject = (summary: string) => runAction('publish', async () => {
    if (!reviewedContract || !resourcesReady || (activeRun && !canSchedule) || publishing || !await flushProgress()) return;
    setPublishing(true);
    try {
      const review = {...reviewedContract, summary, expected_base_version: edit?.base_version};
      if (canSchedule) {
        await client.schedulePublication(projectId, review, requestOptions);
        onReturn(`V${nextVersion} 已进入待发布状态，当前轮次仍使用原版本。`);
        return;
      }
      await client.publishProject(projectId, requestOptions, review);
    } catch (failure) {
      setPublishing(false);
      throw failure;
    }
    try { localStorage.removeItem(progressKey); } catch { /* Storage disabled. */ }
    onReturn(`版本 V${nextVersion} 已发布。可前往常驻资源与验收，验证真实采集链路。`);
    await onProjectChanged();
  });

  const startRun = () => runAction('start-run', async () => {
    if (!isFrozen && (!reviewedContract || !validLimit)) return;
    const missing = runInputDefinitions.filter(input => !(runInputs[input.name] ?? '').trim());
    if (missing.length) {
      throw new Error(`请填写运行输入：${missing.map(input => inputLabel(input.name, directTraining)).join('、')}`);
    }
    const requestId = crypto.randomUUID();
    const inputs = Object.fromEntries(runInputDefinitions.map(input => [input.name, runInputs[input.name].trim()]));
    const run = reviewedContract
      ? await client.startDebugGraphRun(projectId, requestId, inputs, strategy === 'quick'
        ? {...reviewedContract, training_strategy: 'quick', sample_limit: Number(sampleLimit)}
        : {...reviewedContract, training_strategy: 'published'}, requestOptions)
      : await client.startGraphRun(projectId, requestId, inputs, requestOptions);
    await loadRunDetail(run.run_id);
    setRuns(await client.listGraphRuns(projectId, requestOptions));
    setNotice(isFrozen ? '已开始本轮运行。' : '已开始调试当前执行方案。');
  });

  const advanceRun = () => runAction('advance', async () => {
    if (!runDetail) return;
    await client.advanceGraphRun(projectId, runDetail.run.run_id, requestOptions);
    await loadRunDetail(runDetail.run.run_id);
    setRuns(await client.listGraphRuns(projectId, requestOptions));
  });

  const pauseRun = () => runAction('pause', async () => {
    if (!runDetail) return;
    await client.pauseGraphRun(projectId, runDetail.run.run_id, requestOptions);
    await loadRunDetail(runDetail.run.run_id);
    setRuns(await client.listGraphRuns(projectId, requestOptions));
  });

  const resumeRun = () => runAction('resume', async () => {
    if (!runDetail) return;
    await client.resumeGraphRun(projectId, runDetail.run.run_id, requestOptions);
    await loadRunDetail(runDetail.run.run_id);
    setRuns(await client.listGraphRuns(projectId, requestOptions));
  });

  const retryRun = () => runAction('retry', async () => {
    if (!runDetail) return;
    await client.retryGraphRun(projectId, runDetail.run.run_id, undefined, requestOptions);
    await loadRunDetail(runDetail.run.run_id);
    setRuns(await client.listGraphRuns(projectId, requestOptions));
    setNotice('已使用本轮原输入重试失败节点。');
  });

  const cancelRun = (target: GraphRun) => runAction('cancel', async () => {
    const id = target.run_id;
    if (id !== activeRunId || target.project_id !== projectId) {
      throw new Error('当前轮次已变更，请刷新后确认。');
    }
    body.current?.scrollTo({top: 0});
    const result = await client.cancelGraphRun(projectId, id, requestOptions);
    if (result.run_id !== id || result.project_id !== projectId) {
      throw new Error('返回的停止结果与本轮不符，请刷新查看。');
    }
    setRuns(current => current.map(run => run.run_id === id ? result : run));
    setRunDetails(current => {
      const next = {...current};
      delete next[id];
      return next;
    });
    lineage.retry();
    const label = target.execution_mode === 'debug' ? '本次调试' : `第 ${target.round_no} 轮`;
    if (result.status === 'canceled') setNotice(`${label}已停止，执行记录已保留。`);
    else if (cancellationPending(result)) return;
    else if (result.status === 'paused') setError(`${label}已暂停，平台尚未确认所有任务都已停止。请核对任务状态后重试停止。`);
    else if (ACTIVE_GRAPH_RUN_STATUSES.has(result.status)) setError(`${label}尚未停止，请核对平台任务状态。`);
    else setNotice(`${label}已结束，最终状态为「${graphRunStatusLabel(result.status)}」。`);
  });

  const requestRepair = (reviseInvalidProposal = false) => runAction('request-repair', async () => {
    if (!selectedRun) return;
    await client.requestGraphRepair(projectId, selectedRun.run_id, requestOptions, reviseInvalidProposal);
    await loadRunDetail(selectedRun.run_id);
    setRepairRefresh(count => count + 1);
    setNotice(reviseInvalidProposal ? '已将提案校验结果交给 Project Agent。' : '已将失败记录交给 Project Agent。');
  });

  const startRepairDebug = () => runAction('repair-debug', async () => {
    if (!repairingRunId || !repairProposal) return;
    const run = await client.startGraphRepairDebug(
      projectId, repairingRunId, repairProposal.content_sha256, requestOptions,
    );
    await loadRunDetail(run.run_id);
    setRuns(await client.listGraphRuns(projectId, requestOptions));
    setNotice('已用修复方案开始新一轮调试。');
  });

  const reopenProject = () => runAction('reopen', async () => {
    await loadProject(await client.reopenProject(projectId, requestOptions));
    await onProjectChanged();
    setNotice('当前 Project 已回到开发态，历史 Release 仍可查看。');
  });

  const openRunRecord = (runId: string) => {
    if (productionHistory.some(run => run.run_id === runId) && runId !== lineage?.selectedId) lineage?.selectRun?.(runId);
    navigate('rounds');
    setSelectedRunId(runId);
    if (runDetails[runId]?.error) {
      setRunDetails(current => {
        const next = {...current};
        delete next[runId];
        return next;
      });
    }
    window.requestAnimationFrame(() => runDetailsSection.current?.focus({preventScroll: true}));
  };

  const currentVersion = flywheelRun && rounds.byRun.get(flywheelRun.run_id);
  const versionOf = (run: GraphRun) => {
    const version = rounds.byRun.get(run.run_id);
    return version ? `V${version} · ` : '';
  };
  const blockReason = activeRun && !canSchedule ? '当前仍有运行，请等待本轮结束后再发布。'
    : edit && !planSource ? sourceError || '正在读取当前生产配置…'
      : !reviewedContract ? '请先完成执行方案校验。' : saveError;
  const productionTab = isFrozen && !!publication;
  const inResources = productionTab ? page === 'resources' : !!draft && step === 3;
  const keepCollection = isFrozen && (sampling || !!(collectionBeforeRun && collectionSimulationActive(collectionBeforeRun)));
  const showRuns = productionTab ? page === 'rounds' : !!draft && step === 2;
  const runHistory = runs.filter(run => productionTab || run.execution_mode === 'debug');
  const readyToPublish = !disabled && !loading && resourcesReady && saveStatus !== '正在保存…';
  const matchingDebug = !activeRun && preview && !preview.changes.length && preview.source.source_project_id === projectId
    && selectedRun?.execution_mode === 'debug' && selectedRun.status === 'succeeded' && selectedRun.run_id === preview.source.run_id
    ? preview : null;

  const modelUri = resourceSlot?.serving_inference?.model_uri;
  const utilities = <nav className="fw-nav" aria-label="正式飞轮">
    <button type="button" aria-current={page === 'versions' ? 'page' : undefined} onClick={() => navigate('versions')}>版本记录</button>
    <button type="button" aria-current={page === 'resources' ? 'page' : undefined} onClick={() => navigate('resources')}>运行配置</button>
  </nav>;
  const overview = productionTab && page === 'overview';

  return <section aria-label="调试与发布" data-overview={overview || undefined} className="fw-workbench flex min-h-0 min-w-0 flex-1 flex-col bg-slate-50">
    {productionTab && (headerActions ? createPortal(utilities, headerActions) : utilities)}
    <header className="fw-heading">
      {productionTab ? <>
        {!overview && <button type="button" className="fw-link" onClick={() => navigate('overview')}>运行概览</button>}
        <h2>{overview ? '正式飞轮' : tabs[page]}</h2>
        {overview && <>
          <span className="fw-live">已发布{!headerActions && history.active_version ? ' V' + history.active_version : ''}</span>
          <div className="fw-model">
            <span title={modelUri ?? undefined}>线上模型 <b>{compactModel(modelUri)}</b></span>
            <button type="button" disabled={!canSwitchModel} title={canSwitchModel ? undefined : '只读会话无法切换模型'}
              onClick={() => navigate('models')}>切换模型</button>
          </div>
        </>}
        <div className="fw-actions">
          {overview && history.draft?.scheduled_at && <button type="button" className={button}
            onClick={() => navigate('versions')}>V{nextVersion} 待生效</button>}
          {overview && history.draft && !history.draft.scheduled_at && <button type="button" className="fw-link"
            disabled={disabled} onClick={() => onStart()}>继续编辑 V{nextVersion}</button>}
          {page === 'versions' && !history.draft && !!history.active_version && <button type="button" disabled={disabled}
            className={primary} onClick={() => onStart()}>发布新版本</button>}
          {overview && (flywheelRun && flywheelRun.run_id === activeRunId
            ? <StopRunButton key={flywheelRun.run_id} run={flywheelRun} busy={disabled} onStop={cancelRun} />
            : activeRun && activeRun.execution_mode === 'published'
              ? <button type="button" className={button} onClick={() => lineage.selectRun('')}>返回进行中的第 {activeRun.round_no} 轮</button>
              : <button type="button" className="fw-primary" onClick={() => navigate('resources')}>采集验收</button>)}
        </div>
      </> : <>
        <h2>{edit ? `V${nextVersion} 草稿 · 当前线上 V${edit.base_version}` : `调试与发布 · V${nextVersion} 草稿`}</h2>
        {!headerActions && <span className="truncate" title={projectName}>{projectName}</span>}
        {edit && <button type="button" className={button} disabled={disabled}
          onClick={() => void leaveDraft(false)}>返回正式飞轮</button>}
      </>}
      {(!headerActions || (!productionTab && !edit)) && <button type="button" className={button}
        disabled={disabled} onClick={() => void leaveDraft(true)}>返回研发</button>}
    </header>
    {!productionTab && draft && <PublicationSteps current={step} canReview={!!reviewedContract} ready={resourcesReady}
      busy={disabled} onChange={goStep} />}

    <div ref={body} className="fw-body min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-4 sm:px-5">
      {history.draft?.schedule_error && <p role="alert" className="text-xs text-amber-800">待发布版本检查未通过。{history.draft.schedule_error}</p>}
      {(error || draftError) && <div role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error || draftError}</div>}
      {busyAction === 'cancel' && <p role="status" className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        已请求停止，正在等待平台确认…
      </p>}
      {busyAction !== 'cancel' && (notice || publicationNotice) && <div role="status" className="rounded border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-800">{notice || publicationNotice}</div>}
      {loading && <p role="status" className="text-sm text-slate-500">正在读取执行方案与运行记录…</p>}
      {contractError && <div role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
        执行方案读取失败。{contractError}
        <button type="button" className={button} onClick={() => setCleanupRevision(count => count + 1)}>重试</button>
      </div>}
      {saveError && <div role="alert" className="text-xs text-red-800">草稿保存失败。{saveError}
        <button type="button" className={button} onClick={() => saveProgress(progress)}>重试</button></div>}
      {productionTab && page === 'versions' && runHistoryError && <p role="alert" className="text-xs text-red-800">
        无法关联版本和飞轮轮次。{runHistoryError}
        <button type="button" className={button} onClick={() => setCleanupRevision(count => count + 1)}>重试</button>
      </p>}
      {productionTab && page === 'versions' && reportCatalog?.error && <p role="status" className="text-xs text-amber-800">
        评测结果暂时无法读取。{reportCatalog.error}
      </p>}
      {project && <div className="flex min-w-0 flex-col gap-3">
        {productionTab && page === 'overview' && <>
        {productionReleaseId && <ProductionFlywheel run={flywheelRun} detail={flywheelDetail?.detail}
          graph={!flywheelRun || flywheelRun.release_id === productionReleaseId ? publication ?? undefined : undefined}
          summary={scoredRound} progressSource={{client, projectId, options: productionOptions}}
          roundPicker={flywheelRun && (productionHistory.length > 1 || historyRunId) &&
            <select aria-label="切换飞轮轮次" className="fw-picker" value={historyRunId}
              onChange={event => lineage.selectRun(event.target.value)}>
              <option value="">{historyRunId ? '跟随当前进度' : roundLabel(flywheelRun)}</option>
              {productionHistory.filter(item => historyRunId || item.run_id !== flywheelRun.run_id)
                .sort((a, b) => b.round_no - a.round_no).map(item =>
                  <option key={item.run_id} value={item.run_id}>{roundLabel(item)}</option>)}
            </select>}
          onInspect={node => node === 'inference' && canSwitchModel ? navigate('models') : lineage.inspectStage?.(node)}
          directTraining={directTraining && (!flywheelRun || flywheelRun.release_id === productionReleaseId)}
          lineageDetail={sharedEvidence ?? undefined} detailError={flywheelDetail?.error ?? lineage.error ?? undefined} sampling={sampling && !historyRunId} simulation={historyRunId || sampling ? null : collectionBeforeRun}
          actions={<>
            {currentVersion && currentVersion !== history.active_version && <span className="text-xs text-blue-800">本轮版本 V{currentVersion}</span>}
            {flywheelRun && reportCandidateId &&
              <button type="button" onClick={() => setOpenReportId(reportCandidateId)} className="fw-link">查看评测报告</button>}
            {flywheelRun && !reportCandidateId && !!scoredRound?.evaluations.length &&
              <button type="button" onClick={() => lineage.inspectStage?.('evaluator')} className="fw-link">评测详情</button>}
          </>}
          roundMenu={flywheelRun && flywheelRun.run_id !== activeRunId && cleanup &&
            <LifecycleAction key={flywheelRun.run_id} control={cleanup}
              kind="flywheel" target={flywheelRun.run_id} label={`飞轮第${flywheelRun.round_no}轮`} />}
          report={reportCandidateId && openReportId === reportCandidateId && <ProjectReportViewer
            readOnly={!!historicalRun} key={reportCandidateId} projectId={projectId} candidateId={reportCandidateId}
            provider={sharedEvidence?.report_provider ?? reportCatalog?.reports.find(report => report.candidate_id === reportCandidateId)?.provider}
            requestOptions={requestOptions} onClose={() => setOpenReportId(null)} />}
          onOpenRun={() => flywheelRun && openRunRecord(flywheelRun.run_id)} />}
          <div className="flex flex-wrap items-start gap-4 px-1 text-xs">
            <button className="fw-link" type="button" onClick={() => navigate('rounds')}>飞轮轮次</button>
            {publication && <details className="min-w-0 flex-1">
              <summary className="cursor-pointer text-slate-600">当前执行方案与发布详情</summary>
              <PlanSummary graph={publication} />
              <dl className="mt-2 space-y-2">
                <InfoRow label="发布快照" value={publication.release_id} mono />
                <InfoRow label="发布模式" value={publication.publication_mode} />
                {project.project.source_project_id && <InfoRow label="源 Project" value={project.project.source_project_id} mono />}
              </dl>
              {!productionReleaseId && <button type="button" disabled={disabled || !!activeRun} onClick={() => void reopenProject()} className={button}>重开开发态</button>}
            </details>}
          </div>
        </>}
        {productionTab && page === 'versions' && <PublicationVersions history={history} rounds={rounds} client={client}
          projectId={projectId} options={productionOptions} runs={runs} reports={reportCatalog?.reports ?? []}
          disabled={disabled} onStart={onStart} onDiscard={onDiscard} onRun={openRunRecord} />}

        {draft && step === 1 && <section aria-label="执行方案" className="min-w-0 rounded-lg border bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">{reviewedContract ? '确认执行方案' : '准备执行方案'}</h3>
              <p className="mt-1 text-xs text-slate-500">{edit
                ? `基于 V${edit.source_version} 创建，更新草稿不会影响正式飞轮。`
                : '复用已验证的研发任务，运行时绑定本轮输入数据。'}</p>
            </div>
            <button type="button" disabled={disabled} onClick={() => void reviewRecipe(draft.validation_project_id ?? undefined)} className={button}>重新检查</button>
          </div>
          {!draft.adopted_debug_run && !!draft.validation_candidates?.length && <label className="mt-3 block text-xs text-slate-600">
            <span className="font-medium">执行方案</span>
            <select className="mt-1 block w-full rounded border bg-white p-2" disabled={busyAction !== null} value={draft.validation_project_id ?? ''} onChange={event => void reviewRecipe(event.target.value || undefined)}>
              <option value="">当前 Project 配置</option>
              {draft.validation_candidates.map(candidate => <option key={candidate.project_id} value={candidate.project_id}>{candidate.name}</option>)}
            </select>
          </label>}
          {draft.adopted_debug_run && <p className="mt-3 rounded bg-emerald-50 p-2 text-xs text-emerald-900">{adoptedPlanStale ? '执行方案需要重新审阅。上次采用的调试' : '当前执行方案来自调试'} <code>{draft.adopted_debug_run.run_id.slice(0, 8)}</code></p>}
          <PlanSummary graph={draft} />
          <details className="mt-3 text-xs text-slate-600">
            <summary className="cursor-pointer font-medium">查看节点输入、输出与校验记录</summary>
            <p className="mt-2 break-all font-mono text-[10px] text-slate-500">{draft.content_sha256}</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
              {draft.nodes.map(node => <NodeContractCard key={node.id} node={node} />)}
            </div>
            <AssumptionList draft={draft} />
          </details>
          {!!draft.issues.length && <IssueList title="阻塞项" issues={draft.issues} empty="没有阻塞项" />}
          <details className="mt-3 text-xs" open={!reviewedContract || regenerate}
            onToggle={event => { if (reviewedContract) setRegenerate(event.currentTarget.open); }}>
            <summary className="cursor-pointer font-medium text-blue-800">{reviewedContract ? '从研发成果重新生成' : '生成与校验'}</summary>
          {!isFrozen && (!reviewedContract || regenerate) && <ExecutionPlanConsolidation key={consolidationScope} storageKey={consolidationScope} client={client}
            directTraining={isDirectTrainingGraph(project.graph.nodes)}
            selection={needsBinding && !draft.validation_project_id ? selection : undefined}
            projectId={projectId} options={requestOptions} externalTasks={externalTasks} disabled={!!busyAction || !!activeRun}
            onApply={async nextProject => {
              await loadProject(nextProject);
              if (!edit) await onProjectChanged();
              setRegenerate(false);
              setNotice('执行方案已应用到草稿，可以开始调试。');
            }}
            renderDraft={candidate => <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
              {candidate.nodes.map(node => <NodeContractCard key={node.id} node={node} />)}
            </div>} />}
          </details>
        </section>}
        {showRuns && <section ref={runDetailsSection} tabIndex={-1} aria-label="GraphRun 执行" className="rounded-lg border bg-white p-4">
          <h3 className="text-sm font-semibold">{productionTab ? '运行与产物' : '调试验证'}</h3>
          {!productionTab && <DebugStrategy quickSupported={quickSupported} strategy={strategy} setStrategy={setDebugMode}
            recommended={draft?.quick_sample_limit} limit={sampleLimit}
            setLimit={value => setSampleEdit({digest: draft?.content_sha256, value})} disabled={disabled || !!activeRun} />}
          {!productionTab && !validLimit && <p className="mt-2 text-xs text-red-800">请输入 1 至 1000 的整数。</p>}
          {runHistoryError && <p role="alert" className="mt-2 text-xs text-red-800">运行记录读取失败。{runHistoryError}</p>}
          <div className="mt-3 grid gap-2">
            {runInputDefinitions.map(input => <label key={input.name} className="block">
              <span className="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-slate-600">
                <span>{inputLabel(input.name, directTraining)} <span className="font-normal text-slate-400">{input.usedBy.join(' · ')}</span></span>
                <span className="font-mono text-[10px] text-slate-400">{input.artifactType}</span>
              </span>
              <input disabled={busyAction !== null} value={runInputs[input.name] ?? ''} onChange={event => setRunInputs(current => ({...current, [input.name]: event.target.value}))}
                placeholder={directTraining && input.name === 'source_batch' ? '/workspace/batch.jsonl' : input.defaultValue || input.name}
                className="w-full rounded border px-3 py-2 font-mono text-xs outline-none focus:border-blue-500 disabled:bg-slate-50 disabled:text-slate-500" />
            </label>)}
          </div>
          <div className="mt-3 flex flex-wrap justify-between gap-2">
            <select aria-label="GraphRun 历史" value={runHistory.some(item => item.run_id === selectedRunId) ? selectedRunId ?? '' : ''} onChange={event => { const runId = event.target.value; if (runId) void runAction('load-run', () => loadRunDetail(runId)); }} className="min-w-0 flex-1 rounded border bg-white px-2 py-2 text-xs">
              <option value="">执行历史 {runHistory.length ? `(${runHistory.length})` : ''}</option>
              {runHistory.map(run => <option key={run.run_id} value={run.run_id}>{versionOf(run)}{graphRunKind(run)} {run.round_no} · {graphRunStatusLabel(run.status)} · {run.run_id.slice(0, 8)}</option>)}
            </select>
            <button type="button" disabled={busyAction !== null || activeRun !== null || (!isFrozen && (!reviewedContract || !validLimit))} onClick={() => void startRun()} className="rounded bg-blue-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-40" title={activeRun ? `当前存在活跃 Run：${activeRun.run_id}` : undefined}>{busyAction === 'start-run' ? '正在启动…' : isFrozen ? '开始新一轮' : '开始调试'}</button>
          </div>
          {selectedDetail?.error && <p role="status" className="mt-2 text-xs text-slate-600">节点状态读取失败。{selectedDetail.error}</p>}
          {runDetail && (productionTab || runDetail.run.execution_mode === 'debug') && <RunDetail detail={runDetail} busy={busyAction !== null} onAdvance={() => void advanceRun()} onPause={() => void pauseRun()} onResume={() => void resumeRun()} onRetry={() => void retryRun()} onCancel={cancelRun} onRepair={() => void requestRepair()} repairing={repairingRunId !== null} repairProposal={repairProposal} repairError={repairError} onRefreshRepair={() => setRepairRefresh(count => count + 1)} onReviseRepair={() => void requestRepair(true)} onRepairDebug={() => void startRepairDebug()} />}
          {draft && <>
          <DebugExecutionAdoption client={client} projectId={projectId} requestOptions={requestOptions}
            disabled={busyAction !== null || activeRun !== null}
            revision={`${draft.content_sha256}:${runs.find(run => run.status === 'succeeded' && run.execution_mode === 'debug')?.run_id ?? ''}`}
            adopted={adoptedPlanStale ? null : draft.adopted_debug_run} preferredRunId={preferredDebugRunId}
            onPreview={setPreview} onAdopt={selected => void adoptDebugExecution(selected)} />
            <p className="mt-2 text-xs text-slate-500">可复用通过的调试记录，或沿用已校验的方案继续准备资源。</p>
          </>}
        </section>}
        {edit && inResources && <DraftResources projectId={projectId} options={productionOptions}
          releaseId={history.active_release_id} onSlot={setResourceSlot} />}
        {productionTab && inResources && activeRun?.execution_mode === 'published' && <>
          <PendingStopNotice run={activeRun} detail={runDetails[activeRun.run_id]?.detail} />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-3 text-xs">
            <span>第 {activeRun.round_no} 轮 · {graphRunKind(activeRun)} · {graphRunStatusLabel(activeRun.status)}</span>
            <StopRunButton key={activeRun.run_id} run={activeRun} busy={disabled} onStop={cancelRun} />
          </div></>}
        {!edit && (inResources || keepCollection) && <div hidden={!inResources}>
        <ProjectRuntimeResources key={publication?.release_id ?? resourceReleaseId ?? 'unconfigured'}
          projectId={projectId} requestOptions={requestOptions} published={publication} stagingReleaseId={resourceReleaseId} canRunCollectionBatch graphRunActive={!!activeRun}
          verifiedServingSlot={verifiedServingSlot}
          onSlot={setResourceSlot} onResourcesReady={setReadyResourceReleaseId} onRequestResourceProposal={onRequestResourceProposal} resourceProposalDisabled={resourceProposalDisabled}
          onCollectionChanged={setCollection} onSamplingChanged={pending => {
            if (pending && lineage?.pin) lineage.selectRun('');
            setSamplingReleaseId(pending ? productionReleaseId ?? null : null);
          }}
          managerWorkbenchHref={debugRunToAdopt || !loading ? managerWorkbenchHref?.(debugRunToAdopt) : undefined}
          onGraphRunStarted={refreshStartedRun} />
        </div>}
        {productionTab && page === 'models' && <ProjectModelOperations key={projectId}
          offline={cleanup && <LifecycleAction kind="offline" control={cleanup} label="项目下线" target={projectId} />}
          projectId={projectId} requestOptions={requestOptions} publication={publication} rounds={lineage.dashboard?.data?.rounds}
          onReportsChanged={onReportsChanged} onVerifiedServingSlot={setVerifiedServingSlot} onOpenRun={openRunRecord} />}
        {draft && step === 4 && <VersionReview formId={formId} version={nextVersion} active={planSource} source={edit} draft={draft}
          scheduledRound={canSchedule ? activeRun?.round_no : undefined} slot={resourceSlot} summary={progress.summary} onSummary={updateSummary}
          ready={readyToPublish} blocked={blockReason}
          onPublish={summary => void publishProject(summary)} />}
      </div>}
    </div>
    {draft && <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-white px-4 py-2">
      <span role="status" className="min-w-0 text-xs text-slate-600">{step === 1 && !reviewedContract ? '先生成并采用执行方案'
        : step === 3 && !resourcesReady ? '等待当前资源就绪' : saveStatus || (edit ? '草稿已保存' : '首次发布')}</span>
      <div className="flex flex-wrap items-center gap-2">
        {step > 1 && <button type="button" className={button} disabled={disabled} onClick={() => goStep((step - 1) as PublicationStep)}>上一步</button>}
        {step < 4 && <button type="button" className={primary}
          disabled={disabled || !reviewedContract || (step === 3 && !resourcesReady)}
          onClick={() => step === 2 && matchingDebug ? void adoptDebugExecution(matchingDebug) : goStep((step + 1) as PublicationStep)}>
          {step === 1 ? '下一步 · 调试验证' : step === 2 ? matchingDebug ? '采用本次调试并准备资源'
            : draft.adopted_debug_run ? '下一步 · 常驻资源' : '按当前方案准备资源' : '下一步 · 版本发布'}
        </button>}
        {step === 4 && <button type="submit" className={primary} form={formId} disabled={!readyToPublish || !!blockReason}>
          {publishing ? '正在提交…' : canSchedule ? `确认本轮结束后发布 V${nextVersion}`
            : edit && edit.base_version !== edit.source_version ? `确认恢复并发布 V${nextVersion}` : `确认发布 V${nextVersion}`}
        </button>}
      </div>
    </footer>}
  </section>;
}

function NodeContractCard({ node }: { node: RuntimeContractUpgradeDraft['nodes'][number] }) {
  return <article className="min-w-0 rounded border bg-slate-50 p-3">
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0"><h4 className="truncate text-xs font-semibold">{node.title}</h4><p className="mt-0.5 font-mono text-[10px] text-slate-500">{node.id} · {node.executor}</p></div>
      <span className="shrink-0 rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-500">{node.type}</span>
    </div>
    <dl className="mt-2 space-y-1 text-[11px]">
      {Object.entries(node.inputs).map(([name, input]) => <div key={name} className="flex min-w-0 gap-1.5"><dt className="shrink-0 text-slate-400">输入</dt><dd className="min-w-0 break-all text-slate-600">{name} ← {bindingLabel(input.binding.kind, input.binding.node_id, input.binding.port, input.binding.name)}</dd></div>)}
      {Object.keys(node.outputs).map(name => <div key={name} className="flex min-w-0 gap-1.5"><dt className="shrink-0 text-emerald-600">输出</dt><dd className="min-w-0 break-all text-slate-600">{name}</dd></div>)}
    </dl>
  </article>;
}

function StopRunButton({run, busy, onStop}: {
  run: GraphRun; busy: boolean; onStop: (target: GraphRun) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const debug = run.execution_mode === 'debug';
  const retry = cancellationPending(run);
  const label = debug ? '本次调试' : `第 ${run.round_no} 轮`;
  return <>
    <button type="button" disabled={busy} onClick={() => dialog.current?.showModal()}
      className="rounded border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-40">
      {retry ? '重试停止' : debug ? '停止调试' : '停止本轮'}
    </button>
    <dialog ref={dialog} className="echomind-delete-dialog text-left" aria-label={`停止${label}`}>
      <h2>确认停止{label}？</h2>
      <p className="mb-2 text-slate-500">{graphRunKind(run)} · {graphRunStatusLabel(run.status)} · {run.run_id.slice(0, 8)}</p>
      <p>将请求取消本轮尚未完成的平台任务。停止后不能恢复本轮，执行记录会保留。线上模型和常驻资源继续运行。</p>
      <footer>
        <button type="button" onClick={() => dialog.current?.close()}>返回</button>
        <button type="button" disabled={busy} onClick={() => {
          dialog.current?.close();
          onStop(run);
        }}>确认停止</button>
      </footer>
    </dialog>
  </>;
}

export function RunDetail({
  detail,
  busy,
  onAdvance,
  onPause,
  onResume,
  onRetry,
  onCancel,
  onRepair,
  repairing,
  repairProposal,
  repairError,
  onRefreshRepair,
  onReviseRepair,
  onRepairDebug,
}: {
  detail: GraphRunDetail;
  busy: boolean;
  onAdvance: () => void;
  onPause: () => void;
  onResume: () => void;
  onRetry: () => void;
  onCancel: (run: GraphRun) => void;
  onRepair: () => void;
  repairing: boolean;
  repairProposal: GraphRepairProposal | null;
  repairError: string | null;
  onRefreshRepair: () => void;
  onReviseRepair: () => void;
  onRepairDebug: () => void;
}) {
  const run = detail.run;
  const active = ACTIVE_GRAPH_RUN_STATUSES.has(run.status);
  const canResume = run.status === 'paused' && !cancellationPending(run);
  const canRetry = canResume && Boolean(run.failure)
    && detail.stage_runs.some(stage => stage.status === 'failed');
  return <div className="mt-4 border-t pt-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p className="text-xs font-semibold">{graphRunKind(run)} {run.round_no} · {graphRunStatusLabel(run.status)}</p>
        <TrainingPlanRows run={run} />
        <p className="mt-1 break-all font-mono text-[10px] text-slate-500">{run.run_id}</p>
        {run.outcome && run.promotion_result?.reason !== 'finalizer_not_configured' && <p className="mt-1 text-[11px] text-slate-500">Outcome · {run.outcome}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {active && run.status !== 'paused' && <button type="button" disabled={busy} onClick={onAdvance} className="rounded border px-2.5 py-1.5 text-[11px] disabled:opacity-40">继续推进</button>}
        {active && run.status !== 'paused' && <button type="button" disabled={busy} onClick={onPause} className="rounded border px-2.5 py-1.5 text-[11px] disabled:opacity-40">暂停</button>}
        {canResume && <button type="button" disabled={busy} onClick={onResume} className="rounded border px-2.5 py-1.5 text-[11px] disabled:opacity-40">恢复</button>}
        {canRetry && <button type="button" disabled={busy} onClick={onRetry} className="rounded bg-amber-600 px-2.5 py-1.5 text-[11px] font-medium text-white disabled:opacity-40">按原输入重试</button>}
        {canRetry && run.execution_mode === 'debug' && !repairing && <button type="button" disabled={busy} onClick={onRepair} className="rounded border border-indigo-200 px-2.5 py-1.5 text-[11px] font-medium text-indigo-700 disabled:opacity-40">交给 Agent 修复</button>}
        {active && <StopRunButton key={run.run_id} run={run} busy={busy} onStop={onCancel} />}
      </div>
    </div>
    {run.training_base && <dl aria-label="本轮训练基模" className="mt-3 space-y-1 rounded border bg-slate-50 p-3 text-xs">
      <InfoRow label="启动时基模" value={run.training_base.model_uri} mono />
      <InfoRow label="启动时 Inference" value={run.training_base.inference_resource_id} mono />
      {run.training_base.deployment_id && <InfoRow label="部署记录" value={run.training_base.deployment_id} mono />}
      {run.training_base.candidate_id && <InfoRow label="候选模型" value={run.training_base.candidate_id} mono />}
    </dl>}
    {cancellationPending(run) ? <PendingStopNotice run={run} detail={detail} />
      : run.failure && <p role="alert" className="mt-2 rounded border border-red-200 bg-red-50 p-2 text-[11px] text-red-800">{run.failure.category}: {run.failure.message}</p>}
    {repairing && <div className="mt-2 rounded border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-950">
      {repairError ? <>
        <p role="alert">{repairError}</p>
        <button type="button" disabled={busy} onClick={onRefreshRepair} className="mt-2 mr-2 rounded border border-indigo-300 px-3 py-1.5 font-medium disabled:opacity-40">重新读取提案</button>
        {repairError.includes('字段格式不正确') && <button type="button" disabled={busy} onClick={onReviseRepair} className="mt-2 rounded border border-indigo-300 px-3 py-1.5 font-medium disabled:opacity-40">让 Agent 修订提案</button>}
      </> : repairProposal ? <>
        <p className="font-semibold">{repairProposal.node_id} · Agent 修复方案</p>
        <p className="mt-1 whitespace-pre-wrap break-words">{repairProposal.reason}</p>
        <button type="button" disabled={busy} onClick={onRepairDebug} className="mt-2 rounded bg-indigo-700 px-3 py-1.5 font-medium text-white disabled:opacity-40">用修复方案调试</button>
      </> : <p role="status">等待 Project Agent 提交修复方案，可在对话中查看进度。</p>}
    </div>}
    <ol aria-label="GraphRun 节点时间线" className="mt-3 space-y-2">
      {detail.stage_runs.map(stage => <li key={stage.run_id} className="rounded border bg-slate-50 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>{stage.node_id}</strong>
          <div className="flex items-center gap-2">
            {stage.reused_from_stage_run_id && <span className="text-[10px] text-slate-500">复用上轮产物</span>}
            <span className={`rounded px-2 py-0.5 text-[10px] ${stageStatusClass(stage.status)}`}>{stageRunStatusLabel(stage.status)}</span>
          </div>
        </div>
        {!stopPendingStage(run, stage) && <>
          <p className="mt-1 text-slate-600">{stage.message}</p>
          {stage.error && <p className="mt-1 text-red-700">{stage.error}</p>}
        </>}
        {!!stage.input_refs.length && <RefList label="输入" refs={stage.input_refs} />}
        {!!stage.output_refs.length && <RefList label="输出" refs={stage.output_refs.map(ref => typeof ref.metadata.source_uri === 'string' ? ref.metadata.source_uri : ref.uri)} />}
        {!!stage.task_runs.length && <ul aria-label="平台任务" className="mt-1 space-y-1 text-[10px] text-slate-600">
          {stage.task_runs.map(task => <li key={task.task_run_id}>
            {task.provider_run_id ? `平台任务 ${task.provider_run_id}` : task.provider} · {task.status}
            {task.provider_reported_status && task.provider_reported_status !== task.status && <span>
              {' · 平台回调'}{PROVIDER_STATUS_LABELS[task.provider_reported_status]}
              {task.provider_reported_status === 'succeeded' && !task.finished_at && '，等待校验产物'}
            </span>}
          </li>)}
        </ul>}
      </li>)}
    </ol>
  </div>;
}

function RefList({ label, refs }: { label: string; refs: string[] }) {
  return <div className="mt-2"><p className="text-[10px] font-medium text-slate-500">{label}</p><ul className="mt-1 space-y-1">{refs.map((ref, index) => <li key={`${ref}:${index}`} className="break-all rounded bg-white px-2 py-1 font-mono text-[10px] text-slate-600">{ref}</li>)}</ul></div>;
}

function AssumptionList({ draft }: { draft: RuntimeContractUpgradeDraft }) {
  if (!draft.assumptions.length) return null;
  return <details className="mt-3 rounded border bg-amber-50 p-3 text-xs text-amber-900">
    <summary className="cursor-pointer font-medium">执行假设 · {draft.assumptions.length}</summary>
    <ul className="mt-2 space-y-1.5">{draft.assumptions.map((item, index) => <li key={`${item.code}:${item.node_id ?? ''}:${index}`} className="break-words"><span className="font-mono text-[10px] text-amber-700">{item.code}</span><br />{item.message}</li>)}</ul>
  </details>;
}

function IssueList({ title, issues, empty }: { title: string; issues: PublicationIssue[]; empty: string }) {
  return <div className={`mt-3 rounded border p-3 text-xs ${issues.length ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
    <p className="font-medium">{title} · {issues.length}</p>
    {issues.length ? <ul className="mt-2 space-y-1">{issues.map((issue, index) => <li key={`${issue.code}:${issue.node_id ?? ''}:${index}`}>{issue.node_id ? `${issue.node_id} · ` : ''}{issue.message}</li>)}</ul> : <p className="mt-1">{empty}</p>}
  </div>;
}

function InfoRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return <div className="grid grid-cols-[90px_minmax(0,1fr)] gap-2"><dt className="text-slate-400">{label}</dt><dd className={`min-w-0 break-all text-slate-700 ${mono ? 'font-mono text-[10px]' : ''}`}>{value}</dd></div>;
}

function bindingLabel(kind: string, nodeId?: string | null, port?: string | null, name?: string | null): string {
  if (kind === 'node_output') return `${nodeId}.${port}`;
  if (kind === 'run_input') return `每次运行 · ${name ?? ''}`;
  if (kind === 'runtime_slot') return `运行资源 · ${name ?? ''}`;
  return `固定值 · ${name ?? kind}`;
}

function inputLabel(name: string, directTraining: boolean): string {
  if (directTraining && name === 'source_batch') return '本轮训练 JSONL 文件 (source_batch)';
  return INPUT_LABELS[name] ? `${INPUT_LABELS[name]} (${name})` : name;
}

function stageStatusClass(status: GraphRunDetail['stage_runs'][number]['status']): string {
  if (status === 'succeeded') return 'bg-emerald-100 text-emerald-800';
  if (status === 'failed') return 'bg-red-100 text-red-800';
  if (status === 'waiting_external' || status === 'waiting_user' || status === 'paused') return 'bg-amber-100 text-amber-800';
  if (status === 'running' || status === 'clarifying') return 'bg-blue-100 text-blue-800';
  return 'bg-slate-200 text-slate-700';
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
