import { getUserInputInterruption, isPrivatePreview } from './toolErrorPresentation.ts';
import type { ActionEvent, ChatEvent, ObservationEvent } from './types';

const toolActivities: Record<string, string> = {
  read: '读取文件',
  search: '搜索',
  grep: '搜索',
  glob: '搜索',
  find: '搜索',
  ls: '查看目录',
  write: '写入文件',
  edit: '编辑文件',
  terminal: '运行命令',
  bash: '运行命令',
  df_check_progress: '查询任务进度',
  inspect_workflow_task: '查询任务进度',
  get_echomind_status: '查询项目状态',
  read_echomind_report: '读取项目报告',
  queue_echomind_requirement: '提交需求',
  df_submit_evaluation: '提交评测',
  df_submit_pipeline: '提交数据处理',
  submit_workflow: '提交工作流',
  validate_workflow_dsl: '检查工作流配置',
  run_checkpoint_eval: '评测检查点',
  get_storage_url: '获取文件预览链接',
  sdk_query: '查询平台数据',
  sdk_describe: '查看平台接口说明',
  get_available_gpu: '查询可用算力',
  handoff_to_platform: '安排平台执行',
  handoff_to_main: '交还 Main Agent',
  inspect_inputs: '检查输入数据',
  record_plan_task: '记录计划任务',
  tool_search: '查找工具',
  set_iteration_plan: '更新实验计划',
  set_preparation_plan: '更新项目计划',
  ask_user: '询问用户',
};

function actionStatus(action: ActionEvent, result?: ObservationEvent['observation']) {
  if (getUserInputInterruption(action.tool_call.name, result)
    || (result && 'status' in result && result.status === 'cancelled')) return 'interrupted';
  if (result?.is_error || result?.operation_status === 'failed') return 'failed';
  return !result || result.operation_status === 'running' ? 'running' : 'completed';
}

export function summarizeToolActivity(events: ChatEvent[], { showFinishedCount = false } = {}):
  { text: string; status: 'running' | 'waiting' | 'finished' } | null {
  const observations = observationsFor(events);
  const completed = new Map<string, number>();
  let current: string | undefined;
  let running = 0;
  let executing = false;
  let failed = 0;
  let interrupted = 0;
  for (const event of events) {
    if (event.kind !== 'ActionEvent') continue;
    const status = actionStatus(event, observations.get(event.id)?.observation);
    const label = activityLabel(event);
    if (status === 'interrupted') {
      interrupted++;
    } else if (status === 'failed') {
      failed++;
    } else if (status === 'running') {
      const waiting = event.tool_call.name === 'ask_user';
      current = waiting ? '等待用户回复' : `正在${label}`;
      running++;
      executing ||= !waiting;
    } else {
      completed.set(label, (completed.get(label) ?? 0) + 1);
    }
  }

  if (current) {
    const text = running > 1 ? `${current}等 ${running} 项操作…` : `${current}…`;
    const finished = showFinishedCount && executing
      ? [...completed.values()].reduce((sum, n) => sum + n, failed + interrupted) : 0;
    return { text: finished ? `${text} · 已结束 ${finished} 项操作` : text, status: executing ? 'running' : 'waiting' };
  }

  const categories = [...completed].sort((left, right) => right[1] - left[1]);
  const parts = categories.slice(0, 2).map(([label, count]) => `${label} ${count} 次`);
  const other = categories.slice(2).reduce((sum, [, count]) => sum + count, 0);
  if (other) parts.push(`其他 ${other} 次`);
  if (failed) parts.push(`${parts.length ? '' : '工具调用'}失败 ${failed} 次`);
  if (interrupted) parts.push(`${parts.length ? '' : '工具调用'}中断 ${interrupted} 次`);
  return parts.length ? { text: parts.join(' · '), status: 'finished' } : null;
}

export function liveToolActivity(activity: ReturnType<typeof summarizeToolActivity>, workingText?: string) {
  if (!workingText) return activity ? { text: activity.text, running: false } : null;
  if (!activity) return { text: workingText, running: true };
  return {
    text: activity.status === 'finished' ? `${workingText} · ${activity.text}` : activity.text,
    running: activity.status !== 'waiting',
  };
}

function activityLabel(event: ActionEvent): string {
  const { name, arguments: raw } = event.tool_call;
  if (name === 'training_analysis') {
    return parseToolArgs(raw).operation === 'report' ? '查询训练报告' : '分析训练结果';
  }
  if (name === 'product_versions') {
    const args = parseToolArgs(raw);
    if (args.action === 'read') return '读取项目产物';
    if (args.action === 'save') return '登记项目产物';
    if (args.action === 'list') return '查询项目版本';
    return '管理项目版本';
  }
  return Object.hasOwn(toolActivities, name) ? toolActivities[name] : '调用工具';
}

function readTitle(args: Record<string, unknown>) {
  const path = args.path ?? args.file_path;
  if (typeof path !== 'string' || isPrivatePreview(path)
    || /[\p{Cc}\p{Cf}?#]|:\/\//u.test(path)) return;
  const parts = path.split(/[/\\]/);
  const file = parts.at(-1);
  const safeName = (name?: string) => name && /^[\p{L}\p{N}_][\p{L}\p{N}_. +()-]*$/u.test(name)
    && !/^(?:id_rsa|id_ed25519|credentials)(?:\.|$)|\.(?:pem|key|p12)$/i.test(name);
  if (!file || !safeName(file)) return;
  const skill = parts.at(-2);
  const target = file === 'SKILL.md' && safeName(skill) ? skill + '/' + file : file;
  return '读取文件 · ' + (target.length > 72 ? target.slice(0, 45) + '…' + target.slice(-24) : target);
}

export function activityTitle(action: ActionEvent, active: boolean) {
  const { name, arguments: raw } = action.tool_call;
  if (name === 'terminal' || name === 'bash' || name === 'read') {
    const args = parseToolArgs(raw);
    const nested = name !== 'read' && args.mode === 'functions.terminal' && args.parameters;
    const value = args.activity_title ?? (nested && typeof nested === 'object' && 'activity_title' in nested
      ? nested.activity_title : undefined);
    if (typeof value === 'string' && value.trim() && value.length <= 80 && !isPrivatePreview(value) && !/[\p{Cc}\p{Cf}`<>]/u.test(value)
      && (name !== 'read' || !/[/\\]/.test(value))) {
      return value.trim();
    }
    if (name === 'read') return readTitle(args) ?? activityLabel(action);
  }
  if (name === 'ask_user' && active) return '等待用户回复';
  const label = activityLabel(action);
  return !active && label === '调用工具' && /^[\w.-]{1,64}$/.test(name) && !isPrivatePreview(name) ? name : label;
}

export function toolActivityHeading(events: ChatEvent[]) {
  const results = observationsFor(events);
  const finished: { title: string; count: number; failed: boolean }[] = [];
  let heading: { name: string; title: string; active: boolean } | undefined;
  let failed = 0;
  let interrupted = 0;
  for (const action of events) {
    if (action.kind !== 'ActionEvent') continue;
    const status = actionStatus(action, results.get(action.id)?.observation);
    const active = status === 'running';
    const title = activityTitle(action, active);
    if (active || !heading?.active) heading = { name: action.tool_call.name, title, active };
    if (active) continue;
    if (status === 'failed') failed++;
    if (status === 'interrupted') interrupted++;
    // Only collapse adjacent repeats, preserving the order of distinct calls.
    const previous = finished.at(-1);
    if (previous?.title === title) {
      previous.count++;
      previous.failed ||= status === 'failed';
    } else {
      finished.push({ title, count: 1, failed: status === 'failed' });
    }
  }
  if (heading) return { ...heading, finished, failed, interrupted };
}

export function observationsFor(events: ChatEvent[]): Map<string, ObservationEvent> {
  const byActionId = new Map<string, ObservationEvent>();
  for (const event of events) {
    if (event.kind === 'ObservationEvent' && event.action_id) byActionId.set(event.action_id, event);
  }
  return byActionId;
}

export function parseToolArgs(args: Record<string, unknown> | string): Record<string, unknown> {
  if (typeof args !== 'string') return args;
  try {
    const parsed = JSON.parse(args) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return { arguments: args };
  }
  return { arguments: args };
}
