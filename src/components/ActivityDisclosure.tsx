import { useState, type ReactNode } from 'react';
import { ActivityContext } from './useActivityDisclosure';
import { activityTitle, observationsFor, toolActivityHeading } from '../toolActivityPresentation';
import type { ChatEvent } from '../types';

// Store explicit choices on the group. A live tool may move to a different
// execution row as the next message arrives, without changing its identity.
export function ReasoningGroup({ tools: batches, children }: {
  tools: ChatEvent[][]; children: ReactNode;
}) {
  const [thinking, setThinking] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(true);
  const events = batches.flat();
  const actions = events.filter(event => event.kind === 'ActionEvent');
  const expanded = thinking || toolsOpen;
  // The reasoning toggle controls only text. Keep the same tool rows mounted
  // so folding or expanding never resets tool details or triggers a new read.
  const merged = batches.length > 1 && actions.length > 0
    && events.every(e => e.kind === 'ActionEvent' || e.kind === 'ObservationEvent')
    && actions.every(a => a.run_id === actions[0].run_id && a.agent_role === actions[0].agent_role
      && a.turn_id === actions[0].turn_id && a.task_id === actions[0].task_id)
    && batches.every(batch => batch.some(e => e.kind === 'ActionEvent'))
    ? events : undefined;
  const last = actions.at(-1);
  const status = last && observationsFor(events).get(last.id)?.observation;
  const returned = last?.tool_call.name === 'handoff_to_main' && status?.operation_status === 'completed' && !status.is_error;

  const roles = new Set(actions.map(a => a.agent_role).filter(Boolean));
  const platform = roles.size === 1 && roles.has('platform');
  // Only use the public tool title here, never an excerpt of folded text.
  const recent = actions.findLast(a => !a.tool_call.name.startsWith('handoff_to_')) ?? last;
  const preview = recent && activityTitle(recent, false);
  const activity = platform ? toolActivityHeading(events) : undefined;
  const content = <>
    {children}
    {actions.length > 0 && <div className="flex items-center justify-end">
      {returned && <span className="mr-auto text-xs text-slate-600">Main Agent 已接收结果</span>}
      <button type="button" className="cursor-pointer rounded px-1 py-0.5 text-xs text-violet-700 hover:bg-violet-50"
        onClick={() => { setThinking(!expanded); setToolsOpen(!expanded); }}>
        {expanded ? '全部收起' : '全部展开'}
      </button>
    </div>}
  </>;
  return <ActivityContext.Provider value={{ preview, thinking, toggleThinking: () => setThinking(v => !v), toolsOpen, toggleTools: () => setToolsOpen(v => !v), merged }}>
    {platform ? <details data-platform-card data-platform-inline className="group/platform my-3 text-sm text-slate-700">
      <PlatformSummary count={actions.length} failed={activity?.failed ?? 0}
        status={returned ? '已回传' : activity?.active ? '执行中' : ''}
        preview={activity?.active ? activity.title : undefined} />
      <div className="platform-body">{content}</div>
    </details> : <div className="my-3 min-w-0 text-slate-700">{content}</div>}
  </ActivityContext.Provider>;
}

export function PlatformSummary({ status, number, count, failed, preview, duration, onToggle, succeeded }: {
  status: string; number?: number; count: number; failed: number; preview?: string;
  duration?: ReactNode; onToggle?: () => void; succeeded?: boolean;
}) {
  const color = status.startsWith('已回传') ? 'text-emerald-700' : status === '执行中' ? 'text-violet-700' : 'text-slate-500';
  return <summary onClick={onToggle ? event => { event.preventDefault(); onToggle(); } : undefined}
    className="flex cursor-pointer list-none items-center gap-2 hover:bg-slate-50 focus-visible:outline-violet-600 [&::-webkit-details-marker]:hidden">
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
      <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5 text-violet-600" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M10 3Q10 12 2 13Q10 14 10 22Q11 14 19 13Q11 12 10 3M19 2V8M16 5H22"/>
      </svg>
      <span className="platform-agent-name font-semibold">Platform Agent</span>
      {number !== undefined && <span className="text-xs font-normal tabular-nums text-slate-500"><span className="platform-record-prefix">平台</span>执行记录 #{number}</span>}
      {status && <span className={`inline-flex items-center gap-1.5 text-xs font-normal ${color}`}>
        <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />{status}
      </span>}
      <span className="text-xs text-slate-500">工具调用 {count} 次</span>
      {failed > 0 ? <span className="text-xs text-orange-700">失败 {failed} 次</span>
        : succeeded && <span className="text-xs text-emerald-700">全部成功</span>}
      {duration}
      {preview && <span className="w-full truncate pl-7 text-xs text-violet-700 group-open/platform:hidden">{preview}</span>}
    </span>
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
      className="size-4 shrink-0 text-slate-400 transition-transform group-open/platform:rotate-90 motion-reduce:transition-none">
      <path d="m6 4 4 4-4 4" />
    </svg>
  </summary>;
}
