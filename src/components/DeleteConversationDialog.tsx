import { CleanupDetails } from './LifecycleAction';
import { useEffect, useId, useRef } from 'react';
import type {
  ConversationStorageCleanupStatus,
  ConversationStorageInventory,
} from '../productClient';

export function DeleteConversationDialog({
  title,
  projectNames,
  preview,
  previewLoading,
  previewError,
  cleanupStatus,
  pending,
  error,
  onClose,
  onConfirm,
}: {
  title: string;
  projectNames: string[];
  preview?: ConversationStorageInventory | null;
  previewLoading?: boolean;
  previewError?: string | null;
  cleanupStatus?: ConversationStorageCleanupStatus | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const description = useId();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    cancel.current?.focus();
    return () => element?.close();
  }, []);

  const isCleaning =
    pending ||
    ((cleanupStatus?.status === 'pending' ||
      cleanupStatus?.status === 'running') &&
      !error);
  const isFailed = cleanupStatus?.status === 'failed' || Boolean(error && cleanupStatus);
  const blocked = !cleanupStatus && preview?.blocked;
  const registeredCount = preview
    ? preview.registered_in_workspace.length +
      preview.registered_outside_workspace.length
    : 0;
  const retainedPreviewCount = preview
    ? new Set([
        ...preview.plan_input_paths,
        ...preview.referenced_by_other_plans,
      ]).size
    : 0;

  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby={heading}
      aria-describedby={description}
      className="echomind-delete-dialog"
      onCancel={event => {
        event.preventDefault();
        if (!isCleaning) onClose();
      }}
    >
      <h2 id={heading}>{blocked ? '暂时无法删除会话' : '删除会话并清理文件'}</h2>
      <p id={description}>
        {blocked || <>
          将永久删除「{title}」及其关联项目，包括整个会话目录和项目归档目录。
          其他会话引用的目录内文件也会被删除，相关引用将失效。
          目录外的原始数据、公共模型和已采纳的模型会保留。
        </>}
      </p>
      {!blocked && projectNames.length > 0 && (
        <ul aria-label="将一同移除的 Project">
          {projectNames.map((name, index) => (
            <li key={index}>{name}</li>
          ))}
        </ul>
      )}
      {previewLoading && !cleanupStatus && (
        <p className="text-xs text-slate-500">正在加载清理范围预览…</p>
      )}
      {previewError && !cleanupStatus && (
        <p className="text-xs text-amber-700">
          预览加载失败（{previewError}），请关闭后重试。
        </p>
      )}
      {preview && !cleanupStatus && !blocked && (
        <div className="my-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
          <p>{preview.online ? '飞轮已上线，删除前将先下线。' : '飞轮未上线。'}
            停止新批次，释放项目独占资源，删除所有研发和飞轮轮次及其关联记录。</p>
          <CleanupDetails preview={preview} />
          <div>会话目录：<code>{preview.workspace}</code></div>
          <div>已登记产物：{registeredCount} 项（其中目录外 {preview.registered_outside_workspace.length} 项）</div>
          {retainedPreviewCount > 0 && (
            <div>将自动保留：{retainedPreviewCount} 项（专属目录外的输入或引用）</div>
          )}
        </div>
      )}
      {cleanupStatus && (
        <div
          role="status"
          className="my-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700"
        >
          <div className="font-medium">
            {cleanupStatus.status === 'completed'
              ? '已删除'
              : cleanupStatus.status === 'failed'
                ? '清理失败'
                : '清理中…'}
          </div>
          <div>
            已删除 {cleanupStatus.deleted_count} 项
            {!!cleanupStatus.cleared_count && ` · 已清空 ${cleanupStatus.cleared_count} 项（平台仍显示空目录）`}
            {cleanupStatus.pending_count > 0 && ` · 待清理 ${cleanupStatus.pending_count} 项`}
            {cleanupStatus.retained_count > 0 && ` · 已保留 ${cleanupStatus.retained_count} 项`}
            {cleanupStatus.unverified_count > 0 && ` · 未确认归属已保留 ${cleanupStatus.unverified_count} 项`}
            {cleanupStatus.failed_count > 0 && ` · 失败 ${cleanupStatus.failed_count} 项`}
          </div>
          {cleanupStatus.error && (
            <p className="echomind-delete-error mt-1" role="alert">
              {cleanupStatus.error}
            </p>
          )}
        </div>
      )}
      {error && !cleanupStatus?.error && (
        <p className="echomind-delete-error" role="alert">
          {error}
        </p>
      )}
      <footer>
        <button type="button" ref={cancel} disabled={isCleaning} onClick={onClose}>
          {isFailed || blocked ? '关闭' : '取消'}
        </button>
        {!blocked && (
          <button type="button" disabled={isCleaning || (!isFailed && (!preview?.confirmation || previewLoading))} onClick={onConfirm}>
            {isCleaning ? '清理中…' : isFailed ? '重试清理' : preview?.online ? '下线飞轮并删除项目' : '确认删除'}
          </button>
        )}
      </footer>
    </dialog>
  );
}
