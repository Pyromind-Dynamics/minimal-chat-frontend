import { useEffect, useState } from 'react';
import type { RequestOptions } from '../api';
import { readEchoMindOperation } from '../productClient';
import { toObservation } from '../productSnapshot';
import type { ActionEvent, ObservationEvent } from '../types';
import { ContentList } from './ContentList';
import { ProgressBlock } from './ProgressBlock';
import { SampleRecordsBlock } from './SampleRecordsBlock';
import { toolInterval } from '../toolDuration';
import { ToolDuration } from './ToolDuration';
import { activityTitle, parseToolArgs } from '../toolActivityPresentation';
import {
  getObservationDisplayText,
  getObservationContent,
  getToolErrorPresentation,
  getToolPreview,
  getUserInputInterruption,
} from '../toolErrorPresentation';

interface ToolCallBlockProps {
  action: ActionEvent;
  observation?: ObservationEvent;
  requestOptions: RequestOptions;
  compact?: boolean | 'main';
}

function ToolIcon({ name }: { name: string }) {
  const path = name === 'terminal' || name === 'bash' ? 'M3 4H21V20H3Z M7 9L10 12 7 15 M13 15H17'
    : name.startsWith('handoff_to_') ? 'M4 7H20L16 3 M20 17H4L8 21'
    : name === 'write' || name === 'edit' ? 'M12 5H5Q3 5 3 7V19Q3 21 5 21H17Q19 21 19 19V13 M10 14L11 10 19 2 22 5 14 13Z'
    : ['grep', 'search', 'find', 'glob'].includes(name) ? 'M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10 M15 15L21 21'
    : name === 'read' ? 'M5 3H14L19 8V21H5Z M9 12H15 M9 16H14'
    : 'M3 4H21V20H3Z M7 16V13 M12 16V8 M17 16V11';
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0 text-slate-500"><path d={path}/></svg>;
}

export function ToolCallBlock({ action, observation: summaryObservation, requestOptions, compact = false }: ToolCallBlockProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [detail, setDetail] = useState<ObservationEvent>();
  const [loadFailed, setLoadFailed] = useState(false);
  const conversationId = action.deferredOutputConversationId;
  useEffect(() => {
    if (!isExpanded || !conversationId || detail) return;
    const controller = new AbortController();
    void readEchoMindOperation(conversationId, action.id, requestOptions, controller.signal)
      .then(item => {
        if (!controller.signal.aborted) setDetail(toObservation(item));
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [action.id, conversationId, detail, isExpanded, requestOptions]);
  const observation = conversationId && detail ? detail : summaryObservation;
  const awaitingDetail = conversationId && !detail;

  const progress = observation?.observation as Record<string, unknown> | undefined;
  const toolName = action.tool_call.name;
  const interruption = getUserInputInterruption(toolName, observation?.observation);
  const running = !interruption && ((compact && !observation) || progress?.operation_status === 'running');
  const cancelled = progress?.status === 'cancelled';
  const node = typeof progress?.node === 'string' ? progress.node : null;
  const command = typeof progress?.command === 'string' ? progress.command : null;
  const verdict = typeof progress?.verdict === 'string' ? progress.verdict : null;
  const phase = typeof progress?.event === 'string' ? ({
    waiting_agent: '等待 Agent 完成节点',
    agent_stage_finished: 'Agent 阶段结束，等待验收',
    verification_started: '正在验收',
    taken_over: '已交由 Agent 接手',
    regression_started: '正在验证兼容场景',
    regression_passed: '场景验证通过',
    regression_failed: '场景验证失败，不发布',
  } as Record<string, string>)[progress.event] : undefined;
  const args = parseToolArgs(action.tool_call.arguments);
  const thought = action.thought
    ?.map((content) => content.text)
    .filter(Boolean)
    .join('\n')
    .trim();

  const main = compact === 'main';
  const summary = compact
    ? getToolPreview(toolName, args, observation?.observation)
    : getSummary(toolName, args);
  const isError = !interruption && Boolean(observation?.observation.is_error);
  const error = isError && observation
    ? getToolErrorPresentation(observation.observation)
    : null;

  const title = activityTitle(action, running);
  const terminal = toolName === 'terminal' || toolName === 'bash';
  const target = main || toolName === 'read' || toolName.startsWith('handoff_to_') || terminal ? '' : getToolPreview(toolName, args);
  const state = interruption?.label ?? (cancelled ? '已取消' : isError ? '失败' : running ? '执行中' : '已成功');
  const showDetails = isExpanded || (!compact && running);
  const obsText = !awaitingDetail && (!compact || showDetails)
    ? interruption?.message ?? (observation ? getObservationDisplayText(observation.observation) : null)
    : null;
  const obsImages = observation && showDetails
    ? getObservationContent(observation.observation).filter((item) => item.type !== 'text')
    : [];

  // DataFlow pipeline submissions get a live progress panel
  const progressOutputDir = toolName === 'df_submit_pipeline'
    ? extractOutputDir(observation)
    : null;

  // Local df_run_pipeline runs surface their output records directly
  const sampleRecords = toolName === 'df_run_pipeline'
    ? extractSampleRecords(observation)
    : null;

  const extraResults = <>
    {progressOutputDir && <ProgressBlock outputDir={progressOutputDir} requestOptions={requestOptions} />}
    {sampleRecords && <SampleRecordsBlock records={sampleRecords.records} recordCount={sampleRecords.recordCount} />}
  </>;

  return (
    <div className={compact ? 'w-full min-w-0' : `border-l-2 mb-3 ml-2 pl-3 ${interruption ? 'border-gray-300' : isError ? 'border-red-400' : 'border-amber-300'}`}>
      {thought && !compact && (
        <p className="mb-2 whitespace-pre-wrap text-xs leading-5 text-purple-700">
          {thought}
        </p>
      )}

      {compact ? <>
        <button type="button" aria-expanded={isExpanded} title={toolName}
          data-tool-running-indicator={main && running || undefined}
          onClick={() => { setLoadFailed(false); setIsExpanded(!isExpanded); }}
          className={`flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-slate-50 focus-visible:outline-offset-[-2px] ${isError ? 'bg-orange-50/60 text-orange-800' : running ? 'bg-violet-50/70 text-violet-700' : 'text-gray-500'}`}>
          <ToolIcon name={toolName} />
          <span className="flex min-w-0 items-center gap-2">
            <span className="max-w-full shrink-0 truncate font-medium" title={title}>{title}</span>
            {title !== toolName && <span className="sr-only">{toolName}</span>}
            {target && <span className="min-w-0 truncate text-xs text-slate-500" title={target}>{target}</span>}
          </span>
          <ToolDuration intervals={[toolInterval(action.timestamp, summaryObservation ?? observation)]} />
          <span className="inline-flex w-9 shrink-0 justify-center whitespace-nowrap text-xs">
            {state === '已成功' ? <>
              <span className="sr-only">{state}</span>
              <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m4 10 4 4 8-9"/></svg>
            </> : state}
          </span>
          <svg aria-hidden="true" viewBox="0 0 16 16" className={`size-3.5 shrink-0 text-slate-400 ${isExpanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m6 4 4 4-4 4"/></svg>
        </button>
        {isError && !main && !isExpanded && <p className="bg-orange-50/60 px-4 pb-2 text-xs leading-5 wrap-anywhere text-orange-800 sm:pl-9">
          {toolName === 'handoff_to_main' && summary?.startsWith('A submitted platform task is pending.')
            ? '交接时工作流仍在运行，等待回调后继续。'
            : summary || (awaitingDetail ? '展开查看失败原因' : '未提供可展示的错误摘要')}
        </p>}
      </> : (
        <button
          type="button"
          aria-expanded={showDetails}
          onClick={() => { setLoadFailed(false); setIsExpanded(!isExpanded); }}
          className="flex cursor-pointer items-center gap-2 text-xs text-gray-600 hover:text-gray-900"
        >
          <span className={`rounded px-1.5 py-0.5 font-mono ${interruption ? 'bg-gray-100 text-gray-600' : isError ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}>
            {toolName}
          </span>
          {(interruption || cancelled || running || isError) && (
            <span className={`shrink-0 rounded px-1.5 py-0.5 font-medium ${interruption || cancelled ? 'bg-gray-100 text-gray-600' : isError ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700'}`}>
              {interruption?.label ?? (cancelled ? '已取消' : running ? '执行中' : '失败')}
            </span>
          )}
          {summary && <span className="text-gray-500">{summary}</span>}
          <ToolDuration intervals={[toolInterval(action.timestamp, observation)]} />
          <span aria-hidden="true" className="shrink-0 text-gray-400">{showDetails ? '▼' : '▶'}</span>
        </button>
      )}

      {(!compact || isExpanded) && <>
        {typeof progress?.validation_case === 'string' && <p className="mt-1 break-all text-xs text-gray-600">验证案例：{progress.validation_case}{typeof progress.candidate_version === 'string' ? ` · 候选版本 ${progress.candidate_version}` : ''}</p>}
        {phase && <p className="mt-1 text-xs text-blue-600">{phase}</p>}
        {node && <p className="mt-1 break-all text-xs text-gray-600">当前节点：{node}{verdict ? ` · 验收：${verdict}` : ''}</p>}
      </>}
      {showDetails && (
        <div className={`mt-2 min-w-0 space-y-2 ${compact ? 'mb-2 ml-2 max-h-[min(15rem,32dvh)] overflow-auto border-l-2 border-slate-200 pr-2 pb-1 pl-3.5' : ''}`}
          tabIndex={compact ? 0 : undefined} role={compact ? 'region' : undefined}
          aria-label={compact ? '工具参数与输出' : undefined}>
          {compact && <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
            调用参数 <code className="break-all font-normal text-violet-700">{toolName}</code>
          </div>}
          <pre className={`text-xs bg-gray-50 rounded p-2 overflow-x-auto text-gray-700 ${compact ? 'whitespace-pre-wrap wrap-anywhere' : ''}`}>
            {JSON.stringify(args, null, 2)}
          </pre>
          {compact && <div className="text-xs font-medium text-slate-600">{isError ? '失败原因' : '执行结果'}</div>}
          {compact && running && !awaitingDetail && <p className="text-xs text-slate-500">等待工具返回…</p>}
          {awaitingDetail && <p role="status" className="text-xs text-gray-600">
            {loadFailed ? '工具详情读取失败，请收起后重新展开。' : '正在读取工具详情…'}
          </p>}
          {command && <pre className="text-xs whitespace-pre-wrap break-all">{command}</pre>}
          {obsText && (
            <pre className={`text-xs rounded p-2 overflow-x-auto border whitespace-pre-wrap ${compact ? 'wrap-anywhere' : ''} ${interruption ? 'bg-gray-50 text-gray-600 border-gray-200' : isError ? 'bg-red-50 text-red-800 border-red-200' : 'bg-green-50 text-green-800 border-green-200'}`}>
              {obsText}
            </pre>
          )}
          {error?.errorCode && (
            <p className="text-xs text-red-600">
              错误码：<span className="font-mono">{error.errorCode}</span>
            </p>
          )}
          {error?.suggestion && (
            <p className="text-xs text-red-700">建议：{error.suggestion}</p>
          )}
          {obsImages.length > 0 && <ContentList content={obsImages} imageClassName={compact ? 'max-h-28 max-w-full rounded object-contain' : undefined} />}
          {compact && extraResults}
        </div>
      )}

      {!compact && !isExpanded && obsText && (
        <p className={`text-xs mt-1 truncate max-w-md ${interruption ? 'text-gray-600' : isError ? 'text-red-700' : 'text-green-700'}`}>
          {obsText.split('\n')[0]}
        </p>
      )}

      {!compact && extraResults}
    </div>
  );
}

function getSummary(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'terminal' && args.command) {
    const cmd = String(args.command);
    return cmd.length > 60 ? cmd.slice(0, 60) + '...' : cmd;
  }
  if (args.path && toolName === 'file_editor') {
    return String(args.path);
  }
  if (toolName === 'df_submit_pipeline' && args.script_path) {
    return String(args.script_path);
  }
  return '';
}

function extractOutputDir(obs: ObservationEvent | undefined): string | null {
  if (!obs) {
    return null;
  }
  const structured = (obs.observation as { output_dir?: unknown }).output_dir;
  if (typeof structured === 'string' && structured.trim()) {
    return structured.trim();
  }
  const match = getObservationDisplayText(obs.observation).match(/output_dir=([^,.\s]+)/);
  return match ? match[1] : null;
}

function extractSampleRecords(obs: ObservationEvent | undefined): {
  records: Record<string, unknown>[];
  recordCount: number | null;
} | null {
  if (!obs) {
    return null;
  }
  const structured = obs.observation as {
    sample_records?: unknown;
    record_count?: unknown;
  };
  if (
    !Array.isArray(structured.sample_records) ||
    structured.sample_records.length === 0
  ) {
    return null;
  }
  const records = structured.sample_records.filter(
    (record): record is Record<string, unknown> =>
      typeof record === 'object' && record !== null,
  );
  if (records.length === 0) {
    return null;
  }
  const recordCount =
    typeof structured.record_count === 'number' ? structured.record_count : null;
  return { records, recordCount };
}
