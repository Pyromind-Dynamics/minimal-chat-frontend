import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import { dashboardQueryString, type DashboardQuery, type DashboardView } from '../../dashboardContract';
import { startDashboardDiscovery } from '../../dashboardDiscovery';
import { dashboardDocument } from '../../dashboardDocument';
import { createDashboardReader, dashboardArguments } from '../../dashboardHostSdk';
import type { ProductClient } from '../../productClient';

interface ScopeProps {
  client: ProductClient;
  projectId: string;
  query: DashboardQuery;
  options: RequestOptions;
  visible?: boolean;
}

export function StageDashboardSlot({children, controls, onRequestDashboard, dashboardDisabledReason, automaticGeneration = false, enabled = true, ...scope}: ScopeProps & {
  children: ReactNode; controls?: ReactNode; onRequestDashboard?: () => Promise<boolean>; dashboardDisabledReason?: string; automaticGeneration?: boolean; enabled?: boolean;
}) {
  const {projectId, client, visible} = scope;
  const {project_node_id, run_id, report_version_id, analysis_job_id, graph_run_id, stage_run_id, candidate_id} = scope.query;
  const query = useMemo(() => ({project_node_id, run_id, report_version_id, analysis_job_id, graph_run_id, stage_run_id, candidate_id}),
    [project_node_id, run_id, report_version_id, analysis_job_id, graph_run_id, stage_run_id, candidate_id]);
  const {cookie, userId, xCluster} = scope.options;
  const options = useMemo(() => ({cookie, userId, xCluster}), [cookie, userId, xCluster]);
  const identity = JSON.stringify([projectId, dashboardQueryString(query), options]);
  const [loaded, setLoaded] = useState<{identity:string; view:DashboardView | null} | null>(null);
  const [failed, setFailed] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled || visible === false) return;
    setFailed('');
    const poller = startDashboardDiscovery({
      isVisible: () => !document.hidden,
      read: async signal => {
        const view = await client.dashboard(projectId, query, options, signal);
        if (view.context.project_id !== projectId || view.context.project_node_id !== query.project_node_id ||
          (query.graph_run_id && view.context.graph_run_id !== query.graph_run_id) ||
          (query.run_id && view.context.run_id !== query.run_id) ||
          (query.stage_run_id && view.context.stage_run_id !== query.stage_run_id) ||
          (query.report_version_id && view.context.report_version_id !== query.report_version_id) ||
          (query.analysis_job_id && view.context.analysis_job_id !== query.analysis_job_id) ||
          (query.candidate_id && view.context.candidate_id !== query.candidate_id)) throw new Error('看板执行归属不一致。');
        return view;
      },
      onData: view => setLoaded({identity, view}),
      onError: () => setLoaded(current => current?.identity === identity ? current : {identity, view:null}),
    });
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => {poller.stop(); document.removeEventListener('visibilitychange', poller.visibilityChanged);};
  }, [enabled, identity, retry, client, projectId, query, options, visible]);
  if (!enabled) return <>{children}</>;
  const view = loaded?.identity === identity ? loaded.view : undefined;
  const authoring = onRequestDashboard && <DashboardAuthoringAction key={identity} onRequest={onRequestDashboard}
    revision={!!view?.template} disabledReason={dashboardDisabledReason} />;
  const automaticNotice = automaticGeneration && !view?.template && <p className="rsi-detail-help">
    看板随研发流程自动生成；未就绪时先显示标准详情。
  </p>;
  if (!view) return <>
    {view === undefined && <p className="rsi-detail-help" role="status">正在读取节点看板…</p>}
    {automaticNotice}{children}{authoring}
  </>;
  if (!view.template || view.template.sdk_version !== 'rsi-html-v1' || failed) return <>
    {failed && <p className="rsi-detail-help" role="status">动态看板暂不可用，已显示标准详情。
      <button type="button" className="observation-report-retry" onClick={() => {setLoaded(null); setRetry(value => value + 1);}}>重新加载看板</button>
    </p>}
    {automaticNotice}{children}{authoring}
  </>;
  return <>{controls}<StageDashboardFrame key={`${identity}:${view.template.id}`} {...scope} view={view} onFailure={setFailed} onReload={() => {setLoaded(null); setRetry(value => value + 1);}} />{authoring}</>;
}

export function DashboardAuthoringAction({onRequest, revision, disabledReason}: {
  onRequest: () => Promise<boolean>; revision: boolean; disabledReason?: string;
}) {
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  async function request() {
    setSending(true);
    setMessage('');
    try {
      const accepted = await onRequest();
      setMessage(accepted ? '请求已发送到当前 Main Agent。' : '尚未发送，请等待当前对话可用后重试。');
    } catch {
      setMessage('未能发送，请在当前对话重试。');
    } finally {
      setSending(false);
    }
  }
  return <details className="rsi-dashboard-authoring">
    <summary className="rsi-detail-help">看板调整</summary>
    <button type="button" className="observation-report-retry" disabled={sending || !!disabledReason}
      onClick={() => void request()}>{sending ? '正在发送…' : revision ? '修订看板' : '重新生成看板'}</button>
    {disabledReason && <p className="rsi-detail-help">{disabledReason}</p>}
    {message && <p role="status" className="rsi-detail-help">{message}</p>}
  </details>;
}

export function StageDashboardFrame({client, projectId, query, options, visible = true, view, onFailure, onReload}: ScopeProps & {
  view: DashboardView; onFailure: (message:string) => void; onReload?: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [enlarged, setEnlarged] = useState(false);
  const [connected, setConnected] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const current = useRef({client, projectId, query, options, visible, view, onFailure});
  current.current = {client, projectId, query, options, visible, view, onFailure};
  const template = view.template!;
  const scopeKey = dashboardQueryString(query);
  const [initialView] = useState(view);
  const source = useMemo(() => dashboardDocument(initialView.template!, initialView.context), [initialView]);
  const channelRef = useRef<MessagePort | null>(null);
  const notifyVisibility = useRef<() => void>(() => {});
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const initial = current.current;
    const lifecycle = new AbortController();
    let reads = new AbortController();
    let port: MessagePort | null = null;
    let hasData = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function scheduleFirstRead() {
      clearTimeout(timer);
      if (!hasData && visibleNow()) timer = setTimeout(() => initial.onFailure('看板未完成首次数据读取。'), 30_000);
    }
    setConnected(false);
    const reader = () => createDashboardReader({client: initial.client, projectId: initial.projectId, query: initial.query,
      options: initial.options, context: initial.view.context, signal: reads.signal});
    let read = reader();
    function visibleNow() {return current.current.visible !== false && !document.hidden;}
    function visibilityChanged() {
      scheduleFirstRead();
      if (!visibleNow()) reads.abort();
      else if (reads.signal.aborted) {reads = new AbortController(); read = reader();}
      port?.postMessage({type:'visibility', visible:visibleNow()});
    }
    notifyVisibility.current = visibilityChanged;
    function receive(event: MessageEvent) {
      if (event.source !== frame?.contentWindow || lifecycle.signal.aborted) return;
      if (event.data?.type === 'rsi-dashboard-error') {
        initial.onFailure(String(event.data.message ?? '页面脚本执行失败。'));
        return;
      }
      if (event.data?.type !== 'rsi-dashboard-ready' || port) return;
      const channel = new MessageChannel();
      port = channel.port1; channelRef.current = port;
      port.onmessage = async event => {
        const {id, method, args} = event.data ?? {};
        if (!Number.isSafeInteger(id) || id < 1 || typeof method !== 'string') return;
        try {
          if (!visibleNow()) throw new DOMException('看板已隐藏', 'AbortError');
          let data: unknown;
          if (method === 'notify') {
            const input = dashboardArguments(args, ['type']);
            if (input.type !== 'data-updated') throw new Error('未知通知。');
            data = null;
          } else data = await read(method, args);
          if (lifecycle.signal.aborted) return;
          const binary = method === 'getAsset' ? data as {buffer:ArrayBuffer; mime:string} : null;
          port?.postMessage({id, ok:true, data}, binary ? [binary.buffer] : []);
          if (method !== 'notify' && method !== 'getContext') {hasData = true; clearTimeout(timer); setConnected(true);}
        } catch (cause) {
          if (lifecycle.signal.aborted) return;
          const error = cause instanceof Error ? cause : new Error(String(cause));
          const status = 'status' in error ? Number(error.status) : error.name === 'TimeoutError' ? 504 : 503;
          port?.postMessage({id, ok:false, name:error.name, error:error.message, status, code:'code' in error ? error.code : undefined});
          if (!hasData && error.name !== 'AbortError') initial.onFailure(error.message);
        }
      };
      frame?.contentWindow?.postMessage({type:'rsi-dashboard-connect'}, '*', [channel.port2]);
      visibilityChanged();
    }
    window.addEventListener('message', receive);
    document.addEventListener('visibilitychange', visibilityChanged);
    scheduleFirstRead();
    frame.srcdoc = source;
    return () => {
      lifecycle.abort(); reads.abort(); clearTimeout(timer); port?.close(); channelRef.current = null;
      window.removeEventListener('message', receive);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  // Reload only for another immutable template or selected execution, not each overview poll.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template.id, scopeKey, source]);
  useEffect(() => {notifyVisibility.current();}, [visible]);
  useEffect(() => {
    if (!enlarged) return;
    const close = (event: KeyboardEvent) => {if (event.key === 'Escape') setEnlarged(false);};
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [enlarged]);
  return <section className={`rsi-dashboard${enlarged ? ' is-enlarged' : ''}`} aria-label="Agent 动态节点看板">
    <div className="rsi-dashboard-toolbar"><span>{connected ? '动态看板' : '正在连接看板'}</span>
      {onReload && <button type="button" onClick={onReload}>刷新模板</button>}
      <button type="button" onClick={() => setShowSource(value => !value)}>{showSource ? '收起源码' : '查看模板'}</button>
      <button type="button" aria-pressed={enlarged} onClick={() => setEnlarged(value => !value)}>{enlarged ? '收起' : '放大查看'}</button>
    </div>
    {showSource && <details open className="rsi-dashboard-source"><summary>Agent HTML · {template.id.slice(0, 8)}</summary><pre>{template.html}</pre></details>}
    <iframe ref={frameRef} title={`${view.context.stage_type} · Agent 动态看板`} sandbox="allow-scripts" referrerPolicy="no-referrer" />
    <p className="rsi-dashboard-footer">{template.sdk_version} · {connected ? '已完成数据读取' : '平台方法注入中'} · 查询异常不改变任务状态</p>
  </section>;
}
