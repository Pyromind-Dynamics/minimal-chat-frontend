import { isRecord, type FullProjectInfo, type GraphRun, type ProjectNode, type ReviewedRuntimeContract } from './echomindRuntime.ts';

export type PublicationStep = 1 | 2 | 3 | 4;
export type DebugSettings = {training_strategy?: 'published'} | {training_strategy: 'quick'; sample_limit: number};
export type ReleaseReview = ReviewedRuntimeContract & {summary?: string; expected_base_version?: number};

export interface DashboardMetric {
  key: string;
  label: string;
  unit: string;
  direction: 'maximize' | 'minimize' | null;
  primary: boolean;
}

export interface ReleaseVersion {
  dashboard_metrics?: DashboardMetric[] | null;
  version: number;
  release_id: string;
  published_by: string;
  published_at: string;
  summary: string;
  source_version: number | null;
  first_round: number | null;
  run_ids: string[];
  release_ids: string[];
  resource_config?: Record<string, number | boolean | string | null>;
  dashboard_ids?: Record<string, string>;
}

export interface ReleaseDraft {
  draft_id: string;
  scheduled_at?: string | null;
  schedule_error?: string | null;
  base_version: number;
  source_version: number;
  step: PublicationStep;
  summary: string;
  project: FullProjectInfo;
}

export interface PublicationHistory {
  versions: ReleaseVersion[];
  active_version: number | null;
  active_release_id: string | null;
  draft: ReleaseDraft | null;
}

// Python serializes microseconds while Date.parse truncates after milliseconds.
function timeMicros(timestamp: string) {
  const fraction = /\.(\d+)/.exec(timestamp)?.[1] ?? '';
  return Date.parse(timestamp) * 1000 + Number(fraction.padEnd(6, '0').slice(3, 6));
}

export function indexPublishedRounds(records: ReleaseVersion[], runs: GraphRun[]) {
  const byRun = new Map<string, number>();
  const byRelease = new Map<string, Array<{version: ReleaseVersion; start: number}>>();
  const versions = records.map(record => {
    const version: ReleaseVersion = {...record, run_ids: [], first_round: null};
    const start = timeMicros(record.published_at);
    for (const id of record.release_ids) {
      const entries = byRelease.get(id) ?? [];
      entries.push({version, start});
      byRelease.set(id, entries);
    }
    return version;
  });
  const published = runs.filter(run => run.execution_mode === 'published')
    .sort((a, b) => a.round_no - b.round_no || a.run_id.localeCompare(b.run_id));
  for (const run of published) {
    const time = timeMicros(run.created_at);
    const match = byRelease.get(run.release_id)?.findLast(item => item.start <= time);
    if (!match) continue;
    match.version.first_round ??= run.round_no;
    match.version.run_ids.push(run.run_id);
    byRun.set(run.run_id, match.version.version);
  }
  return {versions, byRun};
}

export function supportsQuickDebug(nodes: ProjectNode[]) {
  const trains = nodes.filter(node => node.type === 'train');
  const datasets = nodes.filter(node => node.type === 'dataset');
  if (trains.length !== 1 || datasets.length > 1) return false;
  const [train] = trains;
  if (train.executor !== 'train_runtime' || !isRecord(train.config.train_runtime)) return false;
  const [dataset] = datasets;
  const source = train.inputs.train_dataset?.binding;
  if (dataset && (source?.kind !== 'node_output' || source.node_id !== dataset.id)) return false;
  const batch = dataset ? dataset.inputs.source_batch?.binding : source;
  return batch?.kind === 'run_input' && !!batch.name;
}

const stageLabels: Record<string, string> = {dataset: 'Dataset', train: 'Train', evaluator: 'Eval', eval: 'Eval'};

export function stageLabel(node: ProjectNode) {
  return stageLabels[node.type] || node.title || node.id;
}

export function executionOrder(nodes: ProjectNode[], edges: Array<{source: string; target: string}>) {
  const remaining = new Set(nodes.map(node => node.id));
  const ordered: ProjectNode[] = [];
  while (remaining.size) {
    const ready = nodes.filter(node => remaining.has(node.id)
      && !edges.some(edge => edge.target === node.id && remaining.has(edge.source)));
    if (!ready.length) return nodes;
    for (const node of ready) {
      ordered.push(node);
      remaining.delete(node.id);
    }
  }
  return ordered;
}
