import { deploymentStatusLabel, type DeploymentRecord } from '../../echomindOperations';
import type { ProjectRuntimeSlot, RuntimeResourceHealth } from '../../echomindResources';
import { stageRunStatusLabel } from '../../echomindRuntime';
import type { FlywheelResourceObservations } from '../../hooks/useFlywheelResourceObservations';
import type { ObservationModule } from '../../observationsPresentation';
import type { LineageRunDetail } from '../../projectLineage';
import { ModuleRow } from './ModuleGrid';

type RowProps = {
  module: ObservationModule;
  expanded: boolean;
  toggle: () => void;
  detail: LineageRunDetail | null;
  resources: FlywheelResourceObservations;
};

const batchStatuses: Record<string, string> = {
  pending: '待处理', claiming: '领取中', claim_uncertain: '领取待确认',
  running: '处理中', failed: '处理失败', archived: '已归档 · 原批次保留',
  releasing: '释放中', released: '已释放',
};

function savedStatus(
  loaded: FlywheelResourceObservations['slot'], bound: boolean,
  pending: boolean | undefined, health: RuntimeResourceHealth | undefined, healthyLabel: string,
) {
  if (!loaded) return {label: '读取中', tone: 'neutral'};
  if (loaded.unavailable) return {label: '暂不可读', tone: 'warning'};
  if (!bound) return pending ? {label: '配置中', tone: 'running'} : {label: '未绑定', tone: 'neutral'};
  if (health?.status === 'healthy') return {label: healthyLabel, tone: 'success'};
  if (health?.status === 'unhealthy') return {label: '异常', tone: 'error'};
  return {label: '待检查', tone: 'neutral'};
}

function CounterBar({label, count, maximum}: {label: string; count?: number | null; maximum?: number | null}) {
  if (count == null) return null;
  const hasCapacity = maximum != null && maximum > 0;
  return <div className="rsi-resource-progress">
    <span>{label}</span><strong>{count.toLocaleString()}{hasCapacity ? ` / ${maximum.toLocaleString()}` : ''} 条</strong>
    {hasCapacity && <meter className={count >= maximum ? 'rsi-resource-meter--full' : undefined}
      aria-label={label} min={0} max={maximum} value={Math.min(count, maximum)} />}
  </div>;
}

function RoundBatchEvidence({detail}: {detail: LineageRunDetail}) {
  const sample = detail.sample_batch;
  const {source_batch_id, source_tracer_resource_id} = detail.run;
  const batch = detail.tracer_batch;
  return <section className="observation-card">
    <h4 className="observation-section-title">本轮采集来源</h4>
    {sample ? <dl className="observation-facts">
      <dt>来源</dt><dd>Storage 手动采样 · {sample.limit} 条</dd>
      <dt>起始位置</dt><dd>第 {sample.offset + 1} 组</dd>
      <dt>路径</dt><dd>{sample.source_path}</dd>
    </dl> : source_batch_id ? <dl className="observation-facts">
      <dt>来源</dt><dd>Tracer 封批</dd>
      <dt>批次 ID</dt><dd>{source_batch_id}</dd>
      {source_tracer_resource_id && <><dt>Tracer ID</dt><dd>{source_tracer_resource_id}</dd></>}
      {batch && <>
        <dt>批次序号</dt><dd>{batch.batch_index}</dd>
        <dt>批次状态</dt><dd>{batchStatuses[batch.status] ?? '未知'}</dd>
        {batch.released_at && <><dt>释放时间</dt><dd>{new Date(batch.released_at).toLocaleString()}</dd></>}
      </>}
    </dl> : <p className="rsi-detail-help">本轮未记录采集来源。</p>}
  </section>;
}

export function TracerObservationRow({module, expanded, toggle, detail, resources}: RowProps) {
  const slot = resources.slot?.value;
  const tracer = slot?.tracer;
  const bound = !!tracer?.resource_id;
  const configuring = !!slot?.tracer_submission_pending || slot?.status === 'initializing';
  const response = resources.tracer?.value;
  const probe = response?.resource_id === tracer?.resource_id ? response : undefined;
  const buffer = probe?.status === 'available' ? probe.buffer : null;
  const full = buffer?.held != null && buffer.capacity != null && buffer.capacity > 0 && buffer.held >= buffer.capacity;
  const currentProgress = buffer?.collected != null && buffer.batch_size != null && buffer.batch_size > 0
    ? `${buffer.collected.toLocaleString()} / ${buffer.batch_size.toLocaleString()} 条` : null;
  const unreadable = resources.tracer?.unavailable || (response && (!probe || probe.status !== 'available'));
  const status = full ? {label: '缓冲已满', tone: 'warning'}
    : probe?.status === 'available' ? {label: '运行中', tone: 'running'}
    : unreadable && bound ? {label: '状态未知', tone: 'warning'}
    : savedStatus(resources.slot, bound, configuring, tracer?.health, '最近健康');
  const config = tracer?.buffer_config;
  const metric = currentProgress ? <><strong>{currentProgress}</strong><small>当前批次</small></>
    : bound && config ? <><strong>{config.batch_size.toLocaleString()} 条</strong><small>每批设定</small></>
    : <strong>—</strong>;
  return <ModuleRow module={module} expanded={expanded} toggle={toggle} status={status.label} statusTone={status.tone} metric={metric}>
    <section className="observation-card">
      <h4 className="observation-section-title">当前 Tracer</h4>
      {resources.slot?.unavailable && <p className="rsi-detail-help">暂时无法读取资源状态。</p>}
      {!resources.slot && <p className="rsi-detail-help">正在读取资源状态…</p>}
      {resources.slot && !resources.slot.unavailable && !bound &&
        <p className="rsi-detail-help">{configuring ? '正在配置 Tracer。' : 'Project 尚未绑定 Tracer。'}</p>}
      {bound && tracer && <>
        <CounterBar label="当前批次" count={buffer?.collected} maximum={buffer?.batch_size} />
        <CounterBar label="缓冲占用" count={buffer?.held} maximum={buffer?.capacity} />
        {full && <p className="rsi-resource-warning" role="status">缓冲区已满</p>}
        {unreadable && <p className="rsi-detail-help">暂时无法读取实时采集状态。</p>}
        {!resources.tracer && <p className="rsi-detail-help">正在读取采集状态…</p>}
        {probe?.status === 'available' && buffer?.collected == null && buffer?.held == null &&
          <p className="rsi-detail-help">平台未返回采集进度和缓冲占用。</p>}
        <dl className="observation-facts">
          <dt>Tracer ID</dt><dd>{tracer.resource_id}</dd>
          {config && buffer?.capacity == null && <><dt>容量设定</dt><dd>{config.trajectory_buffer_size.toLocaleString()} 条</dd></>}
          {buffer?.current_batch_index != null && <><dt>当前批序号</dt><dd>{buffer.current_batch_index}</dd></>}
          {buffer?.ready_count != null && <><dt>待处理</dt><dd>{buffer.ready_count} 批</dd></>}
          {buffer?.inflight_count != null && <><dt>处理中</dt><dd>{buffer.inflight_count} 批</dd></>}
          {tracer.target_inference_resource_id && <><dt>推理实例</dt><dd>{tracer.target_inference_resource_id}</dd></>}
          {probe?.checked_at && <><dt>状态读取</dt><dd>{new Date(probe.checked_at).toLocaleString()}</dd></>}
          {tracer.health.checked_at && <><dt>健康检查</dt><dd>{new Date(tracer.health.checked_at).toLocaleString()}</dd></>}
        </dl>
      </>}
    </section>
    {detail && <RoundBatchEvidence detail={detail} />}
  </ModuleRow>;
}

const modelPath = (value?: string | null) => value?.trim().replace(/\/+$/, '');

function matchingServingConfig(slot: ProjectRuntimeSlot) {
  const config = slot.serving_inference_create;
  const uri = modelPath(slot.serving_inference?.model_uri);
  return uri && uri === modelPath(config?.model_path) ? config : undefined;
}

function matchesServing(record: DeploymentRecord, serving: ProjectRuntimeSlot['serving_inference']) {
  return record.status === 'succeeded' && record.target != null
    && record.target.resource_id === serving?.resource_id
    && modelPath(record.target.model_uri) === modelPath(serving?.model_uri);
}

function latestDeployment(records: DeploymentRecord[] | undefined, match: (record: DeploymentRecord) => boolean) {
  return records?.reduce<DeploymentRecord | undefined>((latest, item) =>
    match(item) && (!latest || item.created_at.localeCompare(latest.created_at) > 0) ? item : latest, undefined);
}

function CandidateDeployment({detail, resources}: {detail: LineageRunDetail; resources: FlywheelResourceObservations}) {
  const candidateId = detail.report_candidate_id;
  if (!candidateId || detail.run.training_strategy === 'quick') return null;
  const history = resources.deployments?.value;
  const deployment = latestDeployment(history, item => item.candidate_id === candidateId);
  const rollback = deployment && history?.find(item => item.status === 'succeeded' && item.request?.rollback_deployment_id === deployment.deployment_id);
  const serving = resources.slot?.value?.serving_inference;
  const current = deployment && matchesServing(deployment, serving);
  return <section className="observation-card">
    <h4 className="observation-section-title">本轮候选部署</h4>
    {deployment ? <dl className="observation-facts">
      <dt>部署状态</dt><dd>{rollback ? '已回滚' : current ? '当前部署' : deploymentStatusLabel[deployment.status]}</dd>
      {deployment.target && <><dt>目标实例</dt><dd>{deployment.target.resource_id}</dd></>}
      <dt>更新时间</dt><dd>{new Date((rollback ?? deployment).updated_at).toLocaleString()}</dd>
    </dl> : <p className="rsi-detail-help">{resources.deployments?.unavailable ? '暂时无法读取部署记录。'
      : history ? '本轮暂无部署记录。' : '正在读取部署记录…'}</p>}
  </section>;
}

export function InferenceObservationRow({module, expanded, toggle, detail, resources}: RowProps) {
  const slot = resources.slot?.value;
  const serving = slot?.serving_inference;
  const bound = !!serving?.resource_id;
  const configuring = !!slot?.serving_inference_submission_pending || slot?.status === 'initializing';
  const config = slot && bound ? matchingServingConfig(slot) : undefined;
  const liveName = bound ? config?.model_name || modelPath(serving?.model_uri)?.split('/').at(-1) : undefined;
  const status = savedStatus(resources.slot, bound, configuring, serving?.health, '上次在线');
  const currentDeployment = bound ? latestDeployment(resources.deployments?.value, record => matchesServing(record, serving)) : undefined;
  const inferenceNodes = detail?.nodes.filter(node => node.node_type === 'inference') ?? [];
  const metric = liveName ? <><strong>{liveName}</strong><small>当前部署</small></> : <strong>—</strong>;
  return <ModuleRow module={module} expanded={expanded} toggle={toggle} status={status.label} statusTone={status.tone} metric={metric}>
    <section className="observation-card">
      <h4 className="observation-section-title">当前部署</h4>
      {resources.slot?.unavailable && <p className="rsi-detail-help">暂时无法读取资源状态。</p>}
      {!resources.slot && <p className="rsi-detail-help">正在读取资源状态…</p>}
      {resources.slot && !resources.slot.unavailable && !bound && <p className="rsi-detail-help">
        {configuring ? '正在配置 Inference。' : 'Project 尚未绑定 Inference。'}</p>}
      {bound && serving && <dl className="observation-facts">
        <dt>模型</dt><dd>{liveName || '未记录'}</dd>
        {serving.model_uri && <><dt>模型路径</dt><dd>{serving.model_uri}</dd></>}
        <dt>实例 ID</dt><dd>{serving.resource_id}</dd>
        {currentDeployment?.candidate_id && <><dt>候选 ID</dt><dd>{currentDeployment.candidate_id}</dd></>}
        {serving.endpoint && <><dt>服务地址</dt><dd>{serving.endpoint}</dd></>}
        {config && <>
          <dt>创建规格</dt><dd>{config.gpu_count} × {config.gpu_card} · {config.framework}</dd>
        </>}
        <dt>健康检查</dt><dd>{serving.health.checked_at ? new Date(serving.health.checked_at).toLocaleString() : '尚未检查'}</dd>
      </dl>}
    </section>
    {inferenceNodes.length > 0 && <section className="observation-card">
      <h4 className="observation-section-title">本轮推理节点</h4>
      <ul>{inferenceNodes.map(node => {
        const attempt = node.attempts.at(-1);
        return <li key={node.node_id} className="break-all">
          <strong>{node.title ?? node.node_id}</strong> · {attempt ? stageRunStatusLabel(attempt.status) : '待执行'}
          {!!attempt?.task_ids.length && <p>平台任务 {attempt.task_ids.join('、')}</p>}
        </li>;
      })}</ul>
    </section>}
    {detail && <CandidateDeployment detail={detail} resources={resources} />}
  </ModuleRow>;
}
