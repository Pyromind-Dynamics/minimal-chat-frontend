import { startObservationPolling } from './observationsPolling.ts';
import type { DashboardView } from './dashboardContract';

export function startDashboardDiscovery({read, onData, onError, isVisible, previousTemplateId, maxAttempts, onExhausted, isComplete}: {
  read: (signal: AbortSignal) => Promise<DashboardView>;
  onData: (view: DashboardView) => void;
  onError: (error: Error) => void;
  isVisible: () => boolean;
  previousTemplateId?: string;
  maxAttempts?: number;
  onExhausted?: () => void;
  isComplete?: (view?: DashboardView) => boolean;
}) {
  let searching = true;
  let attempts = 0;
  function checkBudget() {
    if (searching && maxAttempts !== undefined && attempts >= maxAttempts) {
      searching = false;
      onExhausted?.();
    }
  }
  return startObservationPolling({
    read: signal => {attempts += 1; return read(signal);},
    isVisible: () => searching && isVisible(),
    onData: view => {
      searching = isComplete ? !isComplete(view) : !view.template || view.template.id === previousTemplateId;
      onData(view);
      checkBudget();
    },
    onError: error => {
      if ('status' in error && [401, 403, 404].includes(Number(error.status))) searching = false;
      if (isComplete?.()) searching = false;
      onError(error);
      checkBudget();
    },
  });
}
