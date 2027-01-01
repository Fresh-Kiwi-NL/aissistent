import { useEffect, useState, type ReactNode } from 'react';
import { BRANDS } from '../brands';
import { api, forgetToken, isNative, serverOrigin, type Checkins, type Connector, type Device, type Permission, type Settings, type Skill, type Tool, type Usage } from '../api';
import { confirmed } from '../ask';
import { count, duration, modelName, toolTitle, when } from '../format';
import { go, useAction, useCopy, useResource, useWide } from '../hooks';
import { disablePush, enablePush, pushOn, pushSupported } from '../push';
import { Icon, Menu, ModelSheet, Notice, Sheet, Title, useCan } from '../ui';
import { Account, Changes, LookSettings, Organizations, People, RuleSettings, SsoSettings, TeamUsage } from './OrganizationView';
import { AboutOrganization, SharedSettings } from './Shared';
import { SkillEditor, skillName, type SkillForm } from './SkillEditor';
import { LANGUAGES, type Language } from '../../../languages/translate.mts';
import { fromServer, locale, setLanguage, t, useLanguage, type Key } from '../i18n';

type Props = { settings: Settings; reload: () => Promise<void> };
function General({ settings, reload }: Props) {
  const [name, setName] = useState(settings.ownAssistantName);
  const [instructions, setInstructions] = useState(settings.customInstructions);
  const language = useLanguage();
  const { busy, error, run } = useAction();
  const save = (change: Partial<Settings>) => run(async () => { await api.patch('/settings', change); await reload(); });
  const changed = name !== settings.ownAssistantName || instructions !== settings.customInstructions;
  return (
    <>
    <section className="card">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save({ assistantName: name, customInstructions: instructions }); }}>
        <label>{t('Name of the assistant')}<input value={name} maxLength={40} placeholder={settings.organization.look.assistantName || 'Aissistent'} onChange={(e) => setName(e.target.value)} /></label>
        <label>{t('Your instructions')}<textarea rows={4} value={instructions} placeholder={t('For example: be direct, a bit of humour is fine, use metric units')} onChange={(e) => setInstructions(e.target.value)} /></label>
        <div className="row"><button className="primary" disabled={busy || !changed}>{t('Save')}</button></div>
      </form>
    </section>
    {settings.organization.shared && settings.organization.instructions && <section className="card">
      <h2>{t('Instructions for everyone')}</h2>
      <p className="quiet">{t('These go before what people ask for themselves.')}</p>
      <p className="as-typed" dir="auto">{settings.organization.instructions}</p>
    </section>}
    <AboutOrganization settings={settings} />
    <section className="card">
      <label>{t('Language')}<select value={language} onChange={(e) => {
        const next = e.target.value as Language;
        void run(async () => { await api.patch('/settings', { language: next }); await setLanguage(next); });
      }}>{Object.entries(LANGUAGES).map(([code, own]) => <option key={code} value={code} lang={code}>{own}</option>)}</select></label>
    </section>
    <section className="card">
      <h2>{t('Memory')}</h2>
      <label className="check"><input type="checkbox" role="switch" className="switch" checked={settings.autoMemory} disabled={busy} onChange={(e) => void save({ autoMemory: e.target.checked })} />{t('Remember important facts from our conversations without being asked')}</label>
      <p className="quiet">{t('What I remember is under Memory, where you can change or delete it. This uses the model once more after each answer.')}</p>
    </section>
    <Notice>{error}</Notice>
    </>
  );
}

function ModelSettings({ settings, reload }: Props) {
  const [picking, setPicking] = useState<'defaultModel' | 'backupModel'>();
  const { busy, error, run } = useAction();
  const save = (change: Partial<Settings>) => run(async () => { await api.patch('/settings', change); await reload(); });
  return (
    <>
    <section className="card">
      <h2>{t('Default model')}</h2>
      <p className="quiet">{t('For new conversations and scheduled tasks.')} {t('Connected: {names}.', { names: settings.providers.join(', ') || t('none') })}</p>
      <button className="chooser" onClick={() => setPicking('defaultModel')}>{settings.defaultModel ? modelName(settings.defaultModel) : t('Choose a model')}<Icon name="down" /></button>
    </section>
    <section className="card">
      <h2>{t('Second model')}</h2>
      <p className="quiet">{t('Optional. Work goes on with this one when its own model keeps failing, for example during an outage or when your credit is used up. Another provider works best.')}</p>
      <button className="chooser" onClick={() => setPicking('backupModel')}>{settings.backupModel ? modelName(settings.backupModel) : t('Choose a model')}<Icon name="down" /></button>
      {settings.backupModel && <button className="plain" disabled={busy} onClick={() => void save({ backupModel: '' })}>{t('Remove')}</button>}
    </section>
      <Notice>{error}</Notice>
      {picking && <ModelSheet current={settings[picking]} onClose={() => setPicking(undefined)} onPick={(id) => { setPicking(undefined); void save({ [picking]: id }); }} />}
    </>
  );
}

function Notifications({ settings }: { settings: Settings }) {
  const [on, setOn] = useState(false);
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => { void pushOn().then(setOn, () => {}); }, []);
  return (
    <section className="card">
      {isNative && !settings.nativePush ? <p>{t('Your server has no Firebase key yet, which it needs to reach this app. The steps are in docs/apps.md, next to the server’s code.')}</p>
        : pushSupported()
        ? <><label className="check"><input type="checkbox" role="switch" className="switch" checked={on} disabled={busy} onChange={() => void run(async () => { setSent(false); await (on ? disablePush() : enablePush(settings.pushPublicKey)); setOn(!on); })} />{t('On this device')}</label>
          <p className="quiet">{t('When an answer is ready or something needs your approval while the app is closed.')}</p>
          {on && <div className="row"><button disabled={busy} onClick={() => { setSent(true); void run(() => api.post('/push/test?in=5')).then((ok) => { if (!ok) setSent(false); }); }}>{t('Send a test')}</button></div>}
          {sent && <p role="status">{t('Close the app or lock your phone now. The notification comes in five seconds. If something is wrong, you read it here.')}</p>}</>
        : <p>{t('Not available here. Notifications need a secure (https) address, and on an iPhone or iPad the app must first be added to the Home Screen from Safari’s share menu.')}</p>}
      <Notice>{error}</Notice>
    </section>
  );
}

const TIMES = { 1: 'Once, at 9:00', 2: 'Twice, at 9:00 and 17:00', 4: 'Four times, between 9:00 and 18:00' } as const;
function CheckinSettings({ settings, reload }: { settings: Checkins; reload: () => Promise<void> }) {
  const [preferences, setPreferences] = useState(settings.preferences);
  const { busy, error, run } = useAction();
  const save = (change: Partial<Checkins>) => run(async () => { await api.patch('/checkins', change); await reload(); });
  return (
    <section className="card">
      <h2>{t('Check-ins')}</h2>
      <label className="check"><input type="checkbox" role="switch" className="switch" checked={settings.enabled} disabled={busy} onChange={() => void save({ enabled: !settings.enabled })} />{t('Look by myself whether something needs you')}</label>
      <details><summary>{t('How this works')}</summary><p className="quiet">{t('I look by myself at your goals, recent conversations and the sources I may read, and tell you only when something is worth it. I can only read then, and update my own memories and goals. Each check-in uses your default model, so it costs a little.')}</p></details>
      <div className="row">
        <button disabled={busy} onClick={() => run(async () => { go(`c/${(await api.post<{ conversationId: string }>('/checkins/run')).conversationId}`); })}>{t('Check in now')}</button>
      </div>
      {settings.enabled && <>
        <label>{t('How often a day')}<select value={settings.perDay} onChange={(e) => void save({ perDay: Number(e.target.value) })}>
          {Object.entries(TIMES).map(([n, text]) => <option key={n} value={n}>{t(text)}</option>)}
        </select></label>
        {settings.nextAt && <p className="quiet">{t('Next: {what}', { what: when(settings.nextAt) })}</p>}
      </>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save({ preferences }); }}>
        <label>{t('What you want to hear about, and what not')}<textarea rows={3} value={preferences} placeholder={t('For example: deadlines and unanswered mail, no news')} onChange={(e) => setPreferences(e.target.value)} /></label>
        <div className="row"><button className="primary" disabled={busy || preferences === settings.preferences}>{t('Save')}</button></div>
      </form>
      <Notice>{error}</Notice>
    </section>
  );
}

/** The ways of working that come with the assistant, in words for the user. */
const BUILT_IN: Record<string, [name: Key, about: Key]> = {
  'compare-and-choose': ['Compare and choose', 'Finding a product, a service or a place, and saying which one to take'],
  'plan-a-trip': ['Plan a trip', 'Travel, a day out, or an event with several parts'],
  'write-for-the-user': ['Write in your name', 'A message, mail, letter or post that you send'],
  'make-a-file': ['Make a file', 'A document, spreadsheet, presentation, chart or PDF'],
  'research-a-question': ['Look into a question', 'When it takes several sources, or when they disagree'],
};
function Skills({ organization }: { organization: string }) {
  const { data, error, reload } = useResource<Skill[]>('/skills', ['skills']);
  const [form, setForm] = useState<SkillForm>();
  const action = useAction();
  return (
    <>
    <div className="section-head"><p className="quiet">{t('How I do certain kinds of work.')}</p><button className="plain" onClick={() => setForm({ name: '', description: '', instructions: '' })}><Icon name="plus" />{t('Add a skill')}</button></div>
    <section className="card">
      <p className="quiet">{t('Change them to your taste, or explain in a conversation how you want something done and ask me to save it.')}</p>
      <Notice>{error || action.error}</Notice>
      {form && <SkillEditor path="/skills" start={form} onDone={() => { setForm(undefined); void reload(); }} />}
      <ul className="list rows">
        {data?.map((s) => (
          <li key={s.name}>
            <span>{BUILT_IN[s.name] ? t(BUILT_IN[s.name][0]) : skillName(s.name)}{s.shared && <span className="tag">{organization}</span>}<small>{s.builtIn && BUILT_IN[s.name] ? t(BUILT_IN[s.name][1]) : s.description}</small></span>
            <Menu><button className="plain" aria-label={`${t('Edit')}: ${s.name}`} onClick={() => setForm(s)}><Icon name="pen" />{s.shared ? t('Make your own version') : t('Edit')}</button>
            {!s.builtIn && !s.shared && <button className="plain" aria-label={`${t('Remove')}: ${s.name}`} disabled={action.busy} onClick={async () => { if (await confirmed(t('Remove your version of {name}?', { name: skillName(s.name) }), t('Remove'))) void action.run(async () => { await api.delete(`/skills/${s.name}`); await reload(); }); }}><Icon name="trash" />{t('Remove')}</button>}</Menu>
          </li>
        ))}
      </ul>
    </section>
    </>
  );
}

type Calendar = { id: string; name: string };
/** A calendar through its private link: two minutes of work, and it can only be read. */
function CalendarForm({ onDone }: { onDone: (saved: boolean) => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post('/calendars', { url, name: name.trim() || t('Calendar') }); onDone(true); }); }}>
      <p className="quiet">{t('Your calendar has a private link. With it I can see your appointments, but not change them. Copy it here:')}</p>
      <ul className="steps">
        <li><b>Google</b>: {t('On a computer, open the settings of your calendar and copy “Secret address in iCal format”.')} <a href="https://calendar.google.com/calendar/u/0/r/settings" target="_blank" rel="noopener noreferrer">calendar.google.com</a></li>
        <li><b>Apple</b>: {t('In the Calendar app, tap the i next to the calendar, turn on “Public Calendar”, and share the link. Anyone who has this link can read it.')}</li>
        <li><b>Outlook</b>: {t('Under Settings, Calendar, Shared calendars, publish the calendar and copy the ICS link.')} <a href="https://outlook.live.com/calendar/0/options/calendar/SharedCalendars" target="_blank" rel="noopener noreferrer">outlook.live.com</a></li>
      </ul>
      <label>{t('Link')}<input required inputMode="url" autoComplete="off" autoCapitalize="none" placeholder="https://…/basic.ics" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      <label>{t('Name')}<input maxLength={40} placeholder={t('Calendar')} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <Notice>{error}</Notice>
      <div className="row"><button className="primary" disabled={busy}>{t('Connect')}</button><button type="button" onClick={() => onDone(false)}>{t('Cancel')}</button></div>
    </form>
  );
}

type Service = { name: string; what: Key; url?: string; /** What has to be turned on at Google for it. */ google?: [string, string]; home?: boolean };
/** Services with a known address, so that nobody has to look it up. */
const SERVICES: Service[] = [
  { name: 'Google Calendar', what: 'See and change your appointments', url: 'https://calendarmcp.googleapis.com/mcp/v1', google: ['Google Calendar API', 'Calendar MCP API'] },
  { name: 'Gmail', what: 'Your mail', url: 'https://gmailmcp.googleapis.com/mcp/v1', google: ['Gmail API', 'Gmail MCP API'] },
  // The other address of Google wants to ask questions in between, which this app cannot show.
  { name: 'Google Drive', what: 'Find your files and save new ones', url: 'https://drivemcp.googleapis.com/mcp/v1self', google: ['Google Drive API', 'Drive MCP API'] },
  { name: 'Notion', what: 'Your pages and notes', url: 'https://mcp.notion.com/mcp' },
  { name: 'Todoist', what: 'Your to-do lists', url: 'https://ai.todoist.net/mcp' },
  { name: 'Linear', what: 'Your projects and issues', url: 'https://mcp.linear.app/mcp' },
  { name: 'Canva', what: 'Your designs', url: 'https://mcp.canva.com/mcp' },
  { name: 'Home Assistant', what: 'Lights, heating and other things at home', home: true },
];
type ConnectorForm = { name: string; url: string; token: string; clientId: string; clientSecret: string; service?: Service };
const EMPTY = { name: '', url: '', token: '', clientId: '', clientSecret: '' };

function CopyButton({ text }: { text: string }) {
  const { copied, copy } = useCopy();
  return <button type="button" className="small" onClick={() => copy(text)}><Icon name={copied ? 'check' : 'copy'} />{copied ? t('Copied') : t('Copy')}</button>;
}

/** Google lets only programs in that it knows, so everyone who runs a server registers it once. */
const GoogleSteps = ({ names: [api, mcp] }: { names: [string, string] }) => (
  <ol className="steps">
    <li>{t('Is this new to you? Ask the person who set up this server. It is needed only once.')}</li>
    <li>{t('Open the Google Cloud console, make a project, and turn on these two services:')} <b>{api}</b>, <b>{mcp}</b>. <a href="https://console.cloud.google.com/apis/library" target="_blank" rel="noopener noreferrer">console.cloud.google.com</a></li>
    <li>{t('Under Google Auth Platform, choose External, add the scopes that Google lists for these two services, press “Publish app”, and make a client of the type “Web application”. Google warns that the app is not verified, which is normal for an app of your own.')}</li>
    <li>{t('Give that client this redirect address:')} <code className="copyable">{serverOrigin()}/api/v1/connectors/callback</code> <CopyButton text={`${serverOrigin()}/api/v1/connectors/callback`} /></li>
    <li>{t('Copy the client ID and the client secret to the fields below.')}</li>
  </ol>
);

/** A whole row to tap, because a column of buttons drowns the names. */
const Connect = ({ icon, name, what, disabled, onClick }: { /** For what has no mark of its own. */ icon?: 'calendar' | 'plug'; name: string; what: string; disabled?: boolean; onClick: () => void }) => (
  <button className="line" aria-label={`${t('Connect')}: ${name}`} disabled={disabled} onClick={onClick}><span className="kind">{BRANDS[name] ? <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true"><path d={BRANDS[name]} /></svg> : <Icon name={icon ?? 'picture'} />}</span><span>{name}<small>{what}</small></span><Icon name="next" /></button>
);

function Connectors() {
  const { data, error, reload } = useResource<Connector[]>('/connectors');
  const [form, setForm] = useState<ConnectorForm>();
  const calendars = useResource<Calendar[]>('/calendars');
  const [adding, setAdding] = useState(false);
  const action = useAction();
  const startSignIn = async (id: string) => {
    const { url } = await api.post<{ url: string }>(`/connectors/${id}/sign-in`, { origin: serverOrigin() });
    if (isNative) window.open(url, '_blank'); else location.assign(url);
  };
  const change = (work: () => Promise<unknown>) => action.run(async () => { await work(); await reload(); });
  /** Signing in follows right away when the service asks for it. */
  const connect = (values: ConnectorForm) => action.run(async () => {
    const { service, ...rest } = values;
    const url = service?.home ? `${rest.url.trim().replace(/\/+$/, '').replace(/\/api\/mcp$/, '')}/api/mcp` : rest.url;
    const list = await api.post<Connector[]>('/connectors', { ...rest, url, ...(service?.home && !rest.token ? { clientId: serverOrigin() } : {}) });
    setForm(undefined);
    await reload();
    const added = list.find((c) => c.name === rest.name);
    if (added?.signIn === 'needed') await startSignIn(added.id);
    else if (added?.error && service && !service.home) {
      // Its address is right, so there is nothing to correct or keep.
      await api.delete(`/connectors/${added.id}`);
      await reload();
      throw new Error(t('{name} cannot be reached right now. Try again later.', { name: rest.name }));
    }
  });
  const set = (values: Partial<ConnectorForm>) => setForm({ ...form!, ...values });
  const left = SERVICES.filter((s) => !data?.some((c) => c.name === s.name));
  const secrets = <>
    <label>{t('Client ID')}<input required={!!form?.service?.google} autoComplete="off" value={form?.clientId} onChange={(e) => set({ clientId: e.target.value })} /></label>
    <label>{t('Client secret')}<input required={!!form?.service?.google} type="password" autoComplete="off" value={form?.clientSecret} onChange={(e) => set({ clientSecret: e.target.value })} /></label>
  </>;
  return <>
    <Notice>{error || action.error}</Notice>
    {!!(data?.length || calendars.data?.length) && <section className="card">
      <h2>{t('Your services')}</h2>
      <ul className="list rows">
        {calendars.data?.map((c) => (
          <li key={c.id}><span>{c.name}<small>{t('Calendar, read only')}</small></span>
            <button className="plain" disabled={action.busy} onClick={async () => { if (await confirmed(t('Remove {name}?', { name: c.name }), t('Remove'))) void action.run(async () => { await api.delete(`/calendars/${c.id}`); await calendars.reload(); }); }}>{t('Remove')}</button></li>
        ))}
        {data?.map((c) => (
          <li key={c.id}>
            <span>{c.name}<small className={c.error ? 'bad' : ''}>{!c.enabled ? t('Turned off') : c.signIn === 'needed' ? t('You still have to sign in.') : c.error ? t('Not connected: {reason}', { reason: fromServer(c.error) }) : t('Tools: {number}', { number: c.tools.length })}</small></span>
            {c.enabled && c.signIn && <button className={c.signIn === 'needed' ? 'primary' : 'plain'} disabled={action.busy} onClick={() => action.run(() => startSignIn(c.id))}>{c.signIn === 'needed' ? t('Sign in') : t('Sign in again')}</button>}
            {c.enabled && c.error && c.signIn !== 'needed' && <button className="plain" disabled={action.busy} onClick={() => change(() => api.patch(`/connectors/${c.id}`, { enabled: true }))}>{t('Try again')}</button>}
            <button className="plain" disabled={action.busy} onClick={() => change(() => api.patch(`/connectors/${c.id}`, { enabled: !c.enabled }))}>{c.enabled ? t('Turn off') : t('Turn on')}</button>
            <button className="plain" disabled={action.busy} onClick={async () => { if (await confirmed(t('Remove {name}?', { name: c.name }), t('Remove'))) void change(() => api.delete(`/connectors/${c.id}`)); }}>{t('Remove')}</button>
          </li>
        ))}
      </ul>
    </section>}
    <section className="card">
      {(adding || form || !!(data?.length || calendars.data?.length)) && <h2>{adding ? t('Your calendar') : form ? form.service?.name ?? t('Other service') : t('Connect a service')}</h2>}
      {adding ? <CalendarForm onDone={(saved) => { setAdding(false); if (saved) void calendars.reload(); }} /> : form ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void connect(form); }}>
          {form.service?.google ? <>
            <p className="quiet">{t('Google asks everyone who runs their own server to register it once. It takes about ten minutes, best on a computer.')}</p>
            {!/^(https:\/\/[^/]*[a-z][^/]*\.|http:\/\/localhost)/.test(serverOrigin()) && <Notice>{t('Google only accepts a server with a domain name and https. This server is now open at another kind of address.')}</Notice>}
            <GoogleSteps names={form.service.google} />
            {secrets}
          </> : form.service?.home ? <>
            <p className="quiet">{t('First add the integration “Model Context Protocol Server” in Home Assistant, and choose there what I may use.')}</p>
            <label>{t('Address of your Home Assistant')}<input required type="url" placeholder="https://" value={form.url} onChange={(e) => set({ url: e.target.value })} /></label>
          </> : <>
            <label>{t('Name')}<input required maxLength={40} value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
            <label>{t('Server address')}<input required type="url" placeholder="https://" value={form.url} onChange={(e) => set({ url: e.target.value })} /></label>
            <p className="quiet">{t('This is the address of the service’s MCP server. Look for “MCP” in its help pages.')}</p>
            <details><summary>{t('The service gave me a token or client ID')}</summary><div className="stack">
              <label>{t('Access token')}<input type="password" autoComplete="off" value={form.token} onChange={(e) => set({ token: e.target.value })} /></label>
              {secrets}
              {!isNative && <p className="quiet">{t('Address to register with the service:')} {serverOrigin()}/api/v1/connectors/callback</p>}
            </div></details>
          </>}
          <div className="row"><button className="primary" disabled={action.busy}>{t('Connect')}</button><button type="button" onClick={() => setForm(undefined)}>{t('Cancel')}</button></div>
        </form>
      ) : <>
        <p className="quiet">{t('What a service lets me do asks for your approval first.')}</p>
        <ul className="list menu-list">
          <li><Connect icon="calendar" name={t('Your calendar')} what={t('Google, Apple, Outlook and others, with a link')} onClick={() => setAdding(true)} /></li>
          {left.map((s) => {
            const values = { ...EMPTY, name: s.name, url: s.url ?? '', service: s };
            return <li key={s.name}><Connect name={s.name} what={t(s.what)} disabled={action.busy} onClick={() => { if (s.google || s.home) setForm(values); else void connect(values); }} /></li>;
          })}
          <li><Connect icon="plug" name={t('Other service')} what={t('By its address')} onClick={() => setForm(EMPTY)} /></li>
        </ul>
      </>}
    </section>
  </>;
}

const SUBJECTS: [title: Key, tools: RegExp][] = [
  ['Search and read on the web', /^(web_search|read_page|download_file)$/], ['Use websites in the browser', /^browser_/], ['Your files', /_file(s)?$/],
  ['Memory and earlier conversations', /^(remember|forget|search_conversations|read_conversation)$/], ['Tasks and goals', /_(task|tasks|goal)$/], ['Calculate, make files and pictures', /./],
];
type Policy = Tool['policy'];
const POLICIES = [['allow', 'Always'], ['ask', 'Ask me first'], ['deny', 'Never']] as const;

function Permissions() {
  const { data, error, reload } = useResource<Tool[]>('/tools');
  const action = useAction();
  const groups = new Map<string, Tool[]>();
  for (const tool of data ?? []) {
    const title = tool.name.includes('__') ? tool.source : t(SUBJECTS.find(([, tools]) => tools.test(tool.name))![0]);
    groups.set(title, [...groups.get(title) ?? [], tool]);
  }
  const order = [...SUBJECTS.map(([title]) => t(title) as string), ...groups.keys()];
  const choose = (tools: Tool[], label: string) => {
    const policies = new Set(tools.map((x) => x.policy));
    // For a subject, "Ask me first" is about what changes something. Looking things up goes on.
    const acting = tools.some((x) => !x.reads) ? tools.filter((x) => !x.reads) : tools;
    if (acting.every((x) => x.policy === 'ask') && tools.every((x) => x.policy !== 'deny')) { policies.clear(); policies.add('ask'); }
    return (
      <select aria-label={t('Permission for {tool}', { tool: label })} disabled={action.busy} value={policies.size === 1 ? [...policies][0] : 'mixed'} onChange={(e) => {
        const policy = e.target.value as Policy;
        void action.run(async () => { for (const tool of policy === 'ask' ? [...acting, ...tools.filter((x) => x.policy === 'deny' && !acting.includes(x))] : tools) if (tool.policy !== policy) await api.put(`/tools/${encodeURIComponent(tool.name)}`, { policy: policy === 'ask' && !acting.includes(tool) ? 'allow' : policy }); }).then(reload);
      }}>
        {policies.size > 1 && <option value="mixed" disabled>{t('Per action')}</option>}
        {POLICIES.map(([value, title]) => <option key={value} value={value}>{t(title)}</option>)}
      </select>
    );
  };
  const actionName = (tool: Tool) => toolTitle(tool.name).replace(/ \([^()]*\)$/, '');
  /** What makes a subject differ, such as "Ask me first: Delete a file". */
  const exceptions = (tools: Tool[]) => (new Set(tools.map((x) => x.policy)).size < 2 ? [] : POLICIES.filter(([p]) => p !== 'allow').flatMap(([policy, title]) => {
    const names = tools.filter((x) => x.policy === policy).map(actionName);
    return names.length ? [`${t(title)}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3}` : ''}`] : [];
  }));
  return <>
    <p className="quiet">{t('Choose per subject what I may do by myself. Orders, payments and messages on websites always ask first.')}</p>
    <details><summary>{t('How this works')}</summary><p className="quiet">{t('With “Ask me first” I still look things up without asking, and ask before I change something.')}</p></details>
    <Notice>{error || action.error}</Notice>
    <section className="card subjects">{[...groups].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)).map(([title, tools]) => (
      <details key={title}><summary><span><b>{title}</b><small>{exceptions(tools).join('. ') || t(POLICIES.find(([value]) => value === tools[0].policy)![1])}</small></span></summary>
        <div className="stack">
          <label className="row spread"><span>{t('Everything here')}</span>{choose(tools, title)}</label>
          <ul className="list rows">{tools.map((tool) => <li key={tool.name}><span>{actionName(tool)}</span>{choose([tool], toolTitle(tool.name))}</li>)}</ul>
        </div>
      </details>
    ))}</section>
  </>;
}

function BrowserSettings() {
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <section className="card">
      <h2>{t('Browser')}</h2>
      <p className="quiet">{t('I can use websites in a browser on your server. You type passwords and payment details yourself, and I always ask before I order, pay, send or delete. When you sign in to a site there, I stay signed in.')}</p>
      <button disabled={busy || done} onClick={async () => { if (await confirmed(t('Sign out of every site in the browser?'), t('Sign out'))) void run(async () => { await api.delete('/browser'); setDone(true); }); }}>{done ? t('Signed out everywhere') : t('Sign out of all sites')}</button>
      <Notice>{error}</Notice>
    </section>
  );
}

const SOURCES: Record<string, Key> = { user: 'Conversations', task: 'Scheduled tasks', checkin: 'Check-ins', helper: 'Helpers', memory: 'Remembering', live: 'Live talking' };
/** One bar for each of the last 30 days. The list under it says the same in numbers. */
function Bars({ days, today, value, label }: { days: Usage['days']; today: string; value: (rows: Usage['days']) => number; label: (rows: Usage['days']) => string }) {
  const bars = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(Date.parse(`${today}T12:00Z`) - (29 - i) * 86_400_000).toISOString().slice(0, 10);
    const rows = days.filter((d) => d.day === day);
    return { day, amount: rows.length ? value(rows) : 0, text: rows.length ? label(rows) : '–' };
  });
  const most = Math.max(...bars.map((b) => b.amount)) || 1;
  const say = (day: string) => new Date(`${day}T12:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
  return <div className="bars" aria-hidden="true"><p><span>{t('Most on one day: {amount}', { amount: bars.find((b) => b.amount === most)?.text ?? '–' })}</span></p><div>{bars.map((b) => <span key={b.day} title={`${say(b.day)}: ${b.text}`}><i style={{ height: `${b.amount ? Math.max(4, (b.amount / most) * 100) : 0}%` }} /></span>)}</div><p><span>{say(bars[0].day)}</span><span>{t('Today')}</span></p></div>;
}

function UsageCard({ settings, reload }: { settings: Settings; reload: () => Promise<void> }) {
  const { data, error } = useResource<Usage>('/usage?days=30');
  const [typed, setLimit] = useState<string>();
  const action = useAction();
  // People can judge an amount of money. Tokens are only for models without a known price.
  const inMoney = !!data?.priced;
  const saved = inMoney ? settings.backgroundBudget : settings.backgroundLimit / 1e6;
  const limit = typed ?? String(saved);
  const sum = (rows: Usage['days']) => ({ tokens: rows.reduce((n, r) => n + r.input + r.output, 0), cost: rows.reduce((n, r) => n + (r.cost || (r.estimate ?? 0)), 0), sure: rows.every((r) => r.estimate === null && r.cost), pictures: rows.reduce((n, r) => n + r.pictures, 0), seconds: rows.reduce((n, r) => n + r.seconds, 0), open: rows.some((r) => (r.pictures || r.seconds) && !r.cost && r.estimate === null) });
  const money = (dollars: number) => new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Math.max(dollars, 0.01));
  const money0 = new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(0);
  const show = ({ tokens, cost, sure, pictures, seconds, open }: ReturnType<typeof sum>, all = true) => [cost && (sure ? money(cost) : t('about {amount}', { amount: money(cost) })), (all || !cost) && (tokens > 0 || (!pictures && !seconds)) && size(tokens),
    pictures > 0 && t('pictures: {number}', { number: pictures }), seconds > 0 && t('{time} of live talking', { time: duration(seconds * 1000) }), open && t('not all prices are known')].filter(Boolean).map((x) => `\u2068${x}\u2069`).join(' · ');
  const size = (tokens: number) => t('{number} tokens', { number: count(tokens) });
  const groups = (key: 'model' | 'source') => [...new Set(data!.days.map((d) => d[key]))].map((name) => ({ name, ...sum(data!.days.filter((d) => d[key] === name)) })).sort((a, b) => b.tokens - a.tokens);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: settings.timezone }).format(new Date());
  const row = (name: string, text: string) => <li key={name}><span>{name}</span><span className="amount">{text}</span></li>;
  return (
    <>
    <section className="card">
      <Notice>{error || action.error}</Notice>
      {data && new Set(data.days.map((d) => d.day)).size > 2 && <Bars days={data.days} today={today} label={(rows) => show(sum(rows))} value={(rows) => (inMoney ? sum(rows).cost : sum(rows).tokens)} />}
      {data && <ul className="list rows">
        {row(t('Today'), show(sum(data.days.filter((d) => d.day === today)), false))}
        {row(t('Last 30 days'), show(sum(data.days), false))}
      </ul>}
      {data && data.days.length > 0 && <details><summary>{t('By model and kind of work, last 30 days')}</summary>
        <ul className="list rows">{[...groups('source').map((g) => row(SOURCES[g.name] ? t(SOURCES[g.name]) : g.name, show(g))), ...groups('model').map((g) => row(modelName(g.name), show(g)))]}</ul>
      </details>}
      <details><summary>{t('How this works')}</summary><p className="quiet">{t('What the work cost, and how many tokens it took. An amount with “about” is worked out from a public list of prices, and can be a bit off. Your provider’s own page has the real amount.')}</p></details>
    </section>
    <section className="card">
      <h2>{t('Limit for the background')}</h2>
      {data && saved > 0 && <meter className="limit" min={0} max={saved} value={((x) => (x > 0 ? Math.max(x, saved * .02) : 0))(inMoney ? data.backgroundSpent : data.backgroundToday / 1e6)} aria-label={t('Limit for the background')} />}
      {data && <p>{t('Used today: {number}.', { number: `\u2068${inMoney ? data.backgroundSpent ? money(data.backgroundSpent) : money0 : count(data.backgroundToday)}${saved > 0 ? ` / ${inMoney ? money(saved) : count(saved * 1e6)}` : ''}\u2069` })}</p>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void action.run(async () => { await api.patch('/settings', inMoney ? { backgroundBudget: Number(limit) } : { backgroundLimit: Math.round(Number(limit) * 1e6) }); await reload(); setLimit(undefined); }); }}>
        <label>{inMoney ? t('Daily limit for work in the background, in dollars') : t('Daily limit for work in the background, in million tokens')}<input type="number" inputMode="decimal" min="0" step="any" required value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
        <p className="quiet">{t('Tasks, check-ins and helpers pause when they reach it, and I tell you. 0 means no limit. A picture without a known price counts as 10 cents.')}</p>
        <div className="row"><button className="primary" disabled={action.busy || Number(limit) === saved}>{t('Save')}</button></div>
      </form>
    </section>
    </>
  );
}

/** Turns what a browser says about itself into something a person recognises. */
function deviceName(agent: string) {
  const system = /iPhone|iPad|Android|Windows|Mac|CrOS|Linux/.exec(agent)?.[0];
  const browser = /Edg|OPR|Firefox|SamsungBrowser|Chrome|Safari/.exec(agent)?.[0];
  const names: Record<string, string> = { Edg: 'Edge', OPR: 'Opera', SamsungBrowser: 'Samsung Internet', CrOS: 'Chromebook' };
  return system && browser ? t('{browser} on {system}', { browser: names[browser] ?? browser, system: names[system] ?? system }) : agent;
}
/** Several people can use the app, each on their own phone. */
function Person({ device, reload }: { device: Device; reload: () => Promise<void> }) {
  const [name, setName] = useState(device.person);
  const { busy, error, run } = useAction();
  return (
    <form className="stack person" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.patch(`/devices/${device.id}`, { person: name }); await reload(); }); }}>
      <label>{t('Who uses this device?')}<input value={name} maxLength={40} autoComplete="given-name" onChange={(e) => setName(e.target.value)} /></label>
      <p className="quiet">{t('Useful when several people in your home use the app. I then know who is talking, and whose allergy or birthday I remember. Everyone still sees the same conversations.')}</p>
      <div className="row"><button className="primary" disabled={busy || name.trim() === device.person}>{t('Save')}</button></div>
      <Notice>{error}</Notice>
    </form>
  );
}
function Devices({ alone }: { /** Nobody else has an account, so people at home may share this one. */ alone: boolean }) {
  const { data, error, reload } = useResource<Device[]>('/devices');
  const action = useAction();
  const [all, setAll] = useState(false);
  const mine = data?.find((d) => d.current), others = data?.filter((d) => !d.current) ?? [];
  return <>
    <Notice>{error || action.error}</Notice>
    {mine && <section className="card">
      <h2>{t('This device')}</h2>
      {(alone || mine.person) && <Person device={mine} reload={reload} />}
      <div className="row apart"><button disabled={action.busy} onClick={() => action.run(async () => { await disablePush().catch(() => {}); await api.post('/logout'); forgetToken(); })}>{t('Sign out here')}</button></div>
    </section>}
    <section className="card">
      <h2>{t('Other devices')}</h2>
      <ul className="list rows">{others.slice(0, all ? undefined : 5).map((d) => (
        <li key={d.id}>
          <span>{deviceName(d.name)}<small>{d.current ? t('This device') : t('Last used: {time}', { time: when(d.lastSeenAt) })}, {t('signed in {date}', { date: new Date(d.createdAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: new Date(d.createdAt).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) })}{d.push && `, ${t('gets notifications')}`}</small></span>
          {!d.current && <button className="plain" disabled={action.busy} onClick={() => action.run(async () => { await api.delete(`/devices/${d.id}`); await reload(); })}>{t('Sign out')}</button>}
        </li>
      ))}</ul>
      {!all && others.length > 5 && <button className="plain small all" onClick={() => setAll(true)}>{t('All devices ({number})', { number: others.length })}<Icon name="down" /></button>}
    </section>
    <div className="row">
        <button disabled={action.busy} onClick={() => action.run(async () => { await api.post('/logout?everywhere=1'); forgetToken(); })}>{t('Sign out everywhere')}</button>
    </div>
  </>;
}

function CheckinPage() {
  const { data, error, reload } = useResource<Checkins>('/checkins');
  return <><Notice>{error}</Notice>{data && <CheckinSettings settings={data} reload={reload} />}</>;
}

/** What someone sees depends on their role. */
const SECTIONS: Record<string, [title: Key, about: Key, page: (props: Props) => ReactNode, needs?: Permission | 'owner']> = {
  account: ['Account', 'Your name, email address and password', (p) => <Account key={p.settings.me.id} {...p} />],
  general: ['General', 'Name, your instructions, language, memory', (p) => <General key={p.settings.ownAssistantName + p.settings.customInstructions} {...p} />],
  models: ['Models', 'Which AI does the work', (p) => <ModelSettings {...p} />, 'models'],
  notifications: ['Notifications and check-ins', 'When I let you know something', (p) => <><Notifications settings={p.settings} />{p.settings.me.permissions.includes('tasks') && <CheckinPage />}</>],
  connections: ['Connected services', 'Mail, calendar, notes, your home', (p) => <><Connectors />{p.settings.browser && <BrowserSettings />}</>, 'connections'],
  permissions: ['What I may do', 'By myself, or after asking you', () => <Permissions />],
  skills: ['Skills', 'How I do certain kinds of work', (p) => <Skills organization={p.settings.organization.name} />],
  usage: ['Usage', 'What I used, and a limit for the background', (p) => <UsageCard {...p} />],
  devices: ['Devices', 'Where you are signed in, and signing out', (p) => <Devices alone={!p.settings.organization.shared} />],
};
/** The organization has its own part of the list. */
const TEAM: typeof SECTIONS = {
  people: ['People and roles', 'Invite people, and what each may do', (p) => <People {...p} />, 'members'],
  look: ['Look and mascot', 'Colours, mascot, logo and names', (p) => <LookSettings key={p.settings.organization.id} {...p} />, 'organization'],
  shared: ['For everyone', 'Context, skills and routines that everyone gets', (p) => <SharedSettings {...p} />, 'organization'],
  rules: ['Rules and limits', 'Instructions, models and costs for everyone', (p) => <RuleSettings {...p} />, 'organization'],
  sso: ['Single sign-on', 'Sign in with the account of your work', (p) => <SsoSettings {...p} />, 'sso'],
  costs: ['Usage per person', 'How much everyone used', () => <TeamUsage />, 'usage'],
  changes: ['Changes', 'Who changed what', () => <Changes />, 'log'],
  organizations: ['Organizations', 'Everyone who shares this server', (p) => <Organizations {...p} />, 'owner'],
};
const ALL = { ...SECTIONS, ...TEAM };
/** What only means something with more people. Someone alone does not see it in the list. */
const FOR_MORE = ['rules', 'sso', 'costs', 'changes'];

const ICONS: Record<string, Parameters<typeof Icon>[0]['name']> = { general: 'user', models: 'spark', notifications: 'bell', connections: 'plug', permissions: 'shield', skills: 'hat', usage: 'bars', devices: 'phone', account: 'card', people: 'people', look: 'picture', shared: 'hat', rules: 'tick', sso: 'key', costs: 'bars', changes: 'clock', organizations: 'globe' };
export const sectionTitle = (section: string) => (Object.hasOwn(ALL, section) ? t(ALL[section][0]) : '');
export function SettingsView({ section = '', ...props }: Props & { section?: string }) {
  const can = useCan();
  const visible = ([, , , needs]: (typeof SECTIONS)[string]) => !needs || (needs === 'owner' ? props.settings.me.serverOwner : can(needs));
  const page = Object.hasOwn(ALL, section) && visible(ALL[section]) ? ALL[section] : undefined;
  const wide = useWide();
  const open = page ? section : wide ? 'general' : '';
  const shown = open ? ALL[open] : undefined;
  const { organization } = props.settings;
  const alone = !organization.shared && organization.home;
  const listOf = (sections: typeof SECTIONS) => <ul className="list menu-list">{Object.entries(sections).filter(([key, s]) => visible(s) && !(alone && FOR_MORE.includes(key))).map(([key, [title, about]]) => (
    <li key={key}><a href={`#/settings/${key}`} aria-current={key === open ? 'page' : undefined}><span className="kind"><Icon name={ICONS[key]} /></span><span>{t(title)}<small>{t(about)}</small></span><Icon name="next" /></a></li>
  ))}</ul>;
  return (
    <main className={`page settings ${page ? 'inside' : ''}`}>
      <div className="stack sections">
        <div className="section-head"><h1>{t('Settings')}</h1></div>
        {listOf(alone && visible(TEAM.look) ? { ...SECTIONS, look: TEAM.look } : SECTIONS)}
        {Object.values(TEAM).some(visible) && <><h2 className="team">{alone ? t('For more people') : organization.name}</h2>{listOf(alone ? { people: TEAM.people, shared: TEAM.shared, organizations: TEAM.organizations } : TEAM)}</>}
        <p className="quiet">{t('Version {number}', { number: props.settings.version })}</p>
      </div>
      {shown && <div className="stack pane">
        <a className="plain button back" href="#/settings"><Icon name="back" />{t('Settings')}</a>
        <div className="section-head"><Title>{t(shown[0])}</Title></div>
        {shown[2](props)}
      </div>}
    </main>
  );
}
