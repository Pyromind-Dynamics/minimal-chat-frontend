import { isRecord, type ProjectNode, type PublishedGraph } from './echomindRuntime.ts';
import { executionOrder, stageLabel, type ReleaseVersion } from './echomindPublication.ts';
import { compactModel } from './flywheelDashboard.ts';

export type PlanGraph = Pick<PublishedGraph, 'nodes' | 'edges' | 'adopted_debug_run'>
  & Partial<Pick<PublishedGraph, 'promotion_policy' | 'runtime_requirements' | 'execution_profile'>>;
export type Fact = {
  label: string;
  value: string;
  path?: string;
  digest?: string;
  identity?: string;
  secondary?: boolean;
};
type Change = {label: string; before?: string; after?: string};

const parameters: Record<string, string> = {
  learning_rate: '学习率', max_steps: '最大训练步数', num_epochs: '训练轮数',
  batch_size: '训练批量', grad_accum: '梯度累积', num_generations: '每条生成数',
  save_steps: '保存间隔', gpu_count: '训练 GPU 数量', max_seq_length: '最大序列长度',
  lora_rank: 'LoRA 秩', temperature: '采样温度', max_completion_length: '最大生成长度',
};
const resourceLabels = {
  batch_size: '每批条数', time_per_round_seconds: '采集周期（秒）', trajectory_buffer_size: '缓冲条数',
  gpu_card: '推理 GPU 型号', gpu_count: '推理 GPU 数量', auto_trigger: '自动触发', poll_interval_seconds: '检查间隔（秒）',
};

function text(value: unknown) {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string' || value.length > 512 || /[?#\r\n]/.test(value)) return undefined;
  return value.trim() || undefined;
}

function name(value: unknown) {
  const result = text(value);
  return result && !/[a-f0-9]{32,}|[\\/]/i.test(result) ? result : undefined;
}

function pathOf(value: unknown) {
  const path = text(value);
  return path && !path.includes('@') && !path.includes('://') ? path : undefined;
}

function records(items: unknown) {
  return Array.isArray(items) ? items.filter(isRecord) : [];
}

function workflowItems(node: ProjectNode) {
  const runtime = node.config.train_runtime;
  if (!isRecord(runtime) || !isRecord(runtime.workflow)) return [];
  return records(runtime.workflow.nodes).flatMap(({data}) =>
    isRecord(data) && typeof data.nodeType === 'string' && isRecord(data.config)
      ? [{kind: data.nodeType, config: data.config}] : []);
}

function rewardLabel(reward: Record<string, unknown>, nodes: ProjectNode[]) {
  const path = pathOf(reward.directory);
  const digest = text(reward.manifest_sha256);
  const fallback = [name(reward.name), '已冻结的项目评分规则'].filter(Boolean).join(' · ');
  if (!path || !digest) return fallback;
  const workspacePath = (uri: string) => uri.replace(/^\/workspace\//, '/');
  const prefix = workspacePath(path).replace(/\/+$/, '') + '/';
  const names = new Set<string>();
  let shared = false;
  for (const node of nodes) {
    const runtime = node.config.train_runtime;
    if (!isRecord(runtime) || !isRecord(runtime.replay_binding)) continue;
    const assets = runtime.replay_binding.assets;
    if (!isRecord(assets) || !Object.entries(assets).some(([file, hash]) =>
      workspacePath(file) === prefix + 'manifest.json' && hash === digest)) continue;
    shared = true;
    for (const {kind, config} of workflowItems(node)) {
      const entry = pathOf(config.entry);
      const label = name(config.name);
      if (kind.startsWith('RewardItem') && label && entry && !entry.split('/').includes('..')
        && workspacePath(entry).startsWith(prefix)) names.add(label);
    }
  }
  return shared ? [[...names].join('、') || name(reward.name), '训练与评测共用 · 已冻结'].filter(Boolean).join(' · ') : fallback;
}

function resourceName(node: ProjectNode, uri?: string) {
  if (!uri) return;
  const resources = records(node.config.resources).filter(resource => resource.uri === uri);
  if (resources.length === 1) return name(resources[0].name);
}

function trainingFacts(node: ProjectNode, nodes: ProjectNode[]) {
  const facts: Fact[] = [];
  const batch = node.inputs.train_dataset?.binding;
  if (batch?.kind === 'node_output') {
    const source = nodes.find(item => item.id === batch.node_id);
    facts.push({label: '训练数据', value: '来自 ' + (source ? stageLabel(source) : '上游节点'), identity: batch.node_id ?? undefined});
  }
  if (batch?.kind === 'run_input') facts.push({label: '训练数据', value: '直接读取本轮带标注批次'});
  if (batch?.kind === 'literal') {
    const path = pathOf(batch.value);
    facts.push({label: '训练数据', value: resourceName(node, path) || name(path?.split('/').at(-1)) || '固定训练集', path});
  }
  const methods = new Set<string>();
  const values = new Map<string, Set<string>>();
  for (const {kind, config} of workflowItems(node)) {
    const algorithm = /^ModelTrain([A-Za-z0-9_]{1,32})Node$/.exec(kind)?.[1];
    if (algorithm) methods.add(algorithm);
    if (!algorithm && !/(Training|Dataset|Lora).*ConfigBuilder.*Node$/i.test(kind)) continue;
    for (const key of Object.keys(parameters)) {
      const value = text(config[key]);
      if (!value || !Number.isFinite(Number(value))) continue;
      if (!values.has(key)) values.set(key, new Set());
      values.get(key)!.add(value);
    }
  }
  if (methods.size) facts.unshift({label: '训练方式', value: [...methods].join('、')});
  for (const [key, items] of values) {
    facts.push({label: parameters[key], value: [...items].join('、'), secondary: !['max_steps', 'num_epochs', 'learning_rate'].includes(key)});
  }
  return facts;
}

const standardMetricNames: Record<string, string> = {
  mean_overall_score: '平均得分', pass_rate: '通过率', accuracy: '准确率', precision: '精确率', recall: '召回率',
};

export function metricName(key: string, version?: ReleaseVersion) {
  return version?.dashboard_metrics?.find(item => item.key === key)?.label
    || (Object.hasOwn(standardMetricNames, key) ? standardMetricNames[key] : key);
}

function evaluationFacts(node: ProjectNode, nodes: ProjectNode[], version?: ReleaseVersion) {
  const facts: Fact[] = [];
  const runtime = node.config.evaluator_runtime;
  const native = isRecord(runtime) && isRecord(runtime.native_evaluation) ? runtime.native_evaluation : {};
  const config = isRecord(native.config) ? native.config : {};
  const binding = node.inputs.validation_dataset?.binding;
  const dataset = text(native.dataset_sha256);
  if (binding || dataset) {
    const path = binding?.kind === 'literal' ? pathOf(binding.value) : undefined;
    const fallback = binding && binding.kind !== 'literal' ? '运行时绑定' : '固定验证集';
    facts.push({label: '评测集', value: resourceName(node, path) || name(path?.split('/').at(-1)) || fallback, path, digest: dataset});
  }
  if (!isRecord(runtime)) return facts;
  const strategy = runtime.checkpoint_mode === 'all_saved' ? '逐个评测已保存的 checkpoint' : name(runtime.checkpoint_mode);
  const platform = runtime.provider === 'pyromind.platform.evaluation' ? '平台评测' : '';
  if (strategy || platform) facts.push({label: '评测策略', value: [platform, strategy].filter(Boolean).join(' · ')});
  if (isRecord(config.frozen_reward)) {
    const reward = config.frozen_reward;
    facts.push({label: 'Reward', value: rewardLabel(reward, nodes), digest: text(reward.manifest_sha256)});
  }
  const path = pathOf(native.script_uri);
  if (path || native.script_sha256) {
    facts.push({label: '评测脚本', value: name(path?.split('/').at(-1)) || '已记录脚本校验值', path, digest: text(native.script_sha256)});
  }
  if (Array.isArray(native.ranking_order)) {
    const keys = native.ranking_order.map(name).filter((key): key is string => !!key);
    const labels = keys.map(key => metricName(key, version));
    if (labels.length) facts.push({label: '选模优先级', value: labels.join(' → '), identity: JSON.stringify(keys)});
  }
  const sequence = text(native.plan_sequence);
  const task = records(node.config.tasks).find(item => native.task_id && item.id === native.task_id);
  if (sequence) facts.push({label: '研发来源', value: ['第 ' + sequence + ' 版研发计划', name(task?.name)].filter(Boolean).join(' · '), secondary: true});
  return facts;
}

export function planSections(graph: PlanGraph, version?: ReleaseVersion) {
  const nodes = executionOrder(graph.nodes, graph.edges);
  return nodes.map(node => {
    const facts: Fact[] = [];
    const base = node.inputs.base_model?.binding;
    if (base) {
      const follows = node.config.follow_serving_model === true || (base.kind === 'runtime_slot' && base.name === 'serving_model');
      const path = !follows && base.kind === 'literal' ? pathOf(base.value) : undefined;
      const fixed = resourceName(node, path) || (path && name(compactModel(path)));
      facts.push({label: '基模', value: follows ? '跟随线上模型' : fixed || (base.kind === 'literal' ? '固定模型' : '运行时绑定'), path,
        secondary: node.type !== 'train'});
    }
    if (node.type === 'train') facts.push(...trainingFacts(node, nodes));
    facts.push(...evaluationFacts(node, nodes, version));
    const evidence = node.config.development_evidence;
    const task = isRecord(evidence) && name(evidence.task_id);
    if (task) facts.push({label: '平台任务', value: '#' + task, secondary: true});
    const stage = stageLabel(node);
    const title = name(node.title);
    const peers = nodes.filter(item => stageLabel(item) === stage);
    const unique = title && title !== stage && peers.filter(item => name(item.title) === title).length === 1;
    const label = peers.length === 1 ? stage : stage + ' · ' + (unique ? title : peers.indexOf(node) + 1);
    return {node, label, facts};
  });
}

function stable(value: unknown) {
  return JSON.stringify(value, (_, item: unknown) => isRecord(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

export function versionFacts(version: ReleaseVersion) {
  const facts: Fact[] = [];
  for (const [key, label] of Object.entries(resourceLabels)) {
    const value = version.resource_config?.[key];
    if (value != null) facts.push({label, value: typeof value === 'boolean' ? (value ? '已启用' : '未启用') : String(value)});
  }
  const metrics = version.dashboard_metrics;
  if (metrics?.length) {
    const labels = metrics.map(item => {
      const order = item.direction === 'maximize' ? '越高越好' : item.direction === 'minimize' ? '越低越好' : '';
      return [item.label, item.primary && '主指标', order].filter(Boolean).join(' · ');
    });
    facts.push({label: '飞轮指标', value: labels.join('、'), identity: stable(metrics)});
  }
  return facts;
}

export function debugSource(graph: PlanGraph) {
  const debug = graph.adopted_debug_run;
  if (!debug) return;
  const date = debug.finished_at && new Date(debug.finished_at);
  const time = date && Number.isFinite(date.getTime()) ? date.toLocaleString() : undefined;
  return [name(debug.source_project_name), time, '已采用调试结果'].filter(Boolean).join(' · ');
}

function compareFacts(before: Fact[], after: Fact[], prefix = '') {
  const left = new Map(before.map(item => [item.label, item]));
  const right = new Map(after.map(item => [item.label, item]));
  const changes: Change[] = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(key);
    const b = right.get(key);
    const label = prefix + key;
    if (a?.digest && b?.digest && a.digest !== b.digest) {
      changes.push({label, before: a.value, after: b.value + ' · 内容已更新'});
    } else if (a && b && a.digest !== b.digest) {
      changes.push({label, before: a.value + (a.digest ? '' : ' · 未记录校验值'), after: b.value + (b.digest ? '' : ' · 未记录校验值')});
    } else if (a?.path !== b?.path && a && b) {
      const note = a.digest ? '路径变更，内容相同' : '路径变更';
      changes.push({label, before: a.value, after: b.value + ' · ' + note});
    } else if ((a?.identity ?? a?.value) !== (b?.identity ?? b?.value)) {
      const sameName = a && b && a.value === b.value;
      changes.push({label, before: a?.value, after: sameName ? b.value + ' · 配置已更新' : b?.value});
    }
  }
  return changes;
}

function executionFields(node: ProjectNode) {
  if (node.config.follow_serving_model !== true || !node.inputs.base_model) return node;
  const config = {...node.config};
  delete config.follow_serving_model;
  const model = node.inputs.base_model;
  const binding = {kind: 'runtime_slot', name: 'serving_model', node_id: null, port: null, value: null};
  return {...node, config, inputs: {...node.inputs, base_model: {...model, binding}}};
}

export function planDifferences(from: PlanGraph, to: PlanGraph, before?: ReleaseVersion, after?: ReleaseVersion) {
  const changes: Change[] = [];
  const left = new Map(planSections(from, before).map(section => [section.node.id, section]));
  const right = new Map(planSections(to, after).map(section => [section.node.id, section]));
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(id);
    const b = right.get(id);
    if (!a || !b) {
      changes.push({label: a ? '移除环节' : '新增环节', before: a?.label, after: b?.label});
      continue;
    }
    const fields = compareFacts(a.facts, b.facts, b.label + ' · ');
    changes.push(...fields);
    const current = executionFields(a.node);
    const next = executionFields(b.node);
    const groups = {
      环节类型: 'type', 执行方式: 'launch_mode', 执行器: 'executor', 工作流: 'implementation_digest',
      输入: 'inputs', 输出: 'outputs', 配置: 'config', 策略: 'policies',
    } as const;
    const changed = Object.entries(groups).filter(([, key]) => stable(current[key]) !== stable(next[key]));
    const other = changed.filter(([, key]) => {
      if (key === 'inputs') return !fields.some(item => / · (基模|评测集|训练数据)$/.test(item.label));
      if (key === 'config') return !fields.length;
      return true;
    });
    if (other.length) changes.push({label: b.label + ' · 执行设置', before: '原设置', after: other.map(([key]) => key).join('、') + '已更新'});
  }
  const edges = (graph: PlanGraph) => graph.edges.map(edge => [edge.source, edge.target]).sort();
  const describe = (graph: PlanGraph, sections: typeof left) => edges(graph)
    .map(([a, b]) => (sections.get(a)?.label || a) + ' → ' + (sections.get(b)?.label || b)).join('、');
  if (stable(edges(from)) !== stable(edges(to))) {
    changes.push({label: '流程连接', before: describe(from, left), after: describe(to, right)});
  }
  if (from.adopted_debug_run?.run_id !== to.adopted_debug_run?.run_id) {
    changes.push({label: '调试来源', before: debugSource(from) || '未关联调试', after: debugSource(to) || '未关联调试'});
  }
  if (before && after) {
    if (from.execution_profile && to.execution_profile && from.execution_profile !== to.execution_profile) {
      changes.push({label: '执行环境', before: from.execution_profile, after: to.execution_profile});
    }
    if (from.runtime_requirements && to.runtime_requirements && stable(from.runtime_requirements) !== stable(to.runtime_requirements)) {
      changes.push({label: '运行资源要求', before: '原设置', after: '资源要求已更新'});
    }
    const bothHaveMetrics = before.dashboard_metrics != null && after.dashboard_metrics != null;
    const visible = (fact: Fact) => bothHaveMetrics || fact.label !== '飞轮指标';
    changes.push(...compareFacts(versionFacts(before).filter(visible), versionFacts(after).filter(visible)));
    const oldIds = before.dashboard_ids;
    const newIds = after.dashboard_ids;
    if (oldIds && newIds) {
      for (const id of new Set([...Object.keys(oldIds), ...Object.keys(newIds)])) {
        if (oldIds[id] === newIds[id]) continue;
        const label = right.get(id)?.label || left.get(id)?.label || id;
        changes.push({label: label + ' 看板', before: oldIds[id] ? '已配置' : '未配置',
          after: newIds[id] ? oldIds[id] ? '看板已更新' : '已配置' : '未配置'});
      }
    }
    if (from.promotion_policy && to.promotion_policy && stable(from.promotion_policy) !== stable(to.promotion_policy)) {
      const policy = (item: NonNullable<PlanGraph['promotion_policy']>) => [
        item.metric, item.direction === 'maximize' ? '越高越好' : '越低越好',
        '最小提升 ' + item.minimum_gain, item.require_candidate_healthy && '要求候选模型健康',
      ].filter(Boolean).join(' · ');
      changes.push({label: '模型晋级条件', before: policy(from.promotion_policy), after: policy(to.promotion_policy)});
    }
  }
  return changes;
}
