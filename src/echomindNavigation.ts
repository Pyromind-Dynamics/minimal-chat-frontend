import type { ConversationSummary } from './types';

type ActivityDates = { updated_at?: string | null; created_at?: string | null };

function activityTime(value?: string | null) {
  const time = Date.parse(value ?? '');
  return Number.isFinite(time) ? time : -Infinity;
}

export function conversationActivityAt(item: ActivityDates) {
  if (activityTime(item.updated_at) !== -Infinity) return item.updated_at;
  return item.created_at;
}

export function latestActivityAt(first?: string | null, second?: string | null) {
  return (activityTime(first) >= activityTime(second) ? first : second) ?? null;
}

export function newestActivityFirst(a: ActivityDates, b: ActivityDates) {
  const first = activityTime(conversationActivityAt(a));
  const second = activityTime(conversationActivityAt(b));
  return first === second ? 0 : second - first;
}

export function compactConversationId(id: string) {
  return id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-7)}` : id;
}

export function conversationToRestore(conversations: ConversationSummary[], savedId: string | null) {
  return conversations.find(item => item.conversation_id === savedId)
    ?? conversations.toSorted(newestActivityFirst)[0];
}
