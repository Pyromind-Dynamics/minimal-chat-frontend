import { useRef, useState, type FormEvent } from 'react';
import { batchSampleRequest, type BatchSampleMode, type BatchSampleSelection } from '../echomindResources';

const inputClass = 'mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm disabled:bg-slate-50';

export function BatchSampleCollection({sourcePath, batchSize, disabled, onStart}: {
  sourcePath: string;
  batchSize: number;
  disabled: boolean;
  onStart: (selection: BatchSampleSelection, requestId: string, mode: BatchSampleMode) => Promise<void>;
}) {
  const [mode, setMode] = useState<BatchSampleMode>('tracer');
  const [sourcePaths, setSourcePaths] = useState<Partial<Record<BatchSampleMode, string>>>({});
  const defaultSource = mode === 'graph' || sourcePath.toLowerCase().endsWith('.jsonl') ? sourcePath : '';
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
    if (mode === 'tracer' && limit % batchSize !== 0) {
      setError(`Tracer 采集条数须为每批 ${batchSize} 条的整数倍。`);
      return;
    }
    const selection = {source_path, limit, offset: firstGroup - 1};
    lastRequest.current = batchSampleRequest(selection, mode, lastRequest.current);
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await onStart(selection, lastRequest.current.id, mode);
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
      <label className="sm:col-span-3">运行方式<select name="mode" value={mode} onChange={event => setMode(event.target.value as BatchSampleMode)} className={inputClass}>
        <option value="tracer">Tracer JSONL采集</option><option value="graph">直接调试Graph</option>
      </select></label>
      <label>采集路径<input name="source_path" required maxLength={4000} value={sourcePaths[mode] ?? defaultSource} onChange={event => setSourcePaths(current => ({...current, [mode]: event.target.value}))} placeholder={mode === 'tracer' ? '/workspace/samples.jsonl' : '/workspace/data'} aria-describedby="batch-source-hint" className={inputClass} /></label>
      <label>采集条数<input name="limit" type="number" min={1} max={1000} step={1} required defaultValue={batchSize} className={inputClass} /></label>
      <label>起始位置（从 1 计）<input name="first_group" type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} required defaultValue={1} className={inputClass} /></label>
    </fieldset>
    <div id="batch-source-hint" className="space-y-1 break-words text-xs text-slate-500">
      {mode === 'tracer' ? <>
        <p>选择单个 JSONL 文件，通过 Tracer 真实采集、封批后运行已发布流程。</p>
        <p>每批 {batchSize} 条，采集条数须为整批的倍数。</p>
        <p>每行示例：<code>{'{"id":"sample-1","system_prompt":"...","user_prompt":"...","images":[],"gt":"..."}'}</code></p>
        <p>images 可选，gt 必填。沿用已发布方案的评测配置，无需填写 Eval。</p>
        <p>Dataset 需能读取含 train.jsonl 的批次目录；原图片目录配方需先由 Agent 适配并调试发布。</p>
      </> : <p>直接从 Storage 准备所选样本并调试 Graph，不经过 Tracer 采集和封批。</p>}
    </div>
    {error && <p role="alert" className="break-words text-xs text-red-700">{error}</p>}
    <button type="submit" disabled={busy || disabled} className="rounded bg-blue-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
      {busy ? '正在提交…' : mode === 'tracer' ? '采集并运行一轮' : '直接运行一轮Graph'}
    </button>
  </form>;
}
