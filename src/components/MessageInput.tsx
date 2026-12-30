import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ExecutionStatus, GuidanceStatus } from '../types';

interface MessageInputProps {
  compact?: boolean;
  modelPicker?: ReactNode;
  placeholder?: string;
  /** Return false to restore a rejected draft without overwriting newer input. */
  onSend: (text: string) => void | Promise<void | boolean>;
  onImmediateSend?: (text: string) => Promise<boolean>;
  immediateDisabled?: boolean;
  onInterrupt: () => void;
  canInterrupt: boolean;
  interrupting?: boolean;
  interruptLabel?: string;
  status: ExecutionStatus;
  sending?: boolean;
  disabled?: boolean;
  guidanceStatus?: GuidanceStatus | null;
  runningMode?: 'guide' | 'send' | 'queue';
  historyPanelId?: string;
}

export function MessageInput({
  modelPicker, onSend, onImmediateSend, immediateDisabled = false, compact = false, placeholder: inputHint,
  onInterrupt,
  canInterrupt,
  interrupting = false,
  interruptLabel,
  status,
  sending = false,
  disabled = false,
  guidanceStatus = null,
  runningMode = 'guide',
  historyPanelId,
}: MessageInputProps) {
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const isRunning = status === 'running';
  const isPaused = status === 'paused';
  const queueing = isRunning && runningMode === 'queue';
  const guiding = isRunning && runningMode === 'guide';
  const placeholder = queueing ? '输入新需求…' : guiding
    ? '输入引导，将在当前步骤结束后应用…'
    : isPaused
      ? '输入新要求并继续…'
      : '输入消息…';
  let helperText: string | null = null;
  if (interrupting) {
    helperText = '正在中断当前会话…';
  } else if (guidanceStatus === 'waiting') {
    helperText = '引导已排队，将在当前步骤结束后加入上下文。';
  } else if (guidanceStatus === 'context') {
    helperText = '引导已加入上下文。';
  } else if (guidanceStatus === 'processing') {
    helperText = 'Agent 已按新的引导继续处理。';
  } else if (guidanceStatus === 'failed') {
    helperText = '引导发送失败，请重试。';
  } else if (sending) {
    helperText = '正在发送消息…';
  } else if (queueing) {
    helperText = '新需求将排队，当前任务结束本轮后处理。';
  } else if (guiding) {
    helperText = 'Enter 发送引导，Shift+Enter 换行；引导将在下一次 Agent 决策前生效。';
  } else if (isRunning) {
    helperText = '消息会在当前步骤结束后处理。';
  } else if (isPaused) {
    helperText = '发送消息后，Agent 会按新要求继续运行。';
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || disabled || sending || interrupting) return;
    if (historyPanelId) inputRef.current?.focus();
    const sent = onSend(trimmed);
    setText('');
    if (sent && await sent === false) setText(current => current || text);
  };

  return (
    <form onSubmit={handleSubmit} className={modelPicker ? "echo-composer" : compact ? "bg-white px-3 py-2" : "border-t bg-white p-4"}>
      <div className={modelPicker ? "echo-composer-body" : "flex items-end gap-2"}>
        <textarea
          ref={inputRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          aria-label={inputHint}
          aria-controls={historyPanelId}
          placeholder={inputHint ?? placeholder}
          disabled={disabled && !historyPanelId}
          readOnly={disabled && !!historyPanelId}
          rows={compact ? 1 : 2}
          className={modelPicker ? "echo-draft" : `${compact ? 'min-h-10' : 'min-h-14'} ${historyPanelId ? 'h-10 resize-none py-2' : 'resize-y py-2.5'} max-h-40 min-w-0 flex-1 rounded-lg border px-4 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100`}
        />
        {modelPicker}
        <button
          type="submit"
          disabled={disabled || sending || interrupting || !text.trim()}
          className={modelPicker ? 'echo-send' : 'h-10 rounded-lg bg-blue-600 px-5 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300'}
        >
          {modelPicker ? <>
            <span className="sr-only">发送</span>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20V4m-7 7 7-7 7 7"/>
            </svg>
          </> : queueing ? '加入队列' : guiding ? '引导' : '发送'}
        </button>
        {onImmediateSend && <button type="button"
          disabled={disabled || sending || interrupting || immediateDisabled || !text.trim()}
          aria-label="立即发给 Main Agent"
          title={immediateDisabled ? '请先处理 Main Agent 的待确认事项' : '立即发给 Main Agent，在下一次工具决策前送达'}
          className="h-10 rounded-lg border border-blue-200 px-3 text-sm font-medium text-blue-700 enabled:hover:bg-blue-50 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
          onClick={async () => {
            inputRef.current?.focus();
            const draft = text;
            if (await onImmediateSend(draft.trim())) setText(current => current === draft ? '' : current);
          }}>
          {modelPicker ? <>
            <span className="project-full-label">立即发给 Main Agent</span>
            <span className="project-short-label">直发主控</span>
          </> : '立即发给 Main Agent'}
        </button>}
        {(!compact || canInterrupt) && <button
          type="button"
          onClick={() => {
            if (historyPanelId) inputRef.current?.focus();
            onInterrupt();
          }}
          disabled={!canInterrupt || interrupting}
          aria-label={interrupting ? '正在中断当前会话' : interruptLabel ?? '中断当前会话'}
          title={interrupting ? '正在中断当前会话' : interruptLabel ?? '中断当前会话'}
          aria-busy={interrupting}
          className="echo-stop flex h-10 shrink-0 items-center gap-2 rounded-lg border border-red-200 px-3 text-sm font-medium text-red-600 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:border-gray-200 disabled:text-gray-400 disabled:hover:bg-transparent"
        >
          <span aria-hidden="true" className="h-3 w-3 rounded-sm bg-current" />
          <span className="project-full-label">{interrupting ? '中断中…' : interruptLabel ?? '中断'}</span>
        </button>}
      </div>
      {helperText && !historyPanelId && (!compact || canInterrupt) && (
        <p role="status" aria-live="polite" className="mt-2 text-xs text-gray-500">
          {helperText}
        </p>
      )}
    </form>
  );
}
