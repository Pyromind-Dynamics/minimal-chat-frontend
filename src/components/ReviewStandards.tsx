import type { RubricPreview } from '../types';

export function ReviewStandards({ preview }: { preview: RubricPreview }) {
  const weighted = preview.items.filter(item => !item.hard_constraint);
  const total = weighted.reduce((sum, item) => sum + item.weight, 0);
  const fractional = Math.abs(total - 1) < 1e-6;
  const percent = fractional || Math.abs(total - 100) < 1e-6;
  function weight(value: number) {
    const amount = fractional ? value * 100 : value;
    return amount.toLocaleString('zh-CN', {maximumSignificantDigits: 5}) + (percent ? '%' : '');
  }

  return <section aria-label="候选评分标准" className="min-w-0 space-y-3 text-sm leading-6 text-slate-800 [overflow-wrap:anywhere]">
    {preview.expected_output && <p className="whitespace-pre-wrap leading-5">
      <strong className="mr-2 font-semibold text-slate-950">任务目标</strong>{preview.expected_output}
    </p>}
    <div className="overflow-hidden rounded-xl border border-slate-200">
      <table aria-label="评分维度与建议权重" className="w-full table-fixed text-left text-[13px] leading-5 sm:text-sm">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="w-[24%] px-2 py-2 font-medium sm:px-3">评分维度</th>
            <th className="px-2 py-2 font-medium">判断标准</th>
            <th className="w-[4.8rem] px-2 py-2 text-right font-medium sm:w-24 sm:px-3">建议权重</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {preview.items.map((item, i) => {
            const colon = item.criterion.indexOf('：');
            const named = colon > 0 && colon <= 16 && (!item.label || item.criterion.slice(0, colon) === item.label);
            const name = item.label || (named ? item.criterion.slice(0, colon) : '评分项 ' + (i + 1));
            const label = percent && !item.hard_constraint
              ? name.replace(/（满分\s*([0-9.]+)）$/, (match, points) => Number(points) === item.weight ? '' : match)
              : name;
            return <tr key={item.id} className="align-top">
              <th scope="row" className="px-2 py-2 font-medium text-slate-950 sm:px-3">{label || name}</th>
              <td className="whitespace-pre-wrap px-2 py-2 text-slate-700">{named ? item.criterion.slice(colon + 1).trim() : item.criterion}</td>
              <td className="px-2 py-2 text-right font-semibold tabular-nums text-indigo-700 sm:px-3">
                {item.hard_constraint ? '必需条件' : weight(item.weight)}
              </td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
      {preview.rationale && <details className="open:w-full">
        <summary className="cursor-pointer font-medium text-indigo-700">为什么这样打分？</summary>
        <p className="mt-1 whitespace-pre-wrap leading-6 text-slate-700">{preview.rationale}</p>
      </details>}
      <details className="open:w-full">
        <summary className="cursor-pointer font-medium text-indigo-700">怎么算总分？</summary>
        <p className="mt-1 whitespace-pre-wrap leading-6 text-slate-700">{preview.aggregation}</p>
      </details>
    </div>
  </section>;
}
