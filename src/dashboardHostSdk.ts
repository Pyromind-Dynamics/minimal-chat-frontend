import { ProductApiError, productBlobRequest, productRequest, type RequestOptions } from './api';
import { boundDashboardReads, recentContext } from './dashboardReads';
import { BACKEND_URL } from './config';
import type { DashboardContext, DashboardQuery, DashboardView } from './dashboardContract';
import { sameDashboardScope } from './dashboardContract';
import type { ProductClient } from './productClient';

const fail = (message: string, status = 400, code = 'invalid_dashboard_arguments') =>
  Object.assign(new Error(message), { status, code });

export function dashboardArguments(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).some(key => !allowed.includes(key))) throw fail('方法参数无效；任务和报告由当前执行绑定。');
  return input as Record<string, unknown>;
}

export function dashboardMediaBase(context: DashboardContext): string {
  if (context.phase === 'flywheel' && context.candidate_id) {
    return `${BACKEND_URL}/api/echomind/projects/${encodeURIComponent(context.project_id)}/model-reports/${encodeURIComponent(context.candidate_id)}`;
  }
  if (context.phase === 'research' && context.conversation_id && context.evaluation_run_id) {
    return `${BACKEND_URL}/api/v2/pyromind/conversations/${encodeURIComponent(context.conversation_id)}/evaluation-runs/${encodeURIComponent(context.evaluation_run_id)}`;
  }
  throw fail('当前执行未登记样本与图片来源。', 409, 'capability_unavailable');
}

function stringOption(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value == null) return undefined;
  if (typeof value !== 'string') throw fail(`${key} 必须是文本。`);
  return value;
}

export function createDashboardReader({ client, projectId, query, context, options, signal, view, revision }: {
  client: ProductClient; projectId: string; query: DashboardQuery; context: DashboardContext;
  options: RequestOptions; signal: AbortSignal; view?: DashboardView; revision?: string;
}) {
  let currentContext = context;
  let expiredCursor: string | undefined;
  const params = {...query, run_id: context.run_id ?? undefined, stage_run_id: context.stage_run_id ?? undefined,
    report_version_id: context.report_version_id ?? query.report_version_id, graph_run_id: context.graph_run_id ?? undefined,
    candidate_id: context.candidate_id ?? query.candidate_id};
  const reads = boundDashboardReads({client, projectId, options, query: params, revision}, context, view?.template?.id);
  let initial = view?.context === context;
  function requireCapability(method: string) {
    if (!currentContext.capabilities.includes(method)) throw fail('当前执行暂不提供此数据能力。', 409, 'capability_unavailable');
  }
  return async function read(method: string, input: unknown): Promise<unknown> {
    signal.throwIfAborted();
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
    switch (method) {
      case 'getTask': {
        dashboardArguments(input, []);
        if (initial) {
          initial = false;
          if (view && recentContext(view)) return currentContext;
        }
        const fresh = await reads.state(requestSignal);
        if (!sameDashboardScope(currentContext, fresh.context)) throw fail('当前执行绑定已变化，请重新加载节点看板。', 409, 'dashboard_scope_changed');
        currentContext = fresh.context;
        return fresh.context;
      }
      case 'getMetrics': {
        requireCapability(method);
        const args = dashboardArguments(input, ['keys', 'cursor', 'limit']);
        if (!context.run_id) throw fail('当前节点没有唯一训练任务。', 409, 'capability_unavailable');
        const keys = args.keys ?? context.metrics.map(metric => metric.key);
        if (!Array.isArray(keys) || keys.length > 20 || keys.some(key => typeof key !== 'string' || !context.metrics.some(metric => metric.key === key))) throw fail('请选择当前任务已配置的指标。');
        const cursor = stringOption(args, 'cursor');
        const limit = args.limit ?? 1000;
        if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 1000) throw fail('limit 必须为 1–1000 的整数。');
        const fetchPage = (position?: string) =>
          reads.series(keys, position, Number(limit), requestSignal);
        const position = cursor !== expiredCursor ? cursor : undefined;
        const page = await fetchPage(position).catch((error: unknown) => {
          if (!position || !(error instanceof ProductApiError) || error.status !== 422) throw error;
          requestSignal.throwIfAborted();
          expiredCursor = position;
          return fetchPage();
        });
        if (page.project_id !== projectId || page.project_node_id !== context.project_node_id || page.run_id !== context.run_id ||
            (page.graph_run_id ?? null) !== (context.graph_run_id ?? null) || page.config_version !== context.config_version) {
          throw fail('训练指标与当前看板执行不一致。', 409, 'dashboard_scope_changed');
        }
        return page;
      }
      case 'getReport':
        requireCapability(method); dashboardArguments(input, []);
        return reportForTemplate(await reads.report(requestSignal), view);
      case 'getSamples': {
        requireCapability(method);
        const args = dashboardArguments(input, ['query', 'cursor', 'limit']);
        const queryText = stringOption(args, 'query') ?? '';
        if (queryText.length > 256) throw fail('搜索文字不能超过 256 个字符。');
        const cursor = stringOption(args, 'cursor');
        const limit = args.limit ?? 20;
        if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 100) throw fail('limit 必须为 1–100 的整数。');
        const search = new URLSearchParams({query: queryText, limit: String(limit), ...(cursor ? {cursor} : {})});
        return productRequest(`${dashboardMediaBase(currentContext)}/cases?${search}`, {signal: requestSignal, cache: 'no-store'}, options);
      }
      case 'getAsset': {
        requireCapability(method);
        const args = dashboardArguments(input, ['media_id']);
        const mediaId = stringOption(args, 'media_id');
        if (!mediaId || mediaId.length > 256) throw fail('需要当前样本提供的 media_id。');
        const blob = await productBlobRequest(`${dashboardMediaBase(currentContext)}/media/${encodeURIComponent(mediaId)}`, options, requestSignal);
        return {buffer: await blob.arrayBuffer(), mime: blob.type};
      }
      default: throw fail('未知平台方法。');
    }
  };
}

// Older published templates may request a research role absent from production documents.
export function reportForTemplate(report: unknown, view?: DashboardView) {
  const html = view?.template?.html;
  if (!html || view.context.phase !== 'flywheel' || view.context.stage_type !== 'eval' || html.includes('projections')) return report;
  type Document = {role: string; source_role: string; preservation?: string; derived_from?: string};
  const envelope = report as {data?: {documents?: Document[]; projections?: Document[]}};
  const data = envelope?.data;
  if (!Array.isArray(data?.projections) || !Array.isArray(data.documents)) return report;
  const originals = data.documents;
  const additions = data.projections.filter(doc => doc.preservation === 'derived' && doc.role === 'primary_report' &&
    doc.source_role && doc.derived_from && html.includes(doc.source_role) &&
    !originals.some(item => item.role === doc.role && item.source_role === doc.source_role));
  return additions.length ? {...envelope, data: {...data, documents: [...originals, ...additions]}} : report;
}
