import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, serverOrigin, type Member, type Models, type Organization, type Permission, type Role, type Rules, type Settings, type Sso } from '../api';
import { asked, confirmed } from '../ask';
import { count, modelName, when } from '../format';
import { useAction, useCopy, useDraft, useResource } from '../hooks';
import { locale, t, type Key } from '../i18n';
import { contrast, example, showLook, showSavedLook, useWideLogo, type Look, type MascotKind } from '../look';
import { Logo, Mascot } from '../Mascot';
import { Icon, Loading, Menu, ModelSheet, Notice, Sheet, useCan, deviceName } from '../ui';

type Props = { settings: Settings; reload: () => Promise<void> };

/** What a role can allow, in words. */
const ALLOWS: Record<Permission, [title: Key, about: Key]> = {
  tasks: ['Tasks and check-ins', 'Work on a schedule, also when nobody is there'], browser: ['The browser', 'Use websites, with their own sign-ins'], code: ['Programs', 'Calculate and make files with code'],
  images: ['Making pictures', 'Every picture costs money'], voice: ['Talking', 'Speech and live talking'], connections: ['Connected services', 'Their own mail, calendar and other services'], models: ['Choosing a model', 'Otherwise everyone uses the usual one'],
  members: ['People', 'Invite people, change their role, turn them off and remove them'], roles: ['Roles', 'Add and change roles'], organization: ['Look, rules and what everyone gets', 'Name, colours, models, limits, and context, skills and routines for everyone'],
  usage: ['Usage per person', 'What everyone used, never what for'], log: ['Changes', 'See who changed what here, and who signed in from where'], sso: ['Single sign-on', 'As powerful as an owner: this decides who gets in as whom'], local: ['Services in the network of the server', 'Connect things that are not on the internet'],
};
const USE: Permission[] = ['tasks', 'browser', 'code', 'images', 'voice', 'connections', 'models'];
const MANAGE: Permission[] = ['members', 'roles', 'organization', 'usage', 'log', 'sso', 'local'];
const PARTS: [Key, Permission[]][] = [['With the assistant', USE], ['In the organization', MANAGE]];
const STANDARD: Record<string, [name: Key, about: Key]> = {
  owner: ['Owner', 'Can do everything, including single sign-on'], admin: ['Admin', 'Manages people, roles, look and rules'], member: ['Member', 'Uses everything the assistant can do'], guest: ['Guest', 'Only talks with the assistant and searches the web'],
};
export const roleTitle = (role: { id: string; name: string }) => (Object.hasOwn(STANDARD, role.id) ? t(STANDARD[role.id][0]) : role.name);
const roleAbout = (role: Role) => (Object.hasOwn(STANDARD, role.id) ? t(STANDARD[role.id][1]) : role.permissions.map((p) => t(ALLOWS[p][0])).join(', ') || t('Only talks with the assistant and searches the web'));

/** An address to pass on, with the button to copy it beside it. */
function CopyLine({ text }: { text: string }) {
  const { copied, copy } = useCopy();
  return <div className="copy-line"><code className="copyable whole-link">{text}</code><button type="button" onClick={() => copy(text)}><Icon name={copied ? 'check' : 'copy'} />{copied ? t('Copied') : t('Copy')}</button></div>;
}
/** An address that only works on the server itself is of no use to anyone else. */
const onlyHere = () => /^(localhost|127\.|\[?::1)/.test(new URL(serverOrigin()).hostname);
const OnlyHere = () => (onlyHere() ? <p className="notice care"><Icon name="alert" /><span>{t('This address only works on the server itself. Open the app at the address that other people use, and do this there.')} <a href="https://github.com/Fresh-Kiwi-NL/aissistent#use-it-on-your-phone" target="_blank" rel="noreferrer">{t('How to get one')}</a></span></p> : null);

export function Account({ settings, reload }: Props) {
  const { me, organization } = settings;
  const [name, setName] = useState(me.name);
  const [email, setEmail] = useState(me.email);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [saved, setSaved] = useState(false);
  /** Alone nobody needs an address. */
  const optional = me.serverOwner && !organization.emails;
  const save = useAction(), change = useAction();
  const own = useCan()('members');
  return <>
    <section className="card">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save.run(async () => { await api.patch('/account', { name, ...(own && email.trim() !== me.email ? { email } : {}) }); setSaved(true); await reload(); }); }}>
        <label>{t('Your name')}<input value={name} maxLength={60} autoComplete="name" onChange={(e) => { setSaved(false); setName(e.target.value); }} /></label>
        {own ? <label>{t('Email address')}<input required={!optional} type="email" autoComplete="email" value={email} onChange={(e) => { setSaved(false); setEmail(e.target.value); }} />{me.serverOwner && <small>{optional ? t('When you fill it in, you sign in with it and the password. Without it, just the password is enough.') : t('With it you sign in. The password of the server always works too.')}</small>}</label>
          : <div className="fact"><b>{t('Email address')}</b><span>{me.email}</span><small className="quiet">{t('Ask who manages your organization to change it.')}</small></div>}
        {organization.shared && <div className="fact"><b>{t('Organization')}</b><span>{organization.name}, {roleTitle({ id: me.role, name: me.roleName })}</span></div>}
        <Notice>{save.error}</Notice>
        {saved && <p role="status" className="quiet">{t('Saved.')}</p>}
        <div className="row"><button className="primary" disabled={save.busy || (name.trim() === me.name && email.trim() === me.email)}>{t('Save')}</button></div>
      </form>
    </section>
    {me.canHavePassword && <section className="card">
      <h2>{t('Password')}</h2>
      {me.serverOwner ? <p className="quiet">{t('Your password is ASSISTANT_PASSWORD in the file .env on the server. Change it there.')}</p> : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void change.run(async () => { await api.patch('/account', { password, current }); setCurrent(''); setPassword(''); setDone(true); await reload(); }); }}>
          <input type="hidden" autoComplete="username" value={me.email} />
          {me.hasPassword && <label>{t('Current password')}<input required type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>}
          <label>{t('New password')}<input required minLength={12} type="password" autoComplete="new-password" value={password} onChange={(e) => { setPassword(e.target.value); setDone(false); }} /><small>{t('At least 12 characters. A few words in a row are easy to remember.')}</small></label>
          <Notice>{change.error}</Notice>
          {done && <p role="status" className="quiet">{t('Your password was changed. Other devices are signed out.')}</p>}
          {me.accessBy && <p className="quiet">{t(me.accessBy.how === 'password' ? 'On {time} a password was chosen here with a link that {name} made.' : 'On {time} {name} changed how you sign in to your account.', { time: when(me.accessBy.at), name: `\u2068${me.accessBy.who}\u2069` })}</p>}
          <div className="row"><button className="primary" disabled={change.busy || !password}>{t('Change password')}</button></div>
        </form>
      )}
    </section>}
  </>;
}

/** A link that lets someone in. There is no mail server, so it is passed on by hand. */
function LinkSheet({ link, organization, from, onClose }: { link: { token: string; email: string; isNew: boolean }; organization: string; /** Who sends it. */ from: string; onClose: () => void }) {
  const { copied, copy } = useCopy();
  const address = `${serverOrigin()}/#/invite/${link.token}`;
  const mail = `mailto:${encodeURIComponent(link.email)}?subject=${encodeURIComponent(link.isNew ? t('Your own assistant at {organization}', { organization }) : t('Choose a new password'))}&body=${encodeURIComponent(`${link.isNew ? t('You are invited to {organization}. Open this link to choose a password:', { organization }) : t('With this link you choose a new password for {organization}:', { organization })}\n\n${address}${from ? `\n\n${from}` : ''}`)}`;
  return (
    <Sheet title={link.isNew ? t('Send this invitation') : t('Send this link')} onClose={onClose}>
      <OnlyHere />
      <p>{t('Give this link to {email}. It works once, for 7 days.', { email: `\u2068${link.email}\u2069` })} {t('Whoever has it can get in, so send it only to them.')}</p>
      <code className="copyable whole-link">{address}</code>
      <div className="foot"><div className="row choices"><button className="primary" onClick={() => copy(address)}><Icon name={copied ? 'check' : 'copy'} />{copied ? t('Copied') : t('Copy')}</button><a className="button" href={mail}><Icon name="mail" />{t('Write a mail')}</a></div></div>
    </Sheet>
  );
}

const RolePicker = ({ roles, value, onChange }: { roles: Role[]; value: string; onChange: (id: string) => void }) => (
  <fieldset className="picks"><legend>{t('Role')}</legend>{roles.filter((r) => r.assignable || r.id === value).map((r) => (
    <label key={r.id}><input type="radio" name="role" checked={r.id === value} onChange={() => onChange(r.id)} /><span>{roleTitle(r)}<small>{roleAbout(r)}</small></span></label>
  ))}</fieldset>
);

type PersonForm = { id?: string; name: string; email: string; role: string };
export function People({ settings, reload: reloadSettings }: Props) {
  const { data, error, reload } = useResource<{ members: Member[]; roles: Role[] }>('/organization/members', ['settings']);
  const [form, setForm] = useState<PersonForm>();
  /** Asked with the first invitation, because from then on others see and need them. */
  const [mine, setMine] = useState({ name: settings.me.name, email: settings.me.email, organization: settings.organization.name === 'Home' ? '' : settings.organization.name });
  const { organization, me } = settings;
  const first = !organization.shared && me.serverOwner;
  const [role, setRole] = useState<{ id?: string; name: string; permissions: Permission[] }>();
  const [link, setLink] = useState<{ token: string; email: string; isNew: boolean }>();
  const action = useAction(), roleAction = useAction();
  const [leaving, setLeaving] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const can = useCan();
  const change = (work: () => Promise<unknown>) => action.run(async () => { await work(); await Promise.all([reload(), reloadSettings()]); });
  const save = () => void change(async () => {
    const { id, ...rest } = form!;
    const old = data?.members.find((m) => m.id === id);
    if (id) {
      await api.patch(`/organization/members/${id}`, rest);
      // The old link does not work any more, because it went to another address.
      if (old?.state === 'invited' && old.email !== rest.email.trim().toLowerCase()) { const { token } = await api.post<{ token: string }>(`/organization/members/${id}/link`); setLink({ token, email: rest.email.trim(), isNew: true }); }
    }
    else { const made = await api.post<{ token: string }>('/organization/members', { ...rest, ...(first ? { mine } : {}) }); setLink({ token: made.token, email: rest.email.trim(), isNew: true }); }
    setForm(undefined);
  });
  const state = (m: Member) => (m.state === 'off' ? '' : m.state === 'invited' ? t('Not here yet') : m.lastSeenAt ? t('Last used: {time}', { time: when(m.lastSeenAt) }) : '');
  return <>
    <div className="section-head"><p className="quiet">{t('Everyone has an assistant of their own, with their own conversations, files and memories.')}</p>
      <button className="primary" onClick={() => { action.clear(); setForm({ name: '', email: '', role: 'member' }); }}><Icon name="plus" />{t('Invite someone')}</button></div>
    {!organization.emails && <p className="hint">{t('You use this alone now. That can stay so. Once you invite someone, everyone signs in with an email address.')} {can('sso') && <a href="#/settings/sso">{t('Let colleagues in with single sign-on')}</a>}</p>}
    {organization.emails && me.serverOwner && !me.email && <p className="hint">{t('Fill in your own email address first, so you can sign in next to the others.')} <a href="#/settings/account">{t('Account')}</a></p>}
    {organization.shared && <details><summary>{t('Can I see what others do?')}</summary><p className="quiet">{t('No, the app does not show it to anyone. But whoever may invite people can also make a link for a new password, or change with which address someone signs in, and get into an account that way. The person is then signed out, and sees who did it.')}</p></details>}
    <Notice>{error || (!form && !role && action.error)}</Notice>
    {!data && !error && <Loading like="rows" />}
    {data && <section className="card"><ul ref={list} tabIndex={-1} className="list rows people">{data.members.map((m) => (
      <li key={m.id} className={m.state === 'off' || leaving === m.id ? 'off' : ''}>
        <span className="kind" aria-hidden="true">{[...(m.name || m.email || '?')][0].toUpperCase()}</span>
        <span><b dir="auto">{m.name || m.email || t('You')}</b>{m.you && (m.name || m.email) && <span className="tag">{t('You')}</span>}{m.state === 'invited' && <span className="tag waits">{t('Invited')}</span>}{m.state === 'off' && <span className="tag off">{t('Turned off')}</span>}{m.name && m.email && <small>{m.email}</small>}<small role={leaving === m.id ? 'status' : undefined}>{leaving === m.id ? t('Removing…') : [roleTitle({ id: m.role, name: m.roleName }), state(m)].filter(Boolean).join(' · ')}</small></span>
        {m.manageable && <Menu of={m.name || m.email}>
          <button className="plain" aria-label={`${t('Edit')}: ${m.name || m.email}`} onClick={() => { action.clear(); setForm({ id: m.id, name: m.name, email: m.email, role: m.role }); }}><Icon name="pen" />{t('Edit')}</button>
          {(m.state === 'invited' || (m.state === 'active' && m.canHavePassword)) && <button className="plain" disabled={action.busy} onClick={() => void action.run(async () => { const { token } = await api.post<{ token: string }>(`/organization/members/${m.id}/link`); setLink({ token, email: m.email, isNew: m.state === 'invited' }); })}><Icon name="mail" />{m.state === 'invited' ? t('New invitation link') : t('Link for a new password')}</button>}
          {m.state === 'active' && <button className="plain" disabled={action.busy} onClick={async () => { if (await confirmed(t('Turn off the account of {name}? They are signed out and their tasks stop. Nothing is deleted.', { name: m.name || m.email }), t('Turn off'))) void change(() => api.patch(`/organization/members/${m.id}`, { active: false })); }}><Icon name="pause" />{t('Turn off')}</button>}
          {m.state === 'off' && <button className="plain" disabled={action.busy} onClick={() => void change(() => api.patch(`/organization/members/${m.id}`, { active: true }))}><Icon name="play" />{t('Turn on')}</button>}
          {m.sso && <button className="plain" disabled={action.busy} onClick={async () => { if (await confirmed(t('Forget which account {name} has at the sign-in service? The next one with this email address is theirs.', { name: m.name || m.email }), t('Unlink'))) void change(() => api.patch(`/organization/members/${m.id}`, { unlink: true })); }}><Icon name="key" />{t('Unlink from single sign-on')}</button>}
          <button className="plain danger-text" disabled={action.busy} onClick={async () => { const waits = m.state === 'invited', name = m.name || m.email; if (await confirmed(waits ? t('Withdraw the invitation of {name}? The link stops working.', { name }) : t('Remove {name}? All their conversations, files, memories and tasks are deleted for good.', { name }), waits ? t('Withdraw') : t('Remove'))) { setLeaving(m.id); await change(() => api.delete(`/organization/members/${m.id}`)); setLeaving(''); list.current?.focus({ preventScroll: true }); } }}><Icon name="trash" />{m.state === 'invited' ? t('Withdraw') : t('Remove')}</button>
        </Menu>}
      </li>
    ))}</ul></section>}
    {data && <section className="card">
      <div className="section-head"><h2>{t('Roles')}</h2>{can('roles') && <button className="plain" onClick={() => { action.clear(); setRole({ name: '', permissions: [...USE.filter(can)] }); }}><Icon name="plus" />{t('Add a role')}</button>}</div>
      <p className="quiet">{t('A role says what someone may do. Nobody can give more than they have themselves.')}</p>
      <Notice>{roleAction.error}</Notice>
      <ul className="list rows">{data.roles.map((r) => (
        <li key={r.id}><span>{roleTitle(r)}<small>{roleAbout(r)}</small></span><span className="amount">{t('People: {number}', { number: r.members })}</span>
          {!r.builtIn && can('roles') && r.assignable && <Menu of={r.name}>
            <button className="plain" aria-label={`${t('Edit')}: ${r.name}`} onClick={() => { action.clear(); setRole({ id: r.id, name: r.name, permissions: r.permissions }); }}><Icon name="pen" />{t('Edit')}</button>
            <button className="plain danger-text" disabled={roleAction.busy} onClick={async () => { if (!r.members && !await confirmed(t('Remove {name}?', { name: r.name }), t('Remove'))) return; void roleAction.run(async () => { if (r.members) throw new Error(t('Some people still have the role {name}. Give them another one first.', { name: r.name })); await api.delete(`/organization/roles/${r.id}`); await reload(); }); }}><Icon name="trash" />{t('Remove')}</button>
          </Menu>}</li>
      ))}</ul>
    </section>}
    {form && data && <Sheet keep title={form.id ? t('Change this person') : t('Invite someone')} onClose={() => setForm(undefined)}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="stack">
        {!form.id && <OnlyHere />}
        <label>{form.id ? t('Email address') : t('Their email address')}<input required data-first={form.id ? undefined : ''} type="email" autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        <label>{form.id ? t('Name') : t('Their name')}<input maxLength={60} autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        {first && !form.id && <>
          <h3>{t('You, now that you are not alone here any more')}</h3>
          <p className="quiet">{t('From now on the sign-in screen asks for an email address. The password of the server keeps working for you: choose "I run this server" there.')}</p>
          <label>{t('Your name')}<input required maxLength={60} autoComplete="name" value={mine.name} onChange={(e) => setMine({ ...mine, name: e.target.value })} /></label>
          <label>{t('Your own email address')}<input required type="email" autoComplete="email" value={mine.email} onChange={(e) => setMine({ ...mine, email: e.target.value })} /></label>
          <label>{t('Name of the organization')}<input maxLength={60} placeholder={t('Such as your company or family')} value={mine.organization} onChange={(e) => setMine({ ...mine, organization: e.target.value })} /></label>
        </>}
        <RolePicker roles={data.roles} value={form.role} onChange={(id) => setForm({ ...form, role: id })} />
      </div>
      <div className="foot"><Notice>{action.error}</Notice><div className="row choices"><button className="primary" disabled={action.busy}>{form.id ? t('Save') : t('Make an invitation')}</button><button type="button" onClick={() => setForm(undefined)}>{t('Cancel')}</button></div></div>
    </form></Sheet>}
    {role && <Sheet keep title={role.id ? t('Change the role') : t('Add a role')} onClose={() => setRole(undefined)}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); const { id, ...rest } = role; void change(async () => { await (id ? api.patch(`/organization/roles/${id}`, rest) : api.post('/organization/roles', rest)); setRole(undefined); }); }}>
      <div className="stack">
        <label>{t('Name')}<input required data-first={role.id ? undefined : ''} maxLength={40} value={role.name} onChange={(e) => setRole({ ...role, name: e.target.value })} /></label>
        {PARTS.map(([title, list]) => list.some(can) && <fieldset key={title} className="picks"><legend>{t(title)}</legend>{list.filter(can).map((p) => (
          <label key={p}><input type="checkbox" checked={role.permissions.includes(p)} onChange={(e) => setRole({ ...role, permissions: e.target.checked ? [...role.permissions, p] : role.permissions.filter((x) => x !== p) })} /><span>{t(ALLOWS[p][0])}<small>{t(ALLOWS[p][1])}</small></span></label>
        ))}</fieldset>)}
      </div>
      <div className="foot"><Notice>{action.error}</Notice><div className="row choices"><button className="primary" disabled={action.busy}>{t('Save')}</button><button type="button" onClick={() => setRole(undefined)}>{t('Cancel')}</button></div></div>
    </form></Sheet>}
    {link && <LinkSheet link={link} organization={organization.name} from={me.name} onClose={() => setLink(undefined)} />}
  </>;
}

const COLORS: [name: Key, color: string, second: string][] = [
  ['Kiwi', '', ''], ['Ocean', '#1463c4', '#3fa9f5'], ['Lagoon', '#0c7a80', '#4cc3b5'], ['Plum', '#7a3fa8', '#c583e0'], ['Berry', '#b8245f', '#f27ba4'], ['Brick', '#b3401f', '#f0935c'], ['Honey', '#e6a817', '#f3cf6b'], ['Graphite', '#3c4650', '#8b98a5'],
];
const MASCOTS: [MascotKind, Key][] = [['kiwi', 'Kiwi'], ['cat', 'Cat'], ['robot', 'Robot'], ['drop', 'Drop'], ['letter', 'Letter']];
/** Made smaller here, so any photo or logo will do. */
async function smaller(file: File) {
  const picture = await createImageBitmap(file).catch(() => { throw new Error(t('This picture cannot be read. Use a PNG or JPEG.')); });
  const scale = Math.min(1, 512 / Math.max(picture.width, picture.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) });
  canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new File([blob ?? file], 'mascot.png', { type: 'image/png' });
}

/** A colour as it stands in the house style: to choose, or to type with or without the #. */
function ColorField({ label, value, shown, onChange, children }: { label: string; value: string; /** What it is when nothing was chosen. */ shown: string; children?: ReactNode; onChange: (color: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText((old) => (clean(old) === value ? old : value)); }, [value]);
  const wrong = !!text.trim() && !clean(text);
  return <div className="color-field"><label>{label}<span className="row"><input type="color" aria-label={label} value={value || shown} onChange={(e) => onChange(e.target.value)} />
    <input ref={(el) => el?.setCustomValidity(wrong ? t('A colour looks like #1a2b3c.') : '')} aria-label={t('{name} as a code', { name: label })} aria-invalid={wrong} className="hex" maxLength={9} autoCapitalize="none" spellCheck={false} placeholder={shown} value={text} onChange={(e) => { setText(e.target.value); const color = clean(e.target.value); if (color) onChange(color); }} /></span>
    {wrong && <span className="field-note" role="status">{t('A colour looks like #1a2b3c.')}</span>}</label>{children}</div>;
}
const clean = (text: string) => { const found = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text.trim())?.[1].toLowerCase(); return found ? `#${found.length === 3 ? [...found].map((c) => c + c).join('') : found}` : ''; };

/** Says that it worked, and takes the focus of the button that is gone. */
function Saved({ show }: { show: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (show) ref.current?.focus({ preventScroll: true }); }, [show]);
  return <p ref={ref} role="status" tabIndex={-1} className="quiet saved">{show && <><Icon name="check" />{t('Saved.')}</>}</p>;
}
export function LookSettings({ settings, reload }: Props) {
  const { organization } = settings;
  const saved = organization.look;
  const [draft, setDraft, settle] = useDraft('look', { look: saved, name: organization.name, slug: organization.slug, file: undefined as File | undefined });
  const { look, name, slug } = draft;
  const setLook = (next: Look) => setDraft({ ...draft, look: next });
  const picker = useRef<HTMLInputElement>(null), slugField = useRef<HTMLInputElement>(null);
  const action = useAction();
  const [done, setDone] = useState(false);
  const wide = useWideLogo();
  // The whole app shows what it would become. Leaving without saving puts it back.
  useEffect(() => showLook({ ...organization, name, look }, false), [look, name, organization]);
  useEffect(() => showSavedLook, []);
  const looks = JSON.stringify(look) !== JSON.stringify(saved);
  const changed = looks || name !== organization.name || slug !== organization.slug;
  const save = async () => {
    const saved = await store();
    setDone(saved);
    // What can be refused here is the short name, and that may be out of sight.
    if (!saved && slug !== organization.slug) slugField.current?.focus();
  };
  const store = () => action.run(async () => {
    const { picture: _, ...wanted } = look;
    // The picture goes last, so that nothing changed yet when one of the names is refused.
    const file = look.mascot === 'picture' ? draft.file : undefined;
    let next = await api.patch<Organization>('/organization', { ...(looks ? { look: { ...wanted, ...(file ? { mascot: saved.mascot } : {}) } } : {}), name, slug });
    if (file) {
      const form = new FormData();
      form.set('file', file);
      next = await api.put<Organization>('/organization/picture', form);
    }
    settle({ look: next.look, name: next.name, slug: next.slug, file: undefined });
    showLook({ id: next.id, name: next.name, look: next.look });
    localStorage.setItem('organization', next.slug);
    await reload();
  });
  const upload = (file: File) => action.run(async () => {
    const small = await smaller(file);
    setDraft({ ...draft, file: small, look: { ...look, mascot: 'picture', picture: URL.createObjectURL(small) } });
  });
  const preset = COLORS.some(([, c, s]) => c === look.color && s === look.second);
  const [custom, setCustom] = useState(false);
  const own = custom || !preset;
  const lighter = !!look.color && contrast(look.color, '#0e1310') < 3;
  const hard = !!look.color && contrast(look.color, '#f6f6ef') < 1.6;
  return <form className="stack look" onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <section className="card">
      <h2>{t('Colours')}</h2>
      <p className="quiet">{organization.shared ? t('You see it in the whole app right away. It counts for everyone once you save it.') : t('You see it in the whole app right away. It stays once you save it.')}</p>
      <div className="swatches" role="group" aria-label={t('Colours')}>{COLORS.map(([title, color, second]) => (
        <button key={title} type="button" aria-pressed={!own && color === look.color && second === look.second} onClick={() => { setCustom(false); setLook({ ...look, color, second }); }}><i style={{ background: `linear-gradient(135deg, ${color || '#1f5c45'} 49.5%, ${second || '#9ccb48'} 50.5%)` }} />{t(title)}</button>
      ))}
        <button type="button" aria-pressed={own} onClick={() => { setCustom(true); if (!look.color) setLook({ ...look, color: '#1f5c45' }); }}><i style={{ background: 'conic-gradient(#e5484d, #f5a623, #46a758, #0091ff, #8e4ec6, #e5484d)' }} />{t('Your own')}</button>
      </div>
      {own && <div className="row pickers">
        <ColorField label={t('Main colour')} value={look.color} shown="#1f5c45" onChange={(color) => setLook({ ...look, color })} />
        <ColorField label={t('Second colour (optional)')} value={look.second} shown={look.color || '#9ccb48'} onChange={(second) => setLook({ ...look, second })}>{look.second && <button type="button" className="plain small" onClick={() => setLook({ ...look, second: '' })}>{t('Same as main')}</button>}</ColorField>
      </div>}
      {hard && <p className="quiet small-print">{t('This colour is close to the background. Buttons get an edge, so they can still be seen.')}</p>}
      {lighter && <p className="quiet small-print">{t('In the dark theme this colour is shown lighter, so it stays visible.')}</p>}
      <div className="samples" aria-hidden="true">{(['light', 'dark'] as const).map((scheme) => <div key={scheme} className="sample" style={{ colorScheme: scheme, ...example(look, scheme === 'dark') }}><p className="mine">{t('Can you plan my week?')}</p><div className="row"><span className="button primary">{t('Approve')}</span><span className="button">{t('Decline')}</span><a>{t('A link')}</a></div></div>)}</div>
    </section>
    <section className="card">
      <h2>{t('Mascot')}</h2>
      <div className="mascots" role="group" aria-label={t('Mascot')}>
        {MASCOTS.map(([kind, title]) => <button key={kind} type="button" aria-pressed={look.mascot === kind} onClick={() => setLook({ ...look, mascot: kind })}><Mascot kind={kind} mood={look.mascot === kind ? 'idle' : 'still'} />{t(title)}</button>)}
        {look.picture && <button type="button" className={wide ? 'broad' : ''} aria-pressed={look.mascot === 'picture'} onClick={() => setLook({ ...look, mascot: 'picture' })}>{wide ? <Logo /> : <Mascot kind="picture" />}{t('Your picture')}</button>}
      </div>
      <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file); }} />
      <button type="button" disabled={action.busy} onClick={() => picker.current!.click()}><Icon name="picture" />{look.picture ? t('Another picture') : t('Use your own picture or logo')}</button>
      <p className="quiet">{t('It also shows on the sign-in screen, so anyone can see it. A square picture works best. A wide logo shows in the corner and on the sign-in screen, and a letter in the small places.')}</p>
    </section>
    <section className="card">
      <h2>{t('Names')}</h2>
      <label>{t('Name of the assistant')}<input maxLength={40} placeholder="Aissistent" value={look.assistantName} onChange={(e) => setLook({ ...look, assistantName: e.target.value })} /><small>{t('Everyone can still give theirs another name.')}</small></label>
      <label>{t('Name of the organization')}<input required maxLength={60} value={name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
      <label>{t('Short name')}<input ref={slugField} aria-invalid={!!action.error && slug !== organization.slug} required maxLength={30} pattern="[a-z0-9][a-z0-9\-]*" autoCapitalize="none" value={slug} title={t('Only small letters, numbers and dashes.')} onChange={(e) => { action.clear(); setDraft({ ...draft, slug: e.target.value.toLowerCase() }); }} /><small>{t('Only small letters, numbers and dashes.')} {t('For the address where you sign in:')} <bdi>{serverOrigin()}/#/at/{slug}</bdi>{slug !== organization.slug && <> {t('The old address keeps working.')}</>}</small></label>
    </section>
    {(changed || action.error) && <div className="save-bar"><Notice>{action.error}</Notice><div className="row"><button className="primary" disabled={action.busy || !changed}>{organization.shared ? t('Save for everyone') : t('Save')}</button><button type="button" onClick={() => { action.clear(); settle({ look: saved, name: organization.name, slug: organization.slug, file: undefined }); }}>{t('Undo')}</button></div></div>}
    <Saved show={done && !changed && !action.error} />
  </form>;
}

export function RuleSettings({ settings, reload }: Props) {
  const { data } = useResource<Organization>('/organization');
  return data ? <RuleForm key={data.id} start={data.rules} shared={settings.organization.shared} reload={reload} /> : <Loading />;
}
function RuleForm({ start, shared, reload }: { start: Rules; shared: boolean; reload: () => Promise<void> }) {
  const [saved, setSaved] = useState(start);
  const [draft, setDraft, settle] = useDraft('rules', { rules: start, monthly: String(start.monthly) });
  const { rules, monthly } = draft;
  const setRules = (next: Rules) => setDraft({ ...draft, rules: next });
  const [picking, setPicking] = useState<'defaultModel' | 'models'>();
  const [done, setDone] = useState(false);
  const models = useResource<Models>('/models?all=1');
  const action = useAction();
  const wanted = { ...rules, monthly: Number(monthly) };
  const nameOfModel = (id: string) => models.data?.models.find((m) => m.id === id)?.name ?? modelName(id);
  return <form className="stack" onSubmit={(e) => { e.preventDefault(); void action.run(async () => { const next = await api.patch<Organization>('/organization', { rules: wanted }); setSaved(next.rules); settle({ rules: next.rules, monthly: String(next.rules.monthly) }); setDone(true); await reload(); }); }}>
    <section className="card">
      <h2>{t('Instructions for everyone')}</h2>
      <label>{t('What the assistant should know and do in your organization')}<textarea rows={4} maxLength={20_000} value={rules.instructions} placeholder={t('For example: we are a garden centre in Breda. Write to customers formally. Never promise a delivery date.')} onChange={(e) => setRules({ ...rules, instructions: e.target.value })} /></label>
      <p className="quiet">{t('These go before what people ask for themselves.')}</p>
    </section>
    <section className="card">
      <h2>{t('Models')}</h2>
      <label className="check"><input type="checkbox" role="switch" className="switch" checked={!rules.models.length} onChange={(e) => { if (e.target.checked) setRules({ ...rules, models: [] }); else setPicking('models'); }} />{t('People may use every model')}</label>
      {rules.models.length > 0 && <ul className="list rows">{rules.models.map((id) => <li key={id}><span>{nameOfModel(id)}</span><button type="button" className="plain" aria-label={`${t('Remove')}: ${nameOfModel(id)}`} onClick={() => setRules({ ...rules, models: rules.models.filter((m) => m !== id), defaultModel: rules.defaultModel === id ? '' : rules.defaultModel })}>{t('Remove')}</button></li>)}</ul>}
      {rules.models.length > 0 && <button type="button" onClick={() => setPicking('models')}><Icon name="plus" />{t('Add a model')}</button>}
      <div className="stack"><h3>{t('To start with')}</h3><p className="quiet">{t('For people who did not choose one, or who may not choose.')}</p>
        <button type="button" className="chooser" onClick={() => setPicking('defaultModel')}>{rules.defaultModel ? nameOfModel(rules.defaultModel) : t('The usual one of this server')}<Icon name="down" /></button>
        {rules.defaultModel && <button type="button" className="plain" onClick={() => setRules({ ...rules, defaultModel: '' })}>{t('Remove')}</button>}</div>
    </section>
    <section className="card">
      <h2>{t('Limit per person')}</h2>
      <label>{t('Dollars a month for each person')}<input type="number" inputMode="decimal" min="0" step="any" required value={monthly} onChange={(e) => setDraft({ ...draft, monthly: e.target.value })} /></label>
      <p className="quiet">{t('Whoever reaches it cannot start new work until the next month. 0 means no limit. Live talking counts as 10 cents a minute. Models without a known price do not count.')}</p>
      {rules.cap > 0 && <p className="quiet">{t('Whoever runs the server allows at most {amount} a month for everyone together.', { amount: dollars(rules.cap) })}</p>}
    </section>
    {(JSON.stringify(wanted) !== JSON.stringify(saved) || action.error) && <div className="save-bar"><Notice>{action.error}</Notice><div className="row"><button className="primary" disabled={action.busy}>{shared ? t('Save for everyone') : t('Save')}</button><button type="button" onClick={() => { action.clear(); settle({ rules: saved, monthly: String(saved.monthly) }); }}>{t('Undo')}</button></div></div>}
    <Saved show={done && !action.error && JSON.stringify(wanted) === JSON.stringify(saved)} />
    {picking && <ModelSheet all current={picking === 'defaultModel' ? rules.defaultModel : ''} onClose={() => setPicking(undefined)} onPick={(id) => {
      setRules(picking === 'models' ? { ...rules, models: [...new Set([...rules.models, id])] } : { ...rules, defaultModel: id, models: rules.models.length ? [...new Set([...rules.models, id])] : [] });
      setPicking(undefined);
    }} />}
  </form>;
}

export function SsoSettings({ settings }: Props) {
  const { data, error } = useResource<Sso>('/organization/sso');
  const roles = useResource<Role[]>('/organization/roles').data;
  return data ? <SsoForm start={data} roles={roles ?? []} door={`${serverOrigin()}/#/at/${settings.organization.slug}`} /> : error ? <Notice>{error}</Notice> : <Loading />;
}
const SERVICES: [name: string, issuer: string, where: Key, /** On the button of the sign-in screen. */ label?: string][] = [
  ['Microsoft Entra ID', 'https://login.microsoftonline.com/<tenant-id>/v2.0', 'App registrations, New registration, then add a client secret', 'Microsoft'],
  ['Google Workspace', 'https://accounts.google.com', 'Google Cloud console, Credentials, OAuth client of the type web application', 'Google'],
  ['Okta, Auth0, Keycloak', 'https://…', 'Make an OpenID Connect web application. The address is called issuer'],
];
function SsoForm({ start, roles, door }: { start: Sso; roles: Role[]; /** Where people sign in with it. */ door: string }) {
  const [saved, setSaved] = useState(start);
  const [draft, setDraft, settle] = useDraft('sso', { sso: start, secret: '', domains: start.domains.join(', ') });
  const { sso, secret, domains } = draft;
  const [done, setDone] = useState(false);
  const action = useAction();
  const set = (values: Partial<Sso>) => { setDraft({ ...draft, sso: { ...sso, ...values } }); setDone(false); };
  const changed = JSON.stringify([sso, domains]) !== JSON.stringify([saved, saved.domains.join(', ')]) || !!secret;
  const unfinished = /[<>]/.test(sso.issuer);
  const callback = serverOrigin() + sso.callback;
  const save = (enabled: boolean) => action.run(async () => {
    const { hasSecret: _, callback: __, ...rest } = sso;
    const next = await api.patch<Sso>('/organization/sso', { ...rest, enabled, domains: domains.split(/[\s,;]+/).filter(Boolean), ...(secret ? { clientSecret: secret } : {}) });
    setSaved(next); settle({ sso: next, secret: '', domains: next.domains.join(', ') }); setDone(true);
  });
  const picks = roles.filter((r) => r.assignable);
  const roleSelect = (value: string, label: string, onChange: (id: string) => void) => <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{picks.map((r) => <option key={r.id} value={r.id}>{roleTitle(r)}</option>)}</select>;
  return <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(true); }}>
    <p className="quiet">{t('People sign in with the account they already have at work, through OpenID Connect. Whoever controls that service can get in as anyone here.')}</p>
    <section className="card">
      <h2>{t('1. Register the app at your service')}</h2>
      <ul className="list rows services">{SERVICES.map(([name, issuer, where, label]) => <li key={name}><span><b>{name}</b><small>{t(where)}</small></span>{label && <button type="button" className="small" aria-label={`${t('Use this')}: ${name}`} aria-pressed={!!sso.issuer && sso.label === label} onClick={() => set({ issuer, label })}>{t('Use this')}</button>}</li>)}</ul>
      <OnlyHere />
      <p>{t('Give it this redirect address:')}</p>
      <CopyLine text={callback} />
    </section>
    <section className="card">
      <h2>{t('2. Fill in what it gave you')}</h2>
      <label>{t('Address of the service (issuer)')}<input required type="url" list="issuers" autoCapitalize="none" placeholder="https://" value={sso.issuer} aria-invalid={unfinished} onChange={(e) => set({ issuer: e.target.value })} />{unfinished && <span className="field-note" role="status">{t('Put your own tenant ID in the place of {placeholder}.', { placeholder: '<tenant-id>' })}</span>}</label>
      <datalist id="issuers">{SERVICES.slice(0, 2).map(([name, issuer]) => <option key={name} value={issuer}>{name}</option>)}</datalist>
      <label>{t('Client ID')}<input required autoComplete="off" autoCapitalize="none" value={sso.clientId} onChange={(e) => set({ clientId: e.target.value })} /></label>
      <label>{t('Client secret')}<input type="password" autoComplete="off" placeholder={sso.hasSecret && sso.issuer === saved.issuer ? '••••••••••' : ''} value={secret} onChange={(e) => { setDraft({ ...draft, secret: e.target.value }); setDone(false); }} /></label>
      <label>{t('Name on the button')}<input maxLength={40} placeholder="Microsoft" value={sso.label} onChange={(e) => set({ label: e.target.value })} /></label>
    </section>
    <section className="card">
      <h2>{t('3. Who gets in')}</h2>
      <p className="quiet">{t('People you invited get in with the same email address. Everyone signs in again after 30 days.')}</p>
      <label className="check"><input type="checkbox" role="switch" className="switch" checked={sso.autoCreate} onChange={(e) => set({ autoCreate: e.target.checked })} />{t('Colleagues can join without an invitation')}</label>
      {sso.autoCreate && <label>{t('Email addresses that end in')}<input required placeholder="example.com" autoCapitalize="none" value={domains} onChange={(e) => { setDraft({ ...draft, domains: e.target.value }); setDone(false); }} /></label>}
      {(sso.autoCreate || sso.groups.length > 0) && <label>{t('Role of someone new')}{roleSelect(sso.defaultRole, t('Role of someone new'), (defaultRole) => set({ defaultRole }))}</label>}
      <label className="check"><input type="checkbox" role="switch" className="switch" checked={sso.required} onChange={(e) => set({ required: e.target.checked })} /><span>{t('Only single sign-on, no passwords')}<small>{t('Owners keep their password, so a mistake here cannot lock everyone out. Others who are signed in with a password have to come in this way within 30 days.')}</small></span></label>
      <details open={sso.groups.length > 0}><summary>{t('Let groups decide the role')}</summary><div className="stack">
        <p className="quiet">{t('The first group that fits decides, at every sign-in. Someone in none of them gets the role of someone new.')}</p>
        {sso.groups.map((g, i) => <div className="row group-row" key={i}><input required aria-label={t('Group')} placeholder={t('Group')} value={g.group} onChange={(e) => set({ groups: sso.groups.map((x, j) => (j === i ? { ...x, group: e.target.value } : x)) })} />{roleSelect(g.role, t('Role'), (role) => set({ groups: sso.groups.map((x, j) => (j === i ? { ...x, role } : x)) }))}<button type="button" className="plain" aria-label={t('Remove')} onClick={() => set({ groups: sso.groups.filter((_x, j) => j !== i) })}><Icon name="trash" /></button></div>)}
        <button type="button" onClick={() => set({ groups: [...sso.groups, { group: '', role: 'member' }] })}><Icon name="plus" />{t('Add a group')}</button>
        <label>{t('Name of the field with the groups')}<input autoCapitalize="none" value={sso.groupClaim} onChange={(e) => set({ groupClaim: e.target.value })} /></label>
      </div></details>
    </section>
    {saved.enabled && <section className="card">
      <h2>{t('It is on')}</h2>
      <p>{t('Give people this address, so they come to the right sign-in screen. Open it in a private window to try it, before you sign out here.')}</p>
      <CopyLine text={door} />
    </section>}
    <div className={changed ? 'save-bar' : 'stack'}>
      <Notice>{action.error}</Notice>
      {done && !changed && <p role="status" className="quiet">{saved.enabled ? t('Saved. Single sign-on is on.') : t('Saved. Single sign-on is off.')}</p>}
      <div className="row">{(changed || !saved.enabled) && <button className="primary" disabled={action.busy || unfinished}>{saved.enabled ? t('Save') : t('Check and turn on')}</button>}{!saved.enabled && changed && <button type="button" disabled={action.busy} onClick={() => void save(false)}>{t('Save for later')}</button>}{saved.enabled && <button type="button" disabled={action.busy} onClick={() => void save(false)}>{t('Turn off')}</button>}</div>
    </div>
  </form>;
}

const dollars = (n: number) => new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(n);
export function TeamUsage() {
  const { data, error } = useResource<{ monthly: number; cap: number; month: number; gone: { tokens: number; cost: number }; members: { id: string; name: string; tokens: number; cost: number; unpriced: number; month: number }[] }>('/organization/usage?days=30');
  const money = dollars;
  const most = Math.max(0, ...data?.members.map((m) => m.cost) ?? []);
  return <><p className="quiet">{t('The last 30 days. You see how much, never what for.')}{!!data?.cap && ` ${t('This month everyone together used {amount}.', { amount: `\u2068${money(data.month)} / ${money(data.cap)}\u2069` })}`}</p>
  <section className="card">
    <Notice>{error}</Notice>
    {!data && !error && <Loading like="rows" />}
    <ul className="list rows usage-list">{data?.members.map((m) => <li key={m.id}><span><b dir="auto">{m.name}</b><small>{t('{number} tokens', { number: count(m.tokens) })}{m.unpriced > 0 && ` · ${t('not all prices are known')}`}{data.monthly > 0 && ` · ${t('This month: {amount}', { amount: `\u2068${money(m.month)} / ${money(data.monthly)}\u2069` })}`}</small>{most > 0 && <meter className="limit" min={0} max={most} value={m.cost} aria-hidden="true" />}</span><span className="amount">{money(m.cost)}</span></li>)}
      {!!data?.gone.tokens && <li><span><b>{t('People who were removed')}</b><small>{t('{number} tokens', { number: count(data.gone.tokens) })}</small></span><span className="amount">{money(data.gone.cost)}</span></li>}</ul>
  </section></>;
}

const DID: Record<string, Key> = {
  invited: 'invited {about}', joined: 'joined', role: 'changed the role of {about}', off: 'turned off {about}', on: 'turned on {about}', removed: 'removed {about}', link: 'made a link for a new password for {about}', password: 'chose a new password', password_link: 'chose a new password with a link that {about} made', unlinked: 'unlinked {about} from single sign-on', no_groups: 'said nothing about the groups of {about}, so the role stayed the same', email: 'changed the email address of {about}',
  role_saved: 'saved the role {about}', role_removed: 'removed the role {about}', look: 'changed the look', rules: 'changed the rules', named: 'named the organization {about}', sso: 'changed single sign-on',
  shared_saved: 'saved {about} for everyone', shared_removed: 'removed {about} for everyone',
  signed_in: 'signed in from {about}', wrong_password: 'a wrong password was used, from {about}', locked_out: 'refused after too many wrong passwords, from {about}', unknown_address: 'has no account here, tried from {about}',
  account_off: 'the account is turned off, tried from {about}', sso_refused: 'not let in after single sign-on, from {about}',
};
/** A sign-in says which browser it was, and a new role is written as "Anna → Admin". The standard roles are called differently in every language. */
const aboutOf = ({ action, about }: { action: string; about: string }) => { if (action === 'signed_in') return about.replace(/\((.*)\)$/, (_all, agent: string) => `(${deviceName(agent)})`); const [who, role] = action === 'role' ? about.split(' → ') : []; return role ? `${who} → ${roleTitle({ id: role.toLowerCase(), name: role })}` : about; };
export const Changes = () => <Log kind="changes" about={t('What was changed here in the last year. What people talk about is not in it.')} />;
export const SignIns = () => <Log kind="sign-ins" about={t('Who signed in during the last year and from which address, and attempts that failed. Of each kind at most 60 an hour are kept.')} />;
function Log({ kind, about }: { kind: 'changes' | 'sign-ins'; about: string }) {
  const [limit, setLimit] = useState(50);
  const { data, error } = useResource<{ id: number; at: string; who: string; action: string; about: string }[]>(`/organization/log?kind=${kind}&limit=${limit}`, ['settings']);
  return <><p className="quiet">{about}</p>
  <section className="card">
    <Notice>{error}</Notice>
    {!data && !error && <Loading like="rows" />}
    <ul className="list rows">{data?.map((l) => <li key={l.id}><span><b dir="auto">{l.who || t('Someone')}</b>: {DID[l.action] ? t(DID[l.action], { about: `\u2068${aboutOf(l)}\u2069` }) : l.action}{l.action === 'rules' && l.about && <q dir="auto">{l.about}</q>}<small>{when(l.at)}</small></span></li>)}</ul>
    {data?.length === 0 && <p>{t('Nothing yet.')}</p>}
    {data?.length === limit && <button className="plain small all" onClick={() => setLimit(limit + 200)}>{t('Earlier')}<Icon name="down" /></button>}
  </section></>;
}

type Tenant = { id: string; name: string; slug: string; home: boolean; members: number; cap: number; month: number; cost: number; createdAt: string };
export function Organizations({ settings, reload: reloadSettings }: Props): ReactNode {
  const { me } = settings;
  const { data, error, reload } = useResource<Tenant[]>('/organizations');
  const [form, setForm] = useState<{ name: string; email: string; mine: string }>();
  const [link, setLink] = useState<{ token: string; email: string; isNew: boolean; organization: string }>();
  const action = useAction();
  return <>
    <div className="section-head"><p className="quiet">{t('Each organization has its own people, roles, look and sign-in. They do not see each other.')}</p><button className="primary" onClick={() => { action.clear(); setForm({ name: '', email: '', mine: '' }); }}><Icon name="plus" />{t('Add an organization')}</button></div>
    <Notice>{error || (!form && action.error)}</Notice>
    {!data && !error && <Loading like="rows" />}
    {data && <section className="card"><ul className="list rows">{data.map((o) => <li key={o.id}>
      <span><b dir="auto">{o.name}</b>{o.home && <span className="tag">{t('Yours')}</span>}<small><bdi>{serverOrigin()}/#/at/{o.slug}</bdi></small><small>{t('People: {number}', { number: o.members })} · {t('Last 30 days: {amount}', { amount: dollars(o.cost) })}{o.cap > 0 && ` · ${t('This month: {amount}', { amount: `\u2068${dollars(o.month)} / ${dollars(o.cap)}\u2069` })}`}</small></span>
      {!o.home && <Menu of={o.name}>
        <button className="plain" disabled={action.busy} onClick={async () => { const amount = await asked(t('Dollars a month for everyone in {name} together, or 0 for no limit', { name: o.name }), String(o.cap), true); if (amount !== undefined) void action.run(async () => { await api.patch(`/organizations/${o.id}`, { cap: Number(amount.replace(',', '.')) }); await reload(); }); }}><Icon name="bars" />{t('Limit per month')}</button>
        <button className="plain" disabled={action.busy} onClick={() => void action.run(async () => { const made = await api.post<{ token: string; email: string }>(`/organizations/${o.id}/link`); setLink({ ...made, isNew: true, organization: o.name }); })}><Icon name="mail" />{t('New link for the owner')}</button>
        <button className="plain danger-text" disabled={action.busy} onClick={async () => { if (await confirmed(t('Remove {name} with everyone in it? All their conversations, files, memories and tasks are deleted for good.', { name: o.name }), t('Remove'))) void action.run(async () => { await api.delete(`/organizations/${o.id}`); await reload(); }); }}><Icon name="trash" />{t('Remove')}</button>
      </Menu>}
    </li>)}</ul></section>}
    <p className="quiet small-print">{t('All organizations use the AI providers and keys of this server, so the costs are yours. With a limit you decide how much each one can cost.')}</p>
    {form && <Sheet keep title={t('Add an organization')} onClose={() => setForm(undefined)}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void action.run(async () => { const { mine, ...rest } = form; const made = await api.post<{ token: string }>('/organizations', { ...rest, ...(mine.trim() ? { mine } : {}) }); setLink({ token: made.token, email: form.email.trim(), isNew: true, organization: form.name.trim() }); setForm(undefined); await Promise.all([reload(), reloadSettings()]); }); }}>
      <div className="stack"><OnlyHere /><label>{t('Name')}<input required data-first maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label>{t('Email address of the first owner')}<input required type="email" autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        {!me.email && <><h3>{t('This changes how you sign in')}</h3><p className="quiet">{t('From now on the sign-in screen asks for an email address. The password of the server keeps working for you: choose "I run this server" there.')}</p>
          <label>{t('Your own email address')}<input required type="email" autoComplete="email" value={form.mine} onChange={(e) => setForm({ ...form, mine: e.target.value })} /></label></>}</div>
      <div className="foot"><Notice>{action.error}</Notice><div className="row choices"><button className="primary" disabled={action.busy}>{t('Make an invitation')}</button><button type="button" onClick={() => setForm(undefined)}>{t('Cancel')}</button></div></div>
    </form></Sheet>}
    {link && <LinkSheet link={link} organization={link.organization} from={me.name} onClose={() => setLink(undefined)} />}
  </>;
}
