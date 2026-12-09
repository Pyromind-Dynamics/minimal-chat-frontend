import type { ConversationSummary } from './types';

type ActivityDates = { last_message_at?: string | null; created_at?: string | null };

function activityTime(value?: string | null) {
  const time = Date.parse(value ?? '');
  return Number.isFinite(time) ? time : -Infinity;
}

export function conversationActivityAt(item: ActivityDates) {
  if (activityTime(item.last_message_at) !== -Infinity) return item.last_message_at;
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

export function conversationToRestore(conversations: ConversationSummary[], savedId: string | null) {
  return conversations.find(item => item.conversation_id === savedId)
    ?? conversations.toSorted(newestActivityFirst)[0];
}
