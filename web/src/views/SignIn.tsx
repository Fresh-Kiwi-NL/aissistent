import { useEffect, useState, type ReactNode } from 'react';
import { acceptInvite, api, finishSso, isNative, savedServer, signedIn, signIn, startSso, useServer, wasEnded, serverOrigin, type Choice, type Door, type Invite } from '../api';
import { go, useAction } from '../hooks';
import { t } from '../i18n';
import { showLook } from '../look';
import { Emblem, type Mood } from '../Mascot';
import { Loading, Notice } from '../ui';

const Frame = ({ title, children, mood = 'still' }: { title: string; children: ReactNode; mood?: Mood }) => <main className="sign-in"><Emblem mood={mood} /><h1>{title}</h1>{children}</main>;
const nameOf = (door?: Door | null) => door?.look.assistantName || 'Aissistent';
const ssoText = (door: Door) => (door.sso!.label ? t('Sign in with {name}', { name: door.sso!.label }) : t('Sign in with your organization'));

type Way = { organization: Door | null; email: boolean; others: boolean; alone: boolean };
export function SignIn({ at, onDone }: { /** The short name of an organization, from the address. */ at: string; onDone: () => void }) {
  const slug = at || (localStorage.getItem('organization') ?? '');
  const [address, setAddress] = useState(savedServer());
  const [way, setWay] = useState<Way>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [plain, setPlain] = useState(false);
  const [byPassword, setByPassword] = useState(false);
  const [finding, setFinding] = useState(false);
  const [wanted, setWanted] = useState('');
  const [choice, setChoice] = useState<Choice>();
  /** The password was right, but this organization has its own sign-in service. */
  const [service, setService] = useState<Choice[number]>();
  const { busy, error, run, clear } = useAction();
  const look = async () => {
    const found = await api.get<Way>(`/sign-in?organization=${encodeURIComponent(slug)}`);
    setWay(found);
    if (found.organization) showLook(found.organization);
    return found;
  };
  // An app on a phone has to know its server first. A server that does not answer says so when someone signs in.
  useEffect(() => { if (!isNative || savedServer()) void look().catch(() => {}); }, [slug]);
  const door = way?.organization;
  const withEmail = !!way?.email && !plain;
  const enter = (organization: string) => run(async () => {
    if (isNative) { useServer(address); if (!way) { const { organization: found, email: needed } = await look(); if (needed || found?.sso) return; } }
    const several = await signIn(withEmail ? email : '', password, organization);
    if (several?.service) return setService(several.service);
    if (several) return setChoice(several.organizations);
    if (!location.hash.startsWith('#/connected/')) go('');
    onDone();
  });
  const other = () => run(async () => {
    // Someone may paste the whole address.
    const name = wanted.trim().split('/at/').at(-1)!.replace(/\/+$/, '').toLowerCase();
    const { organization: found } = await api.get<Way>(`/sign-in?organization=${encodeURIComponent(name)}`);
    if (!found) throw new Error(t('There is no organization with this short name here.'));
    localStorage.removeItem('organization');
    setFinding(false);
    go(`at/${encodeURIComponent(found.slug)}`);
  });
  if (service) return (
    <Frame title={service.name}>
      <p className="quiet about-app">{t('{name} signs in with its own service, so your password does not work here any more.', { name: `\u2068${service.name}\u2069` })}</p>
      <div className="stack form"><button className="primary" disabled={busy} onClick={() => void run(() => startSso(service.slug))}>{t('Sign in with your organization')}</button><Notice>{error}</Notice><button className="plain" onClick={() => { clear(); setService(undefined); }}>{t('Back')}</button></div>
    </Frame>
  );
  if (choice) return (
    <Frame title={t('Which organization?')}>
      <div className="stack form">{choice.map((o) => <button key={o.slug} disabled={busy} onClick={() => void enter(o.slug)}>{o.name}</button>)}<Notice>{error}</Notice><button className="plain" onClick={() => setChoice(undefined)}>{t('Back')}</button></div>
    </Frame>
  );
  if (finding) return (
    <Frame title={t('Find your organization')}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void other(); }}>
        <label>{t('Short name of your organization')}<input required autoFocus autoCapitalize="none" placeholder={t('Such as {example}', { example: 'greenhouse' })} value={wanted} onChange={(e) => setWanted(e.target.value)} /><small>{t('It is the last part of the address where you sign in. Ask who manages your organization if you do not know it.')}</small></label>
        <Notice>{error}</Notice><button className="primary" disabled={busy}>{t('Go on')}</button><button type="button" className="plain" onClick={() => { clear(); setFinding(false); }}>{t('Back')}</button>
      </form>
    </Frame>
  );
  const fields = !door?.sso || !door.sso.required || byPassword;
  return (
    <Frame title={nameOf(door)}>
      {door && way?.email && !way.alone && door.name !== nameOf(door) && <p className="quiet">{door.name}</p>}
      {location.hash.startsWith('#/connected/') && <p className="quiet" role="status">{t('Sign in here once to finish connecting the service. That way nobody else can connect theirs, or yours, by accident.')}</p>}
      {wasEnded() && <p className="quiet" role="status">{t('You were signed out. Sign in again to go on.')}</p>}
      {at && way && !door && <Notice>{t('There is no organization with this short name here.')}</Notice>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void enter(door?.slug ?? ''); }}>
        {isNative && <label>{t('Server address')}<input required inputMode="url" autoCapitalize="none" placeholder="assistant.example.com" value={address} onChange={(e) => { setAddress(e.target.value); setWay(undefined); }} /></label>}
        {door?.sso && <button type="button" className={fields ? '' : 'primary'} disabled={busy} onClick={() => void run(() => startSso(door.slug))}>{ssoText(door)}</button>}
        {door?.sso && fields && <p className="or"><span>{t('or')}</span></p>}
        {fields && <>
          {withEmail && <label>{t('Email address')}<input required type="email" autoComplete="username" autoCapitalize="none" autoFocus={!isNative} value={email} onChange={(e) => setEmail(e.target.value)} /></label>}
          <label>{withEmail || !way?.email ? t('Password') : t('Password of the server')}<input required type="password" autoComplete="current-password" autoFocus={!isNative && !withEmail} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button className="primary" disabled={busy}>{busy ? t('Signing in…') : t('Sign in')}</button>
        </>}
        <Notice>{error}</Notice>
        {withEmail && fields && !way.alone && <p className="quiet small-print">{t('Forgot your password? Ask who manages your organization for a new link.')}</p>}
      </form>
      {way?.email && !door && !plain && <div className="find stack"><p className="quiet small-print">{t('Do you sign in with Microsoft, Google or another service of your organization?')}</p><button onClick={() => { clear(); setFinding(true); }}>{t('Find your organization')}</button></div>}
      {way?.email && <div className="ways">
        {!fields && <button className="plain small" onClick={() => setByPassword(true)}>{t('I am an owner, use my password')}</button>}
        {fields && <button className="plain small" onClick={() => { clear(); setPlain(!plain); }}>{plain ? t('Sign in with an email address') : t('I run this server')}</button>}
        {door && way.others && <button className="plain small" onClick={() => { clear(); setFinding(true); }}>{t('Another organization')}</button>}
      </div>}
    </Frame>
  );
}

/** Someone was invited, or gets a new password. */
export function Welcome({ link, onDone }: { link: string; onDone: () => void }) {
  const [invite, setInvite] = useState<Invite>();
  const [gone, setGone] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  useEffect(() => { void api.get<Invite>(`/invites/${link}`).then((found) => { setInvite(found); setName(found.name); showLook(found.organization); }, (e) => setGone((e as Error).message)); }, [link]);
  if (gone) return <Frame mood="sorry" title={t('This link does not work')}><p className="quiet about-app">{gone}</p><a className="button primary" href="#/">{signedIn() ? t('To the app') : t('Sign in')}</a></Frame>;
  if (!invite) return <main className="sign-in"><Loading like="rows" /></main>;
  const { organization, invitedBy } = invite;
  return (
    <Frame title={invite.isNew ? t('Welcome to {name}', { name: organization.name }) : t('Choose a new password')}>
      {invite.isNew && <p className="quiet about-app">{invitedBy && <>{t('{name} invited you.', { name: `\u2068${invitedBy}\u2069` })} </>}{t('You get an assistant of your own here. Your conversations, files and memories are only for you.')}</p>}
      {signedIn() && <p className="hint about-app">{t('Someone is already signed in here. This link is for {email}, and going on signs the other one out on this device.', { email: `\u2068${invite.email}\u2069` })}</p>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await acceptInvite(link, name, password); go(''); onDone(); }); }}>
        {organization.sso && <button type="button" className={invite.password ? '' : 'primary'} disabled={busy} onClick={() => void run(() => startSso(organization.slug))}>{ssoText(organization)}</button>}
        {organization.sso && invite.password && <p className="or"><span>{t('or')}</span></p>}
        {invite.password && <>
          <input type="email" hidden readOnly autoComplete="username" value={invite.email} /><div className="fact"><b>{t('Email address')}</b><span>{invite.email}</span></div>
          {invite.isNew && <label>{t('Your name')}<input required maxLength={60} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>}
          <label>{t('Password')}<input required type="password" minLength={12} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /><small>{t('At least 12 characters. A few words in a row are easy to remember.')}</small></label>
          <button className="primary" disabled={busy}>{busy ? t('Signing in…') : invite.isNew ? t('Start') : t('Save and sign in')}</button>
        </>}
        <Notice>{error}</Notice>
        {invite.isNew && <p className="quiet small-print">{t('After this you sign in at this address, so keep it:')} <bdi>{serverOrigin()}/#/at/{organization.slug}</bdi></p>}
      </form>
    </Frame>
  );
}

/** Back from a service that someone connects. Only the account that started it can finish it. */
export function Connected({ answer }: { answer: string }) {
  const [error, setError] = useState('');
  useEffect(() => { void api.post('/connectors/finish', { answer }).then(() => go('settings/connections'), (e) => setError((e as Error).message)); }, [answer]);
  return error ? <Frame mood="sorry" title={t('Signing in did not work')}><p className="quiet about-app" role="alert">{error}</p><a className="button primary" href="#/settings/connections">{t('Back')}</a></Frame> : <Frame title={t('Signing in…')}>{null}</Frame>;
}

/** Back from the sign-in service. */
export function SignedIn({ code, onDone }: { code: string; onDone: () => void }) {
  const [error, setError] = useState('');
  useEffect(() => { void finishSso(code).then(() => { go(''); onDone(); }, (e) => setError((e as Error).message)); }, [code]);
  return error ? <Frame mood="sorry" title={t('Signing in did not work')}><p className="quiet about-app" role="alert">{error}</p><a className="button primary" href="#/">{t('Try again')}</a></Frame> : <Frame title={t('Signing in…')}>{null}</Frame>;
}
