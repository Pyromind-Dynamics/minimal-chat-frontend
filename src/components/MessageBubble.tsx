import { memo, useState, type ReactNode } from 'react';
import { ReasoningGroup } from './ActivityDisclosure';
import { useActivityDisclosure } from './useActivityDisclosure';
import Markdown, { type ExtraProps } from 'react-markdown';
import { hasMessageContent, type ChatEvent, type MessageEvent, type UserInputExchange } from '../types';
import { ContentList } from './ContentList';

const messageTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

interface MessageBubbleProps {
  event: MessageEvent;
}

function reasoningText(event: MessageEvent) {
  return event.source === 'agent' && event.llm_message.role === 'assistant'
    && !event.user_input_exchange?.length && typeof event.reasoning === 'string' && event.reasoning.trim() ? event.reasoning : null;
}

export function MessageBubble({ event }: MessageBubbleProps) {
  const group = useActivityDisclosure();
  if (event.user_input_exchange?.length) {
    return <UserInputHistoryCard exchanges={event.user_input_exchange} />;
  }
  const reasoning = reasoningText(event);
  return <>
    {reasoning && !group && <ReasoningBlock key={event.id}><ReasoningText text={reasoning} /></ReasoningBlock>}
    {(event.source === 'user' || hasMessageContent(event.llm_message.content)) && <MessageBody event={event} />}
  </>;
}

type Step = Extract<ChatEvent, {kind: 'MessageEvent' | 'ActionEvent'}>;

function sameExecution(a: Step, b: Step) {
  return (a.turn_id ?? null) === (b.turn_id ?? null) && (a.task_id ?? null) === (b.task_id ?? null)
    && (a.run_id ?? null) === (b.run_id ?? null);
}

// Share a disclosure across the assistant's consecutive steps. The tool rows
// remain siblings of the text, so folding never hides a call or its result.
export function ActivityTimeline<T>({ items, eventFor, toolsFor, children }: {
  items: T[];
  eventFor: (item: T) => ChatEvent | undefined;
  toolsFor?: (item: T) => ChatEvent[] | undefined;
  children: (item: T, index: number) => ReactNode;
}) {
  const output: ReactNode[] = [];
  let group: { first: Step; platform: boolean; texts: ReactNode[]; tools: ChatEvent[][]; rows: ReactNode[] } | undefined;
  function flush() {
    if (!group) return;
    output.push(<ReasoningGroup key={`thinking:${group.first.id}`} tools={group.tools}>
      {group.texts.length > 0 && <ReasoningBlock>{group.texts}</ReasoningBlock>}
      {group.rows}
    </ReasoningGroup>);
    group = undefined;
  }
  const steps = items.map(item => {
    const tools = toolsFor?.(item);
    const actions = tools?.filter(e => e.kind === 'ActionEvent') ?? [];
    return {event: eventFor(item), tools, actions};
  });
  steps.forEach(({event, tools, actions}, index) => {
    const message = event?.kind === 'MessageEvent' ? event : undefined;
    const text = message && reasoningText(message);
    const reply = message && hasMessageContent(message.llm_message.content);
    const next = steps[index + 1];
    // Preparation attaches calls to a message. Project mode emits them as
    // the following row. Only join public updates owned by platform calls.
    const owner = !actions.length && next?.event?.kind === 'ActionEvent' ? next.actions : actions;
    const platform = !!event && (event.kind === 'ActionEvent' || (event.kind === 'MessageEvent'
      && event.source === 'agent' && !event.user_input_exchange?.length && !event.execution_notice))
      && owner.length > 0 && owner.every(a => a.agent_role === 'platform' && sameExecution(a, event));
    const step = event?.kind === 'ActionEvent' ? event : (text || platform) ? message : undefined;
    if (group && (!step || !sameExecution(step, group.first) || (reply && !platform)
      || (owner.length > 0 && platform !== group.platform))) flush();
    const handoff = actions.some(a => a.tool_call.name.startsWith('handoff_to_'));
    if (!group && step) {
      const leading = !platform && event?.kind === 'ActionEvent' && !handoff && next?.event?.kind === 'MessageEvent'
        && reasoningText(next.event) && !hasMessageContent(next.event.llm_message.content)
        && sameExecution(event, next.event) ? next.event : undefined;
      if (text || platform || leading) {
        group = { first: leading ?? step, platform, texts: [], tools: [], rows: [] };
      }
    }
    if (group) {
      if (message && text) group.texts.push(<ReasoningText key={message.id} text={text} />);
      if (tools?.length) group.tools.push(tools);
    }
    (group?.rows ?? output).push(children(items[index], index));
    if ((reply && !platform) || handoff) flush();
  });
  flush();
  return output;
}

const ReasoningText = memo(function ReasoningText({ text }: { text: string }) {
  const literal = ({ node }: ExtraProps) => text.slice(node?.position?.start.offset, node?.position?.end.offset);
  return <div className="ml-2 mt-1 mb-3 border-l-2 border-violet-200 pl-4 text-sm leading-6 text-slate-600 whitespace-pre-wrap wrap-anywhere">
    <Markdown components={{
      a: literal,
      img: literal,
      strong: ({ children }) => <strong className="font-medium">
        {typeof children === 'string' ? children.replaceAll('****', '\n') : children}
      </strong>,
    }}>{text}</Markdown>
  </div>;
});

const ReasoningBlock = memo(function ReasoningBlock({ children }: { children: ReactNode }) {
  const group = useActivityDisclosure();
  const [localOpen, setLocalOpen] = useState(false);
  const open = group?.thinking ?? localOpen;
  return (
    <details data-message-reasoning open={open}
      className="group/reasoning mb-1 min-w-0 text-slate-600">
      <summary onClick={event => {
        event.preventDefault();
        if (group) group.toggleThinking();
        else setLocalOpen(v => !v);
      }} className="flex min-h-8 max-w-full w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 pr-2 text-sm font-semibold text-slate-800 hover:text-violet-700 focus-visible:outline-2 focus-visible:outline-violet-600 [&::-webkit-details-marker]:hidden">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 shrink-0 text-violet-600" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M9 18H15 M10 21H14 M9 15C9 12 5.5 12 5.5 8A6.5 6.5 0 1 1 18.5 8C18.5 12 15 12 15 15Z"/>
        </svg>
        思考
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
          strokeLinecap="round" strokeLinejoin="round"
          className="size-3 transition-transform group-open/reasoning:rotate-90 motion-reduce:transition-none">
          <path d="m6 4 4 4-4 4" />
        </svg>
        {!open && group?.preview && <span className="truncate pl-1 text-xs font-normal text-slate-500">{group.preview}</span>}
      </summary>
      {children}
    </details>
  );
});

function MessageBody({ event }: MessageBubbleProps) {
  const isUser = event.source === 'user';
  const timestamp = Date.parse(event.timestamp);
  return (
    <div data-chat-source={event.source} className={`mb-3 flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
      <div
        className={`max-w-[80%] rounded-xl px-4 py-2.5 text-sm whitespace-pre-wrap ${
          isUser
            ? 'bg-blue-600 text-white rounded-br-sm'
            : 'bg-gray-100 text-gray-900 rounded-bl-sm'
        }`}
      >
        <ContentList content={event.llm_message.content} markdown={!isUser} />
        {event.awaiting_main_agent && (
          <div role="status" className="mt-1 text-[10px] text-blue-100">待接收</div>
        )}
        {event.awaiting_main_agent === undefined && event.delivery_status && (
          <div
            className={`mt-1 text-[10px] ${isUser ? 'text-blue-100' : 'text-gray-400'}`}
          >
            {event.delivery_status === 'pending' ? 'Sending…' : event.delivery_status === 'acknowledged' ? '已接收，等待处理' : 'Failed to send'}
          </div>
        )}
      </div>
      {Number.isFinite(timestamp) && (
        <time dateTime={new Date(timestamp).toISOString()} className="mt-1 px-1 text-[11px] tabular-nums text-slate-600">
          {messageTimeFormat.format(timestamp)}
        </time>
      )}
    </div>
  );
}

function UserInputHistoryCard({ exchanges }: { exchanges: UserInputExchange[] }) {
  return <section aria-label="已回答的确认问题" className="mb-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900">
    <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-3 py-2">
      <span className="font-medium">确认记录</span>
      <span className="text-xs text-slate-500">已回答</span>
    </header>
    <dl className="divide-y divide-slate-100 px-3">
      {exchanges.map(exchange => <div key={exchange.id} className="space-y-1.5 py-2.5">
        <dt className="whitespace-pre-wrap wrap-anywhere leading-5">{exchange.prompt}</dt>
        <dd className="flex items-start gap-2 rounded-md bg-slate-50 px-2.5 py-1.5 text-slate-700">
          <span className="shrink-0 pt-0.5 text-xs font-medium text-slate-500">
            {exchange.selectedOption ? '已选' : '回答'}
          </span>
          <div className="min-w-0 whitespace-pre-wrap wrap-anywhere">
            <p>{exchange.answer}</p>
            {exchange.corrections.map((text, index) => <p key={index} className="mt-1 text-xs">{text}</p>)}
          </div>
        </dd>
      </div>)}
    </dl>
  </section>;
}
