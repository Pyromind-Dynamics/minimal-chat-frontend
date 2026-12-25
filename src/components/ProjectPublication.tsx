import { useEffect, useMemo, useState } from 'react';
import type { RequestOptions } from '../api';
import type { ProductClient } from '../productClient';
import type { GraphRun, PublishedGraph, RuntimeContractUpgradeDraft, TrainingStrategy } from '../echomindRuntime';
import { graphRunStatusLabel, roundLabel } from '../echomindRuntime';
import { comparable, formatModelMetric, type ModelEvaluationRecord } from '../echomindOperations';
import {
  executionOrder, stageLabel, type indexPublishedRounds,
  type PublicationHistory, type PublicationStep, type ReleaseDraft, type ReleaseVersion,
} from '../echomindPublication';
import { debugSource, metricName, planDifferences, planSections, versionFacts, type Fact, type PlanGraph } from '../publicationDetails';
import { metricValue } from '../flywheelDashboard';
import { checkRuntimeSlotHealth, getRuntimeSlot, type ProjectRuntimeSlot } from '../echomindResources';

export const button = 'rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40';
export const primary = 'rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-40';
const panel = 'min-w-0 rounded-lg border border-slate-200 bg-white p-4 text-xs';
const steps = ['执行方案', '调试验证', '常驻资源', '版本发布'] as const;

export function PublicationSteps({current, canReview, ready, busy, onChange}: {
  current: PublicationStep; canReview: boolean; ready: boolean; busy: boolean; onChange: (value: PublicationStep) => void;
}) {
  return <nav aria-label="发布步骤" className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2">
    {steps.map((name, index) => {
      const number = (index + 1) as PublicationStep;
      const active = number === current;
      const available = number === 1 || (canReview && (number !== 4 || ready));
      return <button type="button" key={name} aria-current={active ? 'step' : undefined}
        disabled={!available || busy} onClick={() => onChange(number)}
        className={`flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${active ? 'bg-blue-50 text-blue-800' : 'text-slate-600 enabled:hover:bg-slate-50'}`}>
        <span className={`grid size-5 shrink-0 place-items-center rounded-full text-[11px] ${active ? 'bg-blue-700 text-white' : 'bg-slate-100'}`}>{number}</span>
        {name}
      </button>;
    })}
  </nav>;
}

export function DebugStrategy({quickSupported, strategy, setStrategy, recommended, limit, setLimit, disabled}: {
  quickSupported: boolean; strategy: TrainingStrategy; setStrategy: (value: TrainingStrategy) => void;
  recommended?: number | null; limit: string; setLimit: (text: string) => void; disabled: boolean;
}) {
  return <fieldset disabled={disabled} className="mt-3 rounded-md bg-slate-50 p-3 text-xs">
    <div className="flex flex-wrap items-center gap-3">
      {quickSupported && <label>运行方式
        <select className="ml-2 rounded border bg-white p-1.5" value={strategy}
          onChange={event => setStrategy(event.target.value as TrainingStrategy)}>
          <option value="quick">快速调试（推荐）</option><option value="published">完整复现</option>
        </select>
      </label>}
      {strategy === 'quick' && <label>样本条数<input type="number" min="1" max="1000" step="1" required
        className="ml-2 w-24 rounded border bg-white p-1.5" value={limit} onChange={event => setLimit(event.target.value)} /></label>}
    </div>
    <p className="mt-2 leading-relaxed text-slate-600">{strategy === 'quick'
      ? <>{recommended && `建议读取前 ${recommended} 条，目标是完成 1 个有效训练步。`}样本不足时可调小条数。按实际训练量调整步数，仅保存并评测末步 checkpoint。正式配置保持不变。</>
      : '完整复现会使用方案中的训练步数和评测配置，请确认数据量与资源成本。'} 调试产物不会自动上线。</p>
  </fieldset>;
}

function FactRow({fact}: {fact: Fact}) {
  const columns = fact.secondary ? 'grid-cols-[min(46%,9rem)_1fr]' : 'grid-cols-[6.5rem_1fr]';
  return <div className={'grid min-w-0 items-baseline gap-2 ' + columns}>
    <dt className="text-slate-500">{fact.label}</dt>
    <dd className="min-w-0 break-words text-slate-800">{fact.value}
      {fact.path && fact.label === '评测集' && fact.path.split('/').at(-1) !== fact.value &&
        <span className="ml-2 text-slate-500">{fact.path.split('/').at(-1)}</span>}
    </dd>
  </div>;
}

export function PlanSummary({graph, version}: {graph: PlanGraph; version?: ReleaseVersion}) {
  const sections = planSections(graph, version);
  const details = sections.flatMap(({label, facts}) => facts.filter(item => item.secondary)
    .map(item => ({...item, label: label + ' · ' + item.label})));
  const assets = sections.flatMap(({label, facts}) => facts.filter(item => item.path || item.digest)
    .map(item => ({...item, label: label + ' · ' + item.label})));
  const source = debugSource(graph);
  const resources = version && versionFacts(version);
  return <div className="mt-3 space-y-3 text-xs leading-relaxed">
    <div aria-label="执行流程" className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr))]">
      {sections.map(({node, label, facts}, index) => <section key={node.id} className="min-w-0 rounded-lg border border-slate-200 p-3">
        <h5 className="mb-2 flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold text-blue-800">{index + 1}. {label}</span>
          {node.title && !label.includes(node.title) && <span className="break-words text-slate-600">{node.title}</span>}
        </h5>
        <dl className="space-y-1.5">
          {facts.filter(item => !item.secondary).map(item => <FactRow key={item.label} fact={item} />)}
        </dl>
      </section>)}
    </div>
    {source && <p className="text-slate-600">调试来源 · {source}</p>}
    {!!resources?.length && <dl className="grid gap-x-5 gap-y-1.5 rounded-lg bg-slate-50 p-3 sm:grid-cols-2">
      {resources.map(item => item.label === '飞轮指标'
        ? <div className="col-span-full" key={item.label}><FactRow fact={item} /></div>
        : <FactRow key={item.label} fact={item} />)}
    </dl>}
    {!!details.length && <details className="text-slate-600">
      <summary className="cursor-pointer font-medium">研发来源与更多训练参数</summary>
      <dl className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {details.map(item => <FactRow key={item.label} fact={item} />)}
      </dl>
    </details>}
    {!!assets.length && <details className="text-slate-600">
      <summary className="cursor-pointer font-medium">文件路径与校验值（SHA-256）</summary>
      <p className="mt-2">校验值用于核对文件内容。文件同名时，校验值不同表示内容不同。</p>
      <dl className="mt-2 space-y-2 rounded-md bg-slate-50 p-3">
        {assets.map(item => <div key={item.label}>
          <dt className="font-medium">{item.label}</dt>
          {item.path && <dd className="select-all break-all font-mono">{item.path}</dd>}
          {item.digest && <dd className="select-all break-all font-mono">{item.digest}</dd>}
        </div>)}
      </dl>
    </details>}
  </div>;
}

export function DraftResources({projectId, options, releaseId, onSlot}: {
  projectId: string; options: RequestOptions; releaseId: string | null; onSlot: (slot: ProjectRuntimeSlot | null) => void;
}) {
  const [slot, setSlot] = useState<ProjectRuntimeSlot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    onSlot(null);
    void getRuntimeSlot(projectId, options, controller.signal).then(value => {
      if (!controller.signal.aborted) { setSlot(value); onSlot(value); }
    }).catch(failure => {
      if (!controller.signal.aborted) setError(String(failure.message));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, options, onSlot, releaseId]);

  async function check() {
    setLoading(true);
    setError('');
    onSlot(null);
    try {
      const value = await checkRuntimeSlotHealth(projectId, options);
      setSlot(value);
      onSlot(value);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setLoading(false); }
  }
  const ready = slot?.status === 'ready' && slot.active_release_id === releaseId;
  return <section className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">复用当前生产资源</h3>
      <button type="button" className={button} onClick={() => void check()} disabled={loading}>检查健康状态</button>
    </div>
    <p className="mt-2 text-slate-600">新版本沿用线上模型、推理服务及采集配置。编辑草稿期间生产环境继续运行。</p>
    {loading ? <p role="status" className="mt-3">正在读取资源状态…</p>
      : error ? <p role="alert" className="mt-3 text-red-800">{error}</p>
        : <p role="status" className={`mt-3 ${ready ? 'text-emerald-800' : 'text-amber-800'}`}>{ready
          ? '当前版本资源就绪' : '资源未就绪或已切换，请返回正式飞轮检查后重试。'}</p>}
    <ResourceFacts slot={slot} />
  </section>;
}

function ResourceFacts({slot}: {slot: ProjectRuntimeSlot | null}) {
  if (!slot) return null;
  return <dl className="mt-3 grid gap-2 rounded-md bg-slate-50 p-3 text-xs">
    {[['当前模型', slot.serving_inference?.model_uri], ['Inference', slot.serving_inference?.resource_id],
      ['Tracer', slot.tracer?.resource_id], ['每批条数', slot.tracer?.buffer_config.batch_size]].map(([name, value]) =>
      <div key={name} className="flex gap-3"><dt className="w-20 shrink-0 text-slate-500">{name}</dt><dd className="break-all">{value ?? '—'}</dd></div>)}
  </dl>;
}

function Comparison({from, to, left, right, before, after}: {
  from: PlanGraph; to: PlanGraph; left: number; right: number; before?: ReleaseVersion; after?: ReleaseVersion;
}) {
  const changes = useMemo(() => left < right
    ? planDifferences(from, to, before, after)
    : planDifferences(to, from, after, before), [from, to, left, right, before, after]);
  return changes.length ? <div className="mt-3 overflow-x-auto rounded-md border">
    <table className="w-full table-fixed text-left text-xs">
      <thead className="bg-slate-50 text-slate-600"><tr><th className="w-1/4 p-2">变更项</th>
        <th className="p-2">V{Math.min(left, right)}</th><th className="p-2">V{Math.max(left, right)}</th></tr></thead>
      <tbody>{changes.map((row, index) => <tr className="border-t" key={index}>
        <th className="break-words p-2 font-medium">{row.label}</th>
        <td className="break-all p-2 text-slate-500">{row.before ?? '—'}</td>
        <td className="break-all bg-blue-50/50 p-2 text-blue-900">{row.after ?? '—'}</td>
      </tr>)}</tbody>
    </table>
  </div> : <p className="mt-3 text-slate-500">未发现执行配置差异。</p>;
}

export function VersionReview({formId, version, active, draft, source, slot, summary, onSummary, ready, blocked, scheduledRound, onPublish}: {
  formId: string; version: number; active: PublishedGraph | null; draft: RuntimeContractUpgradeDraft; source: ReleaseDraft | null;
  slot: ProjectRuntimeSlot | null; summary: string; onSummary: (content: string) => void; ready: boolean;
  scheduledRound?: number; blocked: string; onPublish: (summary: string) => void;
}) {
  const reverting = source && source.base_version !== source.source_version;
  const suggested = useMemo(() => {
    if (reverting) return `基于 V${source.source_version} 恢复执行方案`;
    if (!active) return '首次发布 · ' + executionOrder(draft.nodes, draft.edges).map(stageLabel).join(' → ');
    const changes = planDifferences(active, draft);
    return changes.length ? '更新' + changes.slice(0, 4).map(row => row.label).join('、') : '沿用当前执行方案';
  }, [reverting, source, active, draft]);
  return <form id={formId} className={panel} onSubmit={event => {
    event.preventDefault();
    if (ready && !blocked) onPublish(summary.trim() || suggested.slice(0, 500));
  }}>
    <h3 className="text-sm font-semibold">确认发布 V{version}</h3>
    {source && <p className="mt-1 text-slate-600">当前生产版本 V{source.base_version} · 草稿来源 V{source.source_version}</p>}
    {reverting && <p className="mt-3 rounded-md bg-amber-50 p-3 text-amber-900">恢复到 V{source.source_version} 的执行配置会创建新版本。当前模型和资源继续使用，请核对训练基模、数据及评测规则。</p>}
    {active && source && <Comparison from={active} to={draft} left={source.base_version} right={version} />}
    <details className="mt-3" open={!source}>
      <summary className="cursor-pointer font-semibold">查看本次执行方案</summary>
      <PlanSummary graph={draft} />
    </details>
    <ResourceFacts slot={slot} />
    <label className="mt-4 block font-medium">发布说明
      <textarea rows={2} maxLength={500} value={summary} onChange={event => onSummary(event.target.value)}
        placeholder={suggested} className="mt-1 block w-full resize-y rounded-md border p-2 text-sm" />
    </label>
    <p className="mt-1 text-slate-500">留空将按方案变更生成说明。</p>
    <ul className="mt-3 grid gap-1 text-slate-700 sm:grid-cols-2">
      <li>执行方案 · {draft.issues.length ? '待修复' : '校验通过'}</li>
      <li>常驻资源 · {slot?.status === 'ready' ? '已就绪' : '待检查'}</li>
      <li>调试记录 · {draft.adopted_debug_run ? '已采用 ' + draft.adopted_debug_run.run_id.slice(0, 8) : '未关联调试，按当前方案发布'}</li>
    </ul>
    <p className="mt-3 text-slate-600">{scheduledRound != null
      ? `第 ${scheduledRound} 轮继续使用原版本。提交后将锁定草稿，待当前轮次和采集结束后自动检查并发布。暂停中的任务不会自动恢复。`
      : '新版本从下一轮开始使用，历史运行和模型部署记录保持不变。有未结束的采集时，需待其完成再发布。'}</p>
    {blocked && <p role="alert" className="mt-2 text-amber-800">{blocked}</p>}
  </form>;
}

function VersionImpact({reports, selected, compare, byRun}: {
  reports: ModelEvaluationRecord[]; selected: ReleaseVersion; compare?: ReleaseVersion; byRun: ReadonlyMap<string, number>;
}) {
  const [choice, setChoice] = useState('');
  const current = reports.filter(item => item.training_strategy !== 'quick' && byRun.get(item.run_id) === selected.version
    && item.execution_mode === 'published' && comparable(item, item));
  const metrics = [...new Set(current.flatMap(item => Object.keys(item.metrics)
    .filter(key => !key.startsWith('identity.') && Number.isFinite(item.metrics[key]))))];
  const definition = (key: string) => selected.dashboard_metrics?.find(item => item.key === key);
  const metric = metrics.includes(choice) ? choice : metrics.find(key => definition(key)?.primary) ?? metrics[0];
  const unit = definition(metric);
  const format = (value: number, delta = false) => unit ? metricValue(unit, value, delta) : formatModelMetric(value);
  const previous = reports.filter(item => item.training_strategy !== 'quick' && compare && byRun.get(item.run_id) === compare.version
    && item.execution_mode === 'published');
  const newest = (items: ModelEvaluationRecord[]) => items.filter(item => Number.isFinite(item.metrics[metric]))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const target = newest(current);
  const priorUnit = compare?.dashboard_metrics?.find(item => item.key === metric);
  const sameUnit = !unit || !priorUnit || priorUnit.unit === unit.unit;
  const baseline = sameUnit && target && newest(previous.filter(item => comparable(target, item)));
  return <section className="mt-4">
    <h4 className="font-semibold">最近评测结果</h4>
    {!target ? <p className="mt-1 text-slate-500">暂无已验证且可比较的正式评测结果。</p> :
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select className="max-w-full rounded border bg-white p-1.5" aria-label="比较指标" value={metric} onChange={event => setChoice(event.target.value)}>
          {metrics.map(key => <option key={key} value={key}>{metricName(key, selected)}</option>)}
        </select>
        <span>V{selected.version} · 第 {target.round_no} 轮 {format(target.metrics[metric])}</span>
        {baseline && compare ? <>
          <span>V{compare.version} · 第 {baseline.round_no} 轮 {format(baseline.metrics[metric])}</span>
          <strong>差值（V{selected.version} − V{compare.version}）{format(target.metrics[metric] - baseline.metrics[metric], true)}</strong>
        </> : compare && <span className="text-slate-500">对照版本没有相同评测集、评分规则和指标单位的结果。</span>}
      </div>}
  </section>;
}

export function PublicationVersions({history, rounds, client, projectId, options, runs, reports, disabled, onStart, onDiscard, onRun}: {
  rounds: ReturnType<typeof indexPublishedRounds>; history: PublicationHistory; client: ProductClient; projectId: string; options: RequestOptions; runs: GraphRun[];
  reports: ModelEvaluationRecord[]; disabled: boolean; onStart: (version?: number) => void; onDiscard: () => void; onRun: (id: string) => void;
}) {
  const [selectedId, setSelectedId] = useState(history.active_version);
  const [compareId, setCompareId] = useState<number | null>(null);
  const scheduled = !!history.draft?.scheduled_at;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [loaded, setLoaded] = useState<{current: PublishedGraph; previous?: PublishedGraph}>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const selected = history.versions.find(item => item.version === selectedId);
  const comparison = history.versions.find(item => item.version === compareId);
  const nextVersion = (history.versions.at(-1)?.version ?? 0) + 1;
  useEffect(() => {
    setLoaded(undefined);
    setError('');
    if (!selected) return;
    const controller = new AbortController();
    const read = async (version: ReleaseVersion) => {
      const graph = await client.publicationVersion(projectId, version.version, options, controller.signal);
      if (graph.project_id !== projectId || ![version.release_id, ...version.release_ids].includes(graph.release_id)) {
        throw new Error('执行方案与所选版本不一致，请刷新版本记录。');
      }
      return graph;
    };
    void Promise.all([read(selected), comparison && read(comparison)]).then(([current, previous]) => {
      if (!controller.signal.aborted) setLoaded({current, previous});
    }).catch(failure => {
      if (!controller.signal.aborted) setError(String(failure.message));
    });
    return () => controller.abort();
  }, [client, projectId, options, selected, comparison, attempt]);

  const versionRuns = selected ? runs.filter(run => rounds.byRun.get(run.run_id) === selected.version) : [];
  return <section className={panel} aria-label="版本管理">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">版本管理</h3>
      <span className="text-slate-600">发布流程与模型切换独立记录</span>
    </div>
    {history.draft && <div className="mt-3 flex flex-wrap items-center gap-3 rounded-md bg-blue-50 p-3">
      <strong>V{nextVersion} {scheduled ? '待生效' : '草稿'}</strong>
      <span>基于 V{history.draft.source_version} · {scheduled ? '等待当前轮次结束' : steps[history.draft.step - 1]}</span>
      {history.draft.summary && <span className="break-all">{history.draft.summary}</span>}
      {!scheduled && <button type="button" className={button} disabled={disabled} onClick={() => onStart()}>继续编辑</button>}
      {confirmDiscard ? <>
        <span>{scheduled ? '取消待发布版本将同时放弃草稿。' : '放弃草稿将丢失未发布的修改。'}线上版本保持运行。</span>
        <button type="button" className={button} disabled={disabled} onClick={() => setConfirmDiscard(false)}>取消</button>
        <button type="button" className={button + ' text-red-800'} disabled={disabled} onClick={onDiscard}>{scheduled ? '确认取消待发布版本' : '确认放弃草稿'}</button>
      </> : <button type="button" className="text-red-800" disabled={disabled} onClick={() => setConfirmDiscard(true)}>{scheduled ? '取消待发布版本' : '放弃草稿'}</button>}
    </div>}
    <div className="mt-3 overflow-x-auto rounded-md border">
      <table className="w-full min-w-[480px] text-left">
        <thead className="bg-slate-50 text-slate-600"><tr>{['版本', '发布说明', '发布人和时间', '生效轮次', '操作'].map(name =>
          <th key={name} className="p-2">{name}</th>)}</tr></thead>
        <tbody>{[...rounds.versions].reverse().map(item => <tr key={item.version}
          className={'border-t ' + (selectedId === item.version ? 'bg-blue-50/60' : '')}>
          <th className="whitespace-nowrap p-2">V{item.version}
            {item.version === history.active_version && <span className="ml-2 text-emerald-700">当前生效</span>}</th>
          <td className="max-w-60 break-words p-2">{item.summary || '—'}
            {item.source_version != null && <span className="block text-slate-500">源自 V{item.source_version}</span>}</td>
          <td className="p-2">{item.published_by}<span className="block text-slate-500">{new Date(item.published_at).toLocaleString()}</span></td>
          <td className="p-2">{item.first_round != null ? `第 ${item.first_round} 轮起` : '尚无记录'}</td>
          <td className="whitespace-nowrap p-2"><button type="button" className="text-blue-700" aria-pressed={selectedId === item.version}
            onClick={() => { setSelectedId(item.version); setCompareId(item.version === history.active_version ? null : history.active_version); }}>查看详情</button></td>
        </tr>)}</tbody>
      </table>
    </div>
    {selected && <>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <h4 className="font-semibold">V{selected.version} 版本详情</h4>
        {history.versions.length > 1 && <label>版本对比
          <select className="ml-2 rounded border bg-white p-1.5" value={compareId ?? ''} onChange={event => setCompareId(Number(event.target.value) || null)}>
            <option value="">不对比</option>
            {history.versions.filter(item => item.version !== selected.version).map(item =>
              <option key={item.version} value={item.version}>V{item.version}</option>)}
          </select></label>}
        {selected.version !== history.active_version && <button type="button" className={button}
          disabled={disabled || !!history.draft || !loaded} title={history.draft ? '请先处理已有草稿' : undefined}
          onClick={() => onStart(selected.version)}>回滚至 V{selected.version}（创建 V{nextVersion} 草稿）</button>}
      </div>
      {error ? <p role="alert" className="mt-2 text-red-800">{error}
        <button type="button" className={button} onClick={() => setAttempt(value => value + 1)}>重试</button></p> :
        !loaded ? <p role="status" className="mt-2">正在读取执行方案…</p> : <>
          {comparison && loaded.previous && <Comparison from={loaded.previous} to={loaded.current}
            left={comparison.version} right={selected.version} before={comparison} after={selected} />}
          <PlanSummary graph={loaded.current} version={selected} />
          <details className="mt-3">
            <summary className="cursor-pointer">技术详情 · 节点绑定、看板编号与发布快照</summary>
            <dl className="mt-2 grid gap-2 rounded-md bg-slate-50 p-3">
              {Object.entries(selected.dashboard_ids ?? {}).map(([id, value]) => <div className="break-all" key={id}>
                <dt className="mr-2 inline text-slate-500">看板 · {id}</dt><dd className="inline">{value}</dd></div>)}
              {loaded.current.adopted_debug_run && <div className="break-all">调试记录 · {loaded.current.adopted_debug_run.run_id}</div>}
              {loaded.current.nodes.map(node => <div className="break-all" key={node.id}>
                <dt className="font-medium">{node.id} · {node.executor}</dt>
                <dd>{node.implementation_digest}</dd>
                {Object.entries(node.inputs).map(([name, {binding}]) => <dd key={name}>
                  {name} ← {binding.kind === 'node_output' ? binding.node_id + '.' + binding.port : binding.name || binding.kind}
                </dd>)}
                <dd>输出 · {Object.keys(node.outputs).join('、') || '—'}</dd>
              </div>)}
              <div className="break-all">快照 {selected.release_id} · {loaded.current.content_sha256}</div>
            </dl>
          </details>
        </>}
      <VersionImpact reports={reports} selected={selected} compare={comparison} byRun={rounds.byRun} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <h4 className="font-semibold">关联飞轮轮次</h4>
        {!versionRuns.length && <span className="text-slate-500">暂无运行</span>}
        {versionRuns.map(run => <button type="button" className={button} key={run.run_id} onClick={() => onRun(run.run_id)}>
          {roundLabel(run)} · {graphRunStatusLabel(run.status)}
        </button>)}
      </div>
    </>}
  </section>;
}
