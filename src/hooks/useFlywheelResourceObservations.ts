import { useEffect, useMemo, useState } from 'react';
import type { RequestOptions } from '../api';
import { deploymentHistory } from '../echomindOperations';
import { getRuntimeSlot, getTracerObservationStatus } from '../echomindResources';
import { startObservationPolling } from '../observationsPolling';

type Scope = {projectId: string; options: RequestOptions};
type ResourceRead<T> = {value: T; unavailable?: false} | {value?: undefined; unavailable: true};
type Reader<T> = (projectId: string, options: RequestOptions, signal: AbortSignal) => Promise<T>;

function useResourceRead<T>(scope: Scope | null, read: Reader<T>, delay: number) {
  const [result, setResult] = useState<{scope: Scope; read: ResourceRead<T>}>();
  useEffect(() => {
    if (!scope) return;
    const poller = startObservationPolling({
      delay,
      isVisible: () => document.visibilityState !== 'hidden',
      read: signal => read(scope.projectId, scope.options, signal),
      onData: value => setResult({scope, read: {value}}),
      onError: () => setResult({scope, read: {unavailable: true}}),
    });
    document.addEventListener('visibilitychange', poller.visibilityChanged);
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', poller.visibilityChanged);
    };
  }, [scope, read, delay]);
  return result?.scope === scope ? result.read : undefined;
}

export function useFlywheelResourceObservations(projectId: string, options: RequestOptions, enabled: boolean) {
  const scope = useMemo(() => enabled ? {projectId, options} : null, [projectId, options, enabled]);
  const slot = useResourceRead(scope, getRuntimeSlot, 15_000);
  const tracerId = slot?.value?.tracer?.resource_id;
  const tracerScope = useMemo(() => tracerId && scope ? {...scope} : null, [scope, tracerId]);
  const tracer = useResourceRead(tracerScope, getTracerObservationStatus, 12_000);
  const deployments = useResourceRead(scope, deploymentHistory, 30_000);
  return {slot, tracer, deployments};
}

export type FlywheelResourceObservations = ReturnType<typeof useFlywheelResourceObservations>;
