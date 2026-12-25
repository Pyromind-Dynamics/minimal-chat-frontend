import { OBSERVATION_POLL_INTERVAL_MS, startObservationPolling } from './observationsPolling.ts';
import type { DashboardAuthoringJob, DashboardView } from './dashboardContract';

// Cover the 620 s runner deadline and allow time for the final template read.
export const DASHBOARD_AUTHORING_MAX_ATTEMPTS = 1 + Math.ceil(11 * 60_000 / OBSERVATION_POLL_INTERVAL_MS);

const authoringErrors = new Map([
  ['presentation_deadline', '看板生成或修订超时'],
  ['runner_deadline', '看板生成任务运行超时'],
  ['model_error', '生成看板时模型调用失败'],
  ['model_aborted', '看板生成已中断'],
  ['model_output_limit', '生成的看板超出模型输出上限'],
  ['presentation_incomplete', '模型未完成看板生成'],
  ['presentation_stage_unsupported', '当前阶段不支持生成看板'],
  ['presentation_reference_unavailable', '无法读取看板参考模板'],
  ['invalid_presentation', '提交的看板格式无效'],
  ['presentation_revision_required', '看板未通过校验'],
  ['invalid_html', '看板页面格式无效'],
  ['registration_attempts_exhausted', '看板登记已达到尝试次数上限'],
  ['presentation_not_inspected', '登记前未检查当前看板'],
  ['presentation_rejected', '看板登记被拒绝'],
  ['invalid_arguments', '看板登记参数无效'],
  ['presentation_not_registered', '看板未完成登记'],
]);
const validationIssues = new Map([
  ['data_section_not_detected', '未检测到数据展示区'],
  ['report_section_not_detected', '未检测到报告详情区'],
  ['train_metrics_reader_not_detected', '未检测到训练指标读取逻辑'],
  ['raw_json_primary_suspected', '可能直接展示了原始 JSON'],
  ['metrics_train_only', '只有训练阶段可以配置指标'],
  ['invalid_presentation', '模板字段或大小不符合要求'],
  ['invalid_html', '页面结构、脚本或指标配置不符合要求'],
]);

export function dashboardAuthoringFailure(job: DashboardAuthoringJob) {
  if (job.status === 'superseded') return '此次调整已由后续请求替代，当前内容已保留。';
  if (job.status !== 'failed') return '';
  const reason = authoringErrors.get(job.error_code ?? '') ?? '看板生成失败';
  const issues = new Set(job.presentation_issues?.map(issue => validationIssues.get(issue.split(':', 1)[0])).filter(Boolean));
  const details = issues.size ? `上次校验提示${[...issues].join('，')}。` : '';
  return `${reason}，当前内容已保留。${details}`;
}

export function startDashboardDiscovery({read, onData, onError, isVisible, previousTemplateId, maxAttempts, onExhausted, isComplete}: {
  read: (signal: AbortSignal) => Promise<DashboardView>;
  onData: (view: DashboardView) => void;
  onError: (error: Error) => void;
  isVisible: () => boolean;
  previousTemplateId?: string;
  maxAttempts?: number;
  onExhausted?: () => void;
  isComplete?: (view?: DashboardView) => boolean;
}) {
  let searching = true;
  let attempts = 0;
  function checkBudget() {
    if (searching && maxAttempts !== undefined && attempts >= maxAttempts) {
      searching = false;
      onExhausted?.();
    }
  }
  return startObservationPolling({
    read: signal => {attempts += 1; return read(signal);},
    isVisible: () => searching && isVisible(),
    onData: view => {
      searching = isComplete ? !isComplete(view) : !view.template || view.template.id === previousTemplateId;
      onData(view);
      checkBudget();
    },
    onError: error => {
      if ('status' in error && [401, 403, 404].includes(Number(error.status))) searching = false;
      if (isComplete?.()) searching = false;
      onError(error);
      checkBudget();
    },
  });
}
