import type { ObservationMetricGroup, StageAnalysis } from '../../observationsContract';
import { formatMetric } from '../../observationsPresentation';

type AnalysisResult = NonNullable<StageAnalysis['result']>;

export function ReportMetrics({ metrics, groups, asTable }: {
  metrics: AnalysisResult['metrics']; groups: ObservationMetricGroup[]; asTable: boolean;
}) {
  const renderMetrics = (items: typeof metrics, title: string, labels: Record<string, string> = {}) => {
    const rows = items.map(({ label, value, unit }) => ({
      label: Object.hasOwn(labels, label) ? labels[label] : label,
      value: formatMetric(value, unit),
    }));
    if (asTable) {
      return <div className="observation-table-frame stage-metric-table-frame">
        <table className="observation-data-table" aria-label={title}>
          <thead><tr><th scope="col">{title}</th><th scope="col">数值</th></tr></thead>
          <tbody>{rows.map(({ label, value }, index) => <tr key={index}>
            <th scope="row">{label}</th><td>{value}</td>
          </tr>)}</tbody>
        </table>
      </div>;
    }
    return <dl className="stage-report-metrics">
      {rows.map(({ label, value }, index) => <div key={index}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}
    </dl>;
  };
  const remaining = metrics.filter(metric => !groups.some(group => Object.hasOwn(group.labels, metric.label)));
  return <>
    {groups.map(({ title, labels }) => {
      const groupMetrics = Object.keys(labels).flatMap(label => metrics.filter(metric => metric.label === label));
      return groupMetrics.length > 0 && <section key={title}>
        {!asTable && <h4 className="observation-metric-group">{title}</h4>}
        {renderMetrics(groupMetrics, title, labels)}
      </section>;
    })}
    {remaining.length > 0 && renderMetrics(remaining, groups.length ? '其他指标' : '指标')}
  </>;
}
