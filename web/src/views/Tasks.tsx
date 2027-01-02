import { Fragment, useState, type ReactNode } from 'react';
import { api, newMark, serverOrigin, type Goal, type Settings, type Task } from '../api';
import { when, zoneNote } from '../format';
import { go, useAction, useCopy, useResource } from '../hooks';
import { RecentlyDeleted } from '../RecentlyDeleted';
import { Failed, Icon, Loading, Menu, Notice, Sheet, Title, useCan } from '../ui';
import { deleteSoon, useGone } from '../undo';
import { locale, sayPlan, t, useLanguage, type Key } from '../i18n';
import { LANGUAGES, type Language } from '../../../languages/translate.mts';
import { dayName, describePattern, readPattern } from '../../../languages/schedule.mts';

export function describe(task: Pick<Task, 'recurring' | 'schedule'> & { hook?: string | null }) {
  if (task.hook) return t('When another program calls its address');
  if (!task.schedule) return t('Only when you ask');
  return task.recurring ? describePattern(task.schedule, sayPlan, locale()) : t('Once');
}

const OFTEN: Partial<Record<Kind, Key>> = { day: 'Every day', weekdays: 'Weekdays', week: 'Every week', month: 'Every month', year: 'Every year' };
/** "Today", "tomorrow", or the weekday with its date. */
const dayOf = (at: string) => {
  const day = new Date(at), far = Math.round((new Date(day).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const name = far < 2 ? new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' }).format(far, 'day') : day.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  return name[0].toLocaleUpperCase(locale()) + name.slice(1);
};

export const rhythmOf = (task: Task, zone: string) =>
  `${task.person ? `${t('For {name}', { name: task.person })}. ` : ''}${describe(task)}${task.recurring && task.schedule ? zoneNote(zone) : ''}`;
/** When a task runs, in one line: its rhythm and the next time. */
export function whenOf(task: Task, zone: string) {
  const rhythm = rhythmOf(task, zone);
  if (!task.enabled) return `${rhythm}. ${task.recurring ? t('Paused') : task.failed ? t('Did not finish') : t('Done')}`;
  return task.nextRunAt ? `${rhythm}. ${t('Next: {what}', { what: when(task.nextRunAt) })}${zoneNote(zone) && ` (${t('your time')})`}` : rhythm;
}

/** The upper part of a card. A tap shows the rest of it. */
function Opener({ title, children, more }: { title: string; children: ReactNode; more: ReactNode }) {
  const [open, setOpen] = useState(false);
  const words = <><span className="name"><bdi>{title}</bdi>{more && <span className="stay">{'\u2060'}<Icon name="down" /></span>}</span>{children}</>;
  return <div className={`opener ${open ? 'open' : ''}`}>{more ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{words}</button> : <div>{words}</div>}{open && <div className="stack">{more}</div>}</div>;
}

type GoalForm = Pick<Goal, 'title' | 'notes' | 'nextStep' | 'due'> & { id?: number };
function GoalEditor({ start, onDone }: { start: GoalForm; onDone: () => void }) {
  const [form, setForm] = useState(start);
  const [clientId] = useState(newMark);
  const { busy, error, run } = useAction();
  const set = (change: Partial<GoalForm>) => setForm({ ...form, ...change });
  const { id, ...values } = form;
  return (
    <Sheet keep title={id ? t('Change the goal') : t('Add a goal')} onClose={onDone}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void run(async () => { await (id ? api.patch(`/goals/${id}`, values) : api.post('/goals', { ...values, clientId })); onDone(); }); }}><div className="stack">
      <label>{t('What you want to reach')}<input required data-first maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} /></label>
      <label>{t('Next step')}<input value={form.nextStep} onChange={(e) => set({ nextStep: e.target.value })} /></label>
      <label>{t('Due date, if there is one')}<input type="date" value={form.due} onChange={(e) => set({ due: e.target.value })} /></label>
      <label>{t('Notes')}<textarea rows={3} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
      </div><div className="foot"><Notice>{error}</Notice>
      <div className="row choices"><button className="primary" disabled={busy || !form.title.trim()}>{t('Save')}</button><button type="button" onClick={onDone}>{t('Cancel')}</button></div></div>
    </form></Sheet>
  );
}

function Goals() {
  const [editing, setEditing] = useState<GoalForm>();
  const close = () => { setEditing(undefined); void reload(); };
  const { data, error, reload } = useResource<Goal[]>('/goals', ['goals']);
  const action = useAction();
  const gone = useGone();
  const goals = data?.filter((g) => !gone(`g/${g.id}`));
  const card = (g: Goal) => (
    <article key={g.id} className={`card ${g.done ? 'done' : ''}`}>
      <div className="card-head">
        <input type="checkbox" checked={g.done} disabled={action.busy} aria-label={`${t('Done')}: ${g.title}`} onChange={() => action.run(() => api.patch(`/goals/${g.id}`, { done: !g.done }))} />
        <Opener title={g.title} more={(g.notes || g.progress.length > 0) && <>
          <p className="thought" dir="auto">{g.notes}</p>
          <ul>{g.progress.map((p, i) => <li key={i}><small>{when(p.createdAt)}</small>{p.text}</li>)}</ul>
        </>}>
          {!g.done && <span className="quiet">
            {g.waitingOn ? `${t('Waiting on: {what}', { what: g.waitingOn.replace(/\.$/, '') })}. ` : ''}{g.nextStep ? t('Next: {what}', { what: `\u2068${g.nextStep}\u2069` }) : ''}
            {g.progress.length > 0 && <small className="got" dir="auto"><Icon name="check" />{g.progress.at(-1)!.text}</small>}
            {g.due && <small>{t('Due: {date}', { date: new Date(`${g.due}T12:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) })}</small>}
          </span>}
        </Opener>
        <Menu>
          {!g.done && <button className="plain" onClick={() => setEditing({ id: g.id, title: g.title, notes: g.notes, nextStep: g.nextStep, due: g.due })}><Icon name="pen" />{t('Edit')}</button>}
          <button className="plain" disabled={action.busy} onClick={() => deleteSoon(`g/${g.id}`, t('Goal deleted.'), () => api.delete(`/goals/${g.id}`))}><Icon name="trash" />{t('Delete')}</button>
        </Menu>
      </div>
    </article>
  );
  const done = goals?.filter((g) => g.done) ?? [];
  return <>
    <div className="section-head"><h2>{t('Goals')}</h2>{<button className="plain" onClick={() => setEditing({ title: '', notes: '', nextStep: '', due: '' })}><Icon name="plus" />{t('Add a goal')}</button>}</div>
    {goals?.length === 0 && <p className="hint">{t('Things that take longer than one conversation. I keep track of the next step. Tell me what you want to reach, and I add it here.')}</p>}
    {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Notice>{action.error}</Notice>}
    {!data && !error && <Loading />}
    {editing && <GoalEditor key={editing.id} start={editing} onDone={close} />}
    {goals?.filter((g) => !g.done).map(card)}
    {done.length > 0 && <details><summary className="quiet">{t('Finished')} ({done.length})</summary><div className="stack">{done.map(card)}</div></details>}
    <RecentlyDeleted kind="goal" />
  </>;
}

type Kind = 'hour' | 'manual' | 'day' | 'weekdays' | 'week' | 'month' | 'year' | 'once' | 'event' | 'other';
export type Form = { /** The language in which the result is read aloud. */ spoken?: Language | ''; /** It keeps a page up to date. */ board?: boolean; quiet?: boolean; person?: string; id?: string; title: string; instructions: string; kind: Kind; time: string; days: number[]; /** The date or the weekday in a month, such as "d1", "dL" or "1#1". */ inMonth: string; date: string; at: string; cron: string; /** Of a routine for everyone: on until someone pauses it. */ auto?: boolean };
export const EMPTY: Form = { title: '', instructions: '', kind: 'day', time: '08:00', days: [1], inMonth: 'd1', date: '', at: '', cron: '0 8 * * *' };

export function toForm(t: Pick<Task, 'id' | 'title' | 'instructions' | 'schedule' | 'recurring'> & Partial<Pick<Task, 'person' | 'hook' | 'quiet' | 'dashboard' | 'spoken'>>): Form {
  const base = { ...EMPTY, id: t.id, title: t.title, person: t.person, instructions: t.instructions, quiet: t.quiet, board: t.dashboard, spoken: t.spoken };
  if (t.hook) return { ...base, kind: 'event' };
  if (!t.recurring) {
    const d = new Date(t.schedule);
    return { ...base, kind: 'once', at: new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) };
  }
  if (!t.schedule) return { ...base, kind: 'manual' };
  if (t.dashboard && t.schedule === '0 * * * *') return { ...base, kind: 'hour' };
  const plan = readPattern(t.schedule);
  if (!plan) return { ...base, kind: 'other', cron: t.schedule };
  const two = (n: number) => String(n).padStart(2, '0');
  const at = { ...base, cron: t.schedule, time: `${two(plan.hour)}:${two(plan.minute)}` };
  switch (plan.kind) {
    case 'day': return at;
    case 'week': return plan.days.join() === '1,2,3,4,5' ? { ...at, kind: 'weekdays' } : { ...at, kind: 'week', days: plan.days };
    case 'nth': return { ...at, kind: 'month', inMonth: `${plan.nth}#${plan.weekday}` };
    case 'date': return plan.month && plan.day !== 'L' ? { ...at, kind: 'year', date: `${new Date().getFullYear()}-${two(plan.month)}-${two(plan.day)}` }
      : plan.month ? { ...base, kind: 'other', cron: t.schedule } : { ...at, kind: 'month', inMonth: `d${plan.day}` };
  }
}
function toWhen(f: Form) {
  const [hour, min] = f.time.split(':').map(Number);
  const [nth, weekday] = f.inMonth.split('#');
  const [, month, day] = f.date.split('-').map(Number);
  switch (f.kind) {
    case 'once': return { at: new Date(f.at).toISOString() };
    case 'event': return { on_event: true };
    case 'manual': return { manual: true };
    case 'hour': return { cron: '0 * * * *' };
    case 'other': return { cron: f.cron };
    case 'month': return { cron: `${min} ${hour} ${weekday ? `* * ${weekday}#${nth}` : `${f.inMonth.slice(1)} * *`}` };
    case 'year': return { cron: `${min} ${hour} ${day} ${month} *` };
    default: return { cron: `${min} ${hour} * * ${{ day: '*', weekdays: '1-5', week: f.days.join() }[f.kind]}` };
  }
}
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const ORDER = { 1: 'First', 2: 'Second', 3: 'Third', 4: 'Fourth', L: 'Last' } as const;

export function TaskForm({ start, zone, onDone, onMade, forEveryone = false }: { start: Form; zone: string; onDone: () => void; /** Gets the id of what is new. */ onMade?: (id: string) => void; /** For everyone in the organization. */ forEveryone?: boolean }) {
  const [form, setForm] = useState(start);
  const [mark] = useState(newMark);
  const language = useLanguage();
  const { busy, error, run } = useAction();
  const settings = useResource<Settings>('/settings').data;
  const person = form.person ?? settings?.person ?? '';
  const names = [...new Set([...settings?.people ?? [], ...(person ? [person] : [])])];
  const set = (change: Partial<Form>) => setForm({ ...form, ...change });
  const save = () => run(async () => {
    const { title, instructions } = form;
    const moved = !form.id || JSON.stringify(toWhen(form)) !== JSON.stringify(toWhen(start));
    const path = forEveryone ? '/organization/tasks' : '/tasks';
    const body = { title, instructions, ...(forEveryone ? { auto: form.auto ?? true } : { person, ...(form.board ? {} : { spoken: form.spoken ?? '' }) }), ...(form.board ? { quiet: !!form.quiet } : {}), ...(moved ? toWhen(form) : {}) };
    const { id } = await (form.id ? api.patch<{ id: string }>(`${path}/${form.id}`, body) : api.post<{ id: string }>(form.board ? '/dashboards' : path, { ...body, clientId: mark }));
    onDone();
    if (!form.id) onMade?.(id);
  });
  return (
    <Sheet keep title={form.board ? (form.id ? t('Change the dashboard') : t('Add a dashboard')) : forEveryone ? (form.id ? t('Change the routine') : t('Add a routine')) : form.id ? t('Change the task') : t('Add a task')} onClose={onDone}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void save(); }}><div className="stack">
      <label>{t('Name')}<input required data-first={form.id ? undefined : ''} maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} /></label>
      <label>{form.board ? t('What it should show') : t('What I should do')}<textarea required rows={4} value={form.instructions} placeholder={form.board ? t('The weather, my appointments and the main news') : forEveryone ? t('Look at my calendar and mail, and tell me what matters today') : t('Tell me what the weather means for my bike ride')} onChange={(e) => set({ instructions: e.target.value })} /></label>
      <div className="row">
        <label>{form.board ? t('When I update it') : t('When')}<select value={form.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
          {form.board && <><option value="manual">{t('Only when you ask')}</option><option value="hour">{t('Every hour')}</option></>}<option value="day">{t('Every day')}</option><option value="weekdays">{t('Weekdays')}</option><option value="week">{t('Every week')}</option>
          <option value="month">{t('Every month')}</option>{!form.board && <><option value="year">{t('Every year')}</option><option value="once">{t('Once')}</option></>}
          <optgroup label={t('For experts')}>{!forEveryone && <option value="event">{t('When another program calls')}</option>}<option value="other">{t('Own pattern')}</option></optgroup>
        </select></label>
        {form.kind === 'month' && <label>{t('Day')}<select value={form.inMonth} onChange={(e) => set({ inMonth: e.target.value })}>
          <optgroup label={t('Date')}>{Array.from({ length: 31 }, (_, i) => <option key={i} value={`d${i + 1}`}>{i + 1}</option>)}<option value="dL">{t('Last day')}</option></optgroup>
          {(['1', '2', '3', '4', 'L'] as const).map((n) => <optgroup key={n} label={t(ORDER[n])}>{WEEK.map((d) => <option key={d} value={`${n}#${d}`}>{t(ORDER[n])}: {dayName(d, locale())}</option>)}</optgroup>)}
        </select></label>}
        {form.kind === 'year' && <label>{t('Date')}<input required type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} /></label>}
        {['day', 'weekdays', 'week', 'month', 'year'].includes(form.kind) && <label>{t('Time')}{zoneNote(zone)}<input required type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} /></label>}
        {form.kind === 'once' && <label>{t('Moment')}<input required type="datetime-local" value={form.at} onChange={(e) => set({ at: e.target.value })} /></label>}
      </div>
      {!form.board && !forEveryone && <>
        <label className="check"><input type="checkbox" role="switch" className="switch" checked={!!form.spoken} onChange={(e) => set({ spoken: e.target.checked ? start.spoken || language : '' })} />{t('Read it aloud to me')}</label>
        {form.spoken && <label>{t('Spoken language')}<select value={form.spoken} onChange={(e) => set({ spoken: e.target.value as Language })}>{Object.entries(LANGUAGES).map(([code, own]) => <option key={code} value={code} lang={code}>{own}</option>)}</select></label>}
        {form.spoken && <p className="quiet">{t('You get a notification when it is ready, and with one tap I read it to you. My voice is under Settings, Voice.')}</p>}
      </>}
      {forEveryone && <><p className="quiet">{t('Write it as if one person asks it. “I” and “my” then mean each person.')}</p>
        <label className="check"><input type="checkbox" role="switch" className="switch" checked={form.auto ?? true} onChange={(e) => set({ auto: e.target.checked })} />{t('Turn it on for everyone')}</label>
        <p className="quiet">{t('Everyone can still pause it, under Tasks. When this is off, everyone turns it on there themselves.')}</p></>}
      {!forEveryone && names.length > 0 && <label>{t('For')}<select value={person} onChange={(e) => set({ person: e.target.value })}><option value="">{t('Everyone')}</option>{names.map((n) => <option key={n}>{n}</option>)}</select></label>}
      {form.kind === 'week' && <fieldset className="days"><legend>{t('Days')}</legend>{WEEK.map((d) => (
        <label key={d}><input type="checkbox" checked={form.days.includes(d)} onChange={() => set({ days: WEEK.filter((x) => form.days.includes(x) !== (x === d)) })} /><span>{new Date(2023, 0, 1 + d).toLocaleDateString(locale(), { weekday: 'short' })}</span></label>
      ))}</fieldset>}
      {form.kind === 'week' && !form.days.length && <p className="quiet" role="status">{t('Choose at least one day.')}</p>}
      {form.kind === 'other' && <label>{t('Pattern: minute, hour, day, month, weekday')}<input required value={form.cron} onChange={(e) => set({ cron: e.target.value })} /></label>}
      {form.kind === 'event' && <p className="quiet">{t('You get a secret address. Home automation, a mail rule or a script can call it, and send text along that I then use.')}</p>}
      {form.board && <label className="check"><input type="checkbox" role="switch" className="switch" checked={!!form.quiet} onChange={(e) => set({ quiet: e.target.checked })} />{t('Only tell me when something stands out')}</label>}
      {form.board && form.kind === 'hour' && <p className="quiet">{t('Each update costs model usage. The daily limit under Settings, Usage also counts here.')}</p>}
      </div><div className="foot"><Notice>{error}</Notice>
      <div className="row choices"><button className="primary" disabled={busy || !form.title.trim() || !form.instructions.trim() || (form.kind === 'week' && !form.days.length)}>{t('Save')}</button><button type="button" onClick={onDone}>{t('Cancel')}</button></div></div>
    </form></Sheet>
  );
}

export function Hook({ path }: { path: string }) {
  const { copied, copy } = useCopy();
  return <button onClick={() => copy(serverOrigin() + path)}>{copied ? t('Copied') : t('Copy address')}</button>;
}

export function Tasks({ zone, recorder }: { zone: string; recorder: boolean }) {
  const { data, error, reload } = useResource<Task[]>('/tasks', ['tasks']);
  const [editing, setEditing] = useState<Form>();
  const action = useAction();
  const done = () => { setEditing(undefined); void reload(); };
  const gone = useGone();
  const can = useCan(), language = useLanguage();
  const organization = useResource<Settings>('/settings').data?.organization.name;
  const planned = (x: Task) => (can('tasks') && x.enabled && x.nextRunAt) || '';
  const tasks = data?.filter((x) => !x.dashboard && !gone(`t/${x.id}`)).sort((a, b) => (planned(a) || '~').localeCompare(planned(b) || '~'));
  const groupOf = (x: Task) => (planned(x) ? dayOf(planned(x)) : t('Not planned'));
  return (
    <main className="page beside">
      <div className="section-head"><Title>{t('Tasks')}</Title></div>
      {recorder && <a className="card way" href="#/tasks/meetings"><Icon name="mic" /><span><b>{t('Meetings')}</b><small>{t('Record one, and choose what happens with what was said')}</small></span><Icon name="next" /></a>}
      <section className="part"><Goals /></section>
      <section className="part">
      <div className="section-head"><h2>{t('On a schedule')}</h2>{can('tasks') && <button className="plain" onClick={() => setEditing(EMPTY)}><Icon name="plus" />{t('Add a task')}</button>}</div>
      {!can('tasks') && <p className="hint">{tasks?.length ? t('Your role does not include tasks on a schedule, so these are paused.') : t('Your role does not include tasks on a schedule.')}</p>}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Notice>{action.error}</Notice>}
      {editing && <TaskForm key={editing.id} start={editing} zone={zone} onDone={done} />}
      {!data && !error && <Loading />}
      {tasks?.length === 0 && can('tasks') && <p className="hint">{t('Things I do on a schedule. You can also just ask: “Every weekday at 8, tell me what the weather means for my bike ride.”')}</p>}
      {tasks && can('tasks') && !tasks.some((x) => x.spoken) && <button className="card way" onClick={() => setEditing({ ...EMPTY, time: '07:30', spoken: language, title: t('My daily update'), instructions: t('The weather for today, my appointments and tasks, what is due this week, and the three most important news items.') })}><Icon name="sound" /><span><b>{t('Daily spoken update')}</b><small>{t('A notification every morning, and one tap to hear how your day looks')}</small></span><Icon name="plus" /></button>}
      {!!zoneNote(zone) && !!tasks?.some(planned) && <p className="quiet small-print">{t('The times below are in your own time zone.')}</p>}
      {!!tasks?.length && <div className="card timeline">{tasks.map((task, i) => <Fragment key={task.id}>
        {(!i || groupOf(tasks[i - 1]) !== groupOf(task)) && <h3 className="group">{groupOf(task)}</h3>}
        <article>
          <div className="card-head">
          {planned(task) && <time className="at">{new Date(planned(task)).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })}</time>}
          <Opener title={task.title} more={<><p className="thought" dir="auto">{task.instructions}</p>{!!planned(task) && !!zoneNote(zone) && <small>{new Date(planned(task)).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })} ({t('your time')}) · {rhythmOf(task, zone)}</small>}{task.hook && <div className="row"><Hook path={task.hook} /></div>}</>}>
            {task.shared && <span className="tag">{organization}</span>}{task.spoken && <span className="tag">{t('Spoken')}: {LANGUAGES[task.spoken]}</span>}
            <span className="quiet">{!planned(task) ? whenOf(can('tasks') ? task : { ...task, enabled: false }, zone) : !zoneNote(zone) ? rhythmOf(task, zone) : `${task.person ? `${t('For {name}', { name: task.person })}. ` : ''}${t(!task.recurring ? 'Once' : OFTEN[toForm(task).kind] ?? 'Repeats')}`}</span>
          </Opener>
          <Menu>
            {can('tasks') && <>{!task.shared && <button className="plain" onClick={() => setEditing(toForm(task))}><Icon name="pen" />{t('Edit')}</button>}
            <button className="plain" disabled={action.busy} onClick={() => action.run(async () => {
              const { conversationId } = await api.post<{ conversationId: string | null }>(`/tasks/${task.id}/run`);
              if (task.spoken) go(`listen/${task.id}`); else if (conversationId) go(`c/${conversationId}`);
            })}><Icon name="play" />{t('Run now')}</button>
            {task.conversationId && !task.lastRunAt && <a className="plain button" href={`#/c/${task.conversationId}`}><Icon name="chat" />{t('Open the conversation')}</a>}
            {(task.recurring || (task.shared && planned(task))) && <button className="plain" disabled={action.busy} onClick={() => action.run(() => api.patch(`/tasks/${task.id}`, { enabled: !task.enabled }))}><Icon name={task.enabled ? 'pause' : 'clock'} />{task.enabled ? t('Pause') : task.shared ? t('Turn on') : t('Resume')}</button>}</>}
            {!task.shared && <button className="plain" disabled={action.busy} onClick={() => deleteSoon(`t/${task.id}`, t('Task deleted.'), () => api.delete(`/tasks/${task.id}`))}><Icon name="trash" />{t('Delete')}</button>}
          </Menu></div>
          {task.spoken && task.lastRunAt ? <a className="result" href={`#/listen/${task.id}`}><Icon name="sound" />{t('Listen')}<Icon name="next" /></a> : task.conversationId && task.lastRunAt && <a className="result" href={`#/c/${task.conversationId}`}><Icon name="chat" />{t('Results')}<Icon name="next" /></a>}
        </article>
      </Fragment>)}</div>}
      {data && <RecentlyDeleted kind="task" except={data.map((x) => x.id)} />}
      </section>
    </main>
  );
}
