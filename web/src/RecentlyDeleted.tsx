import { api, type Deleted } from './api';
import { confirmed } from './ask';
import { when } from './format';
import { useAction, useResource } from './hooks';
import { t } from './i18n';
import { Icon, Notice } from './ui';

const EVENTS = { conversation: ['conversation.deleted', 'conversation'], memory: ['memories'], goal: ['goals'], task: ['tasks'], dashboard: ['tasks'] } as const;
/** What was deleted in the last month, with a way back. */
export function RecentlyDeleted({ kind, except = [] }: { kind: Deleted['kind']; /** Ids of what still exists: that is only an older version. */ except?: string[] }) {
  const { data, reload } = useResource<Deleted[]>('/deleted', [...EVENTS[kind]]);
  const { busy, error, run } = useAction();
  const items = data?.filter((d) => d.kind === kind && !except.includes(d.ref)) ?? [];
  if (!items.length) return null;
  return (
    <details className="recent"><summary className="quiet">{t('Deleted in the last 30 days')}</summary>
      <Notice>{error}</Notice>
      <ul className="list rows">{items.map((d) => (
        <li key={d.id}><span>{d.label}<small>{t('Deleted')}, {when(d.deletedAt)}</small></span>
          <button className="plain" aria-label={`${t('Put back')}: ${d.label}`} disabled={busy} onClick={() => run(async () => { await api.post(`/deleted/${d.id}/restore`); await reload(); })}>{t('Put back')}</button>
          <button className="plain" aria-label={`${t('Delete for good')}: ${d.label}`} disabled={busy} onClick={async () => { if (await confirmed(t('Delete “{title}” for good?', { title: d.label }), t('Delete'))) void run(async () => { await api.delete(`/deleted/${d.id}`); await reload(); }); }}><Icon name="trash" /></button></li>
      ))}</ul>
    </details>
  );
}
