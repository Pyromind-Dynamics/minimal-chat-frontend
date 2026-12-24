import { useCallback, useEffect, useRef, useState } from 'react';
import type { RequestOptions } from '../api';
import type { PublishedGraph } from '../echomindRuntime';
import type { DashboardRound } from '../flywheelDashboard';
import { ProjectReportViewer } from './ProjectReportViewer';
import { ProjectModelSwitch, type ModelSwitchChoice } from './ProjectModelSwitch';
import { getRuntimeSlot, type ProjectRuntimeSlot } from '../echomindResources';
import {
  candidateLabel, candidateRanking, comparable, deployable, deploymentActive, deploymentHistory,
  formatModelMetric, modelReports, modelSwitchReady, rankCandidates, readableReport, refreshModelReport,
  servingDeployment, startDeployment, type DeploymentRecord, type ModelEvaluationRecord,
} from '../echomindOperations';

const button = 'rounded border bg-white px-3 py-1.5 text-xs disabled:opacity-40';
const section = 'min-w-0 rounded-lg border bg-white p-4 xl:col-span-2';
const reportLabels = {pending: '待读取', ready: '已归档', invalid: '评测无效', unavailable: '读取失败'};
const checkpointLabels = {waiting: '等待评测', running: '正在评测', completed: '评测完成', failed: '评测失败', canceled: '评测已取消'};
const reportVersion = (item: ModelEvaluationRecord) => `${item.candidate_id}:${item.checkpoint_attempt ?? 0}:${item.metrics_uri ?? item.report_uri ?? ''}`;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function ProjectModelOperations({ offline, projectId, requestOptions, publication, rounds = [], onOpenRun, onReportsChanged, onVerifiedServingSlot }: {
  offline?: React.ReactNode;
  rounds?: DashboardRound[];
  projectId: string; requestOptions: RequestOptions; publication: PublishedGraph | null; onOpenRun: (runId: string) => void;
  onReportsChanged?: (reports: ModelEvaluationRecord[], error: string, loading: boolean) => void;
  onVerifiedServingSlot?: (slot: ProjectRuntimeSlot) => void;
}) {
  const [candidates, setCandidates] = useState<ModelEvaluationRecord[]>([]);
  const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
  const [slot, setSlot] = useState<ProjectRuntimeSlot | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [group, setGroup] = useState('');
  const [ranking, setRanking] = useState<{metric: string; ascending?: boolean}>();
  const [deploymentChoice, setDeploymentChoice] = useState<ModelSwitchChoice | null>(null);
  const [openReport, setOpenReport] = useState<string | null>(null);
  const switchSection = useRef<HTMLElement>(null);
  const generation = useRef(0);
  const pendingAction = useRef(false);
  const hydrated = useRef(new Set<string>());
  const requests = useRef(new Map<string, string>());

  const refresh = useCallback(async () => {
    const epoch = generation.current;
    const [reports, history, resources] = await Promise.allSettled([
      modelReports(projectId, requestOptions), deploymentHistory(projectId, requestOptions), getRuntimeSlot(projectId, requestOptions),
    ]);
    if (epoch !== generation.current) return;
    const nextErrors: Record<string, string> = {};
    if (reports.status === 'fulfilled') setCandidates(reports.value.candidates);
    else nextErrors.reports = messageOf(reports.reason);
    if (history.status === 'fulfilled') setDeployments(history.value);
    else nextErrors.deployments = messageOf(history.reason);
    if (resources.status === 'fulfilled') setSlot(resources.value);
    else { setSlot(null); nextErrors.resources = messageOf(resources.reason); }
    if (history.status === 'fulfilled' && resources.status === 'fulfilled' && resources.value
      && servingDeployment(history.value, resources.value)?.mode === 'paired') {
      onVerifiedServingSlot?.(resources.value);
    }
    setErrors(current => ({...current, reports: '', deployments: '', resources: '', ...nextErrors}));
    setLoading(false);
  }, [projectId, requestOptions, onVerifiedServingSlot]);

  useEffect(() => {
    generation.current += 1;
    pendingAction.current = false;
    setBusy(null);
    void refresh();
    const timer = setInterval(() => void refresh(), 15_000);
    return () => { generation.current += 1; clearInterval(timer); };
  }, [refresh]);

  const reportError = errors.reports ?? '';
  useEffect(() => {
    onReportsChanged?.(candidates, reportError, loading);
  }, [candidates, reportError, loading, onReportsChanged]);

  const readReport = useCallback(async (candidateId: string) => {
    const epoch = generation.current;
    const report = await refreshModelReport(projectId, candidateId, requestOptions);
    if (epoch === generation.current) {
      setCandidates(current => current.map(item => item.candidate_id === candidateId ? report : item));
      setErrors(current => ({...current, [candidateId]: ''}));
    }
  }, [projectId, requestOptions]);

  useEffect(() => {
    const candidate = candidates.find(item => item.report_status === 'pending' && readableReport(item) && !hydrated.current.has(reportVersion(item)));
    if (!candidate) return;
    hydrated.current.add(reportVersion(candidate));
    const epoch = generation.current;
    void readReport(candidate.candidate_id).catch(error => {
      if (epoch === generation.current) setErrors(current => ({...current, [candidate.candidate_id]: messageOf(error)}));
    });
  }, [candidates, readReport]);

  async function act(id: string, operation: () => Promise<void>) {
    if (pendingAction.current) return;
    pendingAction.current = true;
    const epoch = generation.current;
    setBusy(id);
    setErrors(current => ({...current, action: ''}));
    try { await operation(); if (epoch === generation.current) await refresh(); }
    catch (error) { if (epoch === generation.current) setErrors(current => ({...current, action: messageOf(error)})); }
    finally {
      if (epoch === generation.current) {
        pendingAction.current = false;
        setBusy(null);
      }
    }
  }

  const activeDeployment = deployments.find(deploymentActive);
  const currentDeployment = servingDeployment(deployments, slot);
  const switchReadError = [errors.resources, errors.deployments].filter(Boolean).join(' · ');
  const groups = [...new Set(candidates.flatMap(item => item.comparison_group ? [item.comparison_group] : []))];
  const {metrics, metric, direction} = candidateRanking(candidates, group, rounds, publication, ranking?.metric);
  const ascending = ranking?.metric === metric && ranking.ascending != null ? ranking.ascending : direction === 'minimize';
  const visible = group ? rankCandidates(candidates, group, metric, ascending) : candidates;
  const compared = selected.map(id => candidates.find(item => item.candidate_id === id)).filter((item): item is ModelEvaluationRecord => !!item);
  const canCompare = compared.length === 2 && comparable(compared[0], compared[1]);
  async function deploy() {
    if (!deploymentChoice || !modelSwitchReady(publication, slot) || activeDeployment || switchReadError) return;
    const epoch = generation.current;
    const choice = deploymentChoice;
    const key = JSON.stringify(choice);
    const requestId = requests.current.get(key) ?? crypto.randomUUID();
    requests.current.set(key, requestId);
    const record = await startDeployment(projectId, choice, requestId, requestOptions);
    requests.current.delete(key);
    if (epoch !== generation.current) return;
    setDeployments(current => [record, ...current.filter(item => item.deployment_id !== record.deployment_id)]);
    setDeploymentChoice(null);
  }

  return <>
    <ProjectModelSwitch offline={offline} sectionRef={switchSection} publication={publication} slot={slot} candidates={candidates}
      history={deployments} currentDeployment={currentDeployment} activeDeployment={activeDeployment}
      choice={deploymentChoice} busy={!!busy} loading={loading} readError={switchReadError}
      actionError={errors.action} onChoose={setDeploymentChoice} onConfirm={() => void act('deploy', deploy)} />
    <section className={section} aria-label="模型与评测报告">
      <h3 className="text-sm font-semibold">模型与评测报告</h3>
      <p className="mt-1 text-xs text-slate-500">分数来自本 Project 的 Eval 产物。评测完成不自动上线；只有评测集和规则等条件一致的版本才可比较。</p>
      {errors.reports && <p role="alert" className="mt-2 text-xs text-red-700">{errors.reports}</p>}
      <div className="my-3 flex flex-wrap gap-2">
        <select aria-label="评测比较组" className="max-w-72 rounded border p-1 text-xs" value={group}
          onChange={event => { setGroup(event.target.value); setRanking(undefined); }}>
          <option value="">全部版本 · 按时间查看</option>
          {groups.map((value, index) => <option key={value} value={value}>相同评测口径 {index + 1} · {value.slice(0, 8)}</option>)}
        </select>
        {group && metric && <>
          <select aria-label="排名指标" className="rounded border p-1 text-xs" value={metric} onChange={event => setRanking({metric: event.target.value})}>
            {metrics.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
          <select aria-label="排名方向" className="rounded border p-1 text-xs" value={ascending ? 'asc' : 'desc'}
            onChange={event => setRanking({metric, ascending: event.target.value === 'asc'})}>
            <option value="desc">从高到低{direction === 'maximize' && '（推荐）'}</option>
            <option value="asc">从低到高{direction === 'minimize' && '（推荐）'}</option>
          </select>
        </>}
      </div>
      {loading && <p className="text-xs">正在读取模型记录…</p>}
      {!loading && !candidates.length && <p className="text-xs text-slate-500">还没有完成训练与评测的模型版本。</p>}
      {group && !visible.length && <p className="text-xs text-slate-500">该比较组暂无可排名的评测指标。</p>}
      <div className="space-y-3">{visible.map(candidate => <ModelReportCard key={candidate.candidate_id} candidate={candidate}
        selected={selected.includes(candidate.candidate_id)} current={currentDeployment?.candidate_id === candidate.candidate_id}
        busy={!!busy || !!activeDeployment} error={errors[candidate.candidate_id]}
        onSelect={() => setSelected(current => current.includes(candidate.candidate_id) ? current.filter(id => id !== candidate.candidate_id) : [...current.slice(-1), candidate.candidate_id])}
        onRead={() => void act('read-report', () => readReport(candidate.candidate_id))}
        onView={() => setOpenReport(candidate.candidate_id)}
        onRun={() => onOpenRun(candidate.run_id)} onDeploy={() => {
          setDeploymentChoice({candidate_id: candidate.candidate_id});
          switchSection.current?.focus({preventScroll: true});
          switchSection.current?.scrollIntoView({block: 'start'});
        }} />)}</div>
      {openReport && <ProjectReportViewer key={openReport} projectId={projectId} candidateId={openReport}
        provider={candidates.find(item => item.candidate_id === openReport)?.provider}
        requestOptions={requestOptions} onClose={() => setOpenReport(null)} />}
      {compared.length === 2 && (canCompare ? <div className="mt-3 overflow-x-auto rounded border p-3">
        <h4 className="mb-2 text-xs font-semibold">所选模型对比 · 相同评测口径</h4>
        <table className="w-full text-left text-xs"><thead><tr><th>指标</th>{compared.map(item => <th key={item.candidate_id}>{candidateLabel(item)}</th>)}</tr></thead>
          <tbody>{[...new Set(compared.flatMap(item => Object.keys(item.metrics)))].map(name => <tr key={name}><td className="py-1">{name}</td>{compared.map(item => <td key={item.candidate_id}>{formatModelMetric(item.metrics[name])}</td>)}</tr>)}</tbody>
        </table>
      </div> : <p role="status" className="mt-3 rounded bg-amber-50 p-2 text-xs">所选版本的评测口径不同或指纹不完整，不进行分数比较。</p>)}
    </section>

  </>;
}

export function ModelReportCard({candidate, selected, current, busy, error, onSelect, onRead, onRun, onDeploy, onView}: {
  candidate: ModelEvaluationRecord; selected: boolean; current: boolean; busy: boolean; error?: string;
  onSelect: () => void; onRead: () => void; onRun: () => void; onDeploy: () => void;
  onView?: () => void;
}) {
  return <article className="rounded border p-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="flex items-center gap-2"><input type="checkbox" checked={selected} onChange={onSelect} />
        <span className="font-medium">{candidateLabel(candidate)}{candidate.execution_mode === 'debug' ? ' · 调试' : ''}</span>
      </label>
      <span>{candidate.checkpoint_status ? `${checkpointLabels[candidate.checkpoint_status]} · ` : ''}{reportLabels[candidate.report_status]}{current ? ' · 当前线上模型' : ''}</span>
    </div>
    <p className="mt-2 text-slate-500">{new Date(candidate.created_at).toLocaleString()} · 批次 {candidate.source_batch_id ?? '手动运行'}</p>
    <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1">{Object.entries(candidate.metrics).slice(0, 8).map(([name, value]) => <div key={name}><dt className="inline text-slate-500">{name} </dt><dd className="inline font-medium">{formatModelMetric(value)}</dd></div>)}</dl>
    <details className="mt-2"><summary className="cursor-pointer text-blue-700">评测标准、模型与报告</summary>
      <p className="mt-2 break-all text-slate-500">训练起点：{candidate.training_base_uri ?? '未记录'}</p>
      <p className="mt-1 break-all text-slate-500">模型：{candidate.model_uri}</p>
      <p className="mt-1 break-all text-slate-500">验证集：{candidate.evaluation_dataset_uri ?? '未记录'}</p>
      <p className="mt-1 break-all text-slate-500">报告：{candidate.report_html_uri ?? candidate.report_uri ?? '尚未生成'}</p>
      <p className="mt-1 text-slate-500">规则指纹：{candidate.evaluation_config_sha256 ?? '待核验'} · 数据指纹：{candidate.dataset_sha256 ?? '待核验'}</p>
      {candidate.pass_threshold !== null && <p className="mt-2">样本通过阈值：{candidate.pass_threshold}（不代表模型上线标准）</p>}
      <ul className="mt-2 space-y-1">{candidate.rubrics.map(rule => <li key={rule.name}>{rule.criterion} · 权重 {rule.weight}{rule.required ? ' · 必须通过' : ''}</li>)}</ul>
      {!candidate.rubrics.length && <p className="mt-2 text-slate-500">尚未读取到评分维度，请读取报告核验。</p>}
      <dl className="mt-2 space-y-1">{Object.entries(candidate.metrics).map(([name, value]) => <div key={name}><dt className="inline">{name}：</dt><dd className="inline">{formatModelMetric(value)}</dd></div>)}</dl>
    </details>
    {candidate.issues.length > 0 && <p role="status" className="mt-2 text-amber-800">{candidate.issues.join(' · ')}</p>}
    {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
    <div className="mt-3 flex flex-wrap gap-2">
      <button className={button} disabled={busy || !readableReport(candidate)} onClick={onRead}>读取评测报告</button>
      {onView && <button className={button} disabled={!readableReport(candidate) || candidate.report_status === 'pending'} onClick={onView}>查看报告与样本</button>}
      <button className={button} onClick={onRun}>查看执行记录</button>
      {candidate.training_strategy !== 'quick' && <button className={button} disabled={busy || !deployable(candidate)} onClick={onDeploy}>在模型切换中选择</button>}
    </div>
    {!deployable(candidate) && <p className="mt-2 text-slate-500">{candidate.training_strategy === 'quick'
      ? '快速验收仅用于验证流程，模型不能上线。' : '只有已验证的生产评测报告和完整模型产物可用于部署。'}</p>}
  </article>;
}
