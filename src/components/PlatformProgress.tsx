import { useMemo } from 'react';
import { platformProgress } from '../platformProgress';
import { toAction } from '../productSnapshot';
import { activityTitle } from '../toolActivityPresentation';
import type { ConversationSnapshot } from '../types';
import { ToolDuration } from './ToolDuration';

export function PlatformProgress({ snapshot }: { snapshot: ConversationSnapshot | null }) {
  const groups = useMemo(() => snapshot ? platformProgress(snapshot) : [], [snapshot]);
  if (!snapshot || !groups.length) return null;
  return <div className="my-2 space-y-2">
    {groups.map(({ start, tools, returned }, index) => {
      const delegated = start.name === 'handoff_to_platform';
      const latest = returned ?? tools.at(-1) ?? start;
      const current = !returned && index === groups.length - 1 &&
        (!snapshot.active_run_id || latest.run_id === snapshot.active_run_id);
      const waitingInput = current && (snapshot.status === 'waiting_for_input' ||
        (latest.name === 'ask_user' && latest.status === 'running'));
      const running = current && !waitingInput && snapshot.status === 'running';
      const recent = tools.findLast(t => t.status === 'running') ?? tools.at(-1);
      const failed = tools.filter(t => t.status === 'failed').length;
      const status = returned ? '已回传 Main Agent' : running ? '执行中'
        : waitingInput ? '等待回复'
        : current && snapshot.status === 'paused' ? '已暂停'
        : current && snapshot.status === 'waiting_for_external_task' ? '等待工作流'
        : current && snapshot.status === 'error' ? '执行中断'
        : current && snapshot.status.startsWith('waiting_for_') ? '等待确认'
        : delegated ? '未收到回传' : '平台执行记录';
      const from = Date.parse(start.started_at ?? '');
      const end = Date.parse(latest.completed_at ?? latest.started_at ?? '');
      return <details key={start.item_id} open={running || waitingInput || (current && failed > 0)}
        className="rounded-xl border border-violet-100 bg-white text-sm text-slate-700 shadow-sm">
        <summary className="cursor-pointer px-4 py-3">
          <span className="font-semibold">Platform Agent</span>
          <span className="ml-2 rounded-md bg-violet-50 px-2 py-1 text-xs text-violet-700">{status}</span>
          <span className="ml-2 text-xs text-slate-500">工具调用 {tools.length} 次 · <span className={failed ? 'text-red-700' : ''}>失败 {failed} 次</span></span>
        </summary>
        <div className="px-4 pb-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            {delegated ? 'Main Agent 已交接' : '平台执行记录'}
            {Number.isFinite(end) && <time dateTime={new Date(end).toISOString()}>{new Date(end).toLocaleTimeString()} 更新</time>}
            {Number.isFinite(from) && (running || returned && end >= from) &&
              <ToolDuration intervals={[{ start: from, end: running ? null : end }]} />}
          </div>
          {running && recent && <p className="mt-2 break-words text-xs font-medium text-violet-700">
            {recent.status === 'running' ? '正在执行' : '最近活动'} · {activityTitle(toAction(recent), recent.status === 'running')}
          </p>}
          <ol className="mt-2 max-h-56 overflow-auto border-l border-violet-100 pl-3">
            {tools.map(t => <li className="flex gap-3 py-1 text-xs" key={t.item_id}>
              <span className={t.status === 'failed' ? 'text-red-700' : 'text-slate-500'}>
                {t.status === 'failed' ? '失败' : t.status === 'completed' ? '完成' : waitingInput && t.name === 'ask_user' ? '待回复' : running ? '执行中' : '未结束'}
              </span>
              <span className="min-w-0 flex-1 break-words">{activityTitle(toAction(t), t.status === 'running')}</span>
            </li>)}
          </ol>
          {running && delegated && <p className="mt-2 text-xs text-slate-500">Main Agent 正在等待平台回传结果</p>}
        </div>
      </details>;
    })}
  </div>;
}
