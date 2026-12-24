import { useState } from 'react';
import type { RequestOptions } from '../api';
import { refreshStorageBinding, saveStorageBinding, storageBinding, type StorageBinding } from '../echomindOperations';

type BindingProps = {projectId: string; requestOptions: RequestOptions};

function bindingIssue(message?: string | null) {
  if (!message || /正在准备|正在启动|首次 Tracer JSONL 采集/.test(message)) return false;
  return /Storage (?:Sandbox|binding|provisioning|mount|requires the explicitly bound|unavailable)|bound Sandbox|Sandbox must mount|explicitly bind a Sandbox/i.test(message)
    || /(?:后台\s*Storage|Storage\s*沙箱|绑定沙箱及挂载权限|多个同名项目沙箱)/i.test(message);
}

export function ProjectStorageBinding({issue, ...props}: BindingProps & {issue?: string | null}) {
  return bindingIssue(issue) ? <StorageRepair key={props.projectId + issue} {...props} /> : null;
}

function StorageRepair({projectId, requestOptions}: BindingProps) {
  const [binding, setBinding] = useState<StorageBinding | null>();
  const [editedId, setEditedId] = useState<string | null>(null);
  const sandboxId = editedId ?? binding?.config.sandbox_id ?? '';
  const [busy, setBusy] = useState(false);
  const [repaired, setRepaired] = useState(false);
  const [error, setError] = useState('');

  async function check(action: 'read' | 'refresh' | 'bind') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const next = action === 'read' ? await storageBinding(projectId, requestOptions)
        : action === 'refresh' ? await refreshStorageBinding(projectId, requestOptions)
          : await saveStorageBinding(projectId, sandboxId.trim(), requestOptions);
      setBinding(next);
      setEditedId(null);
      setRepaired(action !== 'read' && next?.status === 'ready');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  }

  if (repaired) return <p role="status" className="mt-2 text-xs text-emerald-800">存储连接已验证，请继续原操作。</p>;
  const button = 'rounded border px-3 py-1.5 disabled:opacity-40';
  return <div className="mt-2 space-y-2 text-xs">
    {binding === undefined
      ? <button type="button" className={button} disabled={busy} onClick={() => void check('read')}>检查存储绑定</button>
      : <>
        {binding && <div className="flex flex-wrap items-center gap-2">
          <span>{binding.cluster} · {binding.config.sandbox_id} · {binding.config.mount_root}</span>
          <button type="button" className={button} disabled={busy} onClick={() => void check('refresh')}>重新验证</button>
        </div>}
        <p className="text-slate-600">{binding ? '可先恢复原沙箱，再重新验证。' : 'Tracer 采集会自动准备存储。'}
          需要手动绑定时，请选择本账号在项目集群中运行的 CUSTOM 沙箱，确保 /workspace 可读写。</p>
        <div className="flex flex-wrap items-center gap-2">
          <label>Sandbox ID <input value={sandboxId} disabled={busy} onChange={event => setEditedId(event.target.value)}
            placeholder="sb-…" className="ml-2 rounded border p-2 font-mono" /></label>
          <button type="button" className={button} disabled={busy || !sandboxId.trim()} onClick={() => void check('bind')}>验证并绑定</button>
        </div>
      </>}
    {(error || binding?.last_error) && <p role="alert" className="text-red-700">{error || binding?.last_error}</p>}
    {busy && <p role="status" className="text-slate-600">正在检查存储连接…</p>}
  </div>;
}
