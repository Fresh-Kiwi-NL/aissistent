import { useState } from 'react';
import { api, type Dashboard, type Deleted, type Settings, type Task } from '../api';
import { useAction, useResource } from '../hooks';
import { t } from '../i18n';
import { Icon, Notice } from '../ui';
import { DashboardCard } from './Dashboards';
import { TaskForm, toForm, whenOf } from './Tasks';

/** The id is only the first part of the real one. */
export type PlanStep = { id: string; tool: 'schedule_task' | 'make_dashboard' | 'update_task' | 'cancel_task' };
/** The tasks that this answer planned, changed or deleted, as they are now. The assistant can make a mistake in its words, this cannot. */
export function Planned({ steps }: { steps: PlanStep[] }) {
  const tasks = useResource<Task[]>('/tasks', ['tasks']);
  const deleted = useResource<Deleted[]>('/deleted', ['tasks']);
  const dashboards = useResource<Dashboard[]>('/dashboards', ['tasks', 'run']).data;
  const zone = useResource<Settings>('/settings').data?.timezone;
  const [editing, setEditing] = useState('');
  const action = useAction();
  if (!tasks.data || !zone) return null;
  const change = (work: () => Promise<unknown>) => action.run(async () => { await work(); await Promise.all([tasks.reload(), deleted.reload()]); });
  return <>
    {steps.map(({ id, tool }) => {
      const task = tasks.data!.find((x) => x.id.startsWith(id));
      const before = deleted.data?.find((d) => (d.kind === 'task' || d.kind === 'dashboard') && d.ref.startsWith(id));
      const restore = before && <button className="plain small" disabled={action.busy} onClick={() => void change(() => api.post(`/deleted/${before.id}/restore`))}><Icon name="again" />{task ? t('Undo the change') : t('Put back')}</button>;
      if (!task) return before && <div key={id} className="planned"><Icon name="clock" /><p><b>{before.label}</b><small>{t('Deleted')}</small></p><div className="row">{restore}</div></div>;
      if (task.dashboard) { const board = dashboards?.find((x) => x.id === task.id); return board && <DashboardCard key={id} dashboard={board} brief />; }
      if (editing === id) return <TaskForm key={id} start={toForm(task)} zone={zone} onDone={() => { setEditing(''); void tasks.reload(); }} />;
      return (
        <div key={id} className="planned"><Icon name="clock" />
          <p><b>{task.title}</b><small>{whenOf(task, zone)}</small></p>
          <div className="row">
            <button className="plain small" aria-label={`${t('Change')}: ${task.title}`} onClick={() => setEditing(id)}><Icon name="pen" />{t('Change')}</button>
            {tool === 'schedule_task' && !task.lastRunAt && <button className="plain small" aria-label={`${t('Delete')}: ${task.title}`} disabled={action.busy} onClick={() => void change(() => api.delete(`/tasks/${task.id}`))}><Icon name="trash" />{t('Delete')}</button>}
            {tool === 'update_task' && restore}
          </div>
        </div>
      );
    })}
    <Notice>{action.error}</Notice>
  </>;
}
