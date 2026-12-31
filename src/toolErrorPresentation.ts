import type { BaseObservation, ContentItem } from './types';

const LEGACY_TOOL_ERROR_HEADER = '[An error occurred during execution.]';

const ERROR_CODE_LABELS: Record<string, string> = {
  sample_selection_limit: '采样路径数量超过限制',
  tool_timeout: '工具执行超时',
  tool_execution_failed: '工具执行失败（未保存具体原因）',
};

export interface ToolErrorPresentation {
  message: string;
  errorCode: string | null;
  suggestion: string | null;
}

export function getUserInputInterruption(
  toolName: string,
  observation?: BaseObservation,
): { label: string; message: string } | null {
  if (toolName !== 'ask_user') return null;
  switch (observation?.user_input?.status) {
    case 'cancelled': return { label: '已取消', message: '用户已取消本次提问。' };
    case 'interrupted': return { label: '已中断', message: '本次提问已中断，可发送新消息继续。' };
    default: return null;
  }
}

export function getToolErrorPresentation(
  observation: BaseObservation,
): ToolErrorPresentation {
  const errorCode = nonEmptyString(observation.error_code);
  const output = meaningfulText(observation);
  const detailsMessage = nonEmptyString(observation.error_message);
  const message = output
    || detailsMessage
    || (errorCode ? ERROR_CODE_LABELS[errorCode] : null)
    || '工具执行失败（旧记录未保存具体原因）';
  return {
    message,
    errorCode,
    suggestion: nonEmptyString(observation.suggestion),
  };
}

export function getObservationDisplayText(observation: BaseObservation): string {
  const text = meaningfulText(observation);
  if (text) return text;
  if (observation.is_error) return getToolErrorPresentation(observation).message;
  return JSON.stringify(observation.result ?? observation, null, 2);
}

const PRIVATE_PREVIEW_LINE = /(?:\b(?:api[-_ ]?key|access[-_ ]?key|password|secret|cookie|authorization|token|signature|[\w_]+_(?:KEY|TOKEN|SECRET|PASSWORD))["']?\s*[:=]|\b(?:Bearer|Basic)\s+[\w.+~]|--(?:api[-_]?key|password|token)\s+\S)/i;
const PRIVATE_PREVIEW_VALUE = /(?:\bsk-[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|https?:\/\/[^\s]+[?@])/i;
const RESPONSE_PREVIEW_LIMIT = 200;

export function isPrivatePreview(text: string) {
  return PRIVATE_PREVIEW_LINE.test(text) || PRIVATE_PREVIEW_VALUE.test(text);
}

function boundedPreview(text: string): string {
  return text.length > RESPONSE_PREVIEW_LIMIT ? `${text.slice(0, RESPONSE_PREVIEW_LIMIT)}…` : text;
}

export function getToolPreview(
  toolName: string, args: Record<string, unknown>, observation?: BaseObservation,
): string {
  if (observation && (observation.is_error || getUserInputInterruption(toolName, observation))) {
    return getToolResponsePreview(toolName, observation);
  }
  let hint: unknown;
  switch (toolName) {
    case 'terminal': case 'bash': hint = args.command; break;
    case 'read': case 'write': case 'edit': case 'file_editor': case 'ls': hint = args.path; break;
    case 'grep': case 'find': case 'glob': hint = args.pattern; break;
    case 'df_submit_pipeline': hint = args.script_path; break;
    case 'sdk_query': hint = args.operation; break;
    case 'sdk_describe':
      if (Array.isArray(args.symbols)) hint = args.symbols.filter(item => typeof item === 'string').join(', ');
      break;
  }
  if (typeof hint === 'string' && hint.trim()) {
    if (isPrivatePreview(hint)) return '';
    return boundedPreview(hint.trim().split(/\r?\n/, 1)[0]);
  }
  return observation ? getToolResponsePreview(toolName, observation) : '';
}

export function getToolResponsePreview(toolName: string, observation: BaseObservation): string {
  if (observation.operation_status === 'running') return '';
  const text = getUserInputInterruption(toolName, observation)?.message
    ?? (observation.is_error ? getToolErrorPresentation(observation).message : meaningfulText(observation));
  const lines = text.replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, '')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line
    && line !== LEGACY_TOOL_ERROR_HEADER
    && !isPrivatePreview(line));
  // A failed command often prints metrics before its traceback. Prefer the
  // final exception, only after applying the same preview redaction rules.
  if (observation.is_error && (toolName === 'terminal' || toolName === 'bash')) {
    const exception = lines.findLast(line => /^(?:[\w.]*Error|[\w.]*Exception):\s/.test(line));
    if (exception) return boundedPreview(exception);
  }
  return boundedPreview(lines.slice(0, 2).join(' · '));
}

export function getObservationContent(observation: BaseObservation): ContentItem[] {
  if (Array.isArray(observation.content)) return observation.content;
  return Array.isArray(observation.to_llm_content) ? observation.to_llm_content : [];
}

function meaningfulText(observation: BaseObservation): string {
  const preferred = Array.isArray(observation.to_llm_content)
    ? observation.to_llm_content : getObservationContent(observation);
  if (!preferred.length && typeof observation.content === 'string') return observation.content.trim();
  return preferred
    .filter(isTextContent)
    .map((item) => item.text.trim())
    .filter((text) => text && text !== LEGACY_TOOL_ERROR_HEADER)
    .join('\n')
    .trim();
}

function isTextContent(
  item: ContentItem,
): item is Extract<ContentItem, { type: 'text' }> {
  return item.type === 'text';
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
