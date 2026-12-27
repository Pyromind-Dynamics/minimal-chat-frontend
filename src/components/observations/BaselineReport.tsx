import { useEffect, useRef, useState } from 'react';
import type { PreparationBaseline } from '../../preparation';
import type { ProductClient } from '../../productClient';
import type { RequestOptions } from '../../api';

type Props = {
  client: Pick<ProductClient, 'baselineReport'>;
  options: RequestOptions;
  conversationId: string;
  run: PreparationBaseline;
  readOnly?: boolean;
};

const loadingMessages = {
  read: '正在读取基模评测报告…',
  rebuild: '正在使用已有预测重新生成展示…',
  preview: '正在预览 Main Agent 调整的展示…',
  confirm: '正在确认评测展示…',
};

export function BaselineReport(props: Props) {
  const {run, conversationId} = props;
  if (run.status !== 'completed' || !run.run_id || !conversationId) return null;
  const identity = [conversationId, run.run_id, run.scoring?.run_id, run.scoring?.status, props.readOnly];
  return <ReportButton key={JSON.stringify(identity)} {...props} />;
}

function ReportButton({client, options, conversationId, run, readOnly}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [report, setReport] = useState<Awaited<ReturnType<ProductClient['baselineReport']>> & {preview: boolean}>();
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');

  useEffect(() => () => pending.current?.abort(), []);

  function close() {
    pending.current?.abort();
    pending.current = null;
    setReport(undefined);
    setLoading('');
    setError('');
    dialog.current?.close();
  }

  async function load(action: keyof typeof loadingMessages = 'read') {
    if (pending.current || (readOnly && action !== 'read')) return;
    const layoutId = action === 'confirm' ? report?.layout_id : undefined;
    if (action === 'confirm' && !layoutId) return;
    const preview = action === 'preview' || (action === 'confirm' && report?.preview);
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setLoading(loadingMessages[action]);
    try {
      const data = await client.baselineReport(conversationId, run.run_id,
        {rebuild: action === 'rebuild', preview, layoutId}, options, controller.signal);
      if (data?.run_id !== run.run_id || typeof data.html !== 'string' || !data.html.trim()) {
        throw new Error('报告为空或与当前基模运行不匹配。');
      }
      if (action === 'preview' && !data.layout_id) throw new Error('无法确认调整稿，请让 Main Agent 重新生成。');
      if (!controller.signal.aborted) setReport({...data, preview: action === 'preview'});
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法读取基模评测报告。');
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setLoading('');
      }
    }
  }

  const canAdjust = !readOnly && !!report?.layout_id;
  const canConfirm = canAdjust && (report.preview || !report.layout_revision);
  return <>
    <button type="button" className="my-1 text-sm text-blue-700 underline" onClick={() => {
      dialog.current?.showModal();
      void load();
    }}>查看基模评测报告</button>
    <dialog ref={dialog} className="baseline-report-dialog baseline-eval" aria-label="基模评测报告" onCancel={close}>
      <header>
        <h2>基模评测报告{report && (report.scored ? ' · 已评分' : ' · 待评分')}
          {report?.preview ? ' · 调整预览' : report?.layout_revision ? ` · 展示 V${report.layout_revision}` : ''}
        </h2>
        {!readOnly && !report?.preview && <button type="button" disabled={!!loading} title="复用已有预测，不重新推理"
          onClick={() => void load('rebuild')}>重新生成展示</button>}
        {canAdjust && <button type="button" disabled={!!loading}
          onClick={() => void load(report.preview ? 'read' : 'preview')}>{report.preview ? '返回当前版' : '预览调整'}</button>}
        {canConfirm && <button type="button" className="baseline-confirm" disabled={!!loading}
          onClick={() => void load('confirm')}>{report.preview ? '采用调整' : '确认并复用'}</button>}
        <button type="button" onClick={close}>关闭</button>
      </header>
      {canAdjust && <p className="baseline-layout-note">
        {!report.preview && '如需修改，请让 Main Agent 调整展示，再点击「预览调整」。'}
        {canConfirm && '确认后应用于本项目后续评测，已冻结的任务和已发布版本不变。'}
      </p>}
      {loading && <p role="status">{loading}</p>}
      {error && <p role="alert">{error} <button type="button" onClick={() => void load()}>重新读取</button></p>}
      {report && <iframe title="基模评测详情" sandbox="allow-scripts" referrerPolicy="no-referrer"
        className="h-[68dvh] w-full border-0 bg-white"
        srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'">${report.html}`} />}
    </dialog>
  </>;
}
