import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { elapsedMs, formatDuration, type ToolInterval } from '../toolDuration';

// An archived group can contain an interrupted call without a terminal event.
const LiveToolTiming = createContext(true);

export function ToolTimingScope({ running, children }: { running: boolean; children: ReactNode }) {
  return <LiveToolTiming.Provider value={running}>{children}</LiveToolTiming.Provider>;
}

export function ToolDuration({ intervals, group = false, turn = false, agent = false }: {
  intervals: (ToolInterval | null)[];
  group?: boolean;
  turn?: boolean;
  agent?: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const active = useContext(LiveToolTiming) || turn;
  const pending = intervals.some(interval => interval?.end === null);
  const live = active && pending && !intervals.includes(null);
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  if (!intervals.length) return null;
  const duration = pending && !active ? null : elapsedMs(intervals, now);
  const label = turn ? '本轮耗时' : agent ? '子任务耗时' : group ? '工具总耗时' : '执行耗时';
  const formatted = formatDuration(duration);
  const value = turn ? formatted.replace(' h ', ' 小时 ').replace(' m ', ' 分 ').replace(/ s$/, ' 秒') : formatted;
  return <span className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-normal tabular-nums text-slate-500"
    aria-label={`${label} ${value}`}
    title={duration === null ? '缺少完整的起止时间' : turn ? '平台执行耗时，已扣除工作流运行和等待回调的时间' : agent ? label : group ? '工具总耗时，重叠区间只计一次' : label}>
    {group && <svg aria-hidden="true" className="size-3.5" viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <circle cx="8" cy="8" r="6.25" /><path d="M8 4.5V8l2.5 1.5" />
    </svg>}
    {turn && '本轮耗时 '}{value}
  </span>;
}
