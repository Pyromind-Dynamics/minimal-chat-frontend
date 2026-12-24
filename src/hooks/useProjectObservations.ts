import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ProductApiError, type RequestOptions } from '../api';
import type { ProductClient } from '../productClient';
import type { MetricConfig, MetricPoint, ObservationOverview, ObservationReportDetails, ObservationReportQuery, RunBinding, SeriesPage } from '../observationsContract';
import { mergePoints } from '../observationsPresentation';
import { startObservationPolling } from '../observationsPolling';
import { createObservationReads } from '../observationReads';

const overviews = createObservationReads<ObservationOverview>(30_000);
const reports = createObservationReads<ObservationReportDetails>(30_000);
export const StandardObservationReads = createContext(true);

function useObservationOptions(options: RequestOptions) {
  return useMemo(() => ({ cookie: options.cookie, xCluster: options.xCluster, userId: options.userId }), [options.cookie, options.xCluster, options.userId]);
}
export function useProjectObservations(client: ProductClient, projectId: string, options: RequestOptions, evidenceVersion = '', planSequence?: number, enabled = true) {
  const auth = useObservationOptions(options);
  const identity = JSON.stringify([projectId, planSequence]);
  const [result, setResult] = useState<{ scope: RequestOptions; identity: string; overview: ObservationOverview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refreshRef = useRef<() => void>(() => {});
  const evidenceRef = useRef(evidenceVersion);
  useEffect(() => {
    if (!enabled) return;
    setError(null);
    setResult(current => current?.scope === options && current.identity === identity ? current : null);
    const poller = startObservationPolling({
      isVisible: () => document.visibilityState !== 'hidden',
      read: signal => overviews.read(options, identity, async shared => {
        const overview = await client.observations(projectId, auth, shared, planSequence);
        if (overview.project_id !== projectId || (planSequence != null && overview.plan_sequence !== planSequence)) throw new Error('项目状态归属不一致');
        return overview;
      }, signal),
      onData: overview => {
        setResult({ scope: options, identity, overview });
        setError(null);
      },
      onError: value => {
        if (value instanceof ProductApiError && [401, 403, 404].includes(value.status)) setResult(null);
        setError(value.message);
      },
    });
    refreshRef.current = poller.invalidate;
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => { poller.stop(); document.removeEventListener('visibilitychange', poller.visibilityChanged); };
  }, [client, projectId, planSequence, auth, options, identity, enabled]);
  useEffect(() => {
    if (evidenceRef.current !== evidenceVersion) {
      evidenceRef.current = evidenceVersion;
      refreshRef.current();
    }
  }, [evidenceVersion]);
  return {
    overview: !enabled ? null : result?.scope === options && result.identity === identity
      ? result.overview : overviews.peek(options, identity) ?? null,
    error,
    refresh: () => refreshRef.current(),
  };
}

export function useObservationReport(client: ProductClient, projectId: string, query: ObservationReportQuery, reportIds: string[], options: RequestOptions) {
  const enabled = useContext(StandardObservationReads);
  const { project_node_id, analysis_job_id, report_version_id, graph_run_id } = query;
  const auth = useObservationOptions(options);
  const identity = graph_run_id || reportIds.length || analysis_job_id || report_version_id
    ? JSON.stringify([projectId, project_node_id, analysis_job_id, report_version_id, graph_run_id, reportIds]) : null;
  const [result, setResult] = useState<{ scope: RequestOptions; identity: string; report?: ObservationReportDetails; unavailable?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!identity || !enabled) return;
    const requestIdentity = identity;
    const cached = !graph_run_id && !attempt && reports.peek(options, identity);
    if (cached) {
      setResult({ scope: options, identity, report: cached });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function read() {
      void reports.read(options, requestIdentity, async shared => {
        const report = await client.observationReport(projectId, {
          project_node_id, analysis_job_id, report_version_id, graph_run_id,
        }, auth, shared);
        if (report.project_id !== projectId || report.project_node_id !== project_node_id || (report.graph_run_id ?? undefined) !== graph_run_id ||
          (report_version_id && (report.report_version_ids.length !== 1 || report.report_version_ids[0] !== report_version_id))) {
          throw new ProductApiError(409, '报告归属不一致');
        }
        return report;
      }, signal).then(report => {
        if (!signal.aborted) setResult({ scope: options, identity: requestIdentity, report });
      }).catch((error: unknown) => {
        if (signal.aborted) return;
        const temporary = !(error instanceof ProductApiError) ||
          error.status >= 500 || [408, 429].includes(error.status);
        if (temporary && retries < 1) {
          timer = setTimeout(read, 1000 * 2 ** retries++);
        } else {
          setResult({ scope: options, identity: requestIdentity, unavailable: true });
        }
      });
    }
    read();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, analysis_job_id, auth, client, graph_run_id, identity, options, project_node_id, projectId, report_version_id, attempt]);
  function retry() {
    setResult(null);
    setAttempt(value => value + 1);
  }
  const active = result?.scope === options && result.identity === identity ? result : null;
  return { loading: identity !== null && !active, retry, ...active };
}

type TrainingResult = { identity: string; page: SeriesPage; points: MetricPoint[]; lastSuccess: string | null; error: string | null };
const trainingCacheVersion = 3;
const trainingResults = new WeakMap<ProductClient, Map<string, { expires: number; result: TrainingResult }>>();
function trainingCache(client: ProductClient) {
  let cache = trainingResults.get(client);
  if (!cache) { cache = new Map(); trainingResults.set(client, cache); }
  return cache;
}
export function useTrainingObservations(client: ProductClient, projectId: string, nodeId: string, metrics: MetricConfig[], runId: string, configVersion: string, options: RequestOptions, binding?: RunBinding, graphRunId?: string) {
  const enabled = useContext(StandardObservationReads);
  const auth = useObservationOptions(options);
  const identity = JSON.stringify([trainingCacheVersion, projectId, graphRunId, nodeId, runId, configVersion, auth, binding?.task_id, binding?.platform_node_id, metrics]);
  const cache = trainingCache(client);
  const cachedResult = () => { const cached = cache.get(identity); return cached && cached.expires > Date.now() ? cached.result : null; };
  const [result, setResult] = useState<TrainingResult | null>(cachedResult);
  const invalidateRef = useRef<() => void>(() => {});
  const running = binding?.business_status === 'running';
  const runningRef = useRef(running);
  useEffect(() => {
    const cached = cache.get(identity);
    const retained = cached && cached.expires > Date.now() ? cached.result : null;
    setResult(retained);
    if (!enabled || !runId || metrics.length === 0) return;
    let cursor = retained?.page.observation_status === 'available' ? retained.page.next_cursor ?? undefined : undefined;
    const readSeries = (signal: AbortSignal) => client.trainingSeries(
      projectId, { project_node_id: nodeId, run_id: runId, graph_run_id: graphRunId, cursor }, auth, signal,
    );
    const poller = startObservationPolling({
      isVisible: () => document.visibilityState !== 'hidden',
      isTrainingRunning: () => runningRef.current,
      read: async signal => {
        const page = await readSeries(signal).catch((error: unknown) => {
          if (!cursor || !(error instanceof ProductApiError) || error.status !== 422) throw error;
          signal.throwIfAborted();
          cursor = undefined;
          return readSeries(signal);
        });
        if (page.project_id !== projectId || (page.graph_run_id ?? undefined) !== graphRunId || page.project_node_id !== nodeId || page.run_id !== runId || page.config_version !== configVersion) throw new Error('训练指标归属不一致');
        return page;
      },
      onData: page => {
        if (page.observation_status === 'available') cursor = page.next_cursor ?? undefined;
        setResult(previous => {
          const prior = previous?.identity === identity ? previous : null;
          const changedSource = page.points.length > 0 && prior?.points.length && page.points[0].source_run_id !== prior.points[0].source_run_id;
          const next = { identity, page, points: mergePoints(changedSource ? [] : prior?.points ?? [], page.points), lastSuccess: page.observation_status === 'available' ? page.observed_at : prior?.lastSuccess ?? null, error: null };
          if (page.observation_status === 'available') {
            if (cache.size >= 16 && !cache.has(identity)) cache.delete(cache.keys().next().value!);
            cache.set(identity, { expires: Date.now() + 300_000, result: next });
          }
          return next;
        });
      },
      onError: value => {
        setResult(previous => previous ? { ...previous, error: value.message } : { identity, page: { project_id: projectId, project_node_id: nodeId, run_id: runId, config_version: configVersion, points: [], next_cursor: null, truncated: false, gap: false, observation_status: 'unavailable', analysis_status: 'not_requested', observed_at: new Date().toISOString(), message: null }, points: [], lastSuccess: null, error: value.message });
      },
    });
    invalidateRef.current = poller.invalidate;
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => {
      invalidateRef.current = () => {};
      poller.stop();
      document.removeEventListener('visibilitychange', poller.visibilityChanged);
    };
  }, [enabled, client, projectId, graphRunId, nodeId, runId, configVersion, auth, identity, metrics.length, cache]);
  useEffect(() => {
    if (runningRef.current === running) return;
    runningRef.current = running;
    invalidateRef.current();
  }, [running]);
  return result?.identity === identity ? result : null;
}
