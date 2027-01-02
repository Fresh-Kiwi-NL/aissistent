import '@fontsource-variable/hanken-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import { Mascot } from './Mascot';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { api, connectEvents, isNative, onSignedOut, signedIn, type Conversation, type Settings } from './api';
import { AskSheet } from './ask';
import { AloudBar } from './aloud';
import { useResource, useRoute } from './hooks';
import { showLook } from './look';
import { onUnsent, onWaiting, resumeSending, waitingElsewhere } from './outbox';
import { UndoBar } from './undo';
import { setServices } from './format';
import { ReminderCard, useChime } from './Reminder';
import { renewPush } from './push';
import { FileSheet, OpenFile } from './files';
import { CanContext, Empty, Icon, LiveContext, Loading, Mark, NameContext, PushKey, SpeechContext } from './ui';
import { Chat } from './views/Chat';
import { Conversations } from './views/ConversationList';
import { hello, Home } from './views/Home';
import { Files, Memories } from './views/Knowledge';
import { sectionTitle, SettingsView } from './views/SettingsView';
import { Connected, SignedIn, SignIn, Welcome } from './views/SignIn';
import { Meetings, RecorderBar } from './views/Meetings';
import { DashboardPage, Dashboards } from './views/Dashboards';
import { Listen } from './views/Listen';
import { Tasks } from './views/Tasks';
import type { Language } from '../../languages/translate.mts';
import { firstLanguage, setLanguage, t, useLanguage } from './i18n';

/** Stays in the language it was in when the file cannot be loaded. */
const showIn = (language: Language) => setLanguage(language).catch(() => {});

const nav = () => [['', t('Chats'), 'chat'], ['dashboards', t('Dashboards'), 'board'], ['tasks', t('Tasks'), 'clock'], ['memory', t('Memory'), 'note'], ['files', t('Files'), 'file'], ['settings', t('Settings'), 'gear']] as const;

function Main() {
  // Before anything is drawn, so that no field takes the text back as a draft.
  useState(resumeSending);
  const route = useRoute();
  const [online, setOnline] = useState(true);
  const [limit, setLimit] = useState(200);
  const list = useResource<Conversation[]>(`/conversations?limit=${limit}`, ['conversation', 'conversation.deleted', 'run']);
  const loaded = list.data;
  const conversations = loaded ?? [];
  const due = conversations.filter((c) => c.reminder);
  useChime(due, !!loaded);
  const fresh = conversations.filter((c) => c.unread || c.status === 'waiting').length;
  const waits = conversations.some((c) => c.status === 'waiting');
  useEffect(() => { void (fresh ? navigator.setAppBadge?.(fresh) : navigator.clearAppBadge?.())?.catch(() => {}); }, [fresh]);
  const settings = useResource<Settings>('/settings', ['settings']);
  useEffect(() => connectEvents(setOnline), []);
  // The device notices it sooner than the open connection does.
  useEffect(() => { const off = () => setOnline(false); addEventListener('offline', off); return () => removeEventListener('offline', off); }, []);
  // Someone who tries out another look on this page keeps seeing that one.
  const organization = settings.data && JSON.stringify([settings.data.me.id, settings.data.organization]);
  useEffect(() => {
    if (!settings.data) return;
    const { me, organization: { id, name, slug, look } } = settings.data;
    localStorage.setItem('account', me.id);
    localStorage.setItem('organization', slug);
    showLook({ id, name, look }, true);
  }, [organization]);
  const language = settings.data?.language;
  useEffect(() => {
    // Each device has its own language, also for notifications. The server uses the first one for what it says when nobody asked.
    if (language === '') void api.patch('/settings', { language: firstLanguage() }).catch(() => {});
  }, [language]);
  const [file, setFile] = useState('');
  const [unsent, setUnsent] = useState('');
  useEffect(() => onUnsent(setUnsent), []);
  const unsentAt = unsent === 'new' ? '' : `c/${unsent.replace(/^edit-.*/, '')}`;
  useEffect(() => { if (unsent && (route === unsentAt || route.startsWith(`${unsentAt}/`))) setUnsent(''); }, [route, unsent, unsentAt]);
  const publicKey = settings.data?.pushPublicKey;
  useEffect(() => { if (publicKey) void renewPush(publicKey).catch(() => {}); }, [publicKey]);
  const onMore = conversations.length >= limit ? () => setLimit(limit + 300) : undefined;

  const [chatId, messageId] = route.startsWith('c/') ? route.slice(2).split('/') : [];
  const links = (
    <nav aria-label={t('Main')}>{nav().map(([path, label, icon]) => (
      <a key={path} href={`#/${path}`} aria-current={route.split('/')[0].replace('listen', 'tasks') === path ? 'page' : undefined}><Icon name={icon} /><span>{label}</span>{!path && fresh > 0 && <span className={`count ${waits ? 'waits' : ''}`}><span aria-hidden="true">{fresh}</span><span className="unseen">{t('New: {number}', { number: fresh })}</span></span>}</a>
    ))}</nav>
  );
  const waiting = useSyncExternalStore(onWaiting, () => waitingElsewhere(chatId ?? (route === '' ? 'new' : '')));
  if (!settings.data) return settings.error ? (
    <div className="app"><aside><div className="brand"><a href="#/"><Mark /></a></div>{links}</aside><main className="page"><Empty sorry action={<button className="primary" onClick={() => void settings.reload()}>{t('Try again')}</button>}>{settings.error}</Empty></main><div className="tabs">{links}</div></div>
  ) : (
    // The frame is there at once, because a server at home can take a moment to answer a phone.
    <div className={`app ${chatId ? 'in-chat' : ''}`}><aside><div className="brand"><a href="#/"><Mark /></a></div><a className="button new" href="#/"><Icon name="plus" />{t('New conversation')}</a>{links}</aside>{chatId ? <main className="chat"><header className="bar"><a className="plain mobile" href="#/" aria-label={t('Back')}><Icon name="back" /></a><Mark /></header><div className="messages"><div className="column"><Loading like="chat" /></div></div><div className="column dock"><div className="composer waiting-room" /></div></main>
      : <main className={`page ${route ? '' : 'home'}`}>{route ? <div className="section-head"><h1>{sectionTitle(route.split('/')[1] ?? '') || nav().find(([path]) => path && path === route.split('/')[0])?.[1]}</h1></div> : <div className="greeting short"><Mascot mood="thinking" /><h1>{hello('')}</h1></div>}<Loading like={route === 'tasks' || route === 'dashboards' ? 'cards' : 'rows'} />{!route && <div className="composer waiting-room" />}</main>}<div className="tabs">{links}</div></div>
  );
  const { data, reload } = settings;
  setServices(data.services);
  // The update on screen needs no reminder of itself. A link of the assistant only has the first part of its id.
  const heard = route.startsWith('listen/') ? route.split('/')[1] : '';
  const elsewhere = route !== '' && due.find((c) => c.id !== chatId && !(heard && c.reminder!.taskId?.startsWith(heard)));
  return (
    <CanContext value={data.me.permissions}><NameContext value={data.assistantName}><PushKey value={!isNative || data.nativePush ? data.pushPublicKey : ''}><OpenFile value={setFile}><SpeechContext value={data.speech}><LiveContext value={data.live}><div className={`app ${chatId ? 'in-chat' : ''}`}>
      <aside>
        <div className="brand"><a href="#/"><Mark /><span>{data.assistantName}</span></a></div>
        <a className="button new" href="#/"><Icon name="plus" />{t('New conversation')}</a>
        {links}
        <Conversations conversations={conversations} current={chatId} onMore={onMore} />
      </aside>
      <div className="tops">
      <RecorderBar />
      <AloudBar at={route.startsWith('dashboards/') ? route.slice(11) : ''} />
      {!online && !waiting && <p className="offline" role="status">{t('No connection to your server. You can read what was kept on this device.')}</p>}
      {waiting && <p className="offline" role="status">{t('A message waits for the connection, and is then sent by itself.')}</p>}
      {unsent && <p className="offline" role="alert">{t('A message was not sent.')} <a href={`#/${unsentAt}`}>{t('Open it')}</a></p>}
      {elsewhere && <ReminderCard key={elsewhere.id} conversation={elsewhere} floating />}
      </div>
      {chatId ? <Chat key={chatId} id={chatId} find={Number(messageId) || undefined} title={conversations.find((c) => c.id === chatId)?.title} />
        : route === 'tasks' ? <Tasks zone={data.timezone} recorder={data.recorder} />
        : route === 'tasks/meetings' ? <Meetings recorder={data.recorder} />
        : route.startsWith('listen/') ? <Listen key={route.split('/')[1]} id={route.split('/')[1]} start={route.endsWith('/play')} />
        : route === 'dashboards' ? <Dashboards zone={data.timezone} />
        : route.startsWith('dashboards/') ? <DashboardPage key={route} id={route.slice(11)} zone={data.timezone} />
        : route === 'memory' ? <Memories people={data.people} />
        : route === 'files' ? <Files />
        : route.split('/')[0] === 'settings' ? <SettingsView key={route} section={route.split('/')[1]} settings={data} reload={reload} />
        : <Home settings={data} reloadSettings={reload} conversations={conversations} loaded={!!loaded} error={list.error} onRetry={() => void list.reload()} onMore={onMore} />}
      <UndoBar />
      <div className="tabs">{links}</div>
      <AskSheet />
      {file && <FileSheet key={file} path={file} onClose={() => setFile('')} />}
    </div></LiveContext></SpeechContext></OpenFile></PushKey></NameContext></CanContext>
  );
}

/** An address that was typed or cut off can be impossible to read. */
const plain = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
function App() {
  const [ready, setReady] = useState(signedIn);
  const language = useLanguage();
  useEffect(() => onSignedOut(() => setReady(false)), []);
  // The key draws everything again when the language changes.
  const [page, value = ''] = useRoute().split('/');
  // Someone who signs in as another person starts with an empty app.
  const [turn, setTurn] = useState(0);
  const done = () => { setTurn((n) => n + 1); setReady(true); };
  if (page === 'invite') return <Welcome key={value} link={value} onDone={done} />;
  if (page === 'signed-in') return <SignedIn key={value} code={value} onDone={done} />;
  if (page === 'connected' && ready) return <Connected answer={plain(value)} />;
  return ready ? <Main key={`${language}${turn}`} /> : <SignIn key={`${language}${page}${value}`} at={page === 'at' ? plain(value) : ''} onDone={done} />;
}

if (!isNative && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {});
  // What was loaded before the worker was there is kept as well, so the app also opens without a connection after a first visit.
  void navigator.serviceWorker.ready.then((r) => r.active?.postMessage({ keep: ['/', ...performance.getEntriesByType('resource').map((e) => new URL(e.name)).filter((u) => u.origin === location.origin && u.pathname.startsWith('/assets/')).map((u) => u.pathname)] }));
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.open) location.hash = e.data.open.split('#')[1]; });
}
void showIn(firstLanguage()).finally(() => createRoot(document.getElementById('root')!).render(<App />));
