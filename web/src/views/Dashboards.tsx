import { useEffect, useState } from 'react';
import { api, type Block, type Dashboard } from '../api';
import { hush, play, useAloud, usePlaying } from '../aloud';
import { Chart } from '../Chart';
import { when, zoneNote } from '../format';
import { go, useAction, useResource } from '../hooks';
import { fromServer, t, type Key } from '../i18n';
import { Mascot } from '../Mascot';
import { RecentlyDeleted } from '../RecentlyDeleted';
import { Empty, Failed, Icon, Loading, Menu, Notice, Text, Title, useCan } from '../ui';
import { deleteSoon, useGone } from '../undo';
import { canSpeak, useSpeaking } from '../voice';
import { EMPTY, Hook, rhythmOf, TaskForm, toForm, type Form } from './Tasks';

type Figure = (Block & { type: 'figures' | 'list' })['items'][number];
/** The arrow says up or down, the colour whether that is good. */
function Change({ item: { change, mood } }: { item: Figure }) {
  if (!change) return null;
  const way = /^\s*\+/.test(change) ? '▲' : /^\s*[-−–]/.test(change) ? '▼' : '';
  return <span className={`change ${mood ?? 'neutral'}`}>{way && <i aria-hidden="true">{way}</i>}{change}</span>;
}
const Figures = ({ items }: { items: Figure[] }) => <dl className="figures">{items.map((x, i) => <div key={i}>
  <dt dir="auto">{x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer">{x.label}</a> : x.label}</dt><dd><b dir="auto">{x.value}</b><Change item={x} />{x.note && <small dir="auto">{x.note}</small>}</dd>
</div>)}</dl>;

function Piece({ block: b }: { block: Block }) {
  return <section className="card piece">
    {b.title && <h2 dir="auto">{b.title}</h2>}
    {b.type === 'figures' ? <Figures items={b.items} />
      : b.type === 'chart' ? <Chart data={b} />
      : b.type === 'text' ? <Text>{b.text}</Text>
      : b.type === 'table' ? <div className="scroll" tabIndex={0}><table dir="auto"><thead><tr>{b.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, n) => <td key={n}>{c}</td>)}</tr>)}</tbody></table></div>
      : <ul className="lines">{b.items.map((x, i) => <li key={i}><div dir="auto">{x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer">{x.label}</a> : <span>{x.label}</span>}{x.note && <small>{x.note}</small>}</div>{(x.value || x.change) && <span className="amount">{x.value}<Change item={x} /></span>}</li>)}</ul>}
  </section>;
}

/** How fresh it is, and what is going on with it. */
export function State({ of: d }: { of: Dashboard }) {
  if (d.state === 'updating') return <span className="working">{d.content ? t('Updating…') : t('I am making it now…')}</span>;
  if (d.state === 'waiting') return <span className="badge waiting">{t('Waiting for you')}</span>;
  return <>{d.state === 'failed' && <span className="bad">{t('The last update did not work')}{d.updatedAt ? ' · ' : ''}</span>}{d.updatedAt && t('Updated: {time}', { time: when(d.updatedAt) })}</>;
}

const main = (d: Dashboard): Figure[] => { const first = d.content?.blocks.find((b) => b.type === 'figures'); return first?.type === 'figures' ? first.items : []; };
/** One dashboard in a few lines. All of it opens the page. */
export const DashboardCard = ({ dashboard: d, brief }: { dashboard: Dashboard; /** Between other things. */ brief?: boolean }) => <a className="card board" href={`#/dashboards/${d.id}`}>
  <span className="board-head"><b dir="auto">{d.title}</b><small><State of={d} /></small></span>
  {d.content?.attention && <span className="stands-out" dir="auto"><Icon name="alert" />{d.content.attention}</span>}
  {main(d).length > 0 ? <span className="figures">{main(d).slice(0, brief ? 2 : 4).map((x, i) => <span key={i}><small dir="auto">{x.label}</small><b dir="auto">{x.value}</b><Change item={x} /></span>)}</span>
    : d.content && !d.content.attention && <span className="gist" dir="auto">{d.content.spoken}</span>}
</a>;

const IDEAS = [
  ['My day', 'The weather for today, my appointments and tasks, what is due this week, and the three most important news items.', {}],
  ['Financial update', 'How the AEX, the S&P 500, gold and the euro against the dollar are doing since yesterday and this month, and the news that explains it. Tell me when something moved more than 3% in a day.', { kind: 'weekdays', time: '18:00' }],
] as const satisfies readonly (readonly [Key, Key, Partial<Form>])[];

function Editor({ start, zone, onDone }: { start: Form; zone: string; onDone: () => void }) {
  return <TaskForm key={start.id} start={start} zone={zone} onDone={onDone} onMade={(id) => go(`dashboards/${id}`)} />;
}
const fresh = (change: Partial<Form> = {}): Form => ({ ...EMPTY, time: '07:00', ...change, board: true });

export function Dashboards({ zone }: { zone: string }) {
  const { data, error, reload } = useResource<Dashboard[]>('/dashboards', ['tasks', 'run']);
  const [editing, setEditing] = useState<Form>();
  const can = useCan(), gone = useGone();
  const list = data?.filter((d) => !gone(`t/${d.id}`));
  return (
    <main className="page boards">
      <div className="section-head"><Title>{t('Dashboards')}</Title>{can('tasks') && !!list?.length && <button className="plain" onClick={() => setEditing(fresh())}><Icon name="plus" />{t('Add a dashboard')}</button>}</div>
      {error && <Failed onRetry={() => void reload()}>{error}</Failed>}
      {!data && !error && <Loading />}
      {!can('tasks') && data && <p className="hint">{t('Your role does not include tasks on a schedule, so nothing is updated here.')}</p>}
      {list?.length === 0 && can('tasks') && <div className="hint">
        <p>{t('Pages that I make for you and keep up to date by myself, with figures, charts and a summary that I can read aloud. Start with one of these, or just ask: “Make me a dashboard about my garden.”')}</p>
        <div className="row">{IDEAS.map(([title, text, plan]) => <button key={title} onClick={() => setEditing(fresh({ ...plan, title: t(title), instructions: t(text) }))}>{t(title)}</button>)}<button className="plain" onClick={() => setEditing(fresh())}><Icon name="plus" />{t('Something else')}</button></div>
      </div>}
      {!!list?.length && <div className="board-list">{list.map((d) => <DashboardCard key={d.id} dashboard={d} />)}</div>}
      {data && <RecentlyDeleted kind="dashboard" except={data.map((d) => d.id)} />}
      {editing && <Editor start={editing} zone={zone} onDone={() => setEditing(undefined)} />}
    </main>
  );
}

export function DashboardPage({ id, zone }: { /** Or only the first part of it. */ id: string; zone: string }) {
  const { data, error, reload } = useResource<Dashboard[]>('/dashboards', ['tasks', 'run']);
  const [editing, setEditing] = useState(false);
  const action = useAction(), can = useCan(), gone = useGone();
  const speaking = useSpeaking(), playing = usePlaying();
  const d = data?.find((x) => x.id.startsWith(id));
  const [aloud, setAloud] = useAloud(d?.id ?? id);
  const chat = d?.conversationId, updated = d?.updatedAt;
  // Who sees the page has seen the news about it.
  useEffect(() => { if (chat && updated) void api.patch(`/conversations/${chat}`, { unread: false }).catch(() => {}); }, [chat, updated]);
  const back = <a className="plain button" href="#/dashboards" aria-label={t('Back')}><Icon name="back" /></a>;
  if (!d || gone(`t/${d.id}`)) return <main className="page"><div className="section-head">{back}<Title>{t('Dashboards')}</Title></div>
    {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : data ? <Empty>{t('This dashboard is not there any more.')}</Empty> : <Loading />}</main>;
  const { content } = d, reading = playing?.id === d.id, busy = d.state === 'updating' || d.state === 'waiting';
  const paused = !d.enabled || !can('tasks');
  return (
    <main className="page boards">
      <div className="section-head">{back}<Title dir="auto">{d.title}</Title>
        <Menu of={d.title}>
          {can('tasks') && <><button className="plain" onClick={() => setEditing(true)}><Icon name="pen" />{t('Edit')}</button>
          {(d.schedule || d.hook) && <button className="plain" disabled={action.busy} onClick={() => action.run(() => api.patch(`/tasks/${d.id}`, { enabled: !d.enabled }))}><Icon name={d.enabled ? 'pause' : 'clock'} />{d.enabled ? t('Pause') : t('Resume')}</button>}</>}
          {canSpeak() && <button className="plain" aria-pressed={aloud} onClick={() => setAloud(!aloud)}><Icon name={aloud ? 'check' : 'sound'} />{t('Read updates aloud here')}</button>}
          <button className="plain" onClick={() => { deleteSoon(`t/${d.id}`, t('Dashboard deleted.'), () => api.delete(`/tasks/${d.id}`)); go('dashboards'); }}><Icon name="trash" />{t('Delete')}</button>
        </Menu></div>
      <p className="quiet freshness"><State of={d} /><small>{rhythmOf(d, zone)}{paused && (d.schedule || d.hook) ? `. ${t('Paused')}` : ''}</small></p>
      <div className="row board-actions">
        {content && canSpeak() && <button className="primary" onClick={() => (reading ? hush() : void play(d))}>{reading ? <Mascot mood={speaking ? 'talking' : 'idle'} /> : <Icon name="sound" />}{reading ? t('Stop') : t('Listen')}</button>}
        {can('tasks') && <button disabled={busy || action.busy} onClick={() => action.run(async () => { await api.post(`/tasks/${d.id}/run`); await reload(); })}><Icon name="again" />{t('Update now')}</button>}
        {chat && <a className="plain button" href={`#/c/${chat}`}><Icon name="chat" />{d.state === 'waiting' ? t('Answer me') : t('Ask or change something')}</a>}
      </div>
      {aloud && <p className="quiet small-print aloud-note"><Icon name="sound" />{t('I read each update aloud on this device while the app is open.')}</p>}
      <Notice>{action.error}</Notice>
      {d.error && <Notice>{fromServer(d.error)}</Notice>}
      {d.hook && <div className="row"><Hook path={d.hook} /></div>}
      {!content && busy && <Empty working>{t('I am looking everything up. This takes a minute or so, and you can close the app in the meantime.')}</Empty>}
      {content?.attention && <p className="stands-out large" dir="auto"><Icon name="alert" /><span>{content.attention}</span></p>}
      {content && <div className="pieces">{content.blocks.map((b, i) => <Piece key={i} block={b} />)}</div>}
      {!!content?.sources.length && <details className="board-sources"><summary className="quiet">{t('Sources')} ({content.sources.length})</summary><ul>{content.sources.map((s, i) => <li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer" dir="auto">{s.title || new URL(s.url).hostname}</a></li>)}</ul></details>}
      {editing && <Editor start={toForm(d)} zone={zone} onDone={() => { setEditing(false); void reload(); }} />}
    </main>
  );
}
