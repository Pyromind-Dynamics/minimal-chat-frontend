import { useEffect, useRef, useState } from 'react';
import type { RequestOptions } from '../api';
import { operationCard } from '../productSnapshot';
import { ToolCallBlock } from './ToolCallBlock';
import type { ActionEvent, ObservationEvent } from '../types';
import { object, readableResult, subagentDisplay, subagentStatus, subagentStatusLabel } from '../subagentPresentation';
import { toolInterval } from '../toolDuration';
import { ToolDuration } from './ToolDuration';
import { ContentList } from './ContentList';

export function SubAgentBlock({ action, observation, initiallyExpanded = false, roleLabel, statusText, requestOptions }: {
  requestOptions?: RequestOptions;
  action: ActionEvent; observation?: ObservationEvent; initiallyExpanded?: boolean; roleLabel?: string; statusText?: string;
}) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const display = subagentDisplay(action.details);
  const runs = action.subagent_runs ?? [];
  const previousRuns = runs.slice(0, -1);
  const phaseLabels: Record<string, string> = { execute: '执行任务', report: '整理结果' };
  const phase = display?.phase ? phaseLabels[display.phase] ?? display.phase : undefined;
  const args = object(action.tool_call.arguments);
  const role = roleLabel ?? display?.role ?? (typeof args.agent === 'string' ? args.agent : action.tool_call.name.replaceAll('_', ' '));
  const task = display?.task ?? (typeof args.task === 'string' ? args.task : '未记录任务说明');
  const operationStatus = observation?.observation.operation_status;
  const status = subagentStatus(action.details, operationStatus, observation?.observation.error_code);
  const running = ['running', 'queued'].includes(status);
  const statusLabel = statusText ?? subagentStatusLabel(status);
  const failed = status === 'failed';
  const trace = display?.trace;
  const steps = action.related_operations?.filter(item => item.parent_operation_id === action.id);
  const output = readableResult((observation?.observation.to_llm_content ?? [])
    .filter(item => item.type === 'text').map(item => item.text).join('\n'));
  const interval = toolInterval(display?.started_at ?? action.timestamp, running ? undefined : observation);
  useEffect(() => {
    if (expanded && follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [trace?.text, expanded]);

  return <section aria-label={`子 Agent：${role}`} className="mb-3 ml-2 text-left overflow-hidden rounded-xl border border-slate-200 bg-slate-50/60">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
      className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-100/70">
      <span aria-hidden="true" className="mt-0.5 text-slate-400">{expanded ? '▾' : '▸'}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"><span className="break-all font-semibold text-slate-800">子 Agent · {role}</span>
          {phase && <span className="text-slate-500">{phase}</span>}
          {runs.length > 1 && <span className="text-slate-400">已续跑 {runs.length - 1} 次</span>}
          <span className={failed ? 'text-red-600' : running ? 'text-blue-600' : 'text-slate-500'}>{statusLabel}</span>
          <ToolDuration intervals={[interval]} /></div>
        <p className="mt-1 line-clamp-2 break-words text-sm text-slate-700">{task}</p>
      </div>
    </button>
    {expanded && <div className="space-y-4 border-t border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-700">
      {previousRuns.length > 0 && <div><h4 className="mb-1 font-semibold">此前运行</h4>
        {previousRuns.map((run, index) => {
          const prior = subagentDisplay(run.details);
          const state = subagentStatus(run.details, run.status, run.error_code);
          return <details key={run.item_id} className="mb-2 rounded-lg border border-slate-200 p-2">
            <summary className="cursor-pointer">第 {index + 1} 次运行 · {phaseLabels[prior?.phase ?? ''] ?? '执行任务'} · {subagentStatusLabel(state)}</summary>
            {prior?.trace?.text && <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words">{prior.trace.text}</pre>}
            <ContentList content={[{ type: 'text', text: readableResult(run.output.filter(block => block.type === 'text').map(block => block.text).join('\n')) || '未记录最终文本结果。' }]} markdown />
            <p className="mt-1 break-all font-mono text-[10px] text-slate-400">run {prior?.run_id ?? run.run_id ?? run.item_id}</p>
          </details>;
        })}
      </div>}
      {display?.previous_run_id && <p className="break-all text-slate-500">继续自运行 {display.previous_run_id}</p>}
      {steps?.length && requestOptions ? <div>
        <h4 className="mb-1 font-semibold">执行过程 · {steps.length} 次工具调用</h4>
        {steps.map(step => {
          const card = operationCard(step, undefined, new Map());
          if (step.output_deferred) card.action.deferredOutputConversationId = action.deferredOutputConversationId;
          return <ToolCallBlock key={step.item_id} {...card} requestOptions={requestOptions} compact />;
        })}
      </div> : <div><h4 className="mb-1 font-semibold">执行过程 <span className="font-normal text-slate-400">· 最近轨迹窗口</span></h4>
        {trace?.truncated && <p className="mb-1 text-amber-700">轨迹已截断，仅展示最近的有界窗口。</p>}
        {trace?.text ? <div ref={scroll} onScroll={() => {
          const el = scroll.current;
          if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }} className="max-h-80 overflow-auto rounded-lg bg-slate-50 p-3">
          <pre className="whitespace-pre-wrap break-words font-mono text-[11px]">{trace.text}</pre>
        </div> : <p className="text-slate-400">{running ? '等待可展示轨迹…' : '该次运行未记录可展示轨迹'}</p>}
        {trace?.updated_at && <p className="mt-1 text-slate-400">更新于 {new Date(trace.updated_at).toLocaleTimeString()} · 最多 {trace.line_limit ?? 200} 行 / 32 KiB</p>}
      </div>}
      <div><h4 className="mb-1 font-semibold">结果</h4>
        <ContentList content={[{ type: 'text', text: output || (running ? '任务进行中，尚无最终结果。' : '未记录最终文本结果。') }]} markdown />
      </div>
      {!steps?.length && !!action.related_operations?.length && <details className="text-slate-500"><summary className="cursor-pointer">委派与控制记录</summary>
        {action.related_operations.map(item => <div key={item.item_id} className="mt-2 border-l-2 border-slate-200 pl-2">
          <p>{String(object(item.arguments).action ?? '委派')} · {item.status}</p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{item.output.filter(block => block.type === 'text').map(block => readableResult(block.text)).join('\n')}</pre>
        </div>)}
      </details>}
      {display?.run_id && <p className="break-all font-mono text-[10px] text-slate-400">run {display.run_id}</p>}
    </div>}
  </section>;
}
