import { useId, useState, type ReactNode } from 'react';
import { observationModules as modules, observationStatusTone, type ObservationModule as Module } from '../../observationsPresentation';

const moduleIcons: Record<Module['id'], ReactNode> = {
  baseline: <><circle cx="10" cy="10" r="6" /><circle cx="10" cy="10" r="2" /><path d="M10 2v2m0 12v2M2 10h2m12 0h2" /></>,
  tracer: <path d="M3 3h5v5H3zM12 12h5v5h-5zM8 5h6v7M5 8v6h7" />,
  dataset: <><ellipse cx="10" cy="4" rx="6" ry="2.5" /><path d="M4 4v11c0 3 12 3 12 0V4M4 9c0 3 12 3 12 0" /></>,
  train: <path d="M3 3v14h14M5 13l4-5 3 3 5-7" />,
  inference: <path d="M3 3h14v5H3zM3 12h14v5H3zM5 5h2M5 14h2M13 5h2M13 14h2" />,
  eval: <path d="m2 5 1.5 1.5L6 3M8 5h10M2 11h4M8 11h10M2 16h4M8 16h10" />,
};

export function ModuleRow({ module, status, statusTone, expanded, toggle, metric, children }: {
  module: Module; status?: string; statusTone?: string; expanded: boolean; toggle: () => void; metric: ReactNode; children: ReactNode;
}) {
  const id = useId();
  const label = status === 'needs_input' ? 'waiting' : status;
  const tone = statusTone ?? (label === 'waiting' ? 'warning' : observationStatusTone(label ?? ''));
  return <section className="rsi-overview-item">
    <button type="button" aria-expanded={expanded} aria-controls={id} onClick={toggle}>
      <span className="rsi-overview-module">
        <svg className="rsi-preview-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">{moduleIcons[module.id]}</svg>
        <strong>{module.label}</strong>
        <svg className="rsi-preview-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 2 4 4-4 4" /></svg>
      </span>
      <span className={label ? `rsi-status rsi-status--${tone}` : 'rsi-status'}>{label ?? '—'}</span>
      <span className="rsi-overview-value">{metric}</span>
    </button>
    {expanded && <div id={id} className="rsi-module-body">{children}</div>}
  </section>;
}

export function ModuleGrid({children, notice}: {
  children: (module: Module, expanded: boolean, toggle: () => void) => ReactNode;
  notice?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<Module['id'][]>([]);
  return <>
    <div className="rsi-expansion-actions">
      <button type="button" className="rsi-expand-all" onClick={() => setExpanded(items => items.length ? [] : modules.map(module => module.id))}>
        {expanded.length ? 'Collapse' : 'Expand'}
      </button>
    </div>
    {notice}
    <div className="rsi-module-grid" aria-label="Module overview">
      <div className="rsi-overview-columns"><span>Module</span><span>Status</span><span>Key metric</span></div>
      {modules.map(module => children(module, expanded.includes(module.id), () => setExpanded(items =>
        items.includes(module.id) ? items.filter(item => item !== module.id) : [...items, module.id])))}
    </div>
  </>;
}
