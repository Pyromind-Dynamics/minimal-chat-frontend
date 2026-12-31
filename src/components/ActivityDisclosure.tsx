import { useState, type ReactNode } from 'react';
import { ActivityContext } from './useActivityDisclosure';
import { activityTitle, observationsFor } from '../toolActivityPresentation';
import type { ChatEvent } from '../types';

// Store explicit choices on the group. A live tool may move to a different
// execution row as the next message arrives, without changing its identity.
export function ReasoningGroup({ first, tools: batches, children }: {
  first: string; tools: ChatEvent[][]; children: ReactNode;
}) {
  const [thinking, setThinking] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(true);
  const events = batches.flat();
  const actions = events.filter(event => event.kind === 'ActionEvent');
  const expanded = thinking || toolsOpen;
  // A folded intermediate message leaves no visible separator between the
  // adjacent batches. Keep the last row as anchor for live status and timing.
  const merged = !thinking && batches.length > 1 && actions.length > 0
    && events.every(e => e.kind === 'ActionEvent' || e.kind === 'ObservationEvent')
    && actions.every(a => a.run_id === actions[0].run_id && a.agent_role === actions[0].agent_role
      && a.turn_id === actions[0].turn_id && a.task_id === actions[0].task_id)
    && batches.every(batch => batch.some(e => e.kind === 'ActionEvent'))
    ? events : undefined;
  const last = actions.at(-1);
  const status = last && observationsFor(events).get(last.id)?.observation;
  const returned = last?.tool_call.name === 'handoff_to_main' && status?.operation_status === 'completed' && !status.is_error;

  const roles = new Set(actions.map(a => a.agent_role).filter(Boolean));
  const role = roles.size === 1 ? (roles.has('platform') ? 'Platform Agent' : 'Main Agent') : null;
  // Only use the public tool title here, never an excerpt of folded text.
  const recent = actions.findLast(a => !a.tool_call.name.startsWith('handoff_to_')) ?? last;
  const preview = recent && activityTitle(recent, false);
  return <ActivityContext.Provider value={{ first, preview, thinking, toggleThinking: () => setThinking(v => !v), toolsOpen, toggleTools: () => setToolsOpen(v => !v), merged }}>
    <div className="my-2 min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 sm:px-4">
      {role && <div className="mb-2 flex items-center gap-2 border-b border-slate-100 pb-2 text-sm font-semibold">
        <AgentHeading role={role} status={returned ? '已回传' : status?.operation_status === 'running' ? '执行中' : ''} />
      </div>}
      {children}
      {actions.length > 0 && <div className="flex items-center justify-end border-t border-slate-100 pt-1.5">
        {returned && <span className="mr-auto text-xs text-slate-600">Main Agent 已接收结果</span>}
        <button type="button" className="cursor-pointer rounded px-1 py-0.5 text-xs text-violet-700 hover:bg-violet-50"
          onClick={() => { setThinking(!expanded); setToolsOpen(!expanded); }}>
          {expanded ? '全部收起' : '全部展开'}
        </button>
      </div>}
    </div>
  </ActivityContext.Provider>;
}

export function AgentHeading({ role, status, number }: { role: string; status: string; number?: number }) {
  const color = status.startsWith('已回传') ? 'text-emerald-700' : status === '执行中' ? 'text-violet-700' : 'text-slate-500';
  return <>
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5 text-violet-600" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M10 3Q10 12 2 13Q10 14 10 22Q11 14 19 13Q11 12 10 3M19 2V8M16 5H22"/>
    </svg>
    <span className="font-semibold">{role}</span>
    {number !== undefined && <span className="text-xs font-normal tabular-nums text-slate-500">#{number}</span>}
    {status && <span className={`inline-flex items-center gap-1.5 text-xs font-normal ${color}`}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />{status}
    </span>}
  </>;
}
