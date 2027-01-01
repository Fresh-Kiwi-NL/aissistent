import { useContext, useEffect, useRef, useState } from 'react';
import { api, type Approval, type Conversation, type Dashboard, type Goal, type Settings, type Task } from '../api';
import { Composer } from '../Composer';
import { modelName, modelWord, when } from '../format';
import { go, useAction, useResource } from '../hooks';
import { Live } from '../Live';
import { canTalkLive, unlockLive } from '../liveCall';
import { Mascot } from '../Mascot';
import { ReminderCard } from '../Reminder';
import { ApprovalCard, Failed, Icon, LiveContext, Loading, ModelSheet, Notice, Title, useCan } from '../ui';
import { Conversations } from './ConversationList';
import { DashboardCard } from './Dashboards';
import { fromServer, t } from '../i18n';

/** Shown until there have been a few conversations. */
const STARTERS = [
  'Get to know me: ask me a few questions about what keeps me busy, and suggest what you could take over.',
  'Every weekday at 8, give me a short briefing: the weather, the main news, and what is due today.',
  'Help me reach something: I want to …',
] as const;

/** Later on: a few short ones, about what goes on in this house where I know of it. */
const ideas = (goal?: Goal): [title: string, text: string][] => [
  [t('Our week'), t('What is coming up for us this week? Look at the tasks, the goals and the calendar.')],
  goal ? [goal.title, t('Help me with the next step for: {goal}', { goal: goal.title })] : [t('Dinners'), t('Plan the dinners for this week, with a shopping list. Ask me what you need to know first.')],
  [t('Remind me'), t('Remind me to …')],
];

/** Asked once on each device, because reminders and memories are about one person and the app is shared. */
function WhoIsThis({ people, onDone }: { people: string[]; onDone: (name: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [typing, setTyping] = useState(false);
  const { busy, error, run } = useAction();
  const save = (person: string) => void run(async () => { await api.patch('/devices/current', { person }); await onDone(person); });
  return (
    <form className="card who" onSubmit={(e) => { e.preventDefault(); save(name.trim()); }}>
      <div className="row"><h2>{t('Who uses this phone or computer?')}</h2><button type="button" className="plain" aria-label={t('Not now')} onClick={() => void onDone('')}><Icon name="close" /></button></div>
      <p className="quiet">{t('Then your own reminders only come to you, and I know whose allergy or birthday it is.')}</p>
      {people.length > 0 && !typing ? <div className="row">{people.map((p) => <button key={p} type="button" disabled={busy} onClick={() => save(p)}>{p}</button>)}<button type="button" className="plain" onClick={() => setTyping(true)}>{t('Someone else')}</button></div>
        : <div className="row type"><input value={name} maxLength={40} autoFocus={typing} autoComplete="given-name" aria-label={t('Your first name')} placeholder={t('Your first name')} onChange={(e) => setName(e.target.value)} /><button className="primary" disabled={busy || !name.trim()}>{t('Save')}</button></div>}
      <Notice>{error}</Notice>
    </form>
  );
}

/** Good morning, by the clock of this device. */
export function hello(name: string) {
  const hour = new Date().getHours();
  const words = hour < 5 || hour >= 18 ? t('Good evening') : hour < 12 ? t('Good morning') : t('Good afternoon');
  return name ? `${words}, ${name}` : words;
}

export function Home({ settings, reloadSettings, conversations, loaded, error, onRetry, onMore }: { settings: Settings; reloadSettings: () => Promise<void>; conversations: Conversation[]; /** Before that, an empty list says nothing. */ loaded: boolean; error: string; onRetry: () => void; onMore?: () => void }) {
  const waiting = useResource<Approval[]>('/approvals', ['approvals']);
  const approvals = waiting.data ?? [];
  /** Until this is known nothing takes its place, so nobody taps on something that jumps away. */
  const known = !!waiting.data || !!waiting.error;
  const tasks = useResource<Task[]>('/tasks', ['tasks']).data ?? [];
  const [model, setModel] = useState(settings.defaultModel);
  const [skipped, setSkipped] = useState(() => localStorage.getItem('who') === 'skip');
  const [starter, setStarter] = useState(0);
  const [picking, setPicking] = useState(false);
  const [seen, setSeen] = useState(() => localStorage.getItem('accessSeen'));
  const can = useCan(), canChoose = can('models');
  const [talking, setTalking] = useState(false);
  const live = !!useContext(LiveContext) && canTalkLive();
  const action = useAction();
  const here = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const goals = useResource<Goal[]>('/goals', ['goals']).data;
  const dashboards = useResource<Dashboard[]>('/dashboards', ['tasks', 'run']).data?.filter((d) => !d.person || !settings.person || d.person === settings.person) ?? [];
  const coming = tasks.filter((t) => can('tasks') && !t.dashboard && t.nextRunAt && (!t.person || !settings.person || t.person === settings.person)).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!));
  const next = coming[0];
  const open = goals?.filter((g) => !g.done).slice(0, 3) ?? [];
  const write = (text: string) => { localStorage.setItem('draft:new', text.replace(/…$/, '')); setStarter(starter + 1); };

  return (
    <main className="page home">
      <div className={`greeting ${conversations.length || !loaded ? 'short' : ''}`}><Mascot mood={error ? 'sorry' : 'idle'} /><div><Title>{hello(settings.person || settings.me.name.split(' ')[0])}</Title>
        {loaded && !error && (approvals.length > 0 || next) && <p className="news">{!next && t('I need an answer from you.')}{next && <a href="#/tasks">{t('Next: {title}', { title: `\u2068${next.title}\u2069` })} · {when(next.nextRunAt!)}</a>}</p>}</div></div>
      {!settings.providers.length ? (
        <Notice>{t('No AI provider is connected yet. Add an API key for Anthropic, OpenAI, OpenRouter or your own model server to the .env file on your server, then restart it.')}</Notice>
      ) : (
        <Composer key={starter} draftKey="new" placeholder={t('Ask, or hand something over')} autoFocus={starter > 0 || matchMedia('(pointer: fine)').matches}
          toRequest={(text, files, clientId) => ({ path: '/conversations', body: { text, files, model, clientId } })}
          onSend={async ({ path, body }) => {
            if (!model) { setPicking(true); throw new Error(fromServer('Choose a model first.')); }
            const { id } = await api.post<Conversation>(path, body);
            // Someone who went elsewhere in the meantime is not pulled away from there.
            if (here.current) go(`c/${id}`);
          }}>
          {canChoose && <button type="button" className="plain model" aria-label={model ? t('Model: {name}', { name: modelName(model) }) : undefined} onClick={() => setPicking(true)}><Icon name="spark" /><span>{model ? modelWord(model) : t('Choose a model')}</span><Icon name="down" /></button>}
          {live && <button type="button" className="plain speak-live" aria-label={t('Talk')} onClick={() => { if (!model) return setPicking(true); unlockLive(); setTalking(true); }}><Icon name="talk" /></button>}
        </Composer>
      )}
      {settings.me.accessBy && settings.me.accessBy.at !== seen && <p className="hint">{t(settings.me.accessBy.how === 'password' ? 'A new password was chosen for your account on {time}, with a link that {name} made. If that was not you, ask {name} about it.' : '{name} changed on {time} how you sign in to your account, and could have got in. If you did not expect that, ask {name} about it.', { time: when(settings.me.accessBy.at), name: `\u2068${settings.me.accessBy.who}\u2069` })} <button className="plain small" onClick={() => { localStorage.setItem('accessSeen', settings.me.accessBy!.at); setSeen(settings.me.accessBy!.at); }}>{settings.me.accessBy.how === 'password' ? t('That was me') : t('Close')}</button></p>}
      <Notice>{action.error}</Notice>
      {error ? <Failed onRetry={onRetry}>{error}</Failed> : !(loaded && known) && <Loading like="rows" />}
      {conversations.filter((c) => c.reminder).slice(0, 5).map((c) => <ReminderCard key={c.id} conversation={c} />)}
      {loaded && known && !settings.person && !settings.organization.shared && !skipped && !approvals.length && (settings.people.length > 0 || conversations.length > 0) && <WhoIsThis people={settings.people} onDone={(name) => { if (!name) { localStorage.setItem('who', 'skip'); setSkipped(true); } return reloadSettings(); }} />}
      {loaded && settings.providers.length > 0 && conversations.length < 4 && (
        <div className="starters">{STARTERS.filter((_, i) => i !== 1 || can('tasks')).map((key) => t(key)).map((text) => (
          <button key={text} onClick={() => write(text)}>{text}</button>
        ))}</div>
      )}

      {approvals.length > 0 && <section><h2 className="unseen">{t('Waiting for you')}</h2>{approvals.map((a) => <ApprovalCard key={a.id} approval={a} where />)}</section>}
      {loaded && known && settings.providers.length > 0 && conversations.length >= 4 && (
        <div className="ideas" role="group" aria-label={t('Ideas')}>{ideas(open[0]).map(([title, text]) => <button key={title} dir="auto" onClick={() => write(text)}>{title}</button>)}{settings.recorder && <button onClick={() => go('tasks/meetings')}>{t('Record a meeting')}</button>}</div>
      )}
      {loaded && known && dashboards.length > 0 && <section><div className="section-head"><h2>{t('Dashboards')}</h2>{dashboards.length > 2 && <a className="plain button" href="#/dashboards">{t('Show all')}</a>}</div><div className="board-list">{dashboards.slice(0, 2).map((d) => <DashboardCard key={d.id} dashboard={d} brief />)}</div></section>}
      {loaded && known && (coming.length > 0 || open.length > 0) && <div className="agenda">
        {coming.length > 0 && <a className="card" href="#/tasks"><h2>{t('Coming up')}</h2>{coming.slice(0, 3).map((x) => <p key={x.id}><b dir="auto">{x.title}</b><small>{when(x.nextRunAt!)}</small></p>)}</a>}
        {open.length > 0 && <a className="card" href="#/tasks"><h2>{t('Goals')}</h2>{open.map((g) => <p key={g.id}><b dir="auto">{g.title}</b>{g.nextStep && <small dir="auto">{g.nextStep}</small>}</p>)}</a>}
      </div>}
      {known && <section className="mobile"><Conversations heading conversations={conversations.filter((c) => !approvals.some((a) => a.conversationId === c.id))} onMore={onMore} /></section>}

      {talking && <Live model={model} onClose={(id) => { setTalking(false); if (id) go(`c/${id}`); }} />}
      {picking && <ModelSheet current={model} onClose={() => setPicking(false)} onPick={(id) => {
        setModel(id);
        setPicking(false);
        // The first choice becomes the default, because scheduled tasks need one too.
        if (!settings.defaultModel) void action.run(async () => { await api.patch('/settings', { defaultModel: id }); await reloadSettings(); });
      }} />}
    </main>
  );
}
