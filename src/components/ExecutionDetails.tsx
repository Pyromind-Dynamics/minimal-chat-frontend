import './ExecutionDetails.css';
import { Fragment, useContext, useMemo, useState, type ReactNode } from 'react';
import { summarizeToolActivity, toolActivityHeading } from '../toolActivityPresentation';
import type { RequestOptions } from '../api';
import { getLatestPlan, type ChatEvent } from '../types';
import { MainAgentTimelineContext, useActivityDisclosure } from './useActivityDisclosure';
import { ChatEventList } from './ChatPanel';
import { ToolTimingScope } from './ToolDuration';
import { PlanBlock } from './PlanBlock';

function runningTitle(title: string) {
  const prefix = /^\p{Script=Han}/u.test(title) && !title.startsWith('正在') ? '正在' : '';
  return prefix + title.replace(/(?:…+|\.{3})$/, '') + '…';
}

type ExecutionProps = {
  label: string; summary: string; running?: boolean; children?: ReactNode; events: ChatEvent[]; options: RequestOptions;
  workingText?: string;
};

export function ExecutionDetails(props: ExecutionProps) {
  const merged = useActivityDisclosure()?.merged;
  const mainAgent = useContext(MainAgentTimelineContext);
  if (mainAgent && props.events.some(event => event.kind === 'ActionEvent')) {
    return <MainAgentToolRows {...props} />;
  }
  if (merged && props.events.some(event => event.kind === 'ActionEvent')) {
    const last = merged.findLast(event => event.kind === 'ActionEvent');
    if (!last || !props.events.includes(last)) return null;
    return <ExecutionRow {...props} events={merged} summary={summarizeToolActivity(merged)?.text ?? props.summary} />;
  }
  return <ExecutionRow {...props} />;
}

// In the main timeline the call itself is the only disclosure.
function MainAgentToolRows({label, events, options, running, workingText, summary, children}: ExecutionProps) {
  const plan = getLatestPlan(events);
  const betweenCalls = running && !toolActivityHeading(events)?.active;
  return <ToolTimingScope running={Boolean(running)}>
    <div role="region" aria-label={label} data-main-tools className="min-w-0">
      <ChatEventList events={events} requestOptions={options} compactTools="main" />
      {children}
      {plan && <PlanBlock plan={plan.plan} />}
    </div>
    {betweenCalls && <ExecutionRow label={label} summary={summary} workingText={workingText}
      running events={[]} options={options} />}
  </ToolTimingScope>;
}

function ExecutionRow({ label, summary, workingText, running = false, children, events, options }: ExecutionProps) {
  const group = useActivityDisclosure();
  const [localOpen, setLocalOpen] = useState(false);
  const open = group?.toolsOpen ?? localOpen;
  const count = events.filter(event => event.kind === 'ActionEvent').length;
  const tool = useMemo(() => toolActivityHeading(events), [events]);
  const activity = running && workingText && !tool?.active ? undefined : tool;
  const status = activity?.active
    ? running && activity.name !== 'ask_user' ? runningTitle(activity.title) : activity.title
    : !activity ? workingText ?? summary : null;
  const hasDetails = events.length > 0 || Boolean(children);
  if (!hasDetails && !running) return null;
  const plan = getLatestPlan(events);
  const explanation = typeof plan?.explanation === 'string' && plan.explanation.trim() ? plan.explanation : null;
  const rowClasses = `flex min-h-8 ${group ? 'w-full' : 'w-fit'} max-w-full items-center gap-2 rounded-md py-1 pr-2 text-sm leading-5 text-gray-500`;
  const preview = !open && !!tool?.finished.length && <span className="min-w-0 truncate text-[13px] text-slate-500">
    {tool.finished.slice(0, 2).map(({title, count, failed}, index) => <Fragment key={index}>
      {index > 0 && ' · '}
      <span className={failed ? 'text-amber-700' : undefined}>{title}</span>
      {count > 1 && <span className="text-xs"> ×{count}</span>}
    </Fragment>)}
    {tool.finished.length > 2 && ' 等'}
  </span>;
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
    <span className={`execution-activity-title flex flex-wrap items-center gap-1 text-left [overflow-wrap:anywhere] ${status ? 'min-w-0' : 'shrink-0'}`} title={summary}>
      {tool && <span className="shrink-0 font-semibold text-slate-800">工具调用 <span className="ml-1 font-normal text-slate-500">{count} 次</span></span>}
      {status && preview}
      {status && tool && (open || group || !!tool.finished.length) && <span>·</span>}
      {status && <span className="execution-current line-clamp-2 min-w-0 shrink-0 max-w-full not-only:max-w-[70%] group-open/activity:line-clamp-none">{status}</span>}
    </span>
    {tool && open && !tool.active && !tool.failed && !tool.interrupted &&
      <span className="shrink-0 text-xs text-emerald-700">全部成功</span>}
    {!!tool?.failed && <span className="shrink-0 text-xs text-amber-700">失败 {tool.failed} 次</span>}
    {!!tool?.interrupted && <span className="shrink-0 text-xs">已中断{tool.interrupted > 1 && ` ${tool.interrupted} 次`}</span>}
  </>;
  if (!hasDetails) return <div role="status" aria-label={label} className={`mb-2 ${rowClasses}`}>{heading}</div>;

  return (
    <ToolTimingScope running={running}>
      {explanation && <p className="mb-1 whitespace-pre-wrap text-sm leading-6 text-slate-700 wrap-anywhere">{explanation}</p>}
      <details data-tool-activity open={open} className="group/activity mb-2 min-w-0">
        <summary onClick={event => {
          event.preventDefault();
          if (group) group.toggleTools();
          else setLocalOpen(v => !v);
        }} className={`${rowClasses} cursor-pointer list-none hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 [&::-webkit-details-marker]:hidden`}>
          {heading}
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
            strokeLinecap="round" strokeLinejoin="round"
            className="size-3.5 shrink-0 text-gray-400 transition-transform group-open/activity:rotate-90 motion-reduce:transition-none">
            <path d="m6 4 4 4-4 4" />
          </svg>
          {!status && preview}
        </summary>
        {open && <div role="region" aria-label={label} tabIndex={0}
          className={`mt-1 min-w-0 overflow-auto sm:ml-6 ${group ? '' : 'max-h-[min(22rem,45dvh)]'}`}>
          {children}
          <ChatEventList events={events} requestOptions={options} compactTools />
          {plan && <PlanBlock plan={plan.plan} />}
        </div>}
      </details>
    </ToolTimingScope>
  );
}
