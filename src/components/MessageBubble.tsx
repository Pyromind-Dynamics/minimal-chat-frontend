import type { MessageEvent, UserInputExchange } from '../types';
import { ContentList } from './ContentList';

const messageTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

interface MessageBubbleProps {
  event: MessageEvent;
}

export function MessageBubble({ event }: MessageBubbleProps) {
  if (event.user_input_exchange?.length) {
    return <UserInputHistoryCard exchanges={event.user_input_exchange} />;
  }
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
