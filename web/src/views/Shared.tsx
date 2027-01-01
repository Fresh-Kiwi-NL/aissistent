import { useState, type ReactNode } from 'react';
import { api, newMark, type MeetingRoutine, type Settings, type SharedPage, type SharedTask } from '../api';
import { confirmed } from '../ask';
import { useAction, useResource } from '../hooks';
import { t } from '../i18n';
import { Icon, Loading, Menu, Notice, Sheet, useCan } from '../ui';
import { fresh, namesOf, RoutineEditor } from './Meetings';
import { SkillEditor, skillName, type SkillForm } from './SkillEditor';
import { describe, EMPTY, TaskForm, toForm } from './Tasks';

function PageEditor({ start, onDone }: { start: Partial<SharedPage>; onDone: () => void }) {
  const [title, setTitle] = useState(start.title ?? ''), [text, setText] = useState(start.text ?? '');
  const [clientId] = useState(newMark);
  const { busy, error, run } = useAction();
  return (
    <Sheet keep title={start.id ? t('Change this page') : t('Add a page')} onClose={onDone}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      await (start.id ? api.patch(`/organization/pages/${start.id}`, { title, text }) : api.post('/organization/pages', { title, text, clientId })); onDone();
    }); }}><div className="stack">
      <label>{t('Name')}<input required data-first={start.id ? undefined : ''} maxLength={100} placeholder={t('Who we are')} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label>{t('What everyone’s assistant should know')}<textarea required rows={10} maxLength={50_000} placeholder={t('For example: what you do, names of people and products, opening hours, words you use')} value={text} onChange={(e) => setText(e.target.value)} /></label>
      <p className="quiet">{t('Everyone in the organization can read this, and it is sent to the model they use. Do not put passwords in it.')}</p>
      </div><div className="foot"><Notice>{error}</Notice><div className="row choices"><button className="primary" disabled={busy || !title.trim() || !text.trim()}>{t('Save')}</button><button type="button" onClick={onDone}>{t('Cancel')}</button></div></div>
    </form></Sheet>
  );
}

type Line = { id: string; name: string; about: ReactNode };
/** One kind of thing that everyone gets: what there is, with the buttons to add, change and remove it. */
function Part({ title, about, add, lines, error, path, onAdd, onEdit, reload }: {
  title: string; about: string; add: string; lines?: Line[]; error: string; path: string; /** Left out for who may not do this themselves. */ onAdd?: () => void; onEdit: (id: string) => void; reload: () => Promise<void>;
}) {
  const action = useAction();
  return <section className="card">
    <div className="section-head"><h2>{title}</h2>{onAdd && <button className="plain" onClick={onAdd}><Icon name="plus" />{add}</button>}</div>
    <p className="quiet">{about}</p>
    <Notice>{error || action.error}</Notice>
    {!lines && !error && <Loading like="rows" />}
    {!!lines?.length && <ul className="list rows">{lines.map((l) => <li key={l.id}><span><b dir="auto">{l.name}</b><small dir="auto">{l.about}</small></span>
      <Menu of={l.name}>
        {onAdd && <button className="plain" aria-label={`${t('Edit')}: ${l.name}`} onClick={() => onEdit(l.id)}><Icon name="pen" />{t('Edit')}</button>}
        <button className="plain danger-text" aria-label={`${t('Remove')}: ${l.name}`} disabled={action.busy} onClick={async () => { if (await confirmed(t('Remove {name} for everyone?', { name: l.name }), t('Remove'))) void action.run(async () => { await api.delete(`${path}/${encodeURIComponent(l.id)}`); await reload(); }); }}><Icon name="trash" />{t('Remove')}</button>
      </Menu></li>)}</ul>}
  </section>;
}

export function SharedSettings({ settings }: { settings: Settings }) {
  const can = useCan();
  const pages = useResource<SharedPage[]>('/organization/pages', ['settings']);
  const skills = useResource<SkillForm[]>('/organization/skills', ['skills']);
  const tasks = useResource<SharedTask[]>('/organization/tasks', ['tasks']);
  const meetings = useResource<MeetingRoutine[]>('/organization/meeting-routines', ['meetings']);
  const [page, setPage] = useState<Partial<SharedPage>>();
  const [skill, setSkill] = useState<SkillForm>();
  const [task, setTask] = useState<ReturnType<typeof toForm>>();
  const [routine, setRoutine] = useState<Parameters<typeof RoutineEditor>[0]['start']>();
  return <>
    <p className="quiet">{settings.organization.shared ? t('What you add here, the assistant of everyone gets. Results stay with each person: you do not see them.') : t('You use this alone now. What you add here also counts for the people you invite later.')}</p>
    <Part title={t('What to know')} add={t('Add a page')} about={t('Background about your organization, which the assistant uses in every conversation. It opens long pages when it needs them.')} path="/organization/pages" error={pages.error} reload={pages.reload}
      lines={pages.data?.map((p) => ({ id: p.id, name: p.title, about: p.text.length > 120 ? `${p.text.slice(0, 120)}…` : p.text }))} onAdd={() => setPage({})} onEdit={(id) => setPage(pages.data!.find((p) => p.id === id))} />
    <Part title={t('Skills')} add={t('Add a skill')} about={t('How certain work is done here. People can make their own version of one.')} path="/organization/skills" error={skills.error} reload={skills.reload}
      lines={skills.data?.map((s) => ({ id: s.name, name: skillName(s.name), about: s.description }))} onAdd={() => setSkill({ name: '', description: '', instructions: '' })} onEdit={(id) => setSkill(skills.data!.find((s) => s.name === id))} />
    <Part title={t('Routines')} add={t('Add a routine')} about={t('What the assistant does on a schedule, for each person with their own mail, files and calendar. It uses the model for each of them, so it costs that many times as much.')} path="/organization/tasks" error={tasks.error} reload={tasks.reload}
      lines={tasks.data?.map((x) => ({ id: x.id, name: x.title, about: `${describe(x)} · ${x.auto ? t('On for everyone') : t('Everyone turns it on themselves')}` }))} onAdd={can('tasks') ? () => setTask(EMPTY) : undefined} onEdit={(id) => { const x = tasks.data!.find((y) => y.id === id)!; setTask({ ...toForm(x), auto: x.auto }); }} />
    <Part title={t('Routines for meetings')} add={t('Add a routine')} about={t('What is made of a recording, and where it goes. Everyone can choose these when they record a meeting.')} path="/organization/meeting-routines" error={meetings.error} reload={meetings.reload}
      lines={meetings.data?.map((r) => ({ id: r.id, name: r.title, about: [r.instructions || t('Only the transcript'), r.targets.length ? t('Goes to: {places}', { places: namesOf(r).join(', ') }) : ''].filter(Boolean).join(' · ') }))} onAdd={can('voice') ? () => setRoutine(fresh()) : undefined} onEdit={(id) => setRoutine(meetings.data!.find((r) => r.id === id))} />
    {page && <PageEditor start={page} onDone={() => { setPage(undefined); void pages.reload(); }} />}
    {skill && <SkillEditor path="/organization/skills" start={skill} onDone={() => { setSkill(undefined); void skills.reload(); }} />}
    {task && <TaskForm forEveryone start={task} zone={settings.timezone} onDone={() => { setTask(undefined); void tasks.reload(); }} />}
    {routine && <RoutineEditor forEveryone start={routine} onDone={() => { setRoutine(undefined); void meetings.reload(); }} />}
  </>;
}

/** For everyone: what their assistant was told about the organization. */
export function AboutOrganization({ settings }: { settings: Settings }) {
  const { data } = useResource<SharedPage[]>('/organization/pages', ['settings']);
  if (!data?.length || !settings.organization.shared) return null;
  return <section className="card">
    <h2>{t('What I know about {organization}', { organization: settings.organization.name })}</h2>
    <p className="quiet">{t('Written down for everyone by who manages the organization.')}</p>
    {data.map((p) => <details key={p.id}><summary dir="auto">{p.title}</summary><p className="as-typed" dir="auto">{p.text}</p></details>)}
  </section>;
}
