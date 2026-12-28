import { useState } from 'react';
import { checkpointSelection, formatMetric } from '../observationsPresentation';
import { MarkdownContent } from './MarkdownContent';

type Selection = NonNullable<ReturnType<typeof checkpointSelection>>;
export function SelectedModel({ selection }: {
  selection: Pick<Selection, 'step' | 'model'> & Partial<Pick<Selection, 'runId' | 'scores'>>;
}) {
  const [copied, setCopied] = useState<boolean>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(selection.model);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return <section className="checkpoint-selection" aria-label="选中模型">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">选中模型 · 第 {selection.step} 步</h3>
      {selection.runId != null && <span className="text-xs text-slate-500">Run #{selection.runId}</span>}
    </div>
    {!!selection.scores?.length && <dl className="flex flex-wrap gap-x-6 gap-y-1">
      {selection.scores.map(score => <div key={score.key} className="flex items-baseline gap-2">
        <dt className="text-slate-600">{score.label}</dt>
        <dd className="font-semibold tabular-nums">{score.text}</dd>
      </div>)}
    </dl>}
    <div className="flex items-center justify-between gap-2">
      <span className="text-slate-600">工作区模型路径</span>
      <button type="button" onClick={() => void copy()} aria-live="polite">{copied ? '已复制' : '复制路径'}</button>
    </div>
    <code className="select-all text-xs">{selection.model}</code>
    {copied === false && <p role="status">无法访问剪贴板，可选中上面的路径手动复制。</p>}
  </section>;
}

export function RegisteredReportContent({ text, attribution = false, rawUnlessSelection = false }: {
  text: string; attribution?: boolean; rawUnlessSelection?: boolean;
}) {
  let document: unknown;
  try { document = JSON.parse(text); } catch {
    return rawUnlessSelection ? <pre>{text}</pre> : <MarkdownContent imageClassName="max-w-full">{text}</MarkdownContent>;
  }
  const original = document && typeof document === 'object' && !Array.isArray(document) ? document as Record<string, unknown> : {};
  const nested = original.attribution_report;
  const fields = nested && typeof nested === 'object' && !Array.isArray(nested) ? nested as Record<string, unknown> : original;
  const isAttribution = attribution || fields !== original;
  const selection = !isAttribution && checkpointSelection(original);
  if (!selection && rawUnlessSelection) return <pre>{JSON.stringify(document, null, 2)}</pre>;
  const summary = typeof fields.summary === 'string' ? fields.summary.trim() : '';
  const findings = Array.isArray(fields.findings)
    ? fields.findings.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : [];
  const metrics = Array.isArray(fields.metrics) ? fields.metrics.flatMap(item =>
    item && typeof item.label === 'string' && typeof item.value === 'number'
      ? [{ label: item.label, value: formatMetric(item.value, typeof item.unit === 'string' ? item.unit : undefined) }] : []) : [];
  return <div className="grid gap-3 text-sm">
    {selection && <SelectedModel key={selection.model} selection={selection} />}
    {summary && <section><h3 className="mb-1 font-medium">摘要</h3>
      <MarkdownContent imageClassName="max-w-full">{summary}</MarkdownContent></section>}
    {findings.length > 0 && <section><h3 className="mb-1 font-medium">{isAttribution ? '归因结论' : '结论'}</h3>
      <ul className="list-disc space-y-1 pl-5">{findings.map((item, index) => <li key={index}>
        <MarkdownContent imageClassName="max-w-full">{item}</MarkdownContent>
      </li>)}</ul></section>}
    {metrics.length > 0 && <table className="observation-data-table" aria-label={isAttribution ? "归因指标" : "报告指标"}>
      <thead><tr><th scope="col">指标</th><th scope="col">数值</th></tr></thead>
      <tbody>{metrics.map(({label, value}, index) => <tr key={index}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
    </table>}
    {!selection && !summary && !findings.length && !metrics.length && <p>此版本的详细内容可在报告原文中查看。</p>}
    <details><summary className="cursor-pointer">报告原文（JSON）</summary>
      <pre className="mt-2">{JSON.stringify(document, null, 2)}</pre></details>
  </div>;
}
