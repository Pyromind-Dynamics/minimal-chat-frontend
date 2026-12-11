import type { Ref } from 'react';
import type { ProjectRuntimeSlot } from '../echomindResources';
import type { PublishedGraph } from '../echomindRuntime';
import {
  candidateLabel, deployable, deploymentStatusLabel, formatModelMetric, modelSwitchReady, sameServingModel,
  type DeploymentRecord, type ModelEvaluationRecord,
} from '../echomindOperations';

export type ModelSwitchChoice = {candidate_id: string} | {rollback_deployment_id: string};

const BUTTON = 'rounded border bg-white px-3 py-1.5 text-xs disabled:opacity-40';
const PRIMARY = 'rounded bg-blue-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40';

interface Props {
  sectionRef: Ref<HTMLElement>;
  publication: Pick<PublishedGraph, 'publication_mode' | 'release_id' | 'nodes'> | null;
  slot: ProjectRuntimeSlot | null;
  candidates: ModelEvaluationRecord[];
  history: DeploymentRecord[];
  currentDeployment?: DeploymentRecord;
  activeDeployment?: DeploymentRecord;
  choice: ModelSwitchChoice | null;
  busy: boolean;
  loading: boolean;
  readError: string;
  actionError?: string;
  onChoose: (choice: ModelSwitchChoice | null) => void;
  onConfirm: () => void;
}

export function ProjectModelSwitch({
  sectionRef, publication, slot, candidates, history, currentDeployment, activeDeployment,
  choice, busy, loading, readError, actionError, onChoose, onConfirm,
}: Props) {
  const serving = slot?.serving_inference;
  const uri = serving?.model_uri;
  const selectedId = choice && 'candidate_id' in choice ? choice.candidate_id : '';
  const deployableCandidates = candidates.filter(deployable);
  const selectedCandidate = deployableCandidates.find(item => item.candidate_id === selectedId);
  const rollback = choice && 'rollback_deployment_id' in choice
    && currentDeployment?.deployment_id === choice.rollback_deployment_id ? currentDeployment : undefined;
  const ready = modelSwitchReady(slot);
  const disabled = busy || !!activeDeployment || !!readError || !ready;
  const canConfirm = !!rollback || (!!selectedCandidate && !sameServingModel(uri, selectedCandidate.deployment_model_uri));
  const trainingBinding = publication?.nodes.find(node => node.type === 'train')?.inputs.base_model?.binding;
  const followsServing = trainingBinding?.kind === 'runtime_slot' && trainingBinding.name === 'serving_model';
  const releaseActive = publication?.publication_mode === 'production' && publication.release_id === slot?.active_release_id;
  const fixedModel = trainingBinding?.kind === 'literal' && typeof trainingBinding.value === 'string' ? trainingBinding.value : null;

  return <section ref={sectionRef} tabIndex={-1} aria-label="模型切换" className="min-w-0 rounded-lg border bg-white p-4 xl:col-span-2">
    <h3 className="text-sm font-semibold">模型切换</h3>
    <dl className="mt-3 space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-xs">
      <div><dt className="font-semibold">当前 Inference 模型</dt>
        <dd className="mt-1 break-all font-mono text-slate-700">{uri ?? (loading ? '正在读取…' : slot ? '尚未记录当前模型' : '暂时无法读取当前模型')}</dd>
        {serving?.resource_id && <dd className="mt-1 break-all text-slate-600">Inference 实例 {serving.resource_id}</dd>}
        {currentDeployment && <dd className="mt-1 text-emerald-700">
          {currentDeployment.request?.rollback_deployment_id ? '回滚已通过 Tracer 转发验证' : '部署已通过 Tracer 转发验证'}
        </dd>}
      </div>
      <div><dt className="font-semibold">下一轮 Train 基模</dt>
        {followsServing && releaseActive ? <dd className="mt-1 text-slate-600">
          <span className="break-all font-mono">{ready && uri ? uri : '等待线上模型就绪'}</span>
          <p className="mt-1">当前发布版本已绑定线上模型。切换或回滚通过 Tracer 转发验证后，新开轮次采用更新后的模型。已有轮次保留其训练起点。</p>
        </dd> : followsServing ? <dd className="mt-1 text-slate-600">发布版本已配置线上模型绑定，等待运行资源绑定到该版本。</dd>
          : publication ? <dd className="mt-1 text-slate-600">
            {fixedModel && <span className="break-all font-mono">{fixedModel}</span>}
            <p className={fixedModel ? 'mt-1' : undefined}>当前发布版本沿用其 Train 基模配置。模型切换更新 Inference。</p>
          </dd> : <dd className="mt-1 text-slate-600">等待正式发布。</dd>}
      </div>
    </dl>
    {readError && <p role="alert" className="mt-2 text-xs text-red-700">{readError}</p>}
    {!loading && !readError && !ready && <p role="status" className="mt-2 text-xs text-slate-600">
      等待运行资源就绪后可确认切换。{slot?.error && <span>{slot.error}</span>}
    </p>}
    <div className="mt-4 space-y-2">
      <label className="block text-xs font-semibold" htmlFor="model-switch-candidate">选择已评测 checkpoint</label>
      <select id="model-switch-candidate" className="w-full rounded border bg-white px-2 py-1.5 text-xs disabled:opacity-50"
        value={selectedCandidate ? selectedId : ''} disabled={disabled || !deployableCandidates.length}
        onChange={event => onChoose(event.target.value ? {candidate_id: event.target.value} : null)}>
        <option value="">请选择模型</option>
        {deployableCandidates.map(candidate => {
          const current = sameServingModel(uri, candidate.deployment_model_uri);
          return <option key={candidate.candidate_id} value={candidate.candidate_id} disabled={current}>
            {candidateLabel(candidate)} · {candidate.candidate_id.slice(0, 8)}{current ? ' · 当前 Inference' : ''}
          </option>;
        })}
      </select>
      {!loading && !deployableCandidates.length && <p className="text-xs text-slate-500">暂无评测完成且产物完整的生产 checkpoint。</p>}
      {selectedCandidate && <div className="space-y-1 rounded border border-blue-100 bg-blue-50 p-3 text-xs">
        <p className="font-semibold">{candidateLabel(selectedCandidate)}</p>
        <p className="break-all text-slate-700">{selectedCandidate.deployment_model_uri}</p>
        <p className="break-all text-slate-600">候选 {selectedCandidate.candidate_id} · 执行 {selectedCandidate.run_id}</p>
        <dl className="flex flex-wrap gap-x-4 gap-y-1">{Object.entries(selectedCandidate.metrics).map(([name, value]) =>
          <div key={name}><dt className="inline text-slate-600">{name} </dt><dd className="inline font-medium">{formatModelMetric(value)}</dd></div>)}</dl>
      </div>}
      {rollback && <p className="break-all rounded border border-blue-100 bg-blue-50 p-3 text-xs">
        将恢复本次部署前的模型 {rollback.previous.model_uri}
      </p>}
      {!!choice && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="确认模型切换">
        <button type="button" className={PRIMARY} disabled={disabled || !canConfirm} onClick={onConfirm}>
          {rollback ? '确认回滚' : '确认切换'}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => onChoose(null)}>取消</button>
      </div>}
      {currentDeployment && !rollback && <button type="button" className={BUTTON} disabled={disabled}
        onClick={() => onChoose({rollback_deployment_id: currentDeployment.deployment_id})}>回滚到本次部署前版本</button>}
      <p className="text-xs text-slate-600">平台验证候选 Inference 后切换 Tracer 上游并验证转发。Tracer 可能短暂重启。旧实例保留用于回滚。</p>
    </div>
    {actionError && <p role="alert" className="mt-2 text-xs text-red-700">{actionError}</p>}
    {activeDeployment && <p role="status" className="mt-2 text-xs font-medium text-blue-800">{deploymentStatusLabel[activeDeployment.status]}</p>}
    {busy && <p role="status" className="mt-2 text-xs text-slate-600">正在处理…</p>}
    {!!history.length && <details className="mt-3">
      <summary className="cursor-pointer text-xs font-medium text-blue-800">部署与回滚记录</summary>
      <ul className="mt-2 space-y-2">{history.map(item => <li key={item.deployment_id} className="rounded border p-2 text-xs">
        <p>{deploymentStatusLabel[item.status]} · {item.deployment_id.slice(0, 8)}</p>
        <p className="mt-1 break-all text-slate-600">{item.model_uri}</p>
        {item.error && <p role="status" className="mt-1 text-red-700">{item.error}</p>}
        {item.cleanup_status === 'pending' && <p className="mt-1 text-amber-800">失败候选资源待释放{item.cleanup_error ? `：${item.cleanup_error}` : '，后台正在核对并重试'}</p>}
        {item.cleanup_status === 'released' && <p className="mt-1 text-slate-600">失败候选资源已释放。</p>}
      </li>)}</ul>
    </details>}
    {!loading && !history.length && <p className="mt-3 text-xs text-slate-500">暂无人工部署记录。</p>}
  </section>;
}
