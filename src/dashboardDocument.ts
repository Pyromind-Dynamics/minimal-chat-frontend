import type { DashboardContext, DashboardTemplate } from './dashboardContract';

type MethodResult = {buffer: ArrayBuffer; mime: string};
interface PageSdk {
  getContext: () => Promise<DashboardContext>;
  getTask: (args?: object) => Promise<unknown>;
  getMetrics: (args?: object) => Promise<unknown>;
  getReport: (args?: object) => Promise<unknown>;
  getSamples: (args?: object) => Promise<unknown>;
  getAsset: (mediaId: string) => Promise<string>;
  releaseAsset: (url: string) => void;
  notify: (args: object) => Promise<unknown>;
}

export function dashboardBootstrap(context: DashboardContext, connectionId?: string) {
  const page = window as Window & {pyromind?: PageSdk; __PYROMIND_CONTEXT__?: DashboardContext;
    pyromindAsset?: PageSdk['getAsset']; pyromindReleaseAsset?: PageSdk['releaseAsset']};
  let channel: MessagePort | undefined;
  let sequence = 0;
  let connect: (() => void) | undefined;
  const connected = new Promise<void>(resolve => {connect = resolve;});
  const pending = new Map<number, {resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>}>();
  const urls = new Set<string>();
  let disposed = false;
  let resizeObserver: ResizeObserver | undefined;
  let frame: number | undefined;
  let lastHeight = 0;
  function measure() {
    frame = undefined;
    if (disposed || !channel || !document.body) return;
    const body = document.body;
    const margin = getComputedStyle(body);
    const height = Math.ceil(Math.max(body.getBoundingClientRect().height, body.scrollHeight) +
      parseFloat(margin.marginTop || '0') + parseFloat(margin.marginBottom || '0'));
    if (Number.isFinite(height) && Math.abs(height - lastHeight) > 1) {
      lastHeight = height;
      channel.postMessage({type: 'layout', height});
    }
  }
  function scheduleMeasure() {
    if (!disposed && frame === undefined) frame = requestAnimationFrame(measure);
  }
  function collapseReportDetails() {
    for (const section of document.querySelectorAll<HTMLElement>('[data-rsi-section="report"]')) {
      const existing = section.closest<HTMLDetailsElement>('details');
      if (existing) {existing.open = false; continue;}
      const details = document.createElement('details');
      details.className = 'pyromind-report-details';
      const summary = document.createElement('summary');
      summary.textContent = '报告详情';
      section.before(details);
      details.append(summary, section);
    }
  }
  function observeLayout() {
    if (disposed || !document.body || resizeObserver) return;
    collapseReportDetails();
    resizeObserver = new ResizeObserver(scheduleMeasure);
    resizeObserver.observe(document.body);
    window.addEventListener('resize', scheduleMeasure);
    scheduleMeasure();
  }
  function error(message: string) {
    if (!disposed) parent.postMessage({type: 'rsi-dashboard-error', connection_id: connectionId, message: message.slice(0, 1000)}, '*');
  }
  window.addEventListener('error', event => error(event.message));
  window.addEventListener('unhandledrejection', event => {
    if (event.reason?.name !== 'AbortError') error(event.reason instanceof Error ? event.reason.message : String(event.reason));
  });
  async function call(method: string, args: object = {}) {
    await connected;
    if (disposed || !channel) throw new DOMException('看板已关闭', 'AbortError');
    const id = ++sequence;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error('平台方法调用超时。'), {status: 504, code: 'dashboard_timeout'}));
      }, 30_000);
      pending.set(id, {resolve, reject, timer});
      channel?.postMessage({id, method, args});
    });
  }
  function releaseAsset(url: string) {
    if (urls.delete(url)) URL.revokeObjectURL(url);
  }
  async function getAsset(mediaId: string) {
    const result = await call('getAsset', {media_id: mediaId}) as MethodResult;
    if (disposed) throw new DOMException('看板已关闭', 'AbortError');
    const url = URL.createObjectURL(new Blob([result.buffer], {type: result.mime}));
    urls.add(url);
    return url;
  }
  page.__PYROMIND_CONTEXT__ = Object.freeze(context);
  page.pyromind = Object.freeze({
    getContext: () => Promise.resolve(structuredClone(context)),
    getTask: (args = {}) => call('getTask', args),
    getMetrics: (args = {}) => call('getMetrics', args),
    getReport: (args = {}) => call('getReport', args),
    getSamples: (args = {}) => call('getSamples', args),
    getAsset, releaseAsset,
    notify: (args: object) => call('notify', args),
  });
  page.pyromindAsset = getAsset;
  page.pyromindReleaseAsset = releaseAsset;
  function receive(event: MessageEvent) {
    if (event.source !== parent || event.data?.type !== 'rsi-dashboard-connect' ||
      event.data.connection_id !== connectionId || !event.ports[0]) return;
    window.removeEventListener('message', receive);
    channel = event.ports[0];
    channel.onmessage = event => {
      const result = event.data;
      if (result.type === 'visibility') {
        window.dispatchEvent(new CustomEvent('platform-visibility', {detail:{visible: result.visible}}));
        return;
      }
      const waiter = pending.get(result.id);
      if (!waiter) return;
      pending.delete(result.id); clearTimeout(waiter.timer);
      if (result.ok) waiter.resolve(result.data);
      else waiter.reject(Object.assign(new Error(result.error), {name:result.name ?? 'Error', status: result.status, code: result.code}));
    };
    connect?.();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', observeLayout, {once: true});
    else observeLayout();
    window.dispatchEvent(new Event('pyromind-ready'));
  }
  window.addEventListener('message', receive);
  window.addEventListener('pagehide', () => {
    disposed = true;
    resizeObserver?.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    window.removeEventListener('resize', scheduleMeasure);
    document.removeEventListener('DOMContentLoaded', observeLayout);
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    for (const waiter of pending.values()) {clearTimeout(waiter.timer); waiter.reject(new DOMException('看板已关闭', 'AbortError'));}
    pending.clear(); channel?.close();
  });
  parent.postMessage({type:'rsi-dashboard-ready', connection_id:connectionId}, '*');
}

export function dashboardDocument(template: DashboardTemplate, context: DashboardContext, connectionId?: string): string {
  const data = JSON.stringify(context).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  const connection = connectionId === undefined ? 'undefined' : JSON.stringify(connectionId).replaceAll('<', '\\u003c');
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
  const injection = `<meta http-equiv="Content-Security-Policy" content="${policy}"><style>:root{--rsi-ink:#243047;--rsi-muted:#536178;--rsi-line:#e3e7ef;--rsi-accent:#7050c8;font-family:system-ui,'PingFang SC',sans-serif;color:var(--rsi-ink);font-size:13px;color-scheme:light}*{box-sizing:border-box}body{margin:0;padding:12px;overflow-wrap:anywhere}img,svg,canvas{max-width:100%}button,input,select{font:inherit}pre{white-space:pre-wrap;overflow-wrap:anywhere}.pyromind-report-details{margin:12px 0}.pyromind-report-details>summary{cursor:pointer;padding:8px 0;color:var(--rsi-muted);font-weight:600}.pyromind-report-details>[data-rsi-section="report"]>:is(h1,h2){display:none}</style><script>(${dashboardBootstrap.toString()})(${data},${connection});</script>`;
  return template.html.replace(/<head(?:\s[^>]*)?>/i, match => match + injection);
}
