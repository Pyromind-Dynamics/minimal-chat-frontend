import { useEffect, useRef, useState } from 'react';
import type { RequestOptions } from '../api';
import type { CleanupPreview, LifecycleKind, ProductClient } from '../productClient';
import { cleanupErrorMessage } from '../apiError';

export interface LifecycleControl {
  client: ProductClient;
  conversationId: string;
  options: RequestOptions;
  onDone: () => void;
}

export function CleanupDetails({ preview }: { preview: Partial<CleanupPreview> }) {
  return <>
    {([['将删除其中的目录', preview.delete_paths], ['受保护，保留', preview.retained_paths],
      ['归属未确认，保留', preview.unknown_paths]] as const).map(([label, paths]) =>
      !!paths?.length && <details key={label} className="my-1">
        <summary className="cursor-pointer">{label} · {paths.length} 项</summary>
        <ul className="max-h-32 overflow-auto break-all">{paths.map(path => <li key={path}>{path}</li>)}</ul>
      </details>)}
    {preview.blocked && <p role="alert" className="text-amber-700">{preview.blocked}</p>}
  </>;
}

export function RoundMenu({ label, onHistory, onDelete }: {
  label: string; onHistory?: () => void; onDelete?: () => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const element = menu.current;
    if (!element) return;
    const closeOutside = (event: MouseEvent) => {
      if (element.open && !event.composedPath().includes(element)) element.open = false;
    };
    document.addEventListener('click', closeOutside, true);
    return () => document.removeEventListener('click', closeOutside, true);
  }, []);
  const close = () => {
    menu.current?.removeAttribute('open');
    menu.current?.querySelector('summary')?.focus();
  };
  return <details ref={menu} className="relative text-xs" onKeyDown={event => {
    if (event.key === 'Escape' && event.currentTarget.open) close();
  }}>
    <summary aria-label={label + '更多操作'} className="cursor-pointer list-none rounded border px-2 py-1">更多 ⋯</summary>
    <div className="absolute right-0 top-full z-20 mt-1 grid whitespace-nowrap rounded border bg-white shadow">
      {onHistory && <button type="button" className="px-3 py-2 text-left hover:bg-slate-50"
        aria-haspopup="dialog" onClick={() => { close(); onHistory(); }}>计划修订历史</button>}
      {onDelete && <button type="button" className="px-3 py-2 text-left text-red-700 hover:bg-slate-50"
        aria-haspopup="dialog" onClick={() => { close(); onDelete(); }}>删除本轮数据</button>}
    </div>
  </details>;
}

export function LifecycleAction({ control, kind, target, label, onHistory }: {
  control: LifecycleControl; kind: LifecycleKind; target: string; label: string; onHistory?: () => void;
}) {
  const [preview, setPreview] = useState<CleanupPreview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const offline = kind === 'offline';

  const request = async (apply: boolean) => {
    if (busy || (apply && (!preview?.confirmation || preview.blocked))) return;
    setBusy(true);
    setError('');
    if (!apply) setPreview(undefined);
    try {
      const result = await control.client.lifecycle(control.conversationId, kind, target, control.options,
        apply ? preview?.confirmation : undefined);
      if (apply) {
        dialog.current?.close();
        control.onDone();
      } else setPreview(result);
    } catch (failure) {
      setPreview(undefined);
      setError(cleanupErrorMessage(failure));
    } finally { setBusy(false); }
  };
  const open = () => {
    dialog.current?.showModal();
    void request(false);
  };
  return <>
    {offline ? <button type="button" onClick={open} className="rounded border px-2 py-1 text-xs">下线项目</button>
      : <RoundMenu label={label} onHistory={onHistory} onDelete={open} />}
    <dialog ref={dialog} className="echomind-delete-dialog text-left" aria-label={label}
      onCancel={e => { if (busy) e.preventDefault(); }}>
      <h2>{offline ? '确认下线项目' : '删除' + label + '数据'}</h2>
      {offline ? <p>停止接收新批次，释放项目独占的推理和采集资源，保留项目、历史轮次和已采纳模型。未归档的采集数据可能丢失。</p>
        : <p>删除本轮执行记录和专属目录。目录内所有文件会一起删除，其他轮次对它们的引用将失效。保留会话、其他轮次和已采纳模型。此操作无法撤销。</p>}
      {busy && <p role="status">{preview ? '正在处理…' : '正在核对清理范围…'}</p>}
      {preview && <div className="mt-3 rounded bg-slate-50 p-3 text-xs text-slate-700">
        {offline ? <p>{preview.online ? '已上线' : '未上线'} · 关联常驻资源 {preview.resources.length} 个。{preview.blocked}</p>
          : <CleanupDetails preview={preview} />}
      </div>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
        {error ? <button type="button" disabled={busy} onClick={() => void request(false)}>重新预览</button>
          : <button type="button" disabled={busy || !preview?.confirmation || !!preview.blocked} onClick={() => void request(true)}>
            {offline ? '确认下线' : '确认删除'}</button>}
      </footer>
    </dialog>
  </>;
}
