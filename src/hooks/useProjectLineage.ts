import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDashboard } from './useFlywheelDashboard';
import { ProductApiError, type RequestOptions } from '../api';
import { ACTIVE_GRAPH_RUN_STATUSES } from '../echomindRuntime';
import { startObservationPolling } from '../observationsPolling';
import type { ProductClient } from '../productClient';
import { mergeRunPages, type LineageRunDetail, type LineageRunPage } from '../projectLineage';

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export function useProjectLineage(client: ProductClient, projectId: string | null, options: RequestOptions, workbenchOpen: boolean) {
  const scope = useMemo(() => ({projectId, options}), [projectId, options]);
  const [selection, setSelection] = useState<{scope: typeof scope; runId?: string}>({scope});
  const [inspection, setInspection] = useState<{scope: typeof scope; nodeId: string}>();
  const inspectStage = useCallback((nodeId: string) => setInspection({scope, nodeId}), [scope]);
  const clearInspection = useCallback(() => setInspection(undefined), []);
  const pin = selection.scope === scope ? selection.runId ?? '' : '';
  const selectRun = useCallback((runId: string) => {
    setSelection({scope, runId});
    setInspection(undefined);
  }, [scope]);
  const [catalog, setCatalog] = useState<{scope: typeof scope; pages: LineageRunPage[]}>();
  const [pageRequest, setPageRequest] = useState<{scope: typeof scope; cursor: string} | null>(null);
  const [error, setError] = useState<{scope: typeof scope; message: string}>();
  const [revision, setRevision] = useState(0);
  const pages = catalog?.scope === scope ? catalog.pages : [];
  const first = pages[0];
  const runs = mergeRunPages(pages);
  const nextCursor = pages.at(-1)?.next_cursor;
  const following = runs.find(run => ACTIVE_GRAPH_RUN_STATUSES.has(run.status)) ?? runs[0];
  const [collection, setCollection] = useState<{scope: typeof scope; pending: boolean}>();
  const collectionPending = collection?.scope === scope && collection.pending && workbenchOpen;
  const markCollectionPending = useCallback((pending: boolean) => setCollection(old =>
    old?.scope === scope && old.pending === pending ? old : {scope, pending}), [scope]);
  const productionReleaseId = first?.production_release_id;
  const dashboard = useDashboard(projectId, options, workbenchOpen ? productionReleaseId : null,
    [following?.run_id, following?.status, following?.archive_status, collectionPending, revision].join('/'),
    collectionPending || !!following && (ACTIVE_GRAPH_RUN_STATUSES.has(following.status) ||
      ['pending', 'partial'].includes(following.archive_status)));
  const selectedId = pin || (!collectionPending ? following?.run_id : undefined);
  const [loaded, setLoaded] = useState<{scope: typeof scope; detail: LineageRunDetail}>();
  const detail = loaded?.scope === scope && loaded.detail.run.run_id === selectedId ? loaded.detail : null;
  const [detailError, setDetailError] = useState<{scope: typeof scope; runId: string; message: string}>();

  useEffect(() => {
    if (!projectId || !workbenchOpen) return;
    const poller = startObservationPolling({
      isVisible: () => document.visibilityState !== 'hidden',
      delay: 15000,
      read: signal => client.lineageRuns(projectId, options, null, signal),
      onData: page => {
        setCatalog(old => {
          if (old?.scope !== scope || !page.next_cursor) return {scope, pages: [page]};
          const prior = old.pages[0];
          const ids = new Set(prior.items.map(item => item.run_id));
          if (!page.items.some(row => ids.has(row.run_id))) {
            return {scope, pages: [page]};
          }
          const head = {...page, items: mergeRunPages([page, prior]), next_cursor: prior.next_cursor};
          return {scope, pages: [head, ...old.pages.slice(1)]};
        });
        setError(undefined);
      },
      onError: e => {
        if (e instanceof ProductApiError && [401, 403, 404].includes(e.status)) {
          setCatalog(undefined); setLoaded(undefined); setSelection({scope});
        }
        setError({scope, message: e.message});
      },
    });
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => { poller.stop(); document.removeEventListener('visibilitychange', poller.visibilityChanged); };
  }, [client, projectId, scope, options, revision, workbenchOpen]);

  useEffect(() => {
    if (!workbenchOpen || !projectId || pageRequest?.scope !== scope) return;
    const controller = new AbortController();
    void client.lineageRuns(projectId, options, pageRequest.cursor, controller.signal)
      .then(page => {
        if (!controller.signal.aborted) setCatalog(old =>
          old?.scope === scope && old.pages.at(-1)?.next_cursor === pageRequest.cursor
            ? {scope, pages: [...old.pages, page]} : old);
      }).catch(e => { if (!controller.signal.aborted) setError({scope, message: errorMessage(e)}); })
      .finally(() => { if (!controller.signal.aborted) setPageRequest(null); });
    return () => controller.abort();
  }, [client, options, projectId, pageRequest, scope, workbenchOpen]);

  const selectedRun = runs.find(run => run.run_id === selectedId);
  const watch = selectedRun && (ACTIVE_GRAPH_RUN_STATUSES.has(selectedRun.status) || ['pending', 'partial'].includes(selectedRun.archive_status));
  useEffect(() => {
    if (!projectId || !selectedId || !workbenchOpen) return;
    const read = (signal: AbortSignal) => client.lineageRun(projectId, selectedId, options, signal);
    const accept = (result: LineageRunDetail) => {
      if (result.run.run_id !== selectedId || result.run.execution_mode !== 'published') {
        setLoaded(undefined);
        setDetailError({scope, runId: selectedId, message: '轮次归属与所选记录不符。'});
        return;
      }
      setLoaded({scope, detail: result}); setDetailError(undefined);
    };
    const failed = (e: Error) => {
      if (e instanceof ProductApiError && [401, 403, 404].includes(e.status)) setLoaded(undefined);
      setDetailError({scope, runId: selectedId, message: e.message});
    };
    if (watch) {
      const poller = startObservationPolling({read, onData: accept, onError: failed, isVisible: () => document.visibilityState !== 'hidden', delay: 8000});
      document.addEventListener('visibilitychange', poller.visibilityChanged);
      return () => { poller.stop(); document.removeEventListener('visibilitychange', poller.visibilityChanged); };
    }
    const controller = new AbortController();
    void read(controller.signal).then(result => { if (!controller.signal.aborted) accept(result); })
      .catch(e => { if (!controller.signal.aborted) failed(e); });
    return () => controller.abort();
  }, [client, options, projectId, workbenchOpen, scope, selectedId, watch, revision, selectedRun?.archive_status]);

  return {
    runs, detail, pin, selectedId, dashboard, productionReleaseId, selectRun, collectionPending, markCollectionPending,
    inspection: inspection?.scope === scope && workbenchOpen ? inspection : undefined,
    inspectStage, clearInspection,
    nextCursor, loadingMore: pageRequest?.scope === scope, loading: !!projectId && !first,
    loadMore: () => { if (nextCursor) setPageRequest({scope, cursor: nextCursor}); },
    retry: () => setRevision(i => i + 1),
    error: (error?.scope === scope && error.message) || (detailError?.scope === scope && detailError.runId === selectedId && detailError.message) || null,
  };
}
export type ProjectLineage = ReturnType<typeof useProjectLineage>;
