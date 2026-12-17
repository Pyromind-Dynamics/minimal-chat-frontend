import { useId, useRef, useState } from 'react';

export function RestartPreparation({ canReuse, busy, onConfirm }: {
  canReuse: boolean;
  busy: boolean;
  onConfirm: (reuse: boolean, commandId: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  const [reuse, setReuse] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const command = useRef<{ id: string; reuse: boolean } | null>(null);
  const reuseBaseline = canReuse && reuse;

  const confirm = async () => {
    if (busy || submitting.current) return;
    submitting.current = true;
    setError(null);
    try {
      if (command.current?.reuse !== reuseBaseline) {
        command.current = {id: crypto.randomUUID(), reuse: reuseBaseline};
      }
      await onConfirm(reuseBaseline, command.current.id);
      dialog.current?.close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      submitting.current = false;
    }
  };

  return <>
    <button type="button" className="rounded border bg-white px-3 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
      disabled={busy} onClick={() => {
        setReuse(false);
        setError(null);
        command.current = null;
        dialog.current?.showModal();
      }}>重新设计 Rubric</button>
    <dialog ref={dialog} aria-labelledby={heading} aria-describedby={description}
      onCancel={event => { if (submitting.current) event.preventDefault(); }}
      className="m-auto w-[min(28rem,92vw)] rounded-xl bg-white p-5 text-sm text-slate-900 shadow-xl backdrop:bg-slate-950/30">
      <h2 id={heading}>重新设计 Rubric</h2>
      <p id={description} className="text-slate-600">当前会话将返回准备阶段，保留原项目、历史方案和执行记录。新评分标准和方案需要重新确认，不会自动启动训练。</p>
      <fieldset disabled={busy} className="my-4 grid gap-2">
        <legend className="mb-2 font-medium">如何处理原基模预测？</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name={heading} checked={!reuseBaseline} onChange={() => setReuse(false)} />
          任务或输出已变，重新评测
        </label>
        <label className="flex items-center gap-2 has-disabled:text-slate-400">
          <input type="radio" name={heading} disabled={!canReuse} checked={reuseBaseline} onChange={() => setReuse(true)} />
          仅调整评分，复用基模预测
        </label>
        <span className="pl-5 text-xs text-slate-500">{canReuse
          ? '仅在基模、输入和预期输出均未改变时复用。原评分不会沿用。'
          : '原基模预测未完成，暂时无法复用。'}</span>
      </fieldset>
      {error && <p role="alert" className="break-words text-red-700">{error}</p>}
      <footer className="flex justify-end gap-2">
        <button type="button" disabled={busy} className="rounded border px-3 py-2 disabled:opacity-50"
          onClick={() => dialog.current?.close()}>取消</button>
        <button type="button" disabled={busy} className="rounded bg-blue-600 px-3 py-2 text-white disabled:opacity-50"
          onClick={() => void confirm()}>{busy ? '正在返回…' : '返回准备阶段'}</button>
      </footer>
    </dialog>
  </>;
}
