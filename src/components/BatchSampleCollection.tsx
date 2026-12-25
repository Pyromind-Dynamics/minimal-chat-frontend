import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { RequestOptions } from '../api';
import { batchSampleRequest, previewBatchSampleRun, type BatchSampleMode, type BatchSampleSelection } from '../echomindResources';
import { trainingPlanSummary, type TrainingPlan, type TrainingStrategy } from '../echomindRuntime';

const inputClass = 'mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm disabled:bg-slate-50';

export function BatchTrainingEstimate({plan, batches}: {plan: TrainingPlan; batches: number}) {
  return <>
    <p className="font-medium">{batches > 1 ? '每批预估' : '本次预估'} · {trainingPlanSummary(plan)}</p>
    {batches > 1 && <p>共 {batches} 批{plan.steps != null && `，预计训练 ${batches * plan.steps} 步`}
      {plan.checkpoints != null && `，评测 ${batches * plan.checkpoints} 个 checkpoint`}。</p>}
    {plan.training_strategy === 'published' && plan.steps != null && plan.save_steps != null && plan.steps < plan.save_steps &&
      <p className="text-amber-800">单轮步数未达到保存间隔。预估按训练结束时保存 1 个 checkpoint 计算，实际评测以训练器保存的结果为准。</p>}
  </>;
}

export function BatchSampleCollection({projectId, requestOptions, sourcePath, batchSize, directTraining, disabled, onStart, onFailure, tracerBlock}: {
  projectId: string;
  requestOptions: RequestOptions;
  directTraining?: boolean;
  sourcePath: string;
  batchSize: number;
  disabled: boolean;
  tracerBlock?: string;
  onFailure?: (message: string) => void;
  onStart: (selection: BatchSampleSelection, requestId: string, mode: BatchSampleMode) => Promise<void>;
}) {
  const [mode, setMode] = useState<BatchSampleMode>('graph');
  const blocked = mode === 'tracer' && !!tracerBlock;
  const [strategy, setStrategy] = useState<TrainingStrategy>('quick');
  const [limitInputs, setLimitInputs] = useState<Record<string, string | undefined>>({});
  const [recommendations, setRecommendations] = useState<Partial<Record<TrainingStrategy, number | null>>>({});
  const recommended = recommendations[strategy];
  const maxGraph = strategy === 'quick' ? 1000 : Math.max(1000, recommended ?? 0);
  const maxLimit = Math.min(10000, mode === 'tracer' ? Math.max(1000, batchSize) : maxGraph);
  const graphDefault = recommended ?? (strategy === 'quick' ? 1 : Math.min(batchSize, maxLimit));
  const limitKey = `${strategy}:${mode}`;
  const limitValue = limitInputs[limitKey] ?? (mode === 'tracer' ? batchSize : graphDefault);
  const limit = Number(limitValue);
  const sampleCount = mode === 'tracer' ? batchSize : limit;
  const batches = mode === 'tracer' ? limit / batchSize : 1;
  const validLimit = Number.isSafeInteger(limit) && limit > 0 && limit <= maxLimit;
  const validCount = Number.isSafeInteger(sampleCount) && sampleCount > 0 && sampleCount <= 10000;
  const [estimate, setEstimate] = useState<{key: string; plan?: TrainingPlan; error?: string}>();
  const [retry, setRetry] = useState(0);
  const previewKey = `${projectId}:${limitKey}:${sampleCount}:${retry}`;
  const preview = estimate?.key === previewKey ? estimate : undefined;
  useEffect(() => {
    if (!validCount) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void previewBatchSampleRun(projectId, sampleCount, strategy, requestOptions, controller.signal)
        .then(plan => {
          if (controller.signal.aborted) return;
          setRecommendations(current => ({...current, [strategy]: plan.recommended_sample_count}));
          setEstimate({key: previewKey, plan});
        }).catch(failure => {
          if (!controller.signal.aborted) {
            const message = failure instanceof Error ? failure.message : String(failure);
            setEstimate({key: previewKey, error: message.replace(/^Request failed: 422 /, '')});
          }
        });
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [projectId, sampleCount, validCount, strategy, requestOptions, previewKey]);

  const plan = preview?.plan;
  const awaitingPlan = !preview || (strategy === 'quick' && plan?.training_strategy !== strategy);
  const [sourcePaths, setSourcePaths] = useState<Partial<Record<BatchSampleMode, string>>>({});
  const defaultSource = mode === 'graph' || sourcePath.toLowerCase().endsWith('.jsonl') ? sourcePath : '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lastRequest = useRef<{params: string; id: string} | null>(null);
  const submitting = useRef(false);

  function changeStrategy(next: TrainingStrategy) {
    setStrategy(next);
    setMode(next === 'quick' ? 'graph' : 'tracer');
    setError('');
  }

  function useRecommendedCount() {
    setLimitInputs(current => ({...current, [`${strategy}:graph`]: undefined}));
    setMode('graph');
    setError('');
  }

  function editSource(path: string) {
    setSourcePaths(current => path.trim().toLowerCase().endsWith('.jsonl')
      ? {graph: path, tracer: path} : {...current, [mode]: path});
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || blocked || submitting.current || awaitingPlan) return;
    const data = new FormData(event.currentTarget);
    const source_path = String(data.get('source_path') ?? '').trim();
    const firstGroup = Number(data.get('first_group'));
    if (!source_path || !Number.isSafeInteger(firstGroup) || firstGroup < 1 || !validLimit) {
      setError(`请填写采集路径、1 至 ${maxLimit} 的采集条数和有效的起始位置。`);
      return;
    }
    if (!Number.isInteger(batches)) {
      setError(`Tracer 采集条数须为每批 ${batchSize} 条的整数倍。`);
      return;
    }
    if (directTraining && !source_path.toLowerCase().endsWith('.jsonl')) {
      setError('请填写本轮带标注的 JSONL 文件路径。');
      return;
    }
    const selection = {source_path, limit, offset: firstGroup - 1, training_strategy: strategy};
    lastRequest.current = batchSampleRequest(selection, mode, lastRequest.current);
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await onStart(selection, lastRequest.current.id, mode);
      lastRequest.current = null;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (onFailure) onFailure(message);
      else setError(message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <form aria-label="小批量采集" onSubmit={submit} className="mt-2 space-y-2">
    <fieldset disabled={busy} className="grid gap-2 text-xs text-slate-700 sm:grid-cols-[minmax(0,1fr)_7rem_7rem]">
      <div className="grid gap-2 sm:col-span-3 sm:grid-cols-2">
        <label>训练策略<select name="training_strategy" value={strategy} onChange={event => changeStrategy(event.target.value as TrainingStrategy)} className={inputClass}>
          <option value="quick">快速验收（推荐）</option><option value="published">完整复现发布配置</option>
        </select></label>
        <label>运行方式<select name="mode" value={mode} onChange={event => { setMode(event.target.value as BatchSampleMode); setError(''); }} className={inputClass}>
          <option value="tracer" title={tracerBlock}>Tracer JSONL采集</option><option value="graph">直接运行已发布流程（跳过采集）</option>
        </select></label>
      </div>
      <label>采集路径<input name="source_path" required maxLength={4000} value={sourcePaths[mode] ?? defaultSource} onChange={event => editSource(event.target.value)} placeholder={mode === 'tracer' || directTraining ? '/workspace/samples.jsonl' : '/workspace/data'} aria-describedby="batch-source-hint" className={inputClass} /></label>
      <label>采集条数<input name="limit" type="number" min={1} max={maxLimit} step={1} required value={limitValue} onChange={event => setLimitInputs(current => ({...current, [limitKey]: event.target.value}))} className={inputClass} /></label>
      <label>起始位置（从 1 计）<input name="first_group" type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} required defaultValue={1} className={inputClass} /></label>
    </fieldset>
    <div aria-live="polite" className="space-y-1 rounded bg-slate-50 p-2 text-xs text-slate-700">
      {!validCount || !validLimit ? <p>请填写 1 至 {maxLimit} 的采集条数。</p>
        : !Number.isInteger(batches) ? <p>Tracer 采集条数须为每批 {batchSize} 条的整数倍。</p>
        : preview?.error ? <p className="break-words text-amber-800">无法预估训练量。{preview.error}
          <button type="button" className="ml-2 text-blue-700" onClick={() => setRetry(value => value + 1)}>重试</button></p>
        : plan ? <BatchTrainingEstimate plan={plan} batches={batches} />
        : <p>正在预估训练量…</p>}
      {recommended != null && <p>{strategy === 'quick'
        ? `建议每轮 ${recommended} 条，目标是完成 1 个有效训练步。`
        : `建议每轮至少 ${recommended} 条，目标是达到发布版的首个保存间隔。`}
        {plan?.filtered && '筛选可能减少实际训练条数。'}</p>}
      {mode === 'tracer' && recommended != null && recommended !== batchSize &&
        <p className="text-amber-800">当前 Tracer 每 {batchSize} 条封批，各批独立训练，步数不跨批累加。
          <button type="button" disabled={busy} className="ml-2 font-medium text-blue-700 underline"
            onClick={useRecommendedCount}>改为直接运行 {recommended} 条</button></p>}
      {strategy === 'quick'
        ? <p>训练数据最多遍历一次，仅保存并评测末步 checkpoint。验收模型不能上线。</p>
        : <p>每批独立启动一轮训练，按发布版参数计算步数，评测实际保存的 checkpoint。</p>}
    </div>
    <div id="batch-source-hint" className="space-y-1 break-words text-xs text-slate-500">
      {mode === 'tracer' ? <>
        <p>选择单个 JSONL 文件，通过 Tracer 真实采集、封批后运行已发布流程。</p>
        <p>每批 {batchSize} 条，采集条数须为整批的倍数。</p>
        <p>每行示例：<code>{'{"id":"sample-1","system_prompt":"...","user_prompt":"...","images":["images/1.png"],"gt":"..."}'}</code></p>
        {!directTraining && <>
          <p>images 可选，gt 必填。沿用已发布方案的评测配置，无需填写 Eval。</p>
          <p>Dataset 需能读取含 train.jsonl 的批次目录；原图片目录配方需先由 Agent 适配并调试发布。</p>
        </>}
      </> : <p>从 Storage 读取样本，跳过 Tracer 采集和封批，运行当前发布版本。</p>}
      {directTraining && <p>请填写本轮带标注的 JSONL 文件，字段应与研发训练输入一致。Train 直接读取所选批次，Eval 沿用固定验证集。</p>}
    </div>
    {blocked && <p role="status" className="text-xs text-amber-800">{tracerBlock}</p>}
    {error && <p role="alert" className="break-words text-xs text-red-700">{error}</p>}
    <button type="submit" disabled={busy || disabled || blocked || awaitingPlan || !validCount || !validLimit || !Number.isInteger(batches)} className="rounded bg-blue-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
      {busy ? '正在提交…' : mode === 'graph' ? '运行一次已发布流程'
        : validLimit && Number.isInteger(batches) && batches > 1 ? `采集并运行 ${batches} 轮` : '采集并运行一轮'}
    </button>
  </form>;
}
