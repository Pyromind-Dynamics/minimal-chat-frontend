import { useRef, useState } from 'react';
import type { RequestOptions } from '../api';
import { graphRunStatusLabel, roundLabel, stageRunStatusLabel } from '../echomindRuntime';
import type { ProjectLineage } from '../hooks/useProjectLineage';
import { useFlywheelResourceObservations } from '../hooks/useFlywheelResourceObservations';
import type { LineageAsset, LineageRunDetail } from '../projectLineage';
import { ProjectReportViewer } from './ProjectReportViewer';
import type { ProductClient } from '../productClient';
import { FlywheelObservationModules } from './observations/FlywheelObservationModules';
import type { BaselineInfo } from './observations/BaselineSummary';
import { TrainingPlanRows } from './TrainingPlanRows';

const archiveLabels: Record<string, string> = {
  historical: '历史轮 · 无快照', legacy: '历史轮 · 无快照', not_recorded: '历史轮 · 无快照',
  pending: '正在归档', partial: '部分已归档', verified: '已校验', archived: '已归档',
  ready: '已归档', retrying: '等待补档', failed: '归档失败', error: '归档异常', unavailable: '未留存', conflict: '需核对冲突', disabled: '未开启归档',
};
const preservationLabels: Record<string, string> = {
  reference_only: '仅记录来源', copied: '已保存副本', verified_copy: '副本已校验',
  immutable_version: '已固定版本', versioned: '已固定版本', pending: '等待归档',
};

export function FlywheelRoundSelect({lineage}: {lineage: ProjectLineage}) {
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <label className="flex min-w-0 items-center gap-2 text-xs">历史轮次
      <select className="min-w-0 max-w-56 rounded border bg-white px-2 py-1.5"
        value={lineage.pin} onChange={event => lineage.selectRun(event.target.value)}>
        <option value="">当前进度</option>
        {lineage.pin && !lineage.runs.some(run => run.run_id === lineage.pin) &&
          <option value={lineage.pin}>已选轮次 · {lineage.pin.slice(0,8)}</option>}
        {lineage.runs.map(run => <option key={run.run_id} value={run.run_id}>
          {roundLabel(run)} · {graphRunStatusLabel(run.status)} · {new Date(run.created_at).toLocaleDateString()}
        </option>)}
      </select>
    </label>
    {lineage.nextCursor && <button type="button" disabled={lineage.loadingMore} onClick={lineage.loadMore}
      className="text-xs text-blue-700">{lineage.loadingMore ? '读取中…' : '更早轮次'}</button>}
  </div>;
}

function AssetRow({asset}: {asset: LineageAsset}) {
  return <li className="mt-1 break-words">
    <strong>{asset.role}</strong> · {preservationLabels[asset.preservation] ?? asset.preservation}
    <code className="block break-all">{asset.uri}</code>
    {asset.missing_reason && <p className="text-amber-800">{asset.missing_reason}</p>}
    {asset.archive_uri && <p className="break-all">归档位置 · {asset.archive_uri}</p>}
    {asset.sha256 && <p className="break-all">SHA-256 · {asset.sha256}</p>}
  </li>;
}

export function FlywheelRunEvidence({detail}: {detail: LineageRunDetail}) {
  const {run} = detail;
  const cards = useRef(new Map<string, HTMLDetailsElement>());
  function showNode(id: string, stageRunId?: string) {
    const target = cards.current.get(id);
    if (target) {
      target.open = true;
      const attempt = stageRunId ? target.querySelector<HTMLElement>(`[data-stage-run="${CSS.escape(stageRunId)}"]`) : null;
      const entry = attempt ?? target.querySelector('summary');
      entry?.scrollIntoView({block: 'nearest'});
      entry?.focus({preventScroll: true});
    }
  }
  return <>
    <section className="my-3 rounded border bg-slate-50 p-3 text-sm" aria-label="轮次概览">
      <h3 className="font-semibold">{roundLabel(run)} · {graphRunStatusLabel(run.status)}</h3>
      <TrainingPlanRows run={run} />
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        <dt>归档</dt><dd>{archiveLabels[run.archive_status] ?? run.archive_status}</dd>
        <dt>发布版本</dt><dd className="break-all">{run.release_id}</dd>
        {run.source_batch_id && <><dt>来源批次</dt><dd className="break-all">{run.source_batch_id}</dd></>}
        {detail.restore_capabilities && <><dt>已固定产物</dt><dd>{detail.restore_capabilities.outputs_retrievable} / {detail.restore_capabilities.outputs_registered}</dd>
          <dt>重放验证</dt><dd>{detail.restore_capabilities.replay_verified ? '已通过' : '尚未验证'}</dd></>}
        {detail.archive_uri && <><dt>Storage 清单</dt><dd className="select-all break-all">{detail.archive_uri}</dd></>}
      </dl>
    </section>
    {detail.issues.length > 0 && <details className="my-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
      <summary>归档待补项 · {detail.issues.length}</summary>
      <ul className="mt-1 list-inside list-disc">{detail.issues.map((item, i) => <li key={i}>{item}</li>)}</ul>
    </details>}
    <div aria-label="本轮节点与产物">{detail.nodes.map(node =>
      <details key={node.node_id} ref={element => { if (element) cards.current.set(node.node_id, element); else cards.current.delete(node.node_id); }} className="border-b py-3 text-xs">
        <summary className="cursor-pointer text-sm"><strong>{node.node_id}</strong> · {node.node_type} · {node.attempts.length ? stageRunStatusLabel(node.attempts.at(-1)!.status) : '待执行'}</summary>
        {!node.attempts.some(a => a.input_bindings?.length) && Object.entries(node.bindings ?? {}).map(([port, binding]) => binding.kind === 'node_output' && binding.node_id &&
          <p key={port} className="mt-1 text-xs">{port} ← <button className="text-blue-700 underline" type="button"
            onClick={() => showNode(binding.node_id!)}>{binding.node_id}.{binding.port}</button></p>)}
        {node.attempts.map(a => <article key={a.stage_run_id} data-stage-run={a.stage_run_id} tabIndex={-1} className="mt-3 rounded border p-2">
          <h4 className="font-semibold">尝试 {a.attempt} · {stageRunStatusLabel(a.status)}</h4>
          {a.task_ids.length > 0 && <p>平台任务 {a.task_ids.join('、')}</p>}
          {a.tasks?.map(task => <details key={task.task_run_id} className="my-1">
            <summary className="cursor-pointer">提交配置 · {task.task_id ?? task.task_run_id.slice(0,8)} · {archiveLabels[task.prepared_status] ?? task.prepared_status}</summary>
            {task.prepared_status === 'verified' && <code className="select-all break-all">{task.prepared_path}</code>}
          </details>)}
          {!!a.input_bindings?.length && <ul className="mt-2">{a.input_bindings.map(binding =>
            <li key={binding.port} className="break-all">{binding.port} ← {binding.producer_node_id ?
              <button className="text-blue-700 underline" type="button" onClick={() => showNode(binding.producer_node_id!, binding.producer_stage_run_id)}>
                {binding.producer_node_id}.{binding.producer_port} {binding.producer_stage_run_id?.slice(0,8)}
              </button> : (binding.uri ?? binding.kind)}</li>)}</ul>}
          {!!a.inputs.length && <><h5 className="mt-2 text-slate-500">输入来源</h5>
            <ul>{a.inputs.map((path, i) => <li key={i} className="break-all">{path}</li>)}</ul></>}
          {!!a.outputs.length && <><h5 className="mt-2 text-slate-500">产物</h5>
            <ul>{a.outputs.map((asset, i) => <AssetRow key={i} asset={asset} />)}</ul></>}
        </article>)}
      </details>)}</div>
  </>;
}

export function FlywheelLineagePanel({lineage, client, projectId, options, baseline, visible = true, showRoundSelector = true}: {
  lineage: ProjectLineage; client: ProductClient; projectId: string; options: RequestOptions;
  baseline?: BaselineInfo;
  visible?: boolean;
  showRoundSelector?: boolean;
}) {
  const [openReport, setOpenReport] = useState<string | null>(null);
  const [openEvidence, setOpenEvidence] = useState<string | null>(null);
  const {detail, error} = lineage;
  const resources = useFlywheelResourceObservations(projectId, options, visible);
  const candidateId = detail?.report_candidate_id;
  return <div className="rsi-toolbar project-observations">
    {showRoundSelector && <FlywheelRoundSelect lineage={lineage} />}
    {error && <p role="alert" className="my-2 text-xs text-red-700">{error} <button type="button" onClick={lineage.retry}>重试</button></p>}
    {detail
      ? <div className="rsi-phase-row"><span>{roundLabel(detail.run)}</span><strong>{graphRunStatusLabel(detail.run.status)}</strong></div>
      : !error && <p role="status" className="my-3 text-sm text-slate-600">
      {lineage.loading || lineage.selectedId ? '正在读取飞轮记录…' : lineage.collectionPending ? '正在采集，封批后将显示本轮执行。' : '等待第一批数据。'}
    </p>}
    <FlywheelObservationModules visible={visible} detail={detail} client={client} projectId={projectId} options={options} resources={resources} baseline={baseline}
      round={lineage.dashboard?.data?.rounds.find(item => item.run_id === detail?.run.run_id)}
      inspection={lineage.inspection}
      evaluationReport={candidateId && <div className="mt-2">
        {openReport === candidateId
          ? <ProjectReportViewer readOnly key={candidateId} projectId={projectId} candidateId={candidateId} provider={detail?.report_provider} requestOptions={options} onClose={() => setOpenReport(null)} />
          : <button className="observation-report-retry" type="button" onClick={() => setOpenReport(candidateId)}>查看本轮最新评测报告</button>}
      </div>} />
    {detail && <details key={detail.run.run_id} className="my-3 text-sm"
      onToggle={event => setOpenEvidence(event.currentTarget.open ? detail.run.run_id : null)}>
      <summary className="cursor-pointer font-medium">本轮血缘与归档</summary>
      {openEvidence === detail.run.run_id && <FlywheelRunEvidence detail={detail} />}
    </details>}
  </div>;
}
