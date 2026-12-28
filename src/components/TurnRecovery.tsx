import { useEffect, useState } from 'react';
import type { ConversationSnapshot } from '../types';

const reasons: Record<string, string> = {
  runner_exit: '执行进程已断开', model_transient: '模型服务暂不可用',
  submission_unknown: '工具执行结果尚未确认，已暂停重复提交',
  exhausted: '自动重试次数已用完，请核实上次执行结果',
  authorization: '请重新登录原账号', history_missing: '缺少原始上下文',
  environment: '正在等待执行环境恢复', workspace_changed: '原工作区无法确认',
  scope_changed: '计划或执行范围发生变化', pending_input: '有消息尚未确认送达',
  workflow_unverified: '请确认工作流版本', suspended: '等待用户确认',
  dispatch_uncertain: '正在核对上一次请求', pump_failed: '事件同步中断',
};

interface Props {
  snapshot: ConversationSnapshot;
  refresh: () => Promise<number>;
  submit: (action: Record<string, unknown>) => Promise<unknown>;
}

export function TurnRecovery({ snapshot, refresh, submit }: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const record = snapshot.recovery;
  const phase = record?.phase;
  useEffect(() => {
    if (!phase || snapshot.capabilities.read_only) return;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (busy || document.hidden) return;
      busy = true;
      try { await refresh(); } catch { /* The event stream handles reconnection. */ }
      finally { busy = false; }
    }, phase === 'blocked' ? 15000 : 3000);
    return () => window.clearInterval(timer);
  }, [phase, snapshot.capabilities.read_only, refresh]);
  if (!record) return null;
  const act = async (action: string) => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await submit({ action, command_id: crypto.randomUUID(), recovery_id: record.recovery_id, revision: record.revision });
    } catch (e) { setError(String(e)); }
    finally {
      await refresh().catch(() => setError('状态尚未同步，请稍后刷新。'));
      setPending(false);
    }
  };
  const label = ({ waiting: '等待恢复', authorization: '等待授权', checking: '核对中',
    executing: '已接续执行', dispatching: '正在恢复', blocked: '恢复已暂停' } as Record<string,string>)[record.phase];
  return <div className="flex w-full flex-wrap items-center gap-2 rounded-md bg-blue-50 px-3 py-2 text-xs text-slate-700" role="status">
    <strong>{label || '恢复中'}</strong>
    <span>{record.step} · 已尝试 {record.attempt} 次</span>
    {record.phase !== 'executing' && <span>{reasons[record.reason_code] || '正在核对上次执行结果'}</span>}
    {record.next_retry_at && <span>下次检查 {new Date(record.next_retry_at).toLocaleTimeString()}</span>}
    {!snapshot.capabilities.read_only && record.actions.map(action =>
      <button key={action} type="button" className="rounded border bg-white px-2 py-1 disabled:opacity-50"
        disabled={pending} onClick={() => void act(action)}>{action === 'stop' ? '停止恢复' : '重新核对'}</button>)}
    {error && <span role="alert" className="text-red-700">{error}</span>}
  </div>;
}
