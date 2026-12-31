import { Fragment, useMemo } from 'react';
import type { RequestOptions } from '../api';
import { groupEchoMindTurns, toolsAfterMessages, type EchoMindTurn } from '../echomindConversationPresentation';
import { liveToolActivity, summarizeToolActivity } from '../toolActivityPresentation';
import type { ChatEvent, ConversationSnapshot } from '../types';
import { ChatEventList } from './ChatPanel';
import { ActivityTimeline } from './MessageBubble';
import { turnClock, type ToolInterval } from '../toolDuration';
import { ExecutionDetails } from './ExecutionDetails';

export function EchoMindConversationTimeline({
  events, executionEvents, snapshot, options, onOpenConfirmation, activeRunId, workingText, projectChat, readOnly,
}: {
  events: ChatEvent[];
  snapshot: ConversationSnapshot | null;
  options: RequestOptions;
  onOpenConfirmation?: () => void;
  activeRunId?: string | null;
  workingText?: string;
  readOnly?: boolean;
} & ({ projectChat: true; executionEvents?: never } | { projectChat?: false; executionEvents: ChatEvent[] })) {
  const { entries, turns, background } = useMemo(() => groupEchoMindTurns(events, executionEvents ?? [], snapshot, projectChat),
    [events, executionEvents, snapshot, projectChat]);
  const timing = useMemo(() => turnClock(snapshot), [snapshot]);
  const groups = useMemo(() => toolsAfterMessages(turns), [turns]);
  const latestBackgroundTool = background.findLast(event => event.kind === 'ActionEvent');
  const backgroundActivity = summarizeToolActivity(background);
  const currentWork = readOnly || snapshot?.capabilities.read_only ? undefined : workingText;
  // Guidance starts a new turn inside the original run. Its first turn ID
  // can still equal activeRunId after later messages have been consumed.
  const activeTurn = currentWork && turns.findLast(turn => activeRunId
    ? turn.id === activeRunId
      || turn.messages.some(event => event.kind === 'MessageEvent' && event.run_id === activeRunId && event.delivery_status !== 'pending')
      || turn.execution.some(event => event.kind === 'ActionEvent' && event.run_id === activeRunId)
    : summarizeToolActivity(turn.execution)?.status === 'running');
  const activeBackground = !activeTurn && (activeRunId
    ? background.some(event => event.kind === 'ActionEvent' && event.run_id === activeRunId)
    : backgroundActivity?.status === 'running');
  const backgroundStatus = liveToolActivity(backgroundActivity, activeBackground ? currentWork : undefined);
  return <>
    {entries.map(entry => {
      if (entry.kind === 'notice' || !entry.turn) {
        return <ChatEventList key={entry.kind === 'notice' ? entry.message.id : entry.id}
          events={entry.messages} requestOptions={options} />;
      }
      const turn = entry.turn;
      const active = turn === activeTurn;
      const latest = active || turn.progress.length || turn.needsConfirmation
        ? turn.messages.at(-1) : turn.messages.findLast(message => groups.has(message));
      return <ActivityTimeline key={entry.id} items={entry.messages} toolsFor={message => groups.get(message)} eventFor={message => message}>
        {(message, index) => {
          const tools = groups.get(message);
          return <Fragment key={'id' in message && message.id || `${entry.id}:${index}`}>
            <ChatEventList events={[message]} requestOptions={options} />
            {message === latest ? <TurnExecution turn={turn} events={tools ?? []} options={options}
              preparing={!projectChat && active}
              timing={timing([...turn.messages, ...turn.execution], turn.id, active)} onOpenConfirmation={onOpenConfirmation}
              workingText={active ? currentWork : undefined} />
              : tools && <ExecutionDetails label="执行详情" events={tools} options={options}
                summary={summarizeToolActivity(tools)?.text ?? '执行详情'} />}
          </Fragment>;
        }}
      </ActivityTimeline>;
    })}
    {background.length > 0 && <ExecutionDetails label="会话执行记录"
      summary={backgroundStatus ? `会话执行记录 · ${backgroundStatus.text}` : '会话执行记录'}
      timing={timing([], activeBackground ? activeRunId : latestBackgroundTool?.run_id, !!activeBackground)} running={backgroundStatus?.running}
      workingText={activeBackground ? currentWork : undefined} events={background} options={options} />}
    {currentWork && !activeTurn && !activeBackground && <ExecutionDetails label="实时工具活动"
      summary={currentWork} running timing={timing([], activeRunId, true)} events={[]} options={options} />}
  </>;
}

function TurnExecution({ turn, events, options, onOpenConfirmation, workingText, timing, preparing }: {
  turn: EchoMindTurn;
  events: ChatEvent[];
  preparing: boolean;
  timing: ToolInterval[] | null;
  options: RequestOptions;
  onOpenConfirmation?: () => void;
  workingText?: string;
}) {
  const { progress, needsConfirmation } = turn;
  if (!progress.length && !events.length && !needsConfirmation && !workingText && !timing) return null;
  const activity = summarizeToolActivity(events, { showFinishedCount: preparing });
  const attention = progress.filter(item => item.needsAttention);
  const primary = progress.find(item => !item.needsAttention && !item.settled)
    ?? progress.findLast(item => !item.needsAttention);
  const taskDetails = progress.filter(item => item !== primary || item.stage || item.attempts?.length);
  const explanations = progress.filter(item => item.reason || (item !== primary && item.reportReady));
  const hasDetails = taskDetails.length > 0 || explanations.length > 0;
  const progressText = primary && `${primary.stage ?? primary.title} · ${primary.status}`;
  const pendingProgress = primary?.settled ? undefined : progressText;
  const live = workingText ? liveToolActivity(activity, workingText) : null;
  const summary = live?.text ?? (activity?.status === 'running' || activity?.status === 'waiting'
    ? activity.text : pendingProgress ?? activity?.text) ?? progressText ?? '执行详情';
  return <section aria-label="本轮执行" className="min-w-0">
    {primary && !events.length && !hasDetails && <p className="mb-2 break-words text-xs text-slate-600">{progressText}</p>}
    <ExecutionDetails label="执行详情" timing={timing} summary={summary} workingText={workingText} running={live?.running} events={events} options={options}>
      {hasDetails && <>
        {taskDetails.length > 0 && <ul className="mb-2 space-y-1 text-xs text-slate-700">
          {taskDetails.map(item => <li key={item.id} className="break-words">
            <span className="font-medium">{item.stage && `${item.stage} · `}{item.title}</span>
            <span className="ml-2 text-slate-600">{item.status}</span>
            {item.attempts && <ol aria-label="重试记录" className="mt-1 space-y-1 pl-3 text-slate-600">
              {item.attempts.map((attempt, index) => <li key={attempt.id}>
                第 {index + 1} 次 · {attempt.status}{attempt.reason && ` · ${attempt.reason}`}
              </li>)}
            </ol>}
          </li>)}
        </ul>}
        {explanations.map(item => {
          if (item.reason) return <p key={item.id} className="mb-2 break-words text-xs text-amber-800">
            {item !== primary && <span className="font-medium">{item.title} · {item.status} · </span>}{item.reason}
          </p>;
          return <p key={item.id} className={`mb-2 break-words text-xs ${item.needsAttention ? 'text-amber-800' : 'text-slate-700'}`}>
            {item.title} · {item.status}
          </p>;
        })}
      </>}
    </ExecutionDetails>
    {attention.map(item => <p key={item.id} className="mb-2 break-words text-xs font-medium text-amber-800">
      {item.stage ?? item.title} · {item.status}
    </p>)}
    {needsConfirmation && onOpenConfirmation && <button type="button" onClick={onOpenConfirmation}
      className="mb-2 text-xs font-medium text-violet-700 underline">查看待确认事项</button>}
  </section>;
}
