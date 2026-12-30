import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RequestOptions } from '../api';
import { ChatProvider, useChatContext } from '../ChatContext';
import { TurnRecovery } from './TurnRecovery';
import { useProductEventStream } from '../hooks/useProductEventStream';
import type { EchoMindChatClient, ProductClient } from '../productClient';
import type { ConversationSnapshot, ProductEvent } from '../types';
import { ChatPanel } from './ChatPanel';
import { ContextMeter } from './ContextMeter';
import { EchoMindConversationTimeline } from './EchoMindConversationTimeline';
import { ECHOMIND_MESSAGE_PLACEHOLDER, IMMEDIATE_COMMAND_PREFIX, projectChatEvents, publicChatEvents } from '../echomindConversationPresentation';
import { MessageInput } from './MessageInput';
import { ProjectChatDrawer } from './ProjectChatDrawer';

interface AgentChatProps {
  client: EchoMindChatClient;
  managerId: string;
  modelPicker?: ReactNode;
  managerClient: Pick<ProductClient, 'command'>;
  allowImmediate: boolean;
  placeholder?: string;
  immediateDisabled: boolean;
  options: RequestOptions;
  initialSnapshot?: ConversationSnapshot | null;
  onActivity?: (managerId: string, updatedAt: string) => void;
}

export function EchoMindAgentChat(props: AgentChatProps) {
  return <ChatProvider initialSnapshot={props.initialSnapshot}><AgentChat {...props} /></ChatProvider>;
}

function AgentChat({
  client, managerId, modelPicker, managerClient, placeholder, allowImmediate, immediateDisabled, options, initialSnapshot, onActivity,
}: AgentChatProps) {
  const { state, dispatch } = useChatContext();
  const [stream, setStream] = useState<{ managerId: string; afterSeq: number } | null>(() =>
    initialSnapshot ? { managerId, afterSeq: initialSnapshot.through_seq } : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const retryImmediate = useRef<{ id: string; text: string } | null>(null);
  const immediateInFlight = useRef(false);
  const chatId = useRef(initialSnapshot?.conversation_id ?? null);
  const preloadedOptions = useRef(initialSnapshot === undefined ? null : options);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const pendingDeltas = useRef<ProductEvent[]>([]);
  const frame = useRef<number | null>(null);

  const apply = useCallback((id: string, snapshot: ConversationSnapshot) => {
    if (chatId.current !== snapshot.conversation_id) {
      chatId.current = snapshot.conversation_id;
      dispatch({ type: 'SET_CONVERSATION_ID', id: snapshot.conversation_id });
      setStream({ managerId: id, afterSeq: snapshot.through_seq });
    }
    dispatch({ type: 'SET_PRODUCT_SNAPSHOT', snapshot });
    if (snapshot.last_message_at) onActivity?.(id, snapshot.last_message_at);
  }, [dispatch, onActivity]);

  useEffect(() => {
    if (!managerId || options === preloadedOptions.current) return;
    const controller = new AbortController();
    void client.snapshot(managerId, options, controller.signal).then(snapshot => {
      if (!controller.signal.aborted && snapshot) apply(managerId, snapshot);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(String(failure));
    });
    return () => controller.abort();
  }, [apply, client, managerId, options]);

  const refresh = useCallback(async () => {
    if (!stream) return 0;
    const snapshot = await client.snapshot(stream.managerId, options);
    if (mounted.current && snapshot && snapshot.conversation_id === chatId.current) apply(stream.managerId, snapshot);
    return snapshot?.through_seq ?? 0;
  }, [apply, client, options, stream]);

  const flushDeltas = useCallback(() => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = null;
    const events = pendingDeltas.current;
    pendingDeltas.current = [];
    if (events.length) dispatch({ type: 'APPLY_MESSAGE_EVENTS', events });
  }, [dispatch]);

  useEffect(() => () => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
  }, []);

  const onEvent = useCallback((event: ProductEvent) => {
    if (event.conversation_id !== chatId.current) return;
    if (event.type === 'message.delta') {
      pendingDeltas.current.push(event);
      if (frame.current === null) frame.current = window.requestAnimationFrame(flushDeltas);
      return;
    }
    flushDeltas();
    if (event.type === 'message.started' || event.type === 'message.completed') {
      dispatch({ type: 'APPLY_MESSAGE_EVENTS', events: [event] });
      if (event.type === 'message.completed') void refresh().catch(failure => setError(String(failure)));
      return;
    }
    if (event.type.startsWith('operation.') && typeof event.payload.operation_id === 'string') {
      dispatch({ type: 'APPLY_OPERATION_EVENT', event });
    }
    if (event.type === 'context_compaction.updated' || event.type === 'status.changed' || event.type === 'notice.raised'
      || (event.type === 'operation.completed' && event.payload.name === 'queue_echomind_requirement')) {
      void refresh().catch(failure => setError(String(failure)));
    }
  }, [dispatch, flushDeltas, refresh]);

  const eventsUrl = useCallback((_: string, afterSeq: number) => (
    stream ? client.eventsUrl(stream.managerId, afterSeq) : ''
  ), [client, stream]);

  const connection = useProductEventStream({
    conversationId: state.conversationId,
    afterSeq: stream?.afterSeq ?? 0,
    requestOptions: options,
    onEvent,
    onGap: refresh,
    eventsUrl,
  });

  const send = async (text: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    const commandId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    try {
      if (!chatId.current) {
        const snapshot = await client.open(managerId, options);
        if (!mounted.current) return;
        apply(managerId, snapshot);
      }
      dispatch({ type: 'ADD_PENDING_OUTBOUND', message: { commandId, text, timestamp, status: 'pending' } });
      const receipt = await client.command(managerId, {
        type: 'user_message', command_id: commandId, content: [{ type: 'text', text }],
      }, options);
      if (receipt.status === 'failed' || receipt.response.accepted === false) {
        throw new Error('服务端未接收消息，请重试。');
      }
      dispatch({ type: 'SET_PENDING_OUTBOUND_STATUS', commandId, status: 'acknowledged' });
    } catch (failure) {
      setError(String(failure));
      dispatch({ type: 'MARK_PENDING_OUTBOUND_FAILED', commandId });
    } finally {
      setBusy(false);
    }
  };

  const sendImmediate = useCallback(async (text: string) => {
    if (!text.trim() || immediateInFlight.current || busy || immediateDisabled || !allowImmediate) return false;
    const previous = retryImmediate.current;
    const entry = previous?.text === text ? previous : { id: IMMEDIATE_COMMAND_PREFIX + crypto.randomUUID(), text };
    immediateInFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const receipt = await managerClient.command(managerId, {
        type: 'user_message', immediate: true, command_id: entry.id, content: [{ type: 'text', text }],
      }, options);
      if (receipt.status === 'failed' || receipt.response.accepted === false) {
        throw new Error('Main Agent 未接收消息，请重试。');
      }
      retryImmediate.current = null;
      return true;
    } catch (failure) {
      retryImmediate.current = failure instanceof TypeError ? entry : null;
      setError(String(failure));
      return false;
    } finally {
      immediateInFlight.current = false;
      setBusy(false);
    }
  }, [allowImmediate, busy, immediateDisabled, managerClient, managerId, options]);

  const interrupt = async () => {
    if (!stream || busy) return;
    setBusy(true);
    try {
      const receipt = await client.command(stream.managerId, { type: 'cancel', command_id: crypto.randomUUID() }, options);
      if (receipt.status === 'failed' || receipt.response.cancelled === false) throw new Error('中断未生效，请重试。');
      await refresh();
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  };

  const events = useMemo(() => projectChatEvents(state.events), [state.events]);
  const messages = useMemo(() => publicChatEvents(events), [events]);
  const replying = state.status === 'running' && !state.snapshot?.capabilities.read_only;
  return <ProjectChatDrawer
    history={expanded => <>
      {stream && connection !== 'open' && <div className="px-4 py-1 text-xs text-slate-500" role="status">正在同步对话…</div>}
      {state.snapshot && <TurnRecovery snapshot={state.snapshot} refresh={refresh}
        submit={action => client.recovery(managerId, action, options)} />}
      {state.snapshot?.context_usage && <div className="px-4 pt-1"><ContextMeter key={state.snapshot.conversation_id}
        usage={state.snapshot.context_usage} history={state.snapshot.context_history} /></div>}
      <ChatPanel active={expanded} autoScroll="follow" logLabel="EchoMind 对话记录" emptyText="可以继续提问或补充需求。"
        events={messages} requestOptions={options} status={state.status}
        timeline={(replying || events.length > 0) && <EchoMindConversationTimeline projectChat
          events={events} snapshot={state.snapshot} options={options}
          activeRunId={state.snapshot?.active_run_id} workingText={replying ? '正在回复…' : undefined} />}
        conversationId={state.conversationId} isCondensing={state.isCondensing}
        pendingOutboundMessages={state.pendingOutboundMessages} />
      {error && <p role="alert" className="px-4 py-2 text-sm text-red-700">{error}</p>}
    </>}
    composer={panel => (
      <MessageInput compact modelPicker={modelPicker} placeholder={placeholder ?? ECHOMIND_MESSAGE_PLACEHOLDER}
        runningMode="send" interruptLabel="停止回复" historyPanelId={panel.id}
        onImmediateSend={allowImmediate ? sendImmediate : undefined} immediateDisabled={immediateDisabled}
        onSend={text => { void send(text); }} status={state.status} sending={busy}
        disabled={busy} canInterrupt={state.status === 'running' && !busy && (!state.snapshot?.recovery || state.snapshot.recovery.phase === 'executing')}
        onInterrupt={() => { void interrupt(); }} />
    )}
  />;
}
