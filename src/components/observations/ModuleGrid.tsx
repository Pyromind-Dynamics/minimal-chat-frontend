import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { observationModules as modules, observationStatusTone, type ObservationModule as Module } from '../../observationsPresentation';
import { baselinePresentation } from '../../preparation';
import { BaselineDetails, BaselineTitle, type BaselineInfo } from './BaselineSummary';

const moduleIcons: Record<Module['id'], ReactNode> = {
  baseline: <><circle cx="10" cy="10" r="6" /><circle cx="10" cy="10" r="2" /><path d="M10 2v2m0 12v2M2 10h2m12 0h2" /></>,
  tracer: <path d="M3 3h5v5H3zM12 12h5v5h-5zM8 5h6v7M5 8v6h7" />,
  dataset: <><ellipse cx="10" cy="4" rx="6" ry="2.5" /><path d="M4 4v11c0 3 12 3 12 0V4M4 9c0 3 12 3 12 0" /></>,
  train: <path d="M3 3v14h14M5 13l4-5 3 3 5-7" />,
  inference: <path d="M3 3h14v5H3zM3 12h14v5H3zM5 5h2M5 14h2M13 5h2M13 14h2" />,
  eval: <path d="m2 5 1.5 1.5L6 3M8 5h10M2 11h4M8 11h10M2 16h4M8 16h10" />,
};

export function ModuleRow({ module, status, statusTone, expanded, toggle, metric, children, baseline, baselinePanel, onIntent }: {
  module: Module; status?: string; statusTone?: string; expanded: boolean; toggle: () => void; metric: ReactNode; children: ReactNode;
  baseline?: BaselineInfo; baselinePanel?: ReactNode; onIntent?: () => void;
}) {
  const id = useId();
  const intent = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(intent.current);
  useEffect(() => cancel, []);
  function prepare() {
    cancel();
    if (!expanded && onIntent) intent.current = setTimeout(onIntent, 120);
  }
  const state = baseline?.run.scoring?.status ?? baseline?.run.status;
  const fallback = state === 'submitted' || state === 'preparing' ? 'running' : state;
  const label = status === 'needs_input' ? 'waiting' : status ?? fallback;
  const tone = statusTone ?? (label === 'waiting' ? 'warning' : observationStatusTone(label ?? ''));
  return <section className="rsi-overview-item" data-module={module.id}>
    <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => {cancel(); toggle();}}
      onMouseEnter={prepare} onMouseLeave={cancel} onFocus={prepare} onBlur={cancel}>
      <span className="rsi-overview-module">
        <svg className="rsi-preview-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">{moduleIcons[module.id]}</svg>
        <strong>{module.label}</strong>
        <svg className="rsi-preview-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 2 4 4-4 4" /></svg>
      </span>
      <span className={label ? `rsi-status rsi-status--${tone}` : 'rsi-status'}>{label ?? '—'}</span>
      <span className="rsi-overview-value">{metric ?? <strong>{baseline?.run.status === 'completed'
        ? `${baselinePresentation(baseline.run).sampleCount} 条样本` : '—'}</strong>}</span>
      {baseline && <span className="col-span-full text-xs text-slate-600 [overflow-wrap:anywhere]"><BaselineTitle {...baseline} /></span>}
    </button>
    {expanded && <div id={id} className="rsi-module-body">
      {baseline?.report}
      {baseline && (baselinePanel ?? <BaselineDetails {...baseline} />)}
      {children}
    </div>}
  </section>;
}

export function ModuleGrid({children, notice, focus}: {
  children: (module: Module, expanded: boolean, toggle: () => void) => ReactNode;
  notice?: ReactNode;
  focus?: {stage: string; nodeId: string};
}) {
  const [expanded, setExpanded] = useState<Module['id'][]>([]);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    const id = modules.find(item => item.stageType === focus.stage || item.id === focus.stage)?.id;
    if (!id) return;
    setExpanded(open => open.includes(id) ? open : [...open, id]);
    const frame = requestAnimationFrame(() => {
      const button = grid.current?.querySelector<HTMLButtonElement>(`[data-module="${id}"] > button`);
      button?.focus({preventScroll: true});
      const node = button?.parentElement?.querySelector(`[data-node-id="${CSS.escape(focus.nodeId)}"]`);
      (node ?? button)?.scrollIntoView({block: 'start'});
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  return <>
    <div className="rsi-expansion-actions">
      <button type="button" className="rsi-expand-all" onClick={() => setExpanded(items => items.length ? [] : modules.map(module => module.id))}>
        {expanded.length ? 'Collapse' : 'Expand'}
      </button>
    </div>
    {notice}
    <div ref={grid} className="rsi-module-grid" aria-label="Module overview">
      <div className="rsi-overview-columns"><span>Module</span><span>Status</span><span>Key metric</span></div>
      {modules.map(module => children(module, expanded.includes(module.id), () => setExpanded(items =>
        items.includes(module.id) ? items.filter(item => item !== module.id) : [...items, module.id])))}
    </div>
  </>;
}
