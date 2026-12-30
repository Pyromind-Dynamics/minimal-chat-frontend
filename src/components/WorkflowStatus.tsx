import { workflowLabels, type WorkflowTask } from '../workflowStatus';

export function AgentIcon() {
  return <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none"
    stroke="#7551ce" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>
  </svg>;
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {year: 'numeric', month: '2-digit', day: '2-digit'});
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function workflowTime(value?: string) {
  const timestamp = Date.parse(value ?? '');
  if (!Number.isFinite(timestamp)) return null;
  return {value, date: dateFormat.format(timestamp), time: timeFormat.format(timestamp)};
}

function WorkflowTime({label, stamp, sameDay}: {
  label: string; stamp: ReturnType<typeof workflowTime>; sameDay: boolean;
}) {
  return <span className="workflow-time">{label} {stamp
    ? <time dateTime={stamp.value} title={stamp.date + ' ' + stamp.time}>
        <span className={sameDay ? 'workflow-date' : undefined}>{stamp.date} </span>{stamp.time}
      </time>
    : '—'}</span>;
}

export function WorkflowStatus({task}: {task: WorkflowTask}) {
  const submitted = workflowTime(task.submitted_at);
  const updated = workflowTime(task.updated_at);
  const sameDay = submitted?.date === updated?.date;
  return <article className="workflow-status" data-state={task.status} tabIndex={-1}>
    <div className="workflow-heading">
      <span className="execution-source">
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#8950ef" strokeWidth="1.9">
          <path d="M6.55 4.5h10.9M6.55 4.5c7.9 0 1.1 15 10.9 15"/>
          <circle cx="3.75" cy="4.5" r="2.8"/><circle cx="20.25" cy="4.5" r="2.8"/><circle cx="20.25" cy="19.5" r="2.8"/>
        </svg>{task.correlation?.task_kind === 'evaluation' ? '评测工作流' : '工作流'}
      </span>
      <span className="workflow-name" title={task.workflow_name || undefined}>{task.workflow_name || '—'}</span>
      <span className="workflow-id">ID #{task.task_id}</span>
      <span className="execution-badge" role="status">{workflowLabels[task.status]}</span>
      <WorkflowTime label="提交" stamp={submitted} sameDay={sameDay} />
      <WorkflowTime label="更新于" stamp={updated} sameDay={sameDay} />
    </div>
    {task.error_summary && <p className="mt-1 text-sm text-red-700">{task.error_summary}</p>}
  </article>;
}
