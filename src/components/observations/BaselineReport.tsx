import { useEffect, useRef, useState } from 'react';
import type { PreparationBaseline } from '../../preparation';
import type { ProductClient } from '../../productClient';
import type { RequestOptions } from '../../api';

type Props = {
  client: Pick<ProductClient, 'baselineReport'>;
  options: RequestOptions;
  conversationId: string;
  run: PreparationBaseline;
};

export function BaselineReport(props: Props) {
  const {run, conversationId} = props;
  if (run.status !== 'completed' || !run.run_id || !conversationId) return null;
  const identity = [conversationId, run.run_id, run.scoring?.run_id, run.scoring?.status];
  return <ReportButton key={JSON.stringify(identity)} {...props} />;
}

function ReportButton({client, options, conversationId, run}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [report, setReport] = useState<Awaited<ReturnType<ProductClient['baselineReport']>>>();
  const [error, setError] = useState('');

  useEffect(() => () => pending.current?.abort(), []);

  function close() {
    pending.current?.abort();
    pending.current = null;
    setReport(undefined);
    setError('');
    dialog.current?.close();
  }

  async function load() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    try {
      const data = await client.baselineReport(conversationId, run.run_id, options, controller.signal);
      if (data?.run_id !== run.run_id || typeof data.html !== 'string' || !data.html.trim()) {
        throw new Error('报告为空或与当前基模运行不匹配。');
      }
      if (!controller.signal.aborted) setReport(data);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法读取基模评测报告。');
    } finally {
      if (!controller.signal.aborted) pending.current = null;
    }
  }

  return <>
    <button type="button" className="my-1 text-sm text-blue-700 underline" onClick={() => {
      dialog.current?.showModal();
      void load();
    }}>查看基模评测报告</button>
    <dialog ref={dialog} className="baseline-report-dialog baseline-eval" aria-label="基模评测报告" onCancel={close}>
      <header>
        <h2>基模评测报告{report && (report.scored ? ' · 已评分' : ' · 待评分')}
          {report?.layout_revision ? ` · 展示 V${report.layout_revision}` : ''}
        </h2>
        <button type="button" onClick={close}>关闭</button>
      </header>
      {!report && !error && <p role="status">正在读取基模评测报告…</p>}
      {error && <p role="alert">{error} <button type="button" onClick={() => void load()}>重新读取</button></p>}
      {report && <iframe title="基模评测详情" sandbox="allow-scripts" referrerPolicy="no-referrer"
        className="h-[68dvh] w-full border-0 bg-white"
        srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'">${report.html}`} />}
    </dialog>
  </>;
}
