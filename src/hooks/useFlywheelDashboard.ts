import { useEffect, useRef, useState } from 'react';
import type { RequestOptions } from '../api';
import { flywheelDashboard } from '../echomindOperations';
import { startObservationPolling } from '../observationsPolling';
import type { FlywheelDashboardData } from '../flywheelDashboard';

export function useDashboard(projectId: string | null, options: RequestOptions, releaseId: string | null | undefined, revision: string, live: boolean) {
  const [result, setResult] = useState<{data: FlywheelDashboardData; options: RequestOptions; releaseId: string}>();
  const [visible, setVisible] = useState(false);
  const selected = useRef(false);
  const notify = useRef<() => void>(() => {});
  useEffect(() => {
    selected.current = visible;
    notify.current();
  }, [visible]);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!projectId || !releaseId) return;
    let received = false;
    const poller = startObservationPolling({
      isVisible: () => document.visibilityState !== 'hidden' && (selected.current || live || !received),
      delay: 30000,
      read: signal => flywheelDashboard(projectId, options, signal),
      onData: result => {
        if (!result || result.project_id.replaceAll('-', '') !== projectId.replaceAll('-', '')) {
          setResult(undefined); setError(true); return;
        }
        received = true;
        setResult({data: result, options, releaseId});
        setError(false);
      },
      onError: () => { setError(true); setResult(undefined); },
    });
    notify.current = poller.visibilityChanged;
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => {
      document.removeEventListener('visibilitychange', poller.visibilityChanged);
      poller.stop();
      notify.current = () => {};
    };
  }, [projectId, options, releaseId, revision, retry, live]);
  const data = projectId && result?.options === options && result.releaseId === releaseId
    && result.data.project_id.replaceAll('-', '') === projectId.replaceAll('-', '') ? result.data : undefined;
  return {data, error, setVisible, retry: () => setRetry(n => n + 1)};
}
