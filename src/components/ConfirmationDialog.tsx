import type { ActionEvent } from '../types';

interface ConfirmationDialogProps {
  actions: ActionEvent[];
  description?: string;
  isSubmitting: boolean;
  onRespond: (accept: boolean) => void;
}

export function ConfirmationDialog({
  actions,
  description,
  isSubmitting,
  onRespond,
}: ConfirmationDialogProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirmation-title"
    >
      <div className="flex max-h-full w-full min-w-0 max-w-xl flex-col overflow-hidden rounded-xl border border-amber-200 bg-white shadow-xl">
        <div className="shrink-0 border-b border-amber-100 px-5 py-3">
          <h2 id="confirmation-title" className="text-base font-semibold text-gray-900">
            Confirm agent action
          </h2>
        </div>

        <div
          role="region"
          aria-label="Action details"
          tabIndex={0}
          className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-5 py-4 wrap-anywhere focus-visible:-outline-offset-2"
        >
          <p className="whitespace-pre-wrap text-sm text-gray-600">
            {description || 'The agent wants to run a potentially risky action. Review it before continuing.'}
          </p>
          {actions.length === 0 && !description && (
            <p className="text-sm text-gray-500">
              Pending action details are still loading.
            </p>
          )}
          {actions.map((action) => (
            <div key={action.id} className="rounded-lg border border-gray-200 bg-gray-50 p-3">
              <div className="text-xs font-semibold text-amber-800">
                {action.tool_call.name}
              </div>
              <pre className="mt-2 whitespace-pre-wrap text-xs text-gray-700">
                {formatArguments(action.tool_call.arguments)}
              </pre>
            </div>
          ))}
        </div>

        <div className="flex shrink-0 flex-wrap justify-end gap-3 border-t border-gray-100 px-5 py-3">
          <button
            type="button"
            onClick={() => onRespond(false)}
            disabled={isSubmitting}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Reject
          </button>
          <button
            type="button"
            onClick={() => onRespond(true)}
            disabled={isSubmitting || (actions.length === 0 && !description)}
            className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:bg-gray-300"
          >
            {isSubmitting ? 'Submitting...' : 'Allow'}
          </button>
        </div>
      </div>
    </div>
  );
}

function formatArguments(argumentsValue: Record<string, unknown> | string): string {
  if (typeof argumentsValue === 'string') {
    try {
      return JSON.stringify(JSON.parse(argumentsValue), null, 2);
    } catch {
      return argumentsValue;
    }
  }
  return JSON.stringify(argumentsValue, null, 2);
}
