import { useState } from 'react';
import { api, newMark, type FileVersion, type Memory } from '../api';
import { FileCard } from '../files';
import { size, when } from '../format';
import { copyText, go, useAction, useResource } from '../hooks';
import { confirmed } from '../ask';
import { Empty, Failed, Icon, Loading, Menu, Notice, Sheet, Title } from '../ui';
import { RecentlyDeleted } from '../RecentlyDeleted';
import { deleteSoon, useGone } from '../undo';
import { t } from '../i18n';

const EXPORT_REQUEST = () => t('List everything you remember about me: facts, preferences, people, ongoing plans and how I like you to work. One per line, complete, in my own words where you have them.');
/** Brings memories from another assistant over through a normal conversation, so doubtful ones can be discussed. */
function Import() {
  const [copied, setCopied] = useState(false);
  const { error, run } = useAction();
  return (
    <details>
      <summary className="quiet">{t('Bring over what another assistant knows')}</summary>
      <div className="stack card">
        <p>{t('1. Send this to the other assistant:')}</p>
        <p className="thought">{EXPORT_REQUEST()}</p>
        <button onClick={() => run(async () => { await copyText(EXPORT_REQUEST()); setCopied(true); })}>{copied ? t('Copied') : t('Copy')}</button>
        <Notice>{error && t('Copying is not possible here. Select the text instead.')}</Notice>
        <p>{t('2. Paste its answer in a new conversation with me.')}</p>
        <button onClick={() => { localStorage.setItem('draft:new', `${t('This is what another assistant knew about me. Save what is still useful, skip what you already know, and ask me about anything doubtful.')}\n\n`); go(''); }}>{t('Start that conversation')}</button>
      </div>
    </details>
  );
}

export function Memories({ people }: { people: string[] }) {
  const gone = useGone();
  const { data, error, reload } = useResource<Memory[]>('/memories', ['memories']);
  const action = useAction();
  const [editing, setEditing] = useState<{ id?: number; text: string; mark?: string }>();
  const save = () => action.run(async () => {
    if (editing!.id) await api.patch(`/memories/${editing!.id}`, { text: editing!.text });
    else await api.post('/memories', { text: editing!.text, clientId: editing!.mark });
    setEditing(undefined);
  });
  const form = (
    <form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void save(); }}><div className="stack">
      <textarea rows={3} autoFocus aria-label={t('Memory')} placeholder={t('For example: Anna is allergic to nuts')} value={editing?.text ?? ''} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
      </div><div className="foot"><Notice>{action.error}</Notice><div className="row choices"><button className="primary" disabled={action.busy || !editing?.text.trim()}>{t('Save')}</button><button type="button" onClick={() => setEditing(undefined)}>{t('Cancel')}</button></div></div>
    </form>
  );
  return (
    <main className="page narrow">
      <div className="section-head"><Title>{t('Memory')}</Title>{<button className="plain" onClick={() => setEditing({ text: '', mark: newMark() })}><Icon name="plus" />{t('Add a memory')}</button>}</div>
      <p className="quiet">{t('What I know about you. I use this in every conversation, and it is sent to the model you choose.')}</p>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Notice>{action.error}</Notice>}
      {editing && <Sheet keep title={editing.id ? t('Change the memory') : t('Add a memory')} onClose={() => setEditing(undefined)}>{form}</Sheet>}
      {data?.length === 0 && <Empty>{t('Nothing yet. I save things as they come up.')}</Empty>}
      {!data && !error && <Loading like="rows" />}
      <ul className="list rows memories">
        {data?.filter((m) => !gone(`m/${m.id}`)).map((m) => (
          <li key={m.id}>
            {(() => { const about = people.find((p) => p && new RegExp(`(^|[^\\p{L}])${p.replace(/[^\p{L}\p{N} ]/gu, '.')}(?!\\p{L})`, 'iu').test(m.text)); return <span className={`about ${about ? 'one' : ''}`} aria-hidden="true">{about ? about[0].toUpperCase() : <Icon name="home" />}</span>; })()}
            <span dir="auto">{m.text}</span>
            <Menu><button className="plain" aria-label={`${t('Edit')}: ${m.text}`} onClick={() => setEditing({ id: m.id, text: m.text })}><Icon name="pen" />{t('Edit')}</button>
              <button className="plain" aria-label={`${t('Delete')}: ${m.text}`} disabled={action.busy} onClick={() => deleteSoon(`m/${m.id}`, t('Forgotten.'), () => api.delete(`/memories/${m.id}`))}><Icon name="trash" />{t('Delete')}</button></Menu>
          </li>
        ))}
      </ul>
      <Import />
      <RecentlyDeleted kind="memory" />
    </main>
  );
}

/** Whatever was changed or deleted in the last month, by you or by me. */
function OldVersions({ onRestore }: { onRestore: () => Promise<void> }) {
  const { data, reload } = useResource<FileVersion[]>('/files/versions', ['message']);
  const { busy, error, run } = useAction();
  if (!data?.length) return null;
  return (
    <details><summary className="quiet">{t('Changed or deleted in the last 30 days')}</summary>
      <Notice>{error}</Notice>
      <ul className="list rows">{data.map((v) => (
        <li key={v.id}><span>{v.path}<small>{v.reason === 'deleted' ? t('Deleted') : t('Replaced')}, {when(v.createdAt)}, {size(v.size)}</small></span>
          <button className="plain" disabled={busy} onClick={() => run(async () => { await api.post(`/files/versions/${v.id}/restore`); await Promise.all([reload(), onRestore()]); })}>{t('Put back')}</button></li>
      ))}</ul>
    </details>
  );
}

/** The folders of the app itself mean nothing to the user. */
const folder = (path: string) => path.split('/').slice(0, -1).join('/').replace(/^(uploads|images|downloads)$/, '');

export function Files() {
  const { data, error, reload } = useResource<{ path: string; size: number; modifiedAt: string }[]>('/files', ['message']);
  const action = useAction();
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(100);
  const found = data?.filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  return (
    <main className="page">
      <div className="section-head"><Title>{t('Files')}</Title></div>
      <p className="quiet">{t('Files you sent me and files I made for you.')}</p>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Notice>{action.error}</Notice>}
      {data?.length === 0 && <Empty action={<a className="button" href="#/">{t('New conversation')}</a>}>{t('No files yet. Send one along in a conversation, or ask me to make one.')}</Empty>}
      {(data?.length ?? 0) > 10 && <input type="search" className="search" placeholder={t('Search files')} aria-label={t('Search files')} value={query} onChange={(e) => setQuery(e.target.value)} />}
      {!!data?.length && !found.length && <p className="empty">{t('Nothing found for “{words}”.', { words: query })}</p>}
      {!data && !error && <Loading like="rows" />}
      <ul className="list rows file-grid">
        {found.slice(0, shown).map((f) => (
          <li key={f.path}>
            <FileCard thumb={f.size < 2_000_000} path={f.path} note={[size(f.size), when(f.modifiedAt), folder(f.path)].filter(Boolean).map((x) => `\u2068${x}\u2069`).join(', ')} />
            <Menu><button className="plain" aria-label={`${t('Delete')}: ${f.path}`} disabled={action.busy} onClick={async () => {
              if (await confirmed(t('Delete {name}? You can put it back for 30 days.', { name: f.path.split('/').at(-1)! }), t('Delete'))) void action.run(async () => { await api.delete(`/files?path=${encodeURIComponent(f.path)}`); await reload(); });
            }}><Icon name="trash" />{t('Delete')}</button></Menu>
          </li>
        ))}
      </ul>
      {found.length > shown && <button className="plain" onClick={() => setShown(shown + 200)}>{t('Show older files')}</button>}
      <OldVersions onRestore={reload} />
    </main>
  );
}
