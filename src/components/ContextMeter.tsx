import type { ConversationSnapshot } from '../types';

const tokens = new Intl.NumberFormat('en-US');
export function ContextMeter({ usage }: { usage?: ConversationSnapshot['context_usage'] }) {
  if (!usage || !Number.isSafeInteger(usage.context_window) || usage.context_window <= 0) return null;
  const capacity = tokens.format(usage.context_window);
  const used = usage.tokens;
  const percent = used != null && Number.isSafeInteger(used) && used >= 0
    ? Math.round(100 * used / usage.context_window) : null;
  const label = percent === null ? `上下文窗口 ${capacity} tokens，占用待更新`
    : `上下文已用 ${tokens.format(used!)} / ${capacity} tokens（${percent}%）`;
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs tabular-nums text-slate-600"
    title={label} aria-label={label} role="img">
    <svg aria-hidden="true" className="size-4 -rotate-90" viewBox="0 0 20 20" fill="none" strokeWidth="3">
      <circle cx="10" cy="10" r="8" stroke="currentColor" className="text-slate-200" />
      {percent !== null && <circle cx="10" cy="10" r="8" stroke="currentColor" pathLength="100"
        strokeDasharray={`${Math.min(100, percent)} 100`} className={percent >= 90 ? 'text-amber-600' : 'text-violet-600'} />}
    </svg>
    上下文 {percent === null ? `${capacity} tokens · 占用待更新` : `${tokens.format(used!)} / ${capacity} · ${percent}%`}
  </span>;
}
