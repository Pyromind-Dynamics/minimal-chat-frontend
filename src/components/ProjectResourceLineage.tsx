import { useEffect, useState } from 'react';
import type { RequestOptions } from '../api';
import type { ProductClient, ExecutionResource } from '../productClient';

export function ProjectResourceLineage({ projectId, client, options }: {
  projectId: string; client: ProductClient; options: RequestOptions;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ExecutionResource[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setRows(undefined);
    setError('');
    void client.lineageResources(projectId, options, controller.signal)
      .then(page => { if (!controller.signal.aborted) setRows(page.items); })
      .catch(e => { if (!controller.signal.aborted) setError(String(e)); });
    return () => controller.abort();
  }, [open, projectId, client, options]);

  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer">资源血缘</summary>
    {error ? <p role="alert">{error}</p> : !rows ? <p>读取中…</p> :
      rows.length === 0 ? <p>暂无已登记资源</p> :
        <ul>{rows.map(row => <li key={JSON.stringify([row.cluster, row.kind, row.resource_id])}>
          {row.kind} <code>{row.resource_id}</code> · {row.cluster}
        </li>)}</ul>}
  </details>;
}
