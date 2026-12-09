import { startObservationPolling } from './observationsPolling.ts';
import type { DashboardView } from './dashboardContract';

export function startDashboardDiscovery({read, onData, onError, isVisible}: {
  read: (signal: AbortSignal) => Promise<DashboardView>;
  onData: (view: DashboardView) => void;
  onError: () => void;
  isVisible: () => boolean;
}) {
  let searching = true;
  return startObservationPolling({
    read,
    isVisible: () => searching && isVisible(),
    onData: view => {searching = !view.template; onData(view);},
    onError: error => {
      if ('status' in error && error.status === 404) searching = false;
      onError();
    },
  });
}
