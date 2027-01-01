import { useEffect, useRef, useState } from 'react';
import { api, isNative, newMark, type FileRef, type Meeting, type MeetingRoutine, type Settings, type Target, type Tool } from '../api';
import { confirmed } from '../ask';
import { useOpenFile } from '../files';
import { duration, toolTitle, when } from '../format';
import { useAction, useResource } from '../hooks';
import { fromServer, t } from '../i18n';
import { closeError, discardRecording, finishRecording, loud, pauseRecording, resumeRecording, seconds, startRecording, useRecorder } from '../recorder';
import { Failed, Icon, Loading, Menu, Notice, Sheet, Text, Title, useCan } from '../ui';
import { deleteSoon, useGone } from '../undo';
import { canRecord } from '../voice';

const clock = (n: number) => `${n >= 3600 ? `${Math.floor(n / 3600)}:` : ''}${String(Math.floor(n / 60) % 60).padStart(n >= 3600 ? 2 : 1, '0')}:${String(n % 60).padStart(2, '0')}`;

/** Stands above every page while a meeting is recorded, because the recording goes on there. */
export function RecorderBar() {
  const { phase, title, note, error } = useRecorder();
  const [, tick] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase !== 'on') return;
    const timer = setInterval(() => { bar.current?.style.setProperty('--level', String(loud())); tick(seconds()); }, 200);
    return () => clearInterval(timer);
  }, [phase]);
  if (error) return <div className="recorder" role="alert"><p>{t('The recording stopped: {reason}', { reason: error })}</p><button className="plain" onClick={closeError}>{t('Close')}</button></div>;
  if (phase === 'idle' || phase === 'starting') return null;
  return <div className={`recorder ${phase}`} ref={bar} role="group" aria-label={t('Recording')}>
    <span className="dot" aria-hidden="true" /><time>{clock(seconds())}</time>
    <a href="#/tasks/meetings" dir="auto">{title}</a>
    {phase === 'saving' ? <span role="status">{t('Saving…')}</span> : <>
      {phase === 'on' ? <button className="plain" aria-label={t('Pause')} onClick={pauseRecording}><Icon name="pause" /></button> : <button className="plain" onClick={() => void resumeRecording()}><Icon name="mic" />{t('Resume')}</button>}
      <button className="primary" onClick={() => void finishRecording()}><Icon name="check" />{t('Finish')}</button>
    </>}
    {note && <p role="status">{note}</p>}
  </div>;
}

type Form = Omit<MeetingRoutine, 'id'> & { id?: string };
export const fresh = (): Form => ({ title: '', instructions: t('A short summary, the decisions, and who does what by when.'), keepSound: true, targets: [] });
const SENDS = [['both', 'Notes and transcript'], ['notes', 'Only the notes'], ['transcript', 'Only the transcript']] as const;

function Place({ target, tools, onChange, onRemove }: { target: Target; tools: Tool[]; onChange: (target: Target) => void; onRemove: () => void }) {
  const web = target.kind === 'web';
  const sources = [...new Set(tools.map((x) => x.source))];
  return <fieldset className="place">
    <legend>{web ? t('Your own application (API)') : t('A connected service')}</legend>
    <button type="button" className="plain" aria-label={t('Remove')} onClick={onRemove}><Icon name="close" /></button>
    {web ? <>
      <label>{t('Address')}<input required type="url" placeholder="https://" value={target.url} onChange={(e) => onChange({ ...target, url: e.target.value })} /></label>
      <details open={!!target.header}><summary>{t('It asks for a key')}</summary><div className="stack">
        <label>{t('Header')}<input list="headers" autoComplete="off" autoCapitalize="none" placeholder="Authorization" value={target.header} onChange={(e) => onChange({ ...target, header: e.target.value })} /></label>
        <label>{t('Key')}<input type="password" autoComplete="off" required={!!target.header && !target.hasSecret} placeholder={target.hasSecret ? t('Saved') : 'Bearer …'} value={target.secret ?? ''} onChange={(e) => onChange({ ...target, secret: e.target.value, header: target.header || 'Authorization' })} /></label>
      </div></details>
      <p className="quiet">{t('It gets a POST request with JSON: title, startedAt, seconds, notes and transcript.')}</p>
    </> : <>
      <label>{t('What I use there')}<select required value={target.tool} onChange={(e) => onChange({ ...target, tool: e.target.value })}>
        <option value="">{t('Choose…')}</option>
        {target.tool && !tools.some((x) => x.name === target.tool) && <option value={target.tool}>{toolTitle(target.tool)}</option>}
        {sources.map((source) => <optgroup key={source} label={source}>{tools.filter((x) => x.source === source).map((x) => <option key={x.name} value={x.name}>{toolTitle(x.name)}</option>)}</optgroup>)}
      </select></label>
      <label>{t('What I should do there')}<textarea rows={2} value={target.instructions} placeholder={t('Save it in the folder Meetings, with the date in the name')} onChange={(e) => onChange({ ...target, instructions: e.target.value })} /></label>
    </>}
    <label>{t('What goes there')}<select value={target.send} onChange={(e) => onChange({ ...target, send: e.target.value as Target['send'] })}>{SENDS.map(([id, name]) => <option key={id} value={id}>{t(name)}</option>)}</select></label>
  </fieldset>;
}

export function RoutineEditor({ start, onDone, forEveryone = false }: { start: Form; onDone: () => void; /** For everyone in the organization. */ forEveryone?: boolean }) {
  const [form, setForm] = useState(start);
  const [clientId] = useState(newMark);
  const can = useCan();
  const { busy, error, run } = useAction();
  const all = useResource<Tool[]>('/tools').data;
  const tools = all?.filter((x) => x.name.includes('__') && !x.reads && x.policy !== 'deny') ?? [];
  const set = (change: Partial<Form>) => setForm({ ...form, ...change });
  const { id, shared: _, places: __, ...values } = form;
  const path = forEveryone ? '/organization/meeting-routines' : '/meeting-routines';
  const add = (target: Target) => set({ targets: [...form.targets, target] });
  return (
    <Sheet keep title={id ? t('Change the routine') : t('Add a routine')} onClose={onDone}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      // Who may not change the places leaves them as they are.
      const { targets, ...rest } = values, body = can('connections') ? { ...rest, targets } : rest;
      await (id ? api.patch(`${path}/${id}`, body) : api.post(path, { ...body, clientId })); onDone();
    }); }}><div className="stack">
      <label>{t('Name')}<input required data-first maxLength={100} value={form.title} placeholder={t('Team meeting')} onChange={(e) => set({ title: e.target.value })} /></label>
      <label>{t('What I make of it')}<textarea rows={3} value={form.instructions} onChange={(e) => set({ instructions: e.target.value })} /></label>
      <p className="quiet">{t('You always get everything that was said as a text too. Leave this empty if that is enough.')}</p>
      {can('connections') && <>
        <h3>{t('Where it goes')}</h3>
        <p className="quiet">{form.targets.length ? t('This happens by itself after each recording, without asking you first.') : t('It is always saved here, in Files. It can also go to other places by itself.')}</p>
        {form.targets.map((target, i) => <Place key={target.id ?? i} target={target} tools={tools} onChange={(next) => set({ targets: form.targets.map((x, n) => (n === i ? next : x)) })} onRemove={() => set({ targets: form.targets.filter((_, n) => n !== i) })} />)}
        <div className="row">
          {tools.length > 0 && <button type="button" onClick={() => add({ kind: 'service', send: 'both', tool: '', instructions: '' })}><Icon name="plus" />{t('A connected service')}</button>}
          <button type="button" onClick={() => add({ kind: 'web', send: 'both', url: '', header: '' })}><Icon name="plus" />{t('Your own application (API)')}</button>
        </div>
        {forEveryone && form.targets.some((x) => x.kind === 'service') && <p className="quiet">{t('Everyone uses their own connection to that service. Who does not have it yet is asked to connect it.')}</p>}
        {all && !tools.length && <p className="quiet">{t('For Google Drive, Notion and others, connect the service first:')} <a href="#/settings/connections">{t('Connected services')}</a></p>}
      </>}
      <label className="check"><input type="checkbox" role="switch" className="switch" checked={form.keepSound} onChange={(e) => set({ keepSound: e.target.checked })} />{t('Keep the sound afterwards')}</label>
      <datalist id="headers"><option value="Authorization" /><option value="X-API-Key" /></datalist>
      </div><div className="foot"><Notice>{error}</Notice>
      <div className="row choices"><button className="primary" disabled={busy || !form.title.trim()}>{t('Save')}</button><button type="button" onClick={onDone}>{t('Cancel')}</button></div></div>
    </form></Sheet>
  );
}

function Start({ routine, onDone }: { routine: MeetingRoutine; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Sheet title={t('Record a meeting')} onClose={onDone}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void run(async () => { await startRecording(routine.id, title.trim() || routine.title); onDone(); }); }}><div className="stack">
      <label>{t('What is it about?')}<input data-first maxLength={100} value={title} placeholder={routine.title} onChange={(e) => setTitle(e.target.value)} /></label>
      <p>{t('Tell everyone that you record, and that an AI service writes it out.')}</p>
      <p className="quiet">{isNative ? t('Put the phone in the middle. I go on when the screen is off or when you use another app, but not when you close this one.') : t('Put the phone in the middle and leave this app open. You can use the other pages in the meantime.')}</p>
      </div><div className="foot"><Notice>{error}</Notice>
      <div className="row choices"><button className="primary" disabled={busy}><Icon name="mic" />{t('Start')}</button><button type="button" onClick={onDone}>{t('Cancel')}</button></div></div>
    </form></Sheet>
  );
}

export const namesOf = (r: MeetingRoutine) => r.places?.map((p) => p.name) ?? r.targets.map((x) => (x.kind === 'web' ? new URL(x.url).host : toolTitle(x.tool)));

function Recordings({ now }: { /** The one that is recorded here. */ now: string }) {
  const { data, error, reload } = useResource<Meeting[]>('/meetings', ['meetings']);
  const action = useAction();
  const gone = useGone();
  const open = useOpenFile();
  const list = data?.filter((m) => !gone(`m/${m.id}`));
  // What another device records changes without a sign, and only its age tells that it was left.
  const elsewhere = !!list?.some((m) => m.status === 'recording' && m.id !== now);
  useEffect(() => { if (!elsewhere) return; const timer = setInterval(reload, 30_000); return () => clearInterval(timer); }, [elsewhere, reload]);
  const post = (path: string, body: unknown) => void action.run(async () => { await api.post(path, body); await reload(); });
  const line = (m: Meeting) => {
    const left = m.status === 'recording' && m.id !== now && Date.now() - Date.parse(m.updatedAt) > 120_000;
    const says = m.status === 'recording' ? (m.id === now ? t('Is being recorded') : left ? t('Was not finished') : t('Is being recorded on another device'))
      : m.status === 'writing' ? t('I am writing it out…') : m.status === 'sending' ? t('I am passing it on…') : '';
    return <article key={m.id} className="card">
      <div className="card-head"><div className="opener"><div><span className="name"><bdi>{m.title}</bdi></span><span className="quiet">{[when(m.createdAt), m.seconds && duration(m.seconds * 1000), says].filter(Boolean).join(' · ')}</span></div></div>
        <Menu of={m.title}>
          {m.transcript && <button className="plain" onClick={() => open(m.transcript!)}><Icon name="file" />{t('Open the transcript')}</button>}
          {m.id === now ? <button className="plain" onClick={async () => { if (await confirmed(t('Throw this recording away? Nothing of it is kept.'), t('Throw away'))) void action.run(discardRecording); }}><Icon name="trash" />{t('Throw away')}</button>
            : <button className="plain" onClick={() => deleteSoon(`m/${m.id}`, t('Recording deleted.'), () => api.delete(`/meetings/${m.id}`))}><Icon name="trash" />{t('Delete')}</button>}
        </Menu>
      </div>
      {m.error && <p className="bad">{fromServer(m.error)}</p>}
      {m.deliveries.length > 0 && <ul className="places">{m.deliveries.map((d) => <li key={d.target} className={d.state}>
        <Icon name={d.state === 'sent' ? 'check' : d.state === 'failed' ? 'alert' : 'clock'} /><div><b>{d.name}</b>{d.detail && (d.state === 'failed' ? <small>{fromServer(d.detail)}</small> : <Text>{d.detail}</Text>)}</div>
        {d.state === 'failed' && <button disabled={action.busy || m.status !== 'done'} onClick={() => post(`/meetings/${m.id}/retry`, { target: d.target })}>{t('Try again')}</button>}
      </li>)}</ul>}
      {left && <div className="row"><button disabled={action.busy} onClick={() => post(`/meetings/${m.id}/finish`, { seconds: 0 })}>{t('Write out what there is')}</button></div>}
      {m.status === 'error' && <div className="row"><button disabled={action.busy} onClick={() => post(`/meetings/${m.id}/retry`, {})}>{t('Try again')}</button></div>}
      {m.conversationId && <a className="result" href={`#/c/${m.conversationId}`}><Icon name="chat" />{t('Open the result')}<Icon name="next" /></a>}
    </article>;
  };
  return <section className="part">
    <div className="section-head"><h2>{t('Recordings')}</h2></div>
    {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Notice>{action.error}</Notice>}
    {!data && !error && <Loading />}
    {list?.length === 0 && <p className="hint">{t('What you record comes here, with what was made of it.')}</p>}
    {list?.map(line)}
  </section>;
}

export function Meetings({ recorder }: { recorder: boolean }) {
  const { data, error, reload } = useResource<MeetingRoutine[]>('/meeting-routines', ['meetings']);
  const [editing, setEditing] = useState<Form>();
  const [starting, setStarting] = useState<MeetingRoutine>();
  const [using, setUsing] = useState<MeetingRoutine>();
  const picker = useRef<HTMLInputElement>(null);
  const { phase, id } = useRecorder();
  const can = useCan();
  const action = useAction();
  const gone = useGone();
  const routines = data?.filter((r) => !gone(`r/${r.id}`));
  const able = canRecord();
  const organization = useResource<Settings>('/settings').data?.organization.name;
  const close = () => { setEditing(undefined); void reload(); };
  /** Someone who only wants to record does not have to set up anything first. */
  const first = () => void action.run(async () => { setStarting(await api.post<MeetingRoutine>('/meeting-routines', { ...fresh(), title: t('Meeting'), clientId: newMark() })); await reload(); });
  const useFile = (file: File) => void action.run(async () => {
    const form = new FormData();
    form.set('file', file);
    const saved = await api.post<FileRef>('/files', form);
    await api.post('/meetings', { routineId: using!.id, file: saved.path, title: file.name.replace(/\.\w+$/, ''), clientId: newMark() });
  });
  return (
    <main className="page beside">
      <div className="section-head"><a className="plain button" href="#/tasks" aria-label={t('Back')}><Icon name="back" /></a><Title>{t('Meetings')}</Title></div>
      <section className="part">
        <div className="section-head"><h2>{t('Routines')}</h2>{recorder && !!routines?.length && <button className="plain" onClick={() => setEditing(fresh())}><Icon name="plus" />{t('Add a routine')}</button>}</div>
        {!recorder && <p className="hint">{can('voice') ? t('Recordings cannot be written out yet. Add an API key for OpenAI or OpenRouter to the .env file on your server, then restart it.') : t('Your role does not include recording.')}</p>}
        {recorder && !able && <p className="hint">{t('This browser cannot record here. Open the app over https in another browser, or use a recording you already have.')}</p>}
        {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Notice>{action.error}</Notice>}
        {!data && !error && <Loading />}
        {recorder && routines?.length === 0 && <div className="hint">
          <p>{t('I listen to your meeting, write out who said what, and make notes. A routine says what I make of it and where it goes, such as Google Drive or your own application.')}</p>
          <div className="row">{able && <button className="primary" disabled={action.busy || phase !== 'idle'} onClick={first}><Icon name="mic" />{t('Record a meeting')}</button>}<button onClick={() => setEditing(fresh())}>{t('Set up a routine')}</button></div>
        </div>}
        {routines?.map((r) => <article key={r.id} className="card">
          <div className="card-head"><div className="opener"><div><span className="name"><bdi>{r.title}</bdi>{r.shared && <span className="tag">{organization}</span>}</span>
            <span className="quiet" dir="auto">{r.instructions || t('Only the transcript')}</span>
            {namesOf(r).length > 0 && <small className="quiet">{t('Goes to: {places}', { places: namesOf(r).join(', ') })}</small>}
            {r.places?.some((p) => !p.ready) && <small>{t('Connect {name} first, or it does not get there.', { name: r.places.filter((p) => !p.ready).map((p) => p.name).join(', ') })} {can('connections') && <a href="#/settings/connections">{t('Connected services')}</a>}</small>}</div></div>
            <Menu of={r.title}>
              {recorder && <>{!r.shared && <button className="plain" onClick={() => setEditing(r)}><Icon name="pen" />{t('Edit')}</button>}
              <button className="plain" disabled={action.busy} onClick={() => { setUsing(r); picker.current!.click(); }}><Icon name="clip" />{t('Use a recording you have')}</button></>}
              {!r.shared && <button className="plain" onClick={() => deleteSoon(`r/${r.id}`, t('Routine deleted.'), () => api.delete(`/meeting-routines/${r.id}`))}><Icon name="trash" />{t('Delete')}</button>}
            </Menu>
          </div>
          {recorder && able && <div className="row"><button className="primary" disabled={phase !== 'idle'} onClick={() => setStarting(r)}><Icon name="mic" />{t('Record')}</button></div>}
        </article>)}
        <input ref={picker} type="file" accept="audio/*" hidden onChange={(e) => { const [file] = e.target.files!; e.target.value = ''; if (file) useFile(file); }} />
        {action.busy && using && <small role="status">{t('Uploading…')}</small>}
      </section>
      <Recordings now={phase === 'idle' ? '' : id} />
      {editing && <RoutineEditor key={editing.id} start={editing} onDone={close} />}
      {starting && <Start routine={starting} onDone={() => setStarting(undefined)} />}
    </main>
  );
}
