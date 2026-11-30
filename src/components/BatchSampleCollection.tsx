import { useRef, useState, type FormEvent } from 'react';
import type { BatchSampleSelection } from '../echomindResources';

const inputClass = 'mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm disabled:bg-slate-50';

export function BatchSampleCollection({sourcePath, batchSize, disabled, onStart}: {
  sourcePath: string;
  batchSize: number;
  disabled: boolean;
  onStart: (selection: BatchSampleSelection, requestId: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lastRequest = useRef<{params: string; id: string} | null>(null);
  const submitting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || submitting.current) return;
    const data = new FormData(event.currentTarget);
    const source_path = String(data.get('source_path') ?? '').trim();
    const limit = Number(data.get('limit'));
    const firstGroup = Number(data.get('first_group'));
    if (!source_path || !Number.isSafeInteger(firstGroup) || firstGroup < 1
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      setError('请填写采集路径、1 至 1000 的采集条数和有效的起始组。');
      return;
    }
    const selection = {source_path, limit, offset: firstGroup - 1};
    const params = JSON.stringify(selection);
    if (lastRequest.current?.params !== params) lastRequest.current = {params, id: crypto.randomUUID()};
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await onStart(selection, lastRequest.current.id);
      lastRequest.current = null;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <form aria-label="小批量采集" onSubmit={submit} className="mt-2 space-y-2">
    <fieldset disabled={busy || disabled} className="grid gap-2 text-xs text-slate-700 sm:grid-cols-[minmax(0,1fr)_7rem_7rem]">
      <label>采集路径<input name="source_path" required maxLength={4000} defaultValue={sourcePath} className={inputClass} /></label>
      <label>采集条数<input name="limit" type="number" min={1} max={1000} step={1} required defaultValue={batchSize} className={inputClass} /></label>
      <label>第几组开始<input name="first_group" type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} required defaultValue={1} className={inputClass} /></label>
    </fieldset>
    {error && <p role="alert" className="break-words text-xs text-red-700">{error}</p>}
    <button type="submit" disabled={busy || disabled} className="rounded bg-blue-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
      {busy ? '正在提交…' : '采集并运行一轮'}
    </button>
  </form>;
}
