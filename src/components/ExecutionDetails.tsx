import './ExecutionDetails.css';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { toolActivityHeading } from '../toolActivityPresentation';
import type { RequestOptions } from '../api';
import { getLatestPlan, type ChatEvent } from '../types';
import { ChatEventList } from './ChatPanel';
import { toolInterval, toolIntervals, type ToolInterval } from '../toolDuration';
import { ToolTimingScope, ToolDuration } from './ToolDuration';
import { PlanBlock } from './PlanBlock';

function runningTitle(title: string) {
  const prefix = /^\p{Script=Han}/u.test(title) && !title.startsWith('正在') ? '正在' : '';
  return prefix + title.replace(/(?:…+|\.{3})$/, '') + '…';
}

export function ExecutionDetails({ label, summary, workingText, running = false, children, events, options, startedAt, timing }: {
  label: string; summary: string; running?: boolean; children?: ReactNode; events: ChatEvent[]; options: RequestOptions;
  workingText?: string;
  startedAt?: string | null;
  timing?: ToolInterval[] | null;
}) {
  const [open, setOpen] = useState(false);
  const tool = useMemo(() => toolActivityHeading(events), [events]);
  const activity = running && workingText && !tool?.active ? undefined : tool;
  const status = activity?.active
    ? running && activity.name !== 'ask_user' ? runningTitle(activity.title) : activity.title
    : !activity ? workingText ?? summary : null;
  const intervals = useMemo(() => timing !== undefined ? timing ?? [null] : startedAt ? [toolInterval(startedAt)] : toolIntervals(events), [events, startedAt, timing]);
  const hasDetails = events.length > 0 || Boolean(children);
  if (!hasDetails && !running && !timing) return null;
  const plan = getLatestPlan(events);
  const explanation = typeof plan?.explanation === 'string' && plan.explanation.trim() ? plan.explanation : null;
  const rowClasses = 'flex min-h-8 w-fit max-w-full items-center gap-2 rounded-md py-1 pr-2 text-sm leading-5 text-gray-500';
  const heading = <>
    <span role={running ? 'img' : undefined} aria-label={running ? '执行中' : undefined}
      data-tool-running-indicator={running || undefined} className="execution-activity-status">
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"
        strokeLinecap="round" strokeLinejoin="round">
        {activity?.name === 'terminal' || activity?.name === 'bash'
          ? <><rect x="2" y="2.5" width="16" height="15" rx="3" /><path d="m5.5 7 2.8 3-2.8 3m5-1h4" /></>
          : activity?.name === 'read' || activity?.name === 'write' || activity?.name === 'edit'
            ? <path d="M4 2.5h8l4 4v11H4zM7 10h6m-6 3h4" />
          : activity?.name === 'ls' ? <path d="M2 5a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v9H2z" />
          : activity ? <path d="M7 5h10M7 10h10M7 15h10M3 5h.5M3 10h.5M3 15h.5" />
          : <path d="M2 10h.5m7.25 0h.5m7.25 0h.5" strokeWidth="3" />}
      </svg>
    </span>
    <span className="execution-activity-title flex min-w-0 items-center gap-1 text-left [overflow-wrap:anywhere]" title={summary}>
      {!!tool?.finished.length && <span className="line-clamp-2 min-w-0 group-open/activity:line-clamp-none">
        {tool.finished.map(({title, count, failed}, index) => <Fragment key={index}>
          {index > 0 && ' · '}
          <span className={failed ? 'text-amber-700' : undefined}>{title}</span>
          {count > 1 && <span className="text-xs"> ×{count}</span>}
        </Fragment>)}
      </span>}
      {status && !!tool?.finished.length && <span>·</span>}
      {status && <span className="execution-current line-clamp-2 min-w-0 shrink-0 max-w-full not-only:max-w-[70%] group-open/activity:line-clamp-none">{status}</span>}
    </span>
    {!!tool?.failed && <span className="shrink-0 text-xs text-amber-700">失败 {tool.failed} 次</span>}
    {!!tool?.interrupted && <span className="shrink-0 text-xs">已中断{tool.interrupted > 1 && ` ${tool.interrupted} 次`}</span>}
  </>;
  if (!hasDetails) return <div role="status" aria-label={label} className={`mb-2 ${rowClasses}`}>{heading}</div>;

  return (
    <ToolTimingScope running={running}>
      {explanation && <p className="mb-1 whitespace-pre-wrap text-sm leading-6 text-slate-700 wrap-anywhere">{explanation}</p>}
      <details onToggle={event => setOpen(event.currentTarget.open)} className="group/activity mb-2 min-w-0">
        <summary className={`${rowClasses} cursor-pointer list-none hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 [&::-webkit-details-marker]:hidden`}>
          {heading}
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
            strokeLinecap="round" strokeLinejoin="round"
            className="size-3.5 shrink-0 text-gray-400 transition-transform group-open/activity:rotate-90 motion-reduce:transition-none">
            <path d="m6 4 4 4-4 4" />
          </svg>
        </summary>
        <div className="mb-1 flex flex-wrap items-center gap-2 pl-6 text-xs text-slate-500 sm:max-w-[80%]">
          {tool && <span>{summary}</span>}
          <ToolDuration intervals={intervals} group turn={timing !== undefined} agent={!!startedAt} />
        </div>
        {open && <div role="region" aria-label={label} tabIndex={0}
          className="ml-0.5 max-h-[min(12rem,30dvh)] min-w-0 overflow-auto overscroll-contain border-l border-slate-200 px-3 py-1 sm:max-w-[80%]">
          {children}
          <ChatEventList events={events} requestOptions={options} compactTools />
          {plan && <PlanBlock plan={plan.plan} />}
        </div>}
      </details>
    </ToolTimingScope>
  );
}
