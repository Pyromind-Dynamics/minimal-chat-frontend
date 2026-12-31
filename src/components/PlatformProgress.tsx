import { useMemo, useState } from 'react';
import type { RequestOptions } from '../api';
import { platformProgress, type Delegation } from '../platformProgress';
import { toAction, toObservation } from '../productSnapshot';
import { activityTitle } from '../toolActivityPresentation';
import { toolInterval } from '../toolDuration';
import type { ConversationSnapshot } from '../types';
import { PlatformSummary } from './ActivityDisclosure';
import { ToolCallBlock } from './ToolCallBlock';
import { ToolDuration, ToolTimingScope } from './ToolDuration';

export function PlatformProgress({ snapshot, options }: { snapshot: ConversationSnapshot | null; options: RequestOptions }) {
  const groups = useMemo(() => snapshot ? platformProgress(snapshot) : [], [snapshot]);
  if (!snapshot || !groups.length) return null;
  return <div className="my-2 space-y-2">
    {groups.map((group, index) => <DelegationCard key={snapshot.conversation_id + ':' + group.start.item_id}
      group={group} index={index} last={index === groups.length - 1} snapshot={snapshot} options={options} />)}
  </div>;
}

function DelegationCard({ group: { start, tools, returned }, index, last, snapshot, options }: {
  group: Delegation; index: number; last: boolean; snapshot: ConversationSnapshot; options: RequestOptions;
}) {
  const delegated = start.name === 'handoff_to_platform';
  const latest = returned ?? tools.at(-1) ?? start;
  const current = !returned && last &&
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
  // Preserve the reader's choice through callbacks and handoff. Avoid creating
  // tool components or fetching deferred results for folded history.
  const [open, setOpen] = useState(false);
  const [onlyFailed, setOnlyFailed] = useState(false);
  const filtered = onlyFailed && failed > 0;
  const calls = filtered ? tools.filter(t => t.status === 'failed') : tools;
  const updated = Date.parse(latest.completed_at ?? latest.started_at ?? '');
  return <ToolTimingScope running={running}>
    <details open={open} data-platform-progress data-platform-card className="group/platform text-sm text-slate-700">
      <PlatformSummary number={index + 1} status={status} count={tools.length} failed={failed}
        onToggle={() => setOpen(v => !v)} succeeded={tools.length > 0 && tools.every(t => t.status === 'completed')}
        duration={tools.length > 0 && <ToolDuration group intervals={tools.map(t => toolInterval(t.started_at ?? '', toObservation(t)))} />}
        preview={recent && (running || waitingInput)
          ? (recent.status === 'running' ? '正在执行' : '最近活动') + ' · ' + activityTitle(toAction(recent), recent.status === 'running')
          : undefined} />
      {open && <div className="platform-body">
        <div className="flex flex-wrap items-center gap-2 py-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-800">工具调用</span>
          {Number.isFinite(updated) && <time dateTime={new Date(updated).toISOString()}>{new Date(updated).toLocaleTimeString()} 更新</time>}
          {failed > 0 && <button type="button" aria-pressed={filtered} onClick={() => setOnlyFailed(v => !v)}
            className="ml-auto cursor-pointer rounded px-1 py-0.5 text-violet-700 hover:bg-violet-50">{filtered ? '查看全部' : '只看失败'}</button>}
        </div>
        {calls.length ? <div role="region" aria-label={`Platform Agent 第 ${index + 1} 次工具活动`} tabIndex={0}
          className="max-h-[min(22rem,45dvh)] divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200">
          {calls.map(t => {
            const action = toAction(t);
            if (t.output_deferred) action.deferredOutputConversationId = snapshot.conversation_id;
            return <ToolCallBlock key={t.item_id} action={action} observation={toObservation(t)}
              compact requestOptions={options} />;
          })}
        </div> : <p className="py-2 text-xs text-slate-500">暂无工具调用</p>}
        <div className="mt-2 flex items-center gap-2 text-xs text-slate-500">
          {returned ? 'Main Agent 已接收结果' : running && delegated ? 'Main Agent 正在等待平台回传结果'
            : delegated ? 'Main Agent 已交接' : '平台执行记录'}
          <button type="button" className="ml-auto cursor-pointer rounded px-1 py-0.5 text-violet-700 hover:bg-violet-50"
            onClick={() => setOpen(false)}>收起详情</button>
        </div>
      </div>}
    </details>
  </ToolTimingScope>;
}
