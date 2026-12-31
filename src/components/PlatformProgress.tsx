import { useState } from 'react';
import type { RequestOptions } from '../api';
import type { PlatformActivity, PlatformRow } from '../platformActivity';
import { activityTitle } from '../toolActivityPresentation';
import { toAction, toObservation } from '../productSnapshot';
import { MessageBubble, ReasoningBlock, ReasoningText } from './MessageBubble';
import { ToolCallBlock } from './ToolCallBlock';
import { ToolDuration, ToolTimingScope } from './ToolDuration';
import { WorkflowStatus } from './WorkflowStatus';

// Keep each receipt at its submission point. Only the long, successful middle
// of a run can be folded, never a failure, a running call, or the receipt.
function middleOfRun(rows: PlatformRow[], completed: Set<string>) {
  const stop = rows.findIndex(r => r.kind === 'workflow' || (r.kind === 'ActionEvent' && !completed.has(r.id)));
  const prefix = rows.slice(0, stop < 0 ? rows.length : stop);
  let calls = 0;
  const start = prefix.findIndex(r => r.kind === 'ActionEvent' && ++calls === 5);
  if (start === -1) return;
  const middle = prefix.slice(start);
  const count = middle.filter(r => r.kind === 'ActionEvent').length;
  if (count < 5) return;
  const messages = middle.filter(r => r.kind === 'MessageEvent' && r.llm_message.content.length).length;
  return {start, end: prefix.length, count, messages};
}

export function PlatformProgress({activity, options}: {activity: PlatformActivity; options: RequestOptions}) {
  const {rows, workflows, intervals, status, delegation, running, conversationId} = activity;
  // Defer rendering tool details until the first visit, then preserve the
  // user's disclosure state when the card is closed and reopened.
  const [expanded, setExpanded] = useState<'initial' | 'open' | 'closed'>('initial');
  const open = expanded === 'open';
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [showMiddle, setShowMiddle] = useState(false);
  const tools = delegation.tools.filter(t => t.name !== 'handoff_to_main');
  const failures = new Set(delegation.tools.filter(t => t.status === 'failed').map(t => t.item_id));
  const handoffFailures = delegation.tools.filter(t => t.name === 'handoff_to_main' && t.status === 'failed').length;
  const failed = failures.size - handoffFailures;
  const filter = onlyFailed && failures.size > 0;
  const operations = new Map(delegation.tools.map(t => [t.item_id, t]));
  const current = tools.findLast(t => t.status === 'running');
  const thoughts = rows.flatMap(r => r.kind === 'MessageEvent' && r.reasoning?.trim()
    ? [<ReasoningText key={r.id} text={r.reasoning} />] : []);
  const middle = !filter && !running && middleOfRun(rows, new Set(tools.filter(t => t.status === 'completed').map(t => t.item_id)));
  return <div data-platform-card className="my-3 text-sm text-slate-700">
    <details open={open} data-platform-inline className="group/platform">
      <summary onClick={event => { event.preventDefault(); setExpanded(open ? 'closed' : 'open'); }}
        className="cursor-pointer list-none hover:bg-slate-50 focus-visible:outline-violet-600 [&::-webkit-details-marker]:hidden">
        <span className="platform-agent-name font-semibold">Platform Agent</span>
        <span className={`platform-state ${delegation.returned ? 'text-emerald-700' : running ? 'text-violet-700' : 'text-slate-500'}`}>{status}</span>
        <span className="platform-metrics">
          <span>工具调用 {tools.length} 次</span>
          {failed > 0 && <span className="text-orange-700">失败 {failed} 次</span>}
          {handoffFailures > 0 && <span className="text-orange-700">交接失败 {handoffFailures} 次</span>}
          <ToolDuration group turn intervals={intervals ?? [null]} />
        </span>
        <span className="platform-toggle">{open ? '收起' : '展开'}
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
            className="size-3.5 transition-transform group-open/platform:rotate-90 motion-reduce:transition-none">
            <path d="m6 4 4 4-4 4" />
          </svg>
        </span>
        {!open && current && <span className="w-full truncate text-xs text-violet-700">
          正在执行 · {activityTitle(toAction(current), true)}
        </span>}
      </summary>
      {expanded !== 'initial' && <div className="platform-body">
        <div className="flex items-start justify-between gap-2">
          {thoughts.length > 0 && <ReasoningBlock>{thoughts}</ReasoningBlock>}
          {failures.size > 0 && <button type="button" aria-pressed={filter} onClick={() => setOnlyFailed(v => !v)}
            className="ml-auto shrink-0 cursor-pointer rounded px-1 py-1 text-xs text-violet-700 hover:bg-violet-50">{filter ? '查看全部' : '只看失败'}</button>}
        </div>
        <ToolTimingScope running={running && open}>
          {rows.map((row, index) => {
            if (row.kind === 'workflow') return open && <WorkflowStatus key={row.task.task_id} task={row.task} />;
            if (filter && !failures.has(row.id)) return null;
            if (middle && index >= middle.start && index < middle.end && !showMiddle) {
              return index === middle.start && <button key="more" type="button" className="platform-more"
                onClick={() => setShowMiddle(true)}>展开{middle.messages ? ` ${middle.messages} 条进度和` : ''} {middle.count} 次工具调用 ⌄</button>;
            }
            if (row.kind === 'MessageEvent') return <MessageBubble key={row.id} event={{...row, reasoning: null}} />;
            if (row.id === delegation.returned?.item_id) return <p key={row.id} className="py-2 text-xs text-emerald-700">结果已交还 Main Agent</p>;
            const op = operations.get(row.id);
            if (!op) return null;
            const action = op.output_deferred ? {...row, deferredOutputConversationId: conversationId} : row;
            return <div key={row.id} className="platform-call">
              <ToolCallBlock action={action} observation={toObservation(op)} compact requestOptions={options} />
            </div>;
          })}
        </ToolTimingScope>
      </div>}
    </details>
    {!open && workflows.map(task => <WorkflowStatus key={task.task_id} task={task} />)}
  </div>;
}
