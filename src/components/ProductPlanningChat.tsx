import { PlatformProgress } from './PlatformProgress';
import { savedModel } from '../productClient';
import { ModelSettingsButton } from './ModelSettings';
import { BaselineReport } from './observations/BaselineReport';
import { BaselineSummary } from './observations/BaselineSummary';
import './ProductPlanningChat.css';
import { ProjectResourceLineage } from './ProjectResourceLineage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ProductApiError, type RequestOptions } from '../api';
import { cleanupErrorMessage } from '../apiError';
import { useChatContext } from '../ChatContext';
import { TurnRecovery } from './TurnRecovery';
import { useProductEventStream } from '../hooks/useProductEventStream';
import type {
  ConversationStorageCleanupStatus,
  ConversationStorageInventory,
  EchoMindChatClient,
  ProductClient,
} from '../productClient';
import type { ConversationSnapshot, ConversationSummary, ProductEvent, SubagentActivity } from '../types';
import type { ProjectSummary } from '../echomindContract';
import { conversationActivityAt, latestActivityAt, newestActivityFirst, conversationToRestore } from '../echomindNavigation';
import {
  loadRequestOverrides,
  saveRequestOverrides,
  type RequestOverrideFields,
} from '../requestOverrides';
import { PreparationWelcome } from './PreparationWelcome';
import { ChatEventList, ChatPanel } from './ChatPanel';
import { ActivityTimeline } from './MessageBubble';
import { EchoMindConversationTimeline } from './EchoMindConversationTimeline';
import { ExecutionDetails } from './ExecutionDetails';
import { ToolDuration } from './ToolDuration';
import { ContextMeter } from './ContextMeter';
import { toolInterval, turnClock } from '../toolDuration';
import { MessageInput } from './MessageInput';
import { ECHOMIND_MESSAGE_PLACEHOLDER, mainAgentMessages, mainAgentProjectEntries, mainAgentToolbars, mergeChatHistory, preparationChatEvents, projectChatEvents, publicChatEvents, splitPreparationTools, visibleExecutionEvents } from '../echomindConversationPresentation';
import { liveToolActivity, summarizeToolActivity } from '../toolActivityPresentation';
import { pausedProjectAction, snapshotToChatEvents } from '../productSnapshot';
import { EchoMindAgentChat } from './EchoMindAgentChat';
import { deriveDisplayConnectionState } from '../productStreamState';
import { PreparationPlanMessage } from './PreparationPlanMessage';
import { useProjectLineage } from '../hooks/useProjectLineage';
import { visibleWorkflows } from '../workflowStatus';
import { AgentIcon, WorkflowStatus } from './WorkflowStatus';
import { StageWorkspace } from './StageWorkspace';
import { completedSelection } from '../consolidationProgress';
import { ProjectRuntimeWorkbench } from './ProjectRuntimeWorkbench';
import { ProjectOverview } from './observations/ProjectOverview';
import { ProjectConfirmationPanel } from './ProjectConfirmationPanel';
import { ReportDeliveryPreview } from './ReportDelivery';
import { ProjectChatDrawer } from './ProjectChatDrawer';
import { ProjectExecutionQueue } from './ProjectExecutionQueue';
import { DeleteConversationDialog } from './DeleteConversationDialog';
import { RestartPreparation } from './RestartPreparation';
import { canRestartPreparation, managerChatEvents, pendingProjectPlan, preparationPlanStatus, projectExecutionQueue } from '../preparation';

type RuntimeWorkbenchLocation = {projectId: string; preferredDebugRunId?: string};
type ConversationSelection = { conversationId?: string; projectId?: string; cluster?: string; runtime?: RuntimeWorkbenchLocation };
type SavedChat = {
  managerId: string;
  snapshot: ConversationSnapshot | null;
  options: RequestOptions;
};

const activityDateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function ActivityDate({ value }: { value?: string | null }) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return <time dateTime={value} title={`对话时间：${date.toLocaleString()}`}>{activityDateFormat.format(date)}</time>;
}

function workbenchUrl(projectId: string | null, conversationId: string | null, runtime?: RuntimeWorkbenchLocation | null) {
  const url = new URL(window.location.href);
  if (projectId) url.searchParams.set('project', projectId);
  else url.searchParams.delete('project');
  if (conversationId) url.searchParams.set('conversation', conversationId);
  else url.searchParams.delete('conversation');
  if (runtime) url.searchParams.set('view', 'runtime');
  else url.searchParams.delete('view');
  if (runtime?.preferredDebugRunId) url.searchParams.set('debugRun', runtime.preferredDebugRunId);
  else url.searchParams.delete('debugRun');
  return url;
}

function updateWorkbenchUrl(projectId: string | null, conversationId: string | null, runtime?: RuntimeWorkbenchLocation | null) {
  window.history.replaceState(null, '', workbenchUrl(projectId, conversationId, runtime));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function projectHeading(...sources: (string | null | undefined)[]) {
  const names = sources.map(name => name?.trim().split('\n', 1)[0]).filter((name): name is string => !!name);
  const workspacePath = /\/workspace\/[^\s，。；、！？]+/;
  const title = names.find(name => !workspacePath.test(name)) ?? names.at(-1) ?? '未命名项目';
  return title.replace(workspacePath, path => path.split('/').filter(Boolean).at(-1) ?? path);
}

function revealProjectConfirmation(panel: HTMLDetailsElement | null, id: string | undefined, focus = false) {
  if (!panel || !id) return;
  const card = panel.querySelector<HTMLElement>(`[data-confirmation-id="${CSS.escape(id)}"]`);
  if (!card) return;
  panel.open = true;
  (card.querySelector('legend') ?? card).scrollIntoView({ block: 'start' });
  if (focus) {
    const control = card.querySelector<HTMLElement>('fieldset input, fieldset textarea') ?? card.querySelector('button');
    control?.focus({ preventScroll: true });
  }
}

export function ProductPlanningChat({ client, chatClient, title, storageNamespace }: {
  client: ProductClient; chatClient: EchoMindChatClient; title: string; storageNamespace: string;
}) {
  const { state, dispatch } = useChatContext();
  const isProject = Boolean(state.snapshot?.project);
  const [userId] = useState(() => new URLSearchParams(window.location.search).get('userId')?.trim()
    || localStorage.getItem(`${storageNamespace}.userId`) || localStorage.getItem('minimal-chat.activeUserId') || '42');
  const [credentials, setCredentials] = useState<RequestOverrideFields>(loadRequestOverrides);
  const [credentialDraft, setCredentialDraft] = useState<RequestOverrideFields>(credentials);
  const projectCluster = state.snapshot?.project_identity?.cluster ?? state.snapshot?.project?.cluster;
  const options = useMemo<RequestOptions>(() => ({
    userId, cookie: credentials.cookie, xCluster: projectCluster ?? credentials.xCluster,
  }), [userId, credentials, projectCluster]);
  const navigationOptions = useMemo<RequestOptions>(() => ({
    userId, cookie: credentials.cookie, xCluster: credentials.xCluster,
  }), [userId, credentials]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const orderedConversations = useMemo(() => conversations.toSorted(newestActivityFirst), [conversations]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [runtimeWorkbench, setRuntimeWorkbench] = useState<RuntimeWorkbenchLocation | null>(null);
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  const [showProjectInfo, setShowProjectInfo] = useState(false);
  const [version, setVersion] = useState<{projectId: string; value: number | null}>();
  const exitWorkbench = useRef<(() => void) | null>(null);
  const registerExit = useCallback((exit: (() => void) | null) => {exitWorkbench.current = exit;}, []);
  const [snapshotRefreshFailed, setSnapshotRefreshFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [respondingPermission, setRespondingPermission] = useState(false);
  const [opening, setOpening] = useState<ConversationSelection | null>(null);
  const loading = opening !== null;
  const [workspaceKey, setWorkspaceKey] = useState(0);
  const [roundSelection, setRoundSelection] = useState<{scope: string; id: string}>();
  const [savedChat, setSavedChat] = useState<SavedChat | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ConversationSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePreview, setDeletePreview] = useState<ConversationStorageInventory | null>(null);
  const [deletePreviewLoading, setDeletePreviewLoading] = useState(false);
  const [deletePreviewError, setDeletePreviewError] = useState<string | null>(null);
  const [deleteCleanupStatus, setDeleteCleanupStatus] = useState<ConversationStorageCleanupStatus | null>(null);
  const [deletePollTick, setDeletePollTick] = useState(0);
  const [subagentUpdates, setSubagentUpdates] = useState<ProductEvent[]>([]);
  const [afterSeq, setAfterSeq] = useState(0);
  const [hasConnected, setHasConnected] = useState(false);
  const selectedKey = `${storageNamespace}.${userId}.selected`;
  const modelKey = `${storageNamespace}.${userId}.model`;
  const newKey = `${storageNamespace}.${userId}.new`;
  const activeId = useRef<string | null>(null);
  const dashboardRequests = useRef(new Map<string, string>());
  const excludedConversations = useRef(new Set<string>());
  const newConversationButton = useRef<HTMLButtonElement>(null);
  const didRestore = useRef(false);
  const generation = useRef(0);
  const request = useRef<AbortController | null>(null);
  const target = useRef<ConversationSelection | null>(null);
  const refreshTimer = useRef<number | null>(null);
  const inFlight = useRef<Promise<number> | null>(null);
  const refreshAgain = useRef(false);
  const lastRefresh = useRef(0);
  const createRequest = useRef<{conversation: string; revision: number; command: string} | null>(null);
  const reviewRequest = useRef<{conversation: string; revision: number; command: string} | null>(null);

  const apply = useCallback((snapshot: ConversationSnapshot) => {
    if (activeId.current !== snapshot.conversation_id || excludedConversations.current.has(snapshot.conversation_id)) return;
    dispatch({ type: 'SET_PRODUCT_SNAPSHOT', snapshot });
    setSubagentUpdates(events => events.filter(e => e.conversation_id === snapshot.conversation_id && e.seq > snapshot.through_seq));
    const summary: ConversationSummary = {
      conversation_id: snapshot.conversation_id,
      status: snapshot.status,
      through_seq: snapshot.through_seq,
      created_at: snapshot.created_at,
      updated_at: snapshot.updated_at ?? null,
      last_message_at: snapshot.last_message_at,
      title: snapshot.project_identity?.name ?? snapshot.project?.plan.goal ?? snapshot.preparation?.plan?.goal ?? null,
      project_id: snapshot.project?.project_id ?? null,
      cluster: snapshot.project_identity?.cluster ?? snapshot.project?.cluster ?? null,
    };
    setConversations(current => {
      const existing = current.find(item => item.conversation_id === summary.conversation_id);
      if (existing && existing.through_seq > summary.through_seq) return current;
      const next = { ...summary, title: summary.title ?? existing?.title ?? null,
        created_at: summary.created_at ?? existing?.created_at,
        last_message_at: latestActivityAt(summary.last_message_at, existing?.last_message_at) };
      if (!existing) return [...current, next];
      return current.map(item => item === existing ? next : item);
    });
  }, [dispatch]);

  const recordChatActivity = useCallback((managerId: string, messageAt: string) => {
    if (activeId.current !== managerId) return;
    setConversations(current => current.map(item => item.conversation_id === managerId
      ? { ...item, last_message_at: latestActivityAt(item.last_message_at, messageAt) } : item));
  }, []);

  const resetRequests = useCallback(() => {
    generation.current += 1;
    request.current?.abort();
    request.current = null;
    if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    inFlight.current = null;
    refreshAgain.current = false;
    lastRefresh.current = 0;
  }, []);

  const excludeConversation = useCallback((id: string) => {
    // A list request started before the 404 or deletion may still include this row.
    excludedConversations.current.add(id);
    setConversations(items => items.filter(item => item.conversation_id !== id));
    setProjects(items => items.filter(item => item.conversation_id !== id));
  }, []);

  const [chooseModel, setChooseModel] = useState(false);
  const newConversation = useCallback((unavailable?: { conversationId?: string }, selectModel = false) => {
    setChooseModel(selectModel);
    resetRequests();
    didRestore.current = true;
    if (unavailable?.conversationId) excludeConversation(unavailable.conversationId);
    setRoundSelection(undefined);
    target.current = null;
    setSelectedProjectId(null); setRuntimeWorkbench(null); setSnapshotRefreshFailed(false);
    activeId.current = null;
    setOpening(null);
    setOpenError(null);
    localStorage.removeItem(selectedKey);
    localStorage.setItem(newKey, '1');
    updateWorkbenchUrl(null, null);
    dispatch({ type: 'RESET_CONVERSATION' });
    setSavedChat(null);
    setSubagentUpdates([]);
    // Keep the composer mounted if a refresh discovers a missing conversation.
    if (!unavailable) setWorkspaceKey(key => key + 1);
    setError(null); setAfterSeq(0); setHasConnected(false);
    setNotice(unavailable ? '原对话暂时不可用。你可以直接开始新对话，或从左侧选择其他对话。' : null);
  }, [dispatch, excludeConversation, newKey, resetRequests, selectedKey]);

  const refresh = useCallback(async function refresh(): Promise<number> {
    const id = activeId.current, epoch = generation.current;
    if (!id || loading || openError) return 0;
    if (inFlight.current) {
      refreshAgain.current = true;
      return inFlight.current;
    }
    if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    refreshAgain.current = false;
    lastRefresh.current = performance.now();
    const signal = request.current?.signal;
    const pending = client.snapshot(id, options, signal).then(snapshot => {
      if (generation.current !== epoch) return 0;
      apply(snapshot);
      setSnapshotRefreshFailed(false);
      return snapshot.through_seq;
    }).catch(failure => {
      if (generation.current !== epoch) return 0;
      if (failure instanceof ProductApiError && failure.status === 404) {
        newConversation({ conversationId: id });
        return 0;
      }
      setSnapshotRefreshFailed(true);
      throw failure;
    }).finally(() => {
      if (generation.current !== epoch) return;
      inFlight.current = null;
      if (refreshAgain.current && refreshTimer.current === null) {
        refreshAgain.current = false;
        refreshTimer.current = window.setTimeout(() => {
          refreshTimer.current = null;
          void refresh().catch(() => undefined);
        }, Math.max(0, 300 - (performance.now() - lastRefresh.current)));
      }
    });
    inFlight.current = pending;
    return pending;
  }, [apply, client, loading, newConversation, openError, options]);

  const refreshProjects = useCallback(async (signal?: AbortSignal) => {
    const items = (await client.listProjects(navigationOptions, signal))
      .filter(item => !excludedConversations.current.has(item.conversation_id));
    if (!signal?.aborted) setProjects(items);
    return items;
  }, [client, navigationOptions]);

  const readHtml = useCallback((requestId: string, questionId?: string) => {
    const id = activeId.current;
    if (!id) return Promise.reject(new Error("会话未打开"));
    return client.inputHtml(id, requestId, options, questionId);
  }, [client, options]);

  const readInputMedia = useCallback((requestId: string, contentIndex: number, imageIndex: number) => {
    const id = activeId.current;
    if (!id) return Promise.reject(new Error('会话未打开'));
    return client.inputMedia(id, requestId, contentIndex, imageIndex, options);
  }, [client, options]);

  const open = useCallback(async (selection: ConversationSelection) => {
    resetRequests();
    const controller = new AbortController();
    request.current = controller;
    target.current = selection;
    setRuntimeWorkbench(null);
    setSelectedProjectId(null);
    setShowProjectInfo(false);
    setVersion(undefined);
    setSnapshotRefreshFailed(false);
    const { signal } = controller;
    activeId.current = null;
    setOpenError(null); setOpening(selection);
    let id = selection.conversationId;
    try {
      let cluster = selection.cluster;
      if (!id && selection.projectId) {
        const { project } = await client.project(selection.projectId, navigationOptions, signal);
        id = project.conversation_id;
        cluster = project.cluster;
      }
      if (!id || signal.aborted) return;
      const snapshot = await client.snapshot(id, {
        ...navigationOptions,
        xCluster: cluster ?? (selection.projectId ? undefined : navigationOptions.xCluster),
      }, signal);
      if (signal.aborted) return;
      activeId.current = id;
      dispatch({ type: 'RESET_CONVERSATION' });
      apply(snapshot);
      setSavedChat(null);
      setWorkspaceKey(key => key + 1);
      setError(null); setNotice(null);
      setHasConnected(false);
      setAfterSeq(snapshot.through_seq);
      const projectId = snapshot.project ? selection.projectId ?? snapshot.project.project_id : null;
      setSelectedProjectId(projectId);
      setRoundSelection(undefined);
      const runtime = projectId && selection.runtime?.projectId === projectId ? selection.runtime : null;
      setRuntimeWorkbench(runtime);
      updateWorkbenchUrl(projectId, id, runtime);
      localStorage.setItem(selectedKey, id); localStorage.removeItem(newKey);
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof ProductApiError && failure.status === 404) {
        newConversation({ conversationId: id });
        return;
      }
      setOpenError(messageOf(failure));
    } finally {
      if (!signal.aborted) setOpening(null);
    }
  }, [apply, client, dispatch, navigationOptions, newConversation, newKey, resetRequests, selectedKey]);

  const selectConversation = (selection: ConversationSelection & { conversationId: string }) => {
    const alreadySelected = loading
      ? target.current?.conversationId === selection.conversationId
        || (!!selection.projectId && target.current?.projectId === selection.projectId)
      : state.conversationId === selection.conversationId
        && (!selection.projectId || selection.projectId === (selectedProjectId ?? state.snapshot?.project?.project_id));
    if (!openError && alreadySelected) return;
    void open(selection);
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams(window.location.search);
    const conversationId = params.get('conversation')?.trim() || undefined;
    const projectId = params.get('project')?.trim() || undefined;
    if (!conversationId && !projectId) localStorage.setItem(`${storageNamespace}.userId`, userId);
    const runtime = projectId && params.get('view') === 'runtime'
      ? { projectId, preferredDebugRunId: params.get('debugRun') || undefined }
      : undefined;
    const initialGeneration = generation.current;
    if (!didRestore.current && (conversationId || projectId)) {
      queueMicrotask(() => {
        if (signal.aborted || generation.current !== initialGeneration) return;
        didRestore.current = true;
        void open({ conversationId, projectId, runtime });
      });
    }
    void refreshProjects(signal).catch(failure => {
      if (!signal.aborted) console.warn('Project list refresh failed:', messageOf(failure));
    });
    void client.list(navigationOptions, signal).then(items => {
      if (signal.aborted) return;
      const visible = items.filter(item => !excludedConversations.current.has(item.conversation_id));
      setConversations(current => {
        const byId = new Map(visible.map(item => [item.conversation_id, item]));
        for (const item of current) {
          const listed = byId.get(item.conversation_id);
          const latest = !listed || item.through_seq >= listed.through_seq ? item : listed;
          byId.set(item.conversation_id, { ...latest, title: latest.title ?? listed?.title ?? item.title,
            created_at: latest.created_at ?? listed?.created_at ?? item.created_at,
            last_message_at: latestActivityAt(item.last_message_at, listed?.last_message_at) });
        }
        return [...byId.values()];
      });
      if (didRestore.current || generation.current !== initialGeneration) return;
      didRestore.current = true;
      if (localStorage.getItem(newKey)) return;
      const selection = conversationToRestore(visible.filter(item => !item.cleanup_pending), localStorage.getItem(selectedKey));
      if (selection) void open({
        conversationId: selection.conversation_id,
        projectId: selection.project_id ?? undefined,
        cluster: selection.cluster ?? undefined,
      });
    }).catch(failure => {
      if (!signal.aborted && !didRestore.current && generation.current === initialGeneration && !localStorage.getItem(newKey)) {
        setError(messageOf(failure));
      }
    });
    return () => controller.abort();
  }, [client, navigationOptions, open, refreshProjects, storageNamespace, userId, selectedKey, newKey]);

  useEffect(() => resetRequests, [resetRequests]);

  const scheduleRefresh = useCallback(() => {
    if (inFlight.current) {
      refreshAgain.current = true;
    } else if (refreshTimer.current === null) {
      refreshTimer.current = window.setTimeout(() => {
        refreshTimer.current = null;
        refreshAgain.current = false;
        void refresh().catch(() => undefined);
      }, Math.max(0, 300 - (performance.now() - lastRefresh.current)));
    }
  }, [refresh]);

  const onEvent = useCallback((event: ProductEvent) => {
    if (event.conversation_id !== activeId.current) return;
    if (event.type === 'message.started' || event.type === 'message.delta' || event.type === 'message.completed') {
      if (typeof event.payload.message_id === 'string') {
        dispatch({ type: 'APPLY_MESSAGE_EVENTS', events: [event] });
      }
      // A redacted completion still advances the snapshot's context measurements.
      if (event.type !== 'message.completed') return;
    }
    if (event.type.startsWith('operation.') && typeof event.payload.operation_id === 'string') {
      dispatch({ type: 'APPLY_OPERATION_EVENT', event });
    }
    if (event.type === 'subagent.activity') {
      setSubagentUpdates(events => [...events.filter(e => e.payload.job_id !== event.payload.job_id), event]);
    }
    if (event.type === 'project.changed') {
      void refreshProjects().catch(failure => console.warn('Project list refresh failed:', messageOf(failure)));
    }
    scheduleRefresh();
  }, [dispatch, refreshProjects, scheduleRefresh]);

  const connection = useProductEventStream({
    conversationId: loading || openError ? null : state.conversationId,
    afterSeq, requestOptions: options, onEvent, onGap: refresh,
    eventsUrl: client.eventsUrl,
  });
  useEffect(() => {
    if (connection === 'open') {
      setHasConnected(true);
      scheduleRefresh();
    }
  }, [connection, scheduleRefresh]);
  useEffect(() => {
    window.addEventListener('focus', scheduleRefresh);
    return () => window.removeEventListener('focus', scheduleRefresh);
  }, [scheduleRefresh]);

  const send = async (text: string) => {
    if (busy || loading || openError || state.snapshot?.capabilities.read_only) return false;
    setBusy(true); setError(null); setNotice(null);
    const commandId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    dispatch({ type: 'ADD_PENDING_OUTBOUND', message: { commandId, text, timestamp, status: 'pending' } });
    try {
      let id = activeId.current;
      if (!id) {
        const snapshot = await client.create(options, savedModel(modelKey));
        id = snapshot.conversation_id;
        activeId.current = id;
        request.current = new AbortController();
        dispatch({ type: 'SET_CONVERSATION_ID', id });
        dispatch({ type: 'ADD_PENDING_OUTBOUND', message: { commandId, text, timestamp, status: 'pending' } });
        apply(snapshot); setAfterSeq(snapshot.through_seq); setHasConnected(false);
        localStorage.setItem(selectedKey, id); localStorage.removeItem(newKey);
        updateWorkbenchUrl(null, id);
      }
      const receipt = await client.command(id, { type: 'user_message', command_id: commandId, content: [{ type: 'text', text }] }, options);
      if (receipt.status === 'failed') throw new Error(JSON.stringify(receipt.response));
      void refresh().catch(() => undefined);
      return true;
    } catch (failure) {
      setError(messageOf(failure));
      dispatch({ type: 'MARK_PENDING_OUTBOUND_FAILED', commandId });
      return false;
    } finally { setBusy(false); }
  };

  const ensureManager = async () => {
    if (activeId.current) return activeId.current;
    const epoch = generation.current;
    const snapshot = await client.create(options, savedModel(modelKey));
    if (epoch !== generation.current) throw new Error('会话已切换');
    const id = snapshot.conversation_id;
    activeId.current = id;
    request.current = new AbortController();
    dispatch({ type: 'SET_CONVERSATION_ID', id });
    apply(snapshot);
    setAfterSeq(snapshot.through_seq);
    setHasConnected(false);
    localStorage.setItem(selectedKey, id);
    localStorage.removeItem(newKey);
    updateWorkbenchUrl(null, id);
    return id;
  };

  const sendToMain = async (text: string) => {
    if (busy || loading || openError || state.snapshot?.project) return false;
    didRestore.current = true;
    const epoch = generation.current;
    const commandId = crypto.randomUUID();
    setBusy(true);
    setError(null);
    setNotice(null);
    let id: string | undefined;
    try {
      id = await ensureManager();
      if (generation.current !== epoch) return false;
      dispatch({ type: 'ADD_PENDING_OUTBOUND', message: { commandId, text, timestamp: new Date().toISOString(), status: 'pending' } });
      const receipt = await client.command(id, {
        type: 'user_message', command_id: commandId, content: [{ type: 'text', text }],
      }, options);
      if (generation.current !== epoch) return false;
      if (receipt.status === 'failed' || receipt.response.accepted === false) throw new Error('EchoMind 未接收消息，请重试。');
      dispatch({ type: 'SET_PENDING_OUTBOUND_STATUS', commandId, status: 'acknowledged' });
      scheduleRefresh();
    } catch (failure) {
      if (generation.current !== epoch) return false;
      if (id && failure instanceof ProductApiError && failure.status === 404) {
        newConversation({ conversationId: id });
        return false;
      }
      setError(messageOf(failure));
      dispatch({ type: 'MARK_PENDING_OUTBOUND_FAILED', commandId });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const respondToPermission = async (accept: boolean) => {
    const id = activeId.current;
    const permission = state.snapshot?.pending_permissions[0];
    if (!id || !permission || respondingPermission) return;
    setRespondingPermission(true); setError(null);
    try {
      const receipt = await client.command(id, {
        command_id: crypto.randomUUID(),
        type: 'permission_response',
        permission_id: permission.permission_id,
        decision: accept ? 'allow_once' : 'deny',
        reason: accept ? undefined : 'User rejected the pending action.',
      }, options);
      if (receipt.status === 'failed') throw new Error(JSON.stringify(receipt.response));
      await refresh();
    } catch (failure) {
      setError(String(failure));
      await refresh().catch(() => undefined);
    } finally {
      setRespondingPermission(false);
    }
  };

  const deletionOptions = useMemo<RequestOptions>(() => ({
    ...navigationOptions, xCluster: deleteTarget?.cluster ?? navigationOptions.xCluster,
  }), [deleteTarget?.cluster, navigationOptions]);

  useEffect(() => {
    if (!deleteTarget) {
      setDeletePreview(null);
      setDeletePreviewLoading(false);
      setDeletePreviewError(null);
      setDeleteCleanupStatus(null);
      return;
    }
    const controller = new AbortController();
    setDeletePreview(null);
    setDeletePreviewError(null);
    setDeleteCleanupStatus(null);
    setDeletePreviewLoading(true);
    const id = deleteTarget.conversation_id;
    const request = deleteTarget.cleanup_pending
      ? client.getConversationDeletionStatus(id, deletionOptions, controller.signal)
        .then(status => { if (!controller.signal.aborted) setDeleteCleanupStatus(status); })
      : client.previewConversationDeletion(id, deletionOptions, controller.signal)
        .then(result => { if (!controller.signal.aborted) setDeletePreview(result); });
    void request
      .catch(failure => {
        if (!controller.signal.aborted) setDeletePreviewError(cleanupErrorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDeletePreviewLoading(false);
      });
    return () => controller.abort();
  }, [client, deleteTarget, deletionOptions]);

  const finishDeletedConversation = useCallback((id: string, result: ConversationStorageCleanupStatus) => {
    excludeConversation(id);
    if (id === state.conversationId || id === activeId.current || id === target.current?.conversationId) {
      newConversation();
    }
    setDeleteTarget(null);
    setDeleteCleanupStatus(null);
    const parts = result.deleted_count ? [`已删除 ${result.deleted_count} 项`] : [];
    if (result.cleared_count) parts.push(`已清空 ${result.cleared_count} 项，平台仍显示空目录`);
    if (result.retained_count > 0) parts.push(`已保留 ${result.retained_count} 项`);
    if (result.unverified_count > 0) parts.push(`未确认归属已保留 ${result.unverified_count} 项`);
    setNotice(result.cleared_count || result.retained_count > 0 || result.unverified_count > 0
      ? `会话已删除（${parts.join('，')}）。`
      : '会话及专属 Storage 文件已删除。');
    window.requestAnimationFrame(() => newConversationButton.current?.focus());
  }, [excludeConversation, newConversation, state.conversationId]);

  useEffect(() => {
    if (!deleteTarget || !deleteCleanupStatus) return;
    if (deleteCleanupStatus.status === 'completed') {
      finishDeletedConversation(deleteTarget.conversation_id, deleteCleanupStatus);
      return;
    }
    if (deleteCleanupStatus.status !== 'pending' && deleteCleanupStatus.status !== 'running') return;
    const id = deleteTarget.conversation_id;
    const controller = new AbortController();
    const delayMs = deleteError ? 3000 : 1500;
    const timer = window.setTimeout(() => {
      void client.getConversationDeletionStatus(id, deletionOptions, controller.signal)
        .then(statusResult => {
          if (controller.signal.aborted) return;
          setDeleteError(null);
          setDeleteCleanupStatus(statusResult);
          if (statusResult.status === 'pending' || statusResult.status === 'running') {
            setDeletePollTick(tick => tick + 1);
          }
        })
        .catch(failure => {
          if (controller.signal.aborted) return;
          setDeleteError(`查询清理进度失败（将自动重试）：${cleanupErrorMessage(failure)}`);
          setDeletePollTick(tick => tick + 1);
        });
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [client, deleteTarget, deleteCleanupStatus, deletePollTick, deleteError, deletionOptions, finishDeletedConversation]);

  const deleteConversation = async () => {
    if (!deleteTarget || busy) return;
    const id = deleteTarget.conversation_id;
    setBusy(true);
    setDeleteError(null);
    try {
      const result = await client.deleteConversationWithStorage(id, deletionOptions, deletePreview?.confirmation);
      setDeleteCleanupStatus(result);
    } catch (failure) {
      if (failure instanceof ProductApiError && failure.status === 409 && deletePreview && !deleteCleanupStatus) {
        setDeletePreview({ ...deletePreview, blocked: failure.message });
      } else {
        setDeleteError(cleanupErrorMessage(failure));
      }
    } finally {
      setBusy(false);
    }
  };

  const controlManager = async (action: 'cancel' | 'continue' | 'reask' | 'resumeQueue' | 'recheckTrain') => {
    const id = activeId.current;
    if (!id || busy) return;
    setBusy(true);
    setError(null);
    try {
      const commandId = action === 'continue' && !isProject
        ? 'preparation-continue:' + crypto.randomUUID() : crypto.randomUUID();
      const recheckId = state.snapshot?.train_recheck_run_id;
      if (action === 'recheckTrain' && (!recheckId || !isManagerProject || id !== state.snapshot?.conversation_id)) return;
      const resumeMessages = {
        recheckTrain: '请复查原训练尝试，在已授权的范围内继续。保留原评测 Watch。先查询当前尝试编号。若系统已为输入目录冲突创建新尝试，用本次训练 DSL 的独立输出目录登记新 Watch。确认未提交、必检项通过且没有待决问题后才继续。缺少可选诊断时请用其他证据核验，不要重复提交。',
        continue: '用户要求继续已授权的任务。',
        reask: '请用 ask_user 重新发出上一次中断的问题和原选项，并等待我选择。在我回答前不要提交、重试或执行任何其他任务。',
        resumeQueue: '请恢复项目待办队列。请直接结束本次唤醒回合，等待调度器交付已入队的需求后按其内容执行。',
      };
      const receipt = await client.command(id, action === 'cancel'
        ? { type: 'cancel', command_id: commandId }
        : { type: 'user_message', command_id: commandId, ...(action === 'continue' && isManagerProject ? {immediate: true} : {}),
          ...(action === 'recheckTrain' ? {immediate: true, train_recheck_run_id: recheckId} : {}),
          content: [{ type: 'text', text: resumeMessages[action] }] }, options);
      if (receipt.status === 'failed' || receipt.response.accepted === false) throw new Error(JSON.stringify(receipt.response));
      if (action === 'cancel' && receipt.response.cancelled === false) throw new Error('中断未生效，请重试。');
      await refresh();
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  };

  const createProject = () => {
    const snapshot = state.snapshot, id = activeId.current;
    const revision = snapshot?.preparation?.revision ?? snapshot?.project?.plan_sequence;
    if (revision === undefined || !id || busy) return;
    const extensionVersion = snapshot?.project?.plan_extensions?.some(item => item.approved === false)
      ? snapshot.project.plan_extension_version : undefined;
    const requestRevision = extensionVersion === undefined ? revision : -extensionVersion;
    if (createRequest.current?.conversation !== id || createRequest.current.revision !== requestRevision) createRequest.current = {conversation: id, revision: requestRevision, command: crypto.randomUUID()};
    const commandId = createRequest.current.command;
    setBusy(true); setError(null);
    void client.command(id, {type: 'create_project', command_id: commandId, expected_preparation_revision: revision,
      ...(extensionVersion === undefined ? {} : {expected_extension_version: extensionVersion})}, options)
      .then(async receipt => {
        if (receipt.status === 'failed' || receipt.response.accepted === false) throw new Error('计划未能启动，请核对最新任务状态。');
        await refresh();
        const items = await refreshProjects();
        const current = items.find(item => item.conversation_id === id);
        if (current && activeId.current === id) updateWorkbenchUrl(current.project_id, id);
      }).catch(failure => { setError(messageOf(failure)); void refresh().catch(() => undefined); }).finally(() => setBusy(false));
  };

  const reviewPreparation = async () => {
    const snapshot = state.snapshot, id = activeId.current;
    if (!snapshot?.preparation || !id || busy || preparationPlanStatus(snapshot) !== 'review_required') return;
    const revision = snapshot.preparation.revision;
    if (reviewRequest.current?.conversation !== id || reviewRequest.current.revision !== revision) {
      reviewRequest.current = {conversation: id, revision, command: crypto.randomUUID()};
    }
    setBusy(true);
    setError(null);
    try {
      const receipt = await client.command(id, {
        type: 'review_preparation', command_id: reviewRequest.current.command, expected_preparation_revision: revision,
      }, options);
      reviewRequest.current = null;
      if (receipt.status === 'failed') throw new Error(String(receipt.response.message || '计划核对未提交，请重试。'));
      await refresh();
    } catch (failure) {
      setError(String(failure));
      scheduleRefresh();
    } finally {
      setBusy(false);
    }
  };

  const respondToInput = async (requestId: string, status: 'answered' | 'cancelled', answers: import('../types').UserInputAnswer[], commandId: string) => {
    const id = activeId.current; if (!id) throw new Error('会话未打开');
    const receipt = await client.command(id, {type: 'input_response', command_id: commandId, request_id: requestId, status, answers}, options);
    if (receipt.status === 'failed' || receipt.response.accepted === false) {
      throw new Error(String(receipt.response.message || '回答未提交，请重试。'));
    }
    if (activeId.current !== id) return;
    await refresh();
  };

  const applyCredentials = () => {
    const next = {
      cookie: credentialDraft.cookie.trim(),
      xCluster: credentialDraft.xCluster.trim(),
    };
    setCredentials(next);
    setCredentialDraft(next);
    saveRequestOverrides(next);
  };


  const snapshot = state.snapshot;
  const managerProject = snapshot?.project;
  const identityId = snapshot?.project_identity?.project_id ?? managerProject?.project_id;
  const currentProjectId = managerProject ? selectedProjectId ?? managerProject.project_id : null;
  const selectedProject = projects.find(project => project.project_id.replaceAll('-', '') === currentProjectId?.replaceAll('-', ''));
  const isManagerProject = !!currentProjectId && !!managerProject
    && currentProjectId.replaceAll('-', '') === managerProject.project_id.replaceAll('-', '');
  const roundScope = JSON.stringify([workspaceKey, snapshot?.conversation_id, managerProject?.project_id, managerProject?.plan_sequence]);
  const roundId = roundSelection?.scope === roundScope ? roundSelection.id : '';
  const runtimeOptions = useMemo(() => selectedProject?.cluster && selectedProject.cluster !== options.xCluster
    ? { ...options, xCluster: selectedProject.cluster } : options, [options, selectedProject?.cluster]);
  const production = !!currentProjectId && runtimeWorkbench?.projectId === currentProjectId;
  const lineage = useProjectLineage(client, currentProjectId, runtimeOptions, production);
  const {clearInspection} = lineage;
  const projectName = projectHeading(selectedProject?.name, snapshot?.project_identity?.name, managerProject?.plan.goal);
  const activeVersion = version?.projectId === currentProjectId ? version.value : undefined;
  const rememberVersion = useCallback((value: number | null) => {
    if (currentProjectId) setVersion(old => old?.projectId === currentProjectId && old.value === value ? old : {projectId: currentProjectId, value});
  }, [currentProjectId]);
  useEffect(() => {
    if (production || !currentProjectId || selectedProject?.lifecycle !== 'frozen' || activeVersion !== undefined) return;
    const controller = new AbortController();
    void client.publicationHistory(currentProjectId, runtimeOptions, controller.signal, {includeRuns: false}).then(history => {
      if (!controller.signal.aborted) rememberVersion(history.active_version);
    }).catch(() => { /* Production loads the authoritative version when opened. */ });
    return () => controller.abort();
  }, [client, currentProjectId, runtimeOptions, selectedProject?.lifecycle, activeVersion, production, rememberVersion]);
  const openProduction = () => {
    if (!currentProjectId || !snapshot || production) return;
    const runtime = target.current?.runtime?.projectId === currentProjectId ? target.current.runtime : {projectId: currentProjectId};
    setShowProjectInfo(false);
    setRuntimeWorkbench(runtime);
    updateWorkbenchUrl(currentProjectId, snapshot.conversation_id, runtime);
  };
  const closeProduction = useCallback(() => {
    clearInspection();
    setShowProjectInfo(false);
    setRuntimeWorkbench(null);
    updateWorkbenchUrl(currentProjectId, state.conversationId);
  }, [currentProjectId, state.conversationId, clearInspection]);
  const pendingCount = state.snapshot && !state.snapshot.capabilities.read_only
    ? (state.snapshot.pending_inputs?.length ?? 0) + state.snapshot.pending_permissions.length : 0;
  const workspaceUnavailable = loading || !!openError;
  const queuedCount = state.snapshot?.experiment_queue?.length ?? 0;
  const { workflows, waitingForWorkflow } = useMemo(() => visibleWorkflows(snapshot), [snapshot]);
  const activeSubagents = new Map((snapshot?.active_subagents ?? []).map(agent => [agent.job_id, agent]));
  for (const event of subagentUpdates) {
    if (!snapshot || event.conversation_id !== snapshot.conversation_id || event.seq <= snapshot.through_seq) continue;
    const { job_id: id, activity } = event.payload;
    if (typeof id !== 'string') continue;
    if (activity === null) activeSubagents.delete(id);
    else if (activity && typeof activity === 'object' && 'job_id' in activity && activity.job_id === id) {
      activeSubagents.set(id, activity as SubagentActivity);
    }
  }
  const restingStatus = activeSubagents.size > 0 ? '阶段分析中' : queuedCount > 0 ? '等待执行' : null;
  const executionSuspended = state.snapshot?.automatic_turns_suspended;
  const canInterruptExecution = state.status === 'running'
    || (isProject && state.status === 'waiting_for_external_task' && !executionSuspended);
  const executionStatus = {
    idle: executionSuspended ? '已暂停' : restingStatus ?? '空闲',
    running: null, // The live toolbar already describes the current action.
    paused: '已暂停',
    waiting_for_confirmation: '等待确认',
    waiting_for_input: '等待回答',
    waiting_for_external_task: executionSuspended ? '已暂停' : waitingForWorkflow ? '等待工作流结果' : '等待任务结果',
    finished: restingStatus ?? '已结束',
    error: '执行失败',
    stuck: '执行等待超时',
    deleting: '正在删除',
    closed: '已关闭',
  }[state.status];
  const executionEvents = useMemo(() => visibleExecutionEvents(
    isProject ? managerChatEvents(state.events) : state.events,
  ), [isProject, state.events]);
  const conversationExecutionEvents = useMemo(() => executionEvents.filter(event =>
    event.kind === 'ActionEvent' || event.kind === 'ObservationEvent'), [executionEvents]);
  const preparationMessages = useMemo(() => preparationChatEvents(state.events, state.snapshot?.external_tasks),
    [state.events, state.snapshot?.external_tasks]);
  const projectMessages = useMemo(() => mainAgentMessages(state.events, state.snapshot?.active_run_id, state.status),
    [state.events, state.snapshot?.active_run_id, state.status]);
  const projectTools = useMemo(() => splitPreparationTools(preparationMessages, conversationExecutionEvents),
    [preparationMessages, conversationExecutionEvents]);
  const projectEntries = useMemo(() => mainAgentProjectEntries(state.events,
    state.snapshot?.capabilities.read_only ? [] : projectTools.project, projectMessages,
    { messages: preparationMessages, tools: projectTools.preparation }, isManagerProject ? workflows : []),
    [state.events, state.snapshot?.capabilities.read_only, projectTools, projectMessages, preparationMessages, isManagerProject, workflows]);
  const mainAgentHistory = useMemo(() => projectEntries.flatMap(entry =>
    entry.kind === 'reply' ? [entry.message] : entry.kind === 'conversation' ? entry.events : []), [projectEntries]);
  const canShowLiveActivity = !workspaceUnavailable && !snapshot?.capabilities.read_only;
  const conversationWorking = canShowLiveActivity && state.status === 'running';
  const { history: projectTimeline, live: liveProjectTools } = useMemo(() =>
    mainAgentToolbars(projectEntries, state.snapshot, state.status), [projectEntries, state.snapshot, state.status]);
  // A run can have several public updates and many private steps. Put its
  // elapsed time on the final toolbar only, including while it is live.
  const lastToolbar = useMemo(() => {
    const byRun = new Map<string, string>();
    for (const entry of projectTimeline) {
      if (entry.kind !== 'tools') continue;
      const hasWork = entry.events.some(e => e.kind === 'ActionEvent' && !e.tool_call.name.startsWith('handoff_to_'));
      if (hasWork || !byRun.has(entry.run)) byRun.set(entry.run, entry.id);
    }
    return byRun;
  }, [projectTimeline]);
  const projectWorkingText = conversationWorking ? '正在执行项目…' : undefined;
  const timing = useMemo(() => turnClock(state.snapshot), [state.snapshot]);
  const liveProjectActivity = liveToolActivity(summarizeToolActivity(liveProjectTools), projectWorkingText);
  const activityTimeline = liveProjectActivity && liveProjectTools.length
    ? [...projectTimeline, { kind: 'live' as const, events: liveProjectTools, activity: liveProjectActivity }]
    : projectTimeline;

  const archivedExecution = useMemo(() => {
    if (!isProject || !state.snapshot?.capabilities.read_only) return [];
    const shownInMainAgent = new Set(preparationMessages.concat(projectTools.preparation));
    return executionEvents.filter(event => !shownInMainAgent.has(event));
  }, [isProject, state.snapshot?.capabilities.read_only, preparationMessages, projectTools, executionEvents]);
  const historyId = !isProject || state.snapshot?.capabilities.read_only ? state.snapshot?.conversation_id : undefined;
  const selectedChat = savedChat?.managerId === state.conversationId ? savedChat : null;
  const preloadedChat = selectedChat && selectedChat.options.userId === options.userId
    && selectedChat.options.cookie === options.cookie && selectedChat.options.xCluster === options.xCluster
    ? selectedChat : null;
  useEffect(() => {
    if (!historyId || preloadedChat) return;
    const controller = new AbortController();
    void chatClient.snapshot(historyId, options, controller.signal).then(snapshot => {
      if (controller.signal.aborted) return;
      setSavedChat({ managerId: historyId, snapshot, options });
      if (snapshot?.last_message_at) recordChatActivity(historyId, snapshot.last_message_at);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(String(failure));
    });
    return () => controller.abort();
  }, [chatClient, historyId, options, preloadedChat, recordChatActivity]);
  const savedHistory = historyId ? preloadedChat?.snapshot ?? null : null;
  const savedChatEvents = useMemo(() => savedHistory ? projectChatEvents(snapshotToChatEvents(savedHistory)) : [], [savedHistory]);
  const history = useMemo(() => {
    const chat = publicChatEvents(savedChatEvents);
    return isProject ? chat : mergeChatHistory(preparationMessages, chat);
  }, [isProject, preparationMessages, savedChatEvents]);
  const progressConnection = deriveDisplayConnectionState({
    conversationId: state.conversationId, isCreating: false, connectionState: connection, hasConnected,
  });
  const confirmationsRef = useRef<HTMLDetailsElement>(null);
  const chatAreaRef = useRef<HTMLElement>(null);
  const pendingProjectConfirmationId = pendingCount && isProject
    ? state.snapshot?.pending_inputs?.at(-1)?.request_id ?? state.snapshot?.pending_permissions.at(-1)?.permission_id
    : undefined;
  const openConfirmation = (targetId?: string) => {
    if (isProject) {
      revealProjectConfirmation(confirmationsRef.current, targetId ?? pendingProjectConfirmationId, true);
      return;
    }
    const targetSelector = targetId ? `[data-confirmation-id="${CSS.escape(targetId)}"]` : null;
    const input = chatAreaRef.current?.querySelector<HTMLElement>(targetSelector ?? 'form[aria-label="回答问题"], [role="dialog"][aria-modal="true"]')
      ?? chatAreaRef.current?.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
    if (input?.tagName === 'FORM') input.scrollIntoView({ block: 'nearest' });
    input?.querySelector<HTMLElement>('button, input, textarea')?.focus({ preventScroll: true });
  };
  const openPlan = () => {
    const plan = chatAreaRef.current?.querySelector<HTMLElement>('section[aria-label="工作流计划草稿"]');
    plan?.scrollIntoView({ block: 'start' });
    plan?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!runtimeWorkbench && !workspaceUnavailable) revealProjectConfirmation(confirmationsRef.current, pendingProjectConfirmationId);
  }, [currentProjectId, pendingProjectConfirmationId, runtimeWorkbench, workspaceUnavailable]);

  const pausedAction = state.snapshot ? pausedProjectAction(state.snapshot) : undefined;
  const recoveryAction = (!isProject && pausedAction !== 'reask')
    || (pausedAction === 'recheckTrain' && (!isManagerProject || snapshotRefreshFailed || workspaceUnavailable))
    ? undefined : pausedAction;
  const controlAction = canInterruptExecution ? 'cancel' : recoveryAction ?? 'continue';
  const showQueue = isManagerProject && snapshot && !snapshot.capabilities.read_only
    && projectExecutionQueue(snapshot).length > 0;
  const canRestart = snapshot && isManagerProject && !workspaceUnavailable && !snapshotRefreshFailed
    && state.status === 'idle' && !activeSubagents.size && canRestartPreparation(snapshot, selectedProject);
  const restartPreparation = async (reuseBaseline: boolean, commandId: string) => {
    const id = activeId.current, epoch = generation.current;
    if (!canRestart || !id || snapshot?.conversation_id !== id || !snapshot.preparation || busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const receipt = await client.command(id, {
        type: 'restart_preparation', command_id: commandId,
        expected_preparation_revision: snapshot.preparation.revision, reuse_baseline: reuseBaseline,
      }, options);
      if (generation.current !== epoch || activeId.current !== id) return;
      if (receipt.status === 'failed' || receipt.response.accepted === false) {
        throw new Error(String(receipt.response.message || '未能返回准备阶段，请刷新后重试。'));
      }
      const selection = {conversationId: id, cluster: options.xCluster};
      await open(selection);
      if (activeId.current !== id || target.current !== selection) return;
      setNotice('已返回准备阶段。请在原会话中说明任务目标、预期输出或评分标准的变化。');
      const signal = request.current?.signal;
      void refreshProjects(signal).catch(failure => {
        if (!signal?.aborted) setError('项目列表刷新失败。' + messageOf(failure));
      });
    } catch (failure) {
      if (generation.current !== epoch || activeId.current !== id) return;
      scheduleRefresh();
      throw failure;
    } finally {
      setBusy(false);
    }
  };
  const agentStatus = recoveryAction === 'recheckTrain' ? '训练提交待复查，继续前将核对平台回执'
    : executionStatus;
  const canLocateWorkflow = isManagerProject && waitingForWorkflow && agentStatus === '等待工作流结果';
  const managerStatus = snapshot && <>
    <div className="agent-status flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-slate-50 px-4 py-2">
      <span className="flex flex-wrap items-center gap-2 text-sm text-slate-700" role="status">
        {!isProject && <span className="execution-source"><AgentIcon />Main Agent</span>}
        {canLocateWorkflow ? <button type="button" className="execution-badge workflow-locate"
          title="定位到工作流提交位置" onClick={event => {
            const cards = event.currentTarget.closest('.main-agent-messages')?.querySelectorAll<HTMLElement>(
              '.workflow-status:is([data-state="running"],[data-state="pending"],[data-state="waiting"])');
            const target = cards?.[cards.length - 1];
            target?.focus({preventScroll: true});
            target?.scrollIntoView({block: 'center'});
          }}>{agentStatus}</button> : agentStatus && <span className="execution-badge">{agentStatus}</span>}
        <ContextMeter key={snapshot.conversation_id}
          usage={snapshot.context_usage} history={snapshot.context_history} />
        {queuedCount > 0 && <span className="text-xs text-slate-500">待处理 {queuedCount} 项</span>}
        {pendingCount > 0 && <span className="text-xs text-amber-700">待确认 {pendingCount} 项</span>}
        {!loading && progressConnection === 'connecting' && <span className="text-xs text-slate-500">正在同步进度</span>}
        {!loading && progressConnection === 'reconnecting' && <span className="text-xs text-amber-700">正在重新连接</span>}
      </span>
      {canRestart && snapshot.preparation && <RestartPreparation key={snapshot.conversation_id + ':' + snapshot.preparation.revision}
        canReuse={snapshot.preparation.baseline?.status === 'completed'} busy={busy} onConfirm={restartPreparation} />}
      <TurnRecovery snapshot={snapshot} refresh={refresh}
        submit={action => client.recovery(snapshot.conversation_id, action, options)} />
      {!snapshot.capabilities.read_only && (!snapshot.recovery || snapshot.recovery.phase === 'executing') && (canInterruptExecution || (!pendingCount && (state.status === 'error' || state.status === 'stuck' || executionSuspended || recoveryAction))) && (
        <button type="button" disabled={busy} className="rounded border bg-white px-3 py-1 text-xs disabled:opacity-50"
          onClick={() => void controlManager(controlAction)}>
          {{cancel: isProject ? '暂停 Agent' : '中断执行', recheckTrain: '复查并继续训练', reask: '重新提问', resumeQueue: '执行待办', continue: '继续执行'}[controlAction]}
        </button>
      )}
    </div>
    {!isProject && workflows.map(task =>
      <WorkflowStatus key={task.task_id} task={task} />)}
  </>;

  const archivedHistory = (active = true) => <>
    <ChatPanel active={active} autoScroll="follow" logLabel="EchoMind 对话记录" events={history} requestOptions={options}
      timeline={isProject
        ? savedChatEvents.length > 0 && <EchoMindConversationTimeline projectChat readOnly
            events={savedChatEvents} snapshot={savedHistory} options={options} />
        : (history.length > 0 || conversationExecutionEvents.length > 0)
        ? <EchoMindConversationTimeline events={history} executionEvents={conversationExecutionEvents}
            snapshot={state.snapshot} options={options} /> : undefined}
      status={state.status} conversationId={state.conversationId} />
    <p className="border-t bg-amber-50 px-4 py-2 text-xs text-amber-800">此会话已归档，仅可查看历史记录和产物。请新建会话继续。</p>
  </>;

  const modelPicker = <ModelSettingsButton key={state.conversationId ?? 'new'} client={client} options={options}
    preferenceKey={modelKey} conversationId={state.conversationId} initiallyOpen={chooseModel && !state.conversationId}
    disabled={busy || loading || !!openError} onNew={() => newConversation(undefined, true)} />;
  const conversationActions = <div className="flex flex-wrap items-center gap-3 text-sm">
    {!currentProjectId && <span>用户 {userId}</span>}
    <a href="./" className="text-blue-700">Workbench</a>
    <button ref={newConversationButton} type="button" onClick={() => newConversation()} disabled={busy || loading}
      className="rounded border px-3 py-1 disabled:opacity-40">新会话</button>
  </div>;
  const loadStatus = loading && <span role="status" className="grid size-3 place-items-center">
    <span aria-hidden="true" className="size-1.5 rounded-full bg-violet-500" />
    <span className="sr-only">{state.conversationId ? '切换会话…' : '加载会话…'}</span>
  </span>;
  const identity = snapshot && <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
    <span className="min-w-0">执行会话 ID <code className="select-all break-all">{snapshot.conversation_id}</code></span>
    {identityId && <span className="min-w-0">{snapshot.project_identity?.name ?? (managerProject ? '项目' : '未命名项目')} · 项目 ID <code className="select-all break-all">{identityId}</code></span>}
    {identityId && projectCluster && <ProjectResourceLineage key={identityId} projectId={identityId} client={client} options={options} />}
  </div>;
  return <div className={`product-planning-chat flex h-screen flex-col bg-white text-left text-slate-900${production ? ' is-production' : ''}`}>
    {currentProjectId ? <header className="echomind-project-header">
      <div className="echomind-project-title">
        <h1>EchoMind</h1>{loadStatus}
        <span aria-hidden="true">/</span>
        <button type="button" aria-label="项目信息与连接设置" title={projectName + ' · 项目信息与连接设置'} aria-expanded={showProjectInfo}
          aria-controls="echomind-project-info" onClick={() => setShowProjectInfo(value => !value)}>
          <span>{projectName}</span>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
        </button>
      </div>
      <nav aria-label="项目工作区">
        <button type="button" aria-pressed={!production} disabled={workspaceUnavailable}
          onClick={() => {if (production) (exitWorkbench.current ?? closeProduction)();}}>
          研发
        </button>
        <button type="button" aria-pressed={production} disabled={workspaceUnavailable} onClick={openProduction}>
          <span className={activeVersion ? 'is-published' : ''} aria-hidden="true" />生产{activeVersion != null && <small>V{activeVersion}</small>}
        </button>
      </nav>
      <div className="echomind-project-actions">
        {production ? <div ref={setHeaderActions} className="echomind-production-actions" /> : conversationActions}
      </div>
    </header> : <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3"><h1 className="font-semibold">{title}</h1>{loadStatus}</div>
        {identity}
      </div>
      {conversationActions}
    </header>}
    <div id="echomind-project-info" hidden={!!currentProjectId && !showProjectInfo} className="max-h-[46dvh] shrink-0 overflow-auto">
    {currentProjectId && showProjectInfo && <div className="border-b px-4 py-2">{identity}</div>}
    <details className="shrink-0 border-b bg-slate-50 px-4 py-2 text-xs text-slate-500">
      <summary className="cursor-pointer">连接设置 · 用户 {userId}{credentials.xCluster ? ` · ${credentials.xCluster}` : ''}</summary>
    <form
      className="mt-3 grid gap-2 sm:grid-cols-[minmax(220px,1fr)_minmax(160px,220px)_auto]"
      onSubmit={event => {
        event.preventDefault();
        applyCredentials();
      }}
    >
      <label className="min-w-0">
        <span className="mb-1 block text-xs font-medium text-gray-500">Cookie</span>
        <input
          aria-label="Cookie"
          name="cookie"
          type="password"
          value={credentialDraft.cookie}
          onChange={event => setCredentialDraft(current => ({ ...current, cookie: event.target.value }))}
          placeholder="name=value; other=value"
          spellCheck={false}
          autoCapitalize="off"
          className="w-full rounded-md border border-gray-200 px-3 py-1.5 font-mono text-xs outline-none focus:border-blue-500"
        />
      </label>
      <label className="min-w-0">
        <span className="mb-1 block text-xs font-medium text-gray-500">x-cluster</span>
        <input
          aria-label="x-cluster"
          name="x-cluster"
          value={credentialDraft.xCluster}
          onChange={event => setCredentialDraft(current => ({ ...current, xCluster: event.target.value }))}
          placeholder="cluster"
          spellCheck={false}
          autoCapitalize="off"
          className="w-full rounded-md border border-gray-200 px-3 py-1.5 font-mono text-xs outline-none focus:border-blue-500"
        />
      </label>
      <button
        type="submit"
        className="self-end rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-700"
      >
        Apply
      </button>
    </form>
    </details>
    </div>
    {openError && <div role="alert" className="border-b bg-red-50 p-3 text-sm text-red-700">{openError}
      <button type="button" className="ml-3 underline" onClick={() => { if (target.current) void open(target.current); }}>重试</button>
    </div>}
    {error && <div role="alert" className="border-b bg-red-50 p-3 text-sm text-red-700">{error}<button type="button" className="ml-3 underline" onClick={() => setError(null)}>关闭</button></div>}
    {snapshotRefreshFailed && <div role="status" className="border-b bg-slate-50 px-4 py-2 text-xs text-slate-600">对话暂未同步，正在显示上次加载的内容。<button type="button" className="ml-3 underline" onClick={() => void refresh().catch(() => undefined)}>重新同步</button></div>}
    {notice && <div role="status" className="border-b bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
    <div className="rsi-content-with-sidebar">
    <main className="echomind-workbench grid min-h-0 flex-1">
      {!production && <nav aria-label="EchoMind 导航" className="echomind-navigation">
        <h2>对话 <span>{orderedConversations.length}</span></h2>
        {orderedConversations.length === 0 && <p>暂无对话</p>}
        <ul>
          {orderedConversations.map(item => {
            const name = item.title?.trim() || '未命名项目';
            const label = `${name} · ${item.conversation_id}`;
            return <li key={item.conversation_id} className="echomind-conversation-row">
              <button type="button" disabled={busy} aria-label={label} title={label} aria-current={item.conversation_id === (opening?.conversationId ?? state.conversationId)}
                onClick={() => item.cleanup_pending ? setDeleteTarget(item) : selectConversation({ conversationId: item.conversation_id, projectId: item.project_id ?? undefined, cluster: item.cluster ?? undefined })}>
                <span className="echomind-nav-title">{name}</span>
                <ActivityDate value={conversationActivityAt(item)} />
              </button>
              <button type="button" className="echomind-conversation-delete" disabled={busy || loading}
                title="删除会话" aria-label={`删除会话 ${label}`}
                onClick={() => { setDeleteTarget(item); setDeleteError(null); }}>
                <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" />
                </svg>
              </button>
            </li>;
          })}
        </ul>
      </nav>}
      <section key={workspaceKey} inert={workspaceUnavailable} aria-busy={loading || undefined}
        className={`flex min-w-0 flex-col ${isProject ? 'echomind-project-workspace min-h-0' : 'min-h-[480px] lg:min-h-0'}`}>
        {state.snapshot?.project ? <>
          <section aria-label="Main Agent" tabIndex={0} className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white">
            {(pendingProjectPlan(state.snapshot) || state.snapshot.project.plan_extensions?.some(item => item.approved === false))
              && !state.snapshot.capabilities.read_only &&
              <div className="mx-4 shrink-0 sm:mx-5"><PreparationPlanMessage snapshot={state.snapshot} busy={busy}
                onCreate={createProject} onReview={() => { void reviewPreparation(); }} /></div>}
            {managerProject && currentProjectId && snapshot && <div className="contents">{production
              ? <ProjectRuntimeWorkbench
                key={currentProjectId}
                client={client}
                projectId={currentProjectId}
                projectName={projectName}
                headerActions={headerActions}
                onProductionVersion={rememberVersion}
                onRegisterExit={registerExit}
                externalTasks={isManagerProject ? snapshot.external_tasks : undefined}
                selection={isManagerProject ? completedSelection(snapshot) : undefined}
                planSequence={isManagerProject ? managerProject.plan_sequence : undefined}
                requestOptions={runtimeOptions}
                lineage={lineage}
                onClose={closeProduction}
                onProjectChanged={() => refreshProjects().then(() => undefined)}
                onRequestResourceProposal={isManagerProject ? send : undefined}
                managerWorkbenchHref={isManagerProject ? undefined : preferredDebugRunId => workbenchUrl(
                  managerProject.project_id, snapshot.conversation_id,
                  {projectId: managerProject.project_id, preferredDebugRunId},
                ).href}
                preferredDebugRunId={runtimeWorkbench.preferredDebugRunId}
                canSwitchModel={!snapshot.capabilities.read_only}
                resourceProposalDisabled={loading || busy || !!snapshot.capabilities.read_only}
              />
              : <StageWorkspace snapshot={snapshot} roundId={roundId}
                onRoundChange={id => setRoundSelection({scope: roundScope, id})}
                cleanup={{client, conversationId: snapshot.conversation_id, options, onDone: () => { void refresh(); void refreshProjects(); }}}
                onOpenRuntime={openProduction} />}</div>}
            <section aria-label="Main Agent 消息" className={`main-agent-messages mx-4 mb-2 flex flex-col overflow-hidden rounded-lg border bg-white sm:mx-5 ${
              production || archivedExecution.length > 0 ? 'max-h-80 shrink-0' : 'min-h-40 flex-1'
            }`}>
              <header className={production ? 'flywheel-chat-header' : 'main-agent-header'}>
                <h2>{production ? 'Main Agent · 飞轮对话' : 'Main Agent'}</h2>
                {managerStatus}
              </header>
              <ChatPanel autoScroll="follow" logLabel="Main Agent 消息记录" events={mainAgentHistory}
                timeline={projectTimeline.length === 0 && !liveProjectActivity && activeSubagents.size === 0 ? <p className="text-sm text-slate-500">暂无消息</p> : <>
                  <ActivityTimeline items={activityTimeline}
                    toolsFor={entry => entry.kind === 'tools' || entry.kind === 'live' ? entry.events : undefined} eventFor={entry =>
                    entry.kind === 'reply' ? entry.message : entry.kind === 'tools' || entry.kind === 'live' ? entry.events[0] : undefined}>
                    {entry => {
                      if (entry.kind === 'workflow') return <WorkflowStatus
                        key={`workflow:${entry.task.task_id}`} task={entry.task} />;
                      if (entry.kind === 'conversation') return <EchoMindConversationTimeline key={`conversation:${entry.id}`}
                        events={entry.events} executionEvents={entry.tools} snapshot={state.snapshot}
                        options={options} onOpenConfirmation={() => openConfirmation()} />;
                      if (entry.kind === 'reply') return <ChatEventList key={`message:${entry.message.id}`}
                        events={[entry.message]} requestOptions={options} />;
                      if (entry.kind === 'live') return <ExecutionDetails key="live" label="Main Agent 实时工具活动"
                        summary={entry.activity.text} workingText={projectWorkingText} running={entry.activity.running}
                        timing={timing(entry.events, snapshot?.active_run_id, true) ?? undefined} events={entry.events} options={options} />;
                      const activity = summarizeToolActivity(entry.events);
                      const showTime = lastToolbar.get(entry.run) === entry.id
                        && !(liveProjectActivity && entry.run === snapshot?.active_run_id);
                      return <ExecutionDetails key={`tools:${entry.id}`} label="Main Agent 工具活动"
                        timing={showTime ? timing(entry.events, entry.run) ?? undefined : undefined} summary={activity?.text ?? '工具活动'} events={entry.events} options={options} />;
                    }}
                  </ActivityTimeline>
                  {!liveProjectTools.length && liveProjectActivity && <ExecutionDetails label="Main Agent 实时工具活动"
                    summary={liveProjectActivity.text} workingText={projectWorkingText} running={liveProjectActivity.running}
                    timing={timing(liveProjectTools, snapshot?.active_run_id, true) ?? undefined} events={liveProjectTools} options={options} />}
                  <PlatformProgress options={options} snapshot={snapshot} />
                  {Array.from(activeSubagents.values()).map(agent => {
                    const role = subagentRoles[agent.role] ?? agent.role;
                    const tool = agent.tool ? subagentTools[agent.tool] ?? agent.tool : undefined;
                    const status = tool ?? subagentStatuses[agent.role]
                      ?? (agent.phase === 'analysis' ? '正在分析' : '正在整理报告');
                    return <ExecutionDetails key={agent.job_id} label={`Subagent · ${role} 工具活动`}
                      summary={`Subagent · ${role} · ${status}`} running startedAt={agent.started_at} events={[]} options={options}>
                      <p className="text-xs leading-5 text-slate-600">{agent.task_name}</p>
                      {tool && <p className="flex items-center gap-2 text-xs leading-5 text-slate-600">
                        <span className="min-w-0 truncate">{tool}</span>
                        <ToolDuration intervals={[toolInterval(agent.tool_started_at ?? '')]} />
                      </p>}
                    </ExecutionDetails>;
                  })}
                </>}
                requestOptions={options} status={state.status} conversationId={state.conversationId} />
            </section>
            {archivedExecution.length > 0 && <ChatPanel events={archivedExecution} requestOptions={options}
              autoScroll="follow" logLabel="Main Agent 执行记录" status={state.status} conversationId={state.conversationId} />}
            {pendingCount > 0 && <details ref={confirmationsRef} className="project-confirmation-slot mt-auto shrink-0">
              <summary>待确认 <span>{pendingCount} 项</span></summary>
              <ProjectConfirmationPanel snapshot={state.snapshot} onRespond={respondToInput}
                onPermission={async (permissionId, decision, commandId) => {
                  const id = activeId.current; if (!id) throw new Error('会话未打开');
                  await client.command(id, {type: 'permission_response', command_id: commandId, permission_id: permissionId, decision}, options);
                  await refresh();
                }} readHtml={readHtml} readMedia={readInputMedia} />
            </details>}
          </section>
          {pendingCount > 0 && <ExecutionActions snapshot={state.snapshot} onOpenPlan={openPlan}
            onOpenConfirmation={() => openConfirmation()} />}
          {showQueue && <ProjectExecutionQueue snapshot={state.snapshot} />}
          {state.snapshot.capabilities.read_only ? <ProjectChatDrawer
            history={archivedHistory}
            composer={panel => <button type="button" aria-controls={panel.id} aria-expanded={panel.expanded}
              className="mx-3 my-2 rounded-lg border px-4 py-2 text-sm hover:bg-slate-50"
              onClick={event => event.currentTarget.focus()}>查看归档对话</button>}
          /> : <EchoMindAgentChat key={state.snapshot.conversation_id} client={chatClient}
            managerClient={client} modelPicker={modelPicker}
            placeholder={production ? '询问飞轮进度、评测结果或运行异常…' : undefined}
            allowImmediate={isManagerProject} immediateDisabled={!!state.snapshot.pending_permissions.length
              || !!state.snapshot.pending_inputs?.some(input => !input.task_run_id)}
            managerId={state.snapshot.conversation_id} options={options} onActivity={recordChatActivity} />}
        </> : <section ref={chatAreaRef} aria-label="会话工作区" className="flex min-h-0 flex-1 flex-col bg-white">
        {managerStatus}
        {state.snapshot?.capabilities.read_only ? archivedHistory() : <>
          {!state.conversationId && <PreparationWelcome />}
          {state.snapshot && <ChatPanel
            autoScroll="follow" logLabel="EchoMind 对话记录" emptyText="向 EchoMind 描述任务或补充需求。"
            events={history} pendingOutboundMessages={state.pendingOutboundMessages} status={state.status} requestOptions={options} conversationId={state.conversationId}
            timeline={(conversationWorking || history.length > 0 || conversationExecutionEvents.length > 0) && <EchoMindConversationTimeline
              events={history} executionEvents={conversationExecutionEvents} snapshot={state.snapshot}
              options={options} onOpenConfirmation={() => openConfirmation()} activeRunId={snapshot?.active_run_id}
              workingText={conversationWorking ? (state.isCondensing ? '正在整理上下文…' : '正在准备项目…') : undefined} />}
            pendingInputs={state.snapshot.pending_inputs} pendingPermission={state.snapshot.pending_permissions[0]}
            isRespondingToConfirmation={respondingPermission} onRespondToUserInput={respondToInput} readHtml={readHtml} readInputMedia={readInputMedia}
            onRespondToConfirmation={state.snapshot.pending_permissions[0] ? accept => { void respondToPermission(accept); } : undefined}
            contentKey={state.snapshot.preparation?.revision}>
            <PlatformProgress options={options} snapshot={state.snapshot} />
            {state.snapshot.preparation?.baseline && <BaselineSummary
              run={state.snapshot.preparation.baseline} evidence={state.snapshot.preparation.route_evidence}
              report={<BaselineReport run={state.snapshot.preparation.baseline} conversationId={state.snapshot.conversation_id}
                client={client} options={options} />} />}
            {state.snapshot.preparation?.plan && <PreparationPlanMessage snapshot={state.snapshot} busy={busy}
              onCreate={createProject} onReview={() => { void reviewPreparation(); }} />}
          </ChatPanel>}
          {state.snapshot && <ExecutionActions snapshot={state.snapshot} onOpenPlan={openPlan}
            onOpenConfirmation={() => openConfirmation()} />}
          <MessageInput compact modelPicker={modelPicker} placeholder={ECHOMIND_MESSAGE_PLACEHOLDER}
            runningMode="send" status={state.status} sending={busy} disabled={busy || pendingCount > 0}
            onSend={sendToMain} canInterrupt={false} onInterrupt={() => {}} />
        </>}
        </section>}
      </section>
    </main>
    {deleteTarget && <DeleteConversationDialog
      title={deleteTarget.title || deleteTarget.conversation_id.slice(0, 12)}
      projectNames={projects.filter(item => item.conversation_id === deleteTarget.conversation_id).map(item => item.name)}
      preview={deletePreview}
      previewLoading={deletePreviewLoading}
      previewError={deletePreviewError}
      cleanupStatus={deleteCleanupStatus}
      pending={busy} error={deleteError} onClose={() => setDeleteTarget(null)}
      onConfirm={() => { void deleteConversation(); }} />}
    {currentProjectId && <ProjectOverview snapshot={state.snapshot} client={client} projectId={currentProjectId} options={runtimeOptions} lineage={lineage}
      production={production} workspaceRoundId={isManagerProject && !production ? roundId : undefined}
      onRequestDashboard={isManagerProject && !state.snapshot?.capabilities.read_only
        ? async (query, direction) => {
          if (workspaceUnavailable || !state.snapshot) return false;
          const key = JSON.stringify([currentProjectId, query, direction]);
          const requestId = dashboardRequests.current.get(key) ?? crypto.randomUUID();
          dashboardRequests.current.set(key, requestId);
          const job = await client.requestDashboardAuthoring(currentProjectId, query, direction, requestId, runtimeOptions);
          dashboardRequests.current.delete(key);
          return job;
        } : undefined}
      dashboardDisabledReason={workspaceUnavailable ? '工作台暂不可用，请等待当前对话加载完成。' : undefined}
      inert={workspaceUnavailable} />}
    </div>
    {isProject && state.conversationId && <ReportDeliveryPreview key={state.conversationId} managerId={state.conversationId} projectId={currentProjectId} projectClient={client} client={chatClient} options={runtimeOptions} />}
  </div>;
}

function ExecutionActions({ snapshot, onOpenPlan, onOpenConfirmation }: {
  snapshot: ConversationSnapshot;
  onOpenPlan: () => void; onOpenConfirmation: () => void;
}) {
  const pending = (snapshot.pending_inputs?.length ?? 0) + snapshot.pending_permissions.length;
  const planStatus = preparationPlanStatus(snapshot);
  const planLabel = planStatus === 'ready' ? '工作流计划待确认' : planStatus === 'review_required' ? '工作流计划需要重新核对' : null;
  if (!pending && !planLabel) return null;
  return <aside aria-label="任务提醒" className="shrink-0 space-y-1 border-t bg-slate-50 px-4 py-2 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2 text-amber-900">
      <span role="status">{pending ? `有 ${pending} 项待处理，执行需要你的回复` : planLabel}</span>
      <button type="button" onClick={pending ? onOpenConfirmation : onOpenPlan} className="font-medium underline">
        {pending ? '查看待确认事项' : '查看工作流计划'}
      </button>
    </div>
  </aside>;
}


const subagentRoles: Record<string, string> = {
  baseline_analysis: 'Baseline', dataset_analysis: 'Dataset', train_analysis: 'Train', evaluation_analysis: 'Eval',
  checkpoint_evaluation: 'Eval', checkpoint_report_validation: 'Eval', checkpoint_summary: 'Eval',
};
const subagentStatuses: Record<string, string> = {
  checkpoint_evaluation: '准备评测脚本', checkpoint_report_validation: '校验评测报告', checkpoint_summary: '比较 checkpoint 评测结果',
};
const subagentTools: Record<string, string> = {
  list_evidence: '查看产物目录', read_evidence: '读取证据', submit_report: '校验并提交报告',
  submit_checkpoint: '提交 checkpoint 评测', validate_report: '浏览器校验报告',
};
