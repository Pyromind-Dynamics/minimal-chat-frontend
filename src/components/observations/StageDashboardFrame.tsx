import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../api';
import { dashboardQueryString, requiresStandardTrainingDetails, type DashboardAuthoringJob, type DashboardQuery, type DashboardView } from '../../dashboardContract';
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

export function StageDashboardSlot({children, controls, onRequestDashboard, dashboardDisabledReason, authoringJob, automaticGeneration = false, enabled = true, ...scope}: ScopeProps & {
  children: ReactNode; controls?: ReactNode; onRequestDashboard?: (direction: string) => Promise<DashboardAuthoringJob | false>; dashboardDisabledReason?: string; automaticGeneration?: boolean; enabled?: boolean;
  authoringJob?: DashboardAuthoringJob;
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
  const [updateRequest, setUpdateRequest] = useState<{identity: string; previousTemplateId?: string; jobId: string} | null>(() =>
    authoringJob ? {identity, jobId:authoringJob.job_id} : null);
  const [notice, setNotice] = useState<{identity: string; message: string; retry?: boolean} | null>(null);
  const currentIdentity = useRef(identity);
  const currentVisible = useRef(visible);
  const notifyDiscoveryVisibility = useRef<() => void>(() => {});
  currentIdentity.current = identity;
  currentVisible.current = visible;
  useEffect(() => {
    if (authoringJob && (updateRequest?.identity !== identity || updateRequest.jobId !== authoringJob.job_id)) {
      setUpdateRequest({identity, previousTemplateId:loaded?.identity === identity ? loaded.view?.template?.id : undefined, jobId:authoringJob.job_id});
    }
  }, [authoringJob, identity, loaded, updateRequest]);
  useEffect(() => {
    if (!enabled) return;
    setFailed('');
    const updating = updateRequest?.identity === identity;
    const waitingMessage = updateRequest?.previousTemplateId
      ? '正在调整展示，完成后自动更新。当前展示会保留到新版就绪。'
      : '正在生成展示，完成后自动更新。';
    if (updating) setNotice({identity, message: waitingMessage});
    let authoringJob: DashboardAuthoringJob | undefined;
    const jobFailed = () => authoringJob?.status === 'failed' || authoringJob?.status === 'superseded';
    const jobFailureMessage = () => authoringJob?.status === 'superseded'
      ? '此次调整已由后续请求替代，当前内容已保留。'
      : `展示调整失败，当前内容已保留。${authoringJob?.error_code ? `原因：${authoringJob.error_code}` : ''}`;
    const poller = startDashboardDiscovery({
      isVisible: () => currentVisible.current !== false && !document.hidden,
      previousTemplateId: updating ? updateRequest.previousTemplateId : undefined,
      maxAttempts: updating ? 60 : undefined,
      isComplete: updating ? view => jobFailed() || (authoringJob?.status === 'succeeded' &&
        (!authoringJob.template_id || view?.template?.id === authoringJob.template_id)) : undefined,
      onExhausted: () => setNotice({identity, message: '展示尚未更新，稍后可重新检查。当前内容已保留。', retry: true}),
      read: async signal => {
        if (updating) {
          authoringJob = await client.dashboardAuthoringJob(projectId, updateRequest.jobId, options, signal);
        }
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
      onData: view => {
        if (!updating || (authoringJob?.status === 'succeeded' &&
          (!authoringJob.template_id || view.template?.id === authoringJob.template_id))) {
          if (!updating || view.template) setLoaded({identity, view});
          setFailed('');
          setNotice(current => current?.identity === identity ? null : current);
        } else {
          setLoaded(current => current?.identity === identity && current.view?.template ? current : {identity, view});
          setNotice({identity, message: jobFailed() ? jobFailureMessage() : waitingMessage});
        }
      },
      onError: error => {
        setLoaded(current => current?.identity === identity ? current : {identity, view:null});
        const denied = 'status' in error && (error.status === 401 || error.status === 403);
        setNotice({identity, message: jobFailed() ? jobFailureMessage() : `${denied ? '读取展示需要重新验证身份。' : '暂时无法读取展示。'}原因：${error.message.slice(0, 1000)}`, retry: !jobFailed()});
      },
    });
    notifyDiscoveryVisibility.current = poller.visibilityChanged;
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => {poller.stop(); notifyDiscoveryVisibility.current = () => {}; document.removeEventListener('visibilitychange', poller.visibilityChanged);};
  }, [enabled, identity, retry, client, projectId, query, options, updateRequest]);
  useEffect(() => {notifyDiscoveryVisibility.current();}, [visible]);
  if (!enabled) return <>{children}</>;
  const view = loaded?.identity === identity ? loaded.view : undefined;
  async function requestDashboard(direction: string) {
    if (!onRequestDashboard || dashboardDisabledReason) return false;
    const job = await onRequestDashboard(direction);
    if (job && currentIdentity.current === identity) {
      setNotice({identity, message: view?.template ? '正在调整展示，完成后自动更新。当前展示会保留到新版就绪。' : '正在生成展示，完成后自动更新。'});
      setUpdateRequest({identity, previousTemplateId: view?.template?.id, jobId: job.job_id});
    }
    return job;
  }
  const retryDiscovery = () => {setFailed(''); setNotice(null); setRetry(value => value + 1);};
  const authoring = onRequestDashboard && <DashboardAuthoringAction key={identity} onRequest={requestDashboard}
    revision={!!view?.template} disabledReason={dashboardDisabledReason} />;
  const discoveryNotice = notice?.identity === identity && <p className="rsi-detail-help" role="status">
    {notice.message}{notice.retry && <button type="button" className="rsi-dashboard-adjust" onClick={retryDiscovery}>重新检查</button>}
  </p>;
  const automaticNotice = automaticGeneration && !view?.template && !discoveryNotice && <p className="rsi-detail-help">
    展示正在生成，完成后自动更新；当前先显示标准详情。
  </p>;
  if (!view) return <>
    {authoring}
    {view === undefined && <p className="rsi-detail-help" role="status">正在读取节点看板…</p>}
    {discoveryNotice}{automaticNotice}{children}
  </>;
  const showStandardTraining = requiresStandardTrainingDetails(view);
  if (!view.template || view.template.sdk_version !== 'rsi-html-v1' || failed || showStandardTraining) return <>
    {authoring}
    {failed && <DashboardFailureNotice message={failed} onReload={retryDiscovery} />}
    {showStandardTraining && <p className="rsi-detail-help" role="status">当前看板未包含训练指标，已显示标准训练详情。</p>}
    {discoveryNotice}{automaticNotice}{children}
  </>;
  return <>{controls}{authoring}{discoveryNotice}<StageDashboardFrame key={`${identity}:${view.template.id}`} {...scope} view={view} onFailure={setFailed} /></>;
}

export function DashboardFailureNotice({message, onReload}: {message: string; onReload: () => void}) {
  return <div className="rsi-detail-help" role="status">
    <p>展示暂不可用，已显示标准详情。
      <button type="button" className="rsi-dashboard-adjust" onClick={onReload}>重试</button>
    </p>
    <p className="break-all">原因：{message.slice(0, 1000)}</p>
  </div>;
}

export function DashboardAuthoringAction({onRequest, revision, disabledReason}: {
  onRequest: (direction: string) => Promise<DashboardAuthoringJob | false>; revision: boolean; disabledReason?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [direction, setDirection] = useState('');
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  async function request() {
    if (!direction.trim() || sending || disabledReason) return;
    setSending(true);
    setMessage('');
    try {
      const accepted = await onRequest(direction);
      if (accepted) {setExpanded(false); setDirection('');}
      else setMessage('未能提交调整，请稍后重试。');
    } catch {
      setMessage('未能提交调整，已保留改动方向，请稍后重试。');
    } finally {
      setSending(false);
    }
  }
  return <div className="rsi-dashboard-authoring">
    {!expanded && <button type="button" className="rsi-dashboard-adjust" disabled={!!disabledReason}
      onClick={() => {setExpanded(true); setMessage('');}}>调整展示</button>}
    {expanded && <form onSubmit={event => {event.preventDefault(); void request();}} aria-busy={sending}>
      <label>改动方向<textarea rows={3} autoFocus value={direction} disabled={sending || !!disabledReason}
        placeholder="例如：突出关键指标，简化说明，改成表格展示"
        onChange={event => setDirection(event.target.value)} /></label>
      <div className="rsi-dashboard-authoring-actions">
        <button type="submit" className="observation-report-retry" disabled={sending || !!disabledReason || !direction.trim()}>
          {sending ? revision ? '正在提交调整…' : '正在提交…' : '应用调整'}</button>
        <button type="button" className="rsi-dashboard-adjust" disabled={sending}
          onClick={() => {setExpanded(false); setMessage('');}}>取消</button>
      </div>
    </form>}
    {disabledReason && <p className="rsi-detail-help">{disabledReason}</p>}
    {message && <p role="status" className="rsi-detail-help">{message}</p>}
  </div>;
}

export function StageDashboardFrame({client, projectId, query, options, visible = true, view, onFailure}: ScopeProps & {
  view: DashboardView; onFailure: (message:string) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(360);
  const current = useRef({client, projectId, query, options, visible, view, onFailure});
  current.current = {client, projectId, query, options, visible, view, onFailure};
  const template = view.template!;
  const scopeKey = dashboardQueryString(query);
  const notifyVisibility = useRef<() => void>(() => {});
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const initial = current.current;
    const connectionId = crypto.randomUUID();
    const lifecycle = new AbortController();
    let reads = new AbortController();
    let port: MessagePort | null = null;
    let hasData = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function scheduleFirstRead() {
      clearTimeout(timer);
      if (!hasData && visibleNow()) timer = setTimeout(() => initial.onFailure('看板未完成首次数据读取。'), 30_000);
    }
    setHeight(360);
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
      if (event.source !== frame?.contentWindow || lifecycle.signal.aborted || event.data?.connection_id !== connectionId) return;
      if (event.data?.type === 'rsi-dashboard-error') {
        initial.onFailure(String(event.data.message ?? '页面脚本执行失败。'));
        return;
      }
      if (event.data?.type !== 'rsi-dashboard-ready' || port) return;
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = async event => {
        if (lifecycle.signal.aborted) return;
        if (event.data?.type === 'layout') {
          if (typeof event.data.height === 'number' && Number.isFinite(event.data.height)) {
            setHeight(Math.min(20_000, Math.max(120, Math.ceil(event.data.height))));
          }
          return;
        }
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
          if (method !== 'notify' && method !== 'getContext') {hasData = true; clearTimeout(timer);}
        } catch (cause) {
          if (lifecycle.signal.aborted) return;
          const error = cause instanceof Error ? cause : new Error(String(cause));
          const status = 'status' in error ? Number(error.status) : error.name === 'TimeoutError' ? 504 : 503;
          port?.postMessage({id, ok:false, name:error.name, error:error.message, status, code:'code' in error ? error.code : undefined});
          if (!hasData && error.name !== 'AbortError') initial.onFailure(error.message);
        }
      };
      frame?.contentWindow?.postMessage({type:'rsi-dashboard-connect', connection_id:connectionId}, '*', [channel.port2]);
      visibilityChanged();
    }
    window.addEventListener('message', receive);
    document.addEventListener('visibilitychange', visibilityChanged);
    scheduleFirstRead();
    frame.srcdoc = dashboardDocument(initial.view.template!, initial.view.context, connectionId);
    return () => {
      lifecycle.abort(); reads.abort(); clearTimeout(timer); port?.close();
      window.removeEventListener('message', receive);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  // Reload only for another immutable template or selected execution, not each overview poll.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template.id, scopeKey]);
  useEffect(() => {notifyVisibility.current();}, [visible]);
  return <div className="rsi-dashboard">
    <iframe ref={frameRef} title={`${view.context.stage_type} · 节点展示`} style={{height}} sandbox="allow-scripts" referrerPolicy="no-referrer" />
  </div>;
}
