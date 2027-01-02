import { present } from './presence';
/** The one place that talks to the server. The Android and Apple apps load this same client. */

import type { Language } from '../../languages/translate.mts';
import { fromServer, locale, t } from './i18n';
import { setPictureServer, showLook, type Branding } from './look';

declare global {
  interface Window { Capacitor?: { isNativePlatform(): boolean; getPlatform(): string } }
}
/** In a native app the pages come from the phone, so the server's address has to be entered once. */
export const isNative = !!window.Capacitor?.isNativePlatform();
export const isAndroid = isNative && window.Capacitor!.getPlatform() === 'android';

const read = (key: string) => localStorage.getItem(key) ?? '';
let token = read('token');
let server = isNative ? read('server') : '';
setPictureServer(server);

export const savedServer = () => server;
/** The address of the server as other services see it. */
/** For what an app sends by itself. */
export const signedInWith = () => token;
export const serverOrigin = () => server || location.origin;
/** Where live talking connects to. */
export const liveAddress = () => `${serverOrigin().replace(/^http/, 'ws')}/api/v1/live`;
export const signedIn = () => !!token;

/** What was changed on a page and not saved yet, only in memory. It can hold a secret, so it goes when someone signs out or in. */
export const drafts = new Map<string, unknown>();

const signedOutListeners = new Set<() => void>();
export const onSignedOut = (f: () => void) => { signedOutListeners.add(f); return () => void signedOutListeners.delete(f); };
/** Set when the server ended it, so the sign-in screen can say why it is there. */
const ENDED = 'ended';
export const wasEnded = () => sessionStorage.getItem(ENDED) === '1';
export function forgetToken(ended = false) {
  if (ended) sessionStorage.setItem(ENDED, '1');
  token = '';
  drafts.clear();
  localStorage.removeItem('token');
  if ('caches' in window) void caches.delete(KEPT);
  signedOutListeners.forEach((f) => f());
}

export class ApiError extends Error {
  /** Nothing came back, so nobody knows whether it arrived. */
  offline = false;
  /** What the server answered with. */
  status = 0;
}

/** What was on screen before can be read without a connection too. It stays on this device until the user signs out. */
const KEPT = 'kept';
const READABLE = /^\/(settings|tasks|tasks\/[\w-]+\/update|dashboards|goals|memories|files|approvals|meetings|meeting-routines|organization\/pages|conversations(\/[\w-]+)?)(\?limit=\d+)?$/;
const keyOf = (path: string) => `/kept${path.split('?')[0]}`;
async function keep(path: string, data: unknown) {
  if (!('caches' in window) || !token) return;
  const store = await caches.open(KEPT), key = keyOf(path);
  await store.delete(key);
  await store.put(key, new Response(JSON.stringify(data)));
  const opened = (await store.keys()).filter((r) => /\/kept\/conversations\/./.test(r.url));
  for (const old of opened.slice(0, -30)) await store.delete(old);
}
const kept = async (path: string) => ('caches' in window ? (await (await caches.open(KEPT)).match(keyOf(path)))?.json() : undefined);
async function get<T>(path: string): Promise<T> {
  const readable = READABLE.test(path);
  try {
    const data = await json<T>('GET', path);
    if (readable) void keep(path, data).catch(() => {});
    return data;
  } catch (e) {
    const old = readable && (e as ApiError).offline ? await kept(path).catch(() => undefined) : undefined;
    if (old === undefined && (e as ApiError).offline && /^\/conversations\/./.test(path)) throw Object.assign(new ApiError(t('There is no connection, and this conversation is not kept on this device yet. Open it once while you are connected.')), { offline: true });
    if (old === undefined) throw e;
    return old as T;
  }
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const form = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(`${server}/api/v1${path}`, {
      method,
      headers: { 'accept-language': locale(), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !form ? { 'content-type': 'application/json' } : {}) },
      // A connection that is lost without a sign would leave the user waiting for minutes. Files may take longer.
      keepalive: method === 'DELETE',
      signal: method === 'GET' ? (READABLE.test(path) ? AbortSignal.timeout(20_000) : undefined) : form ? (path.startsWith('/meetings/') ? AbortSignal.timeout(60_000) : undefined) : AbortSignal.timeout((body as { clientId?: string } | undefined)?.clientId ? 20_000 : 90_000),
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new ApiError(t('Cannot reach your server. Check your connection and try again.')), { offline: true });
  }
  if (response.ok) return response;
  const problem = (await response.json().catch(() => null))?.error;
  const message = problem ? fromServer(problem) : t('Your server could not do this right now. Try again in a moment. (Status {status})', { status: response.status });
  if (response.status === 401 && token) forgetToken(true);
  throw Object.assign(new ApiError(message), { status: response.status });
}
const json = async <T>(method: string, path: string, body?: unknown) => (await send(method, path, body)).json() as Promise<T>;

export const api = {
  get,
  post: <T>(path: string, body: unknown = {}) => json<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => json<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => json<T>('PUT', path, body),
  delete: <T>(path: string) => json<T>('DELETE', path),
  blob: async (path: string) => (await send('GET', path)).blob(),
};

/** Remembers which server an app on a phone talks to. */
export function useServer(address: string) {
  if (!isNative || !address) return;
  server = new URL(/^https?:\/\//.test(address) ? address : `https://${address}`).origin;
  setPictureServer(server);
}
/** What stays when someone else signs in here, because it is about the device. */
const OF_DEVICE = ['token', 'server', 'language', 'voice', 'organization', 'look', 'account'];
/** Signs in with a new token. What was typed or kept here by another account does not go along. */
async function enter(next: string) {
  // Otherwise the notifications of whoever was signed in here would still come to this device.
  if (token) await send('POST', '/logout').catch(() => {});
  token = next;
  drafts.clear();
  const settings = await json<Settings>('GET', '/settings');
  // Before there were accounts, everyone here was whoever runs the server.
  if ((read('account') || 'owner') !== settings.me.id) {
    for (const key of Object.keys(localStorage)) if (!OF_DEVICE.includes(key)) localStorage.removeItem(key);
    if ('caches' in window) await caches.delete(KEPT);
  }
  sessionStorage.removeItem(ENDED);
  if (isNative) localStorage.setItem('server', server);
  localStorage.setItem('account', settings.me.id);
  localStorage.setItem('token', token);
  localStorage.setItem('organization', settings.organization.slug);
  showLook(settings.organization);
  return settings;
}
const device = () => (isNative ? `The app on ${isAndroid ? 'Android' : /iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone'}` : navigator.userAgent);
export type Choice = { slug: string; name: string }[];
/** Gives a list to choose from when the same address and password work in more than one organization, or the one that has its own sign-in service. */
export async function signIn(email: string, password: string, organization: string): Promise<{ organizations?: Choice; service?: Choice[number] } | undefined> {
  const result = await api.post<{ token?: string; organizations?: Choice; service?: Choice[number] }>('/login', { ...(email ? { email, organization } : {}), password, device: device() });
  if (!result.token) return result;
  await enter(result.token);
}
export type Door = Branding & { slug: string; sso: { label: string; required: boolean } | null };
export type Invite = { organization: Door; name: string; email: string; isNew: boolean; invitedBy: string; password: boolean };
export async function acceptInvite(link: string, name: string, password: string) {
  const { me } = await enter((await api.post<{ token: string }>(`/invites/${link}`, { name, password, device: device() })).token);
  // Whoever chose it here knows. On every other device it is news.
  if (me.accessBy?.how === 'password') localStorage.setItem('accessSeen', me.accessBy.at);
}
/** Leaves for the sign-in service of an organization. The key stays here, so nobody else can finish it. */
export async function startSso(organization: string) {
  const { url, key } = await api.post<{ url: string; key: string }>('/sso/start', { organization, origin: serverOrigin(), device: device() });
  sessionStorage.setItem('sso', key);
  location.assign(url);
}
export async function finishSso(code: string) {
  const key = sessionStorage.getItem('sso') ?? '-';
  sessionStorage.removeItem('sso');
  await enter((await api.post<{ token: string }>('/sso/finish', { code, key })).token);
}

/** Marks one attempt of the user to send something. Trying again with the same mark never sends it twice. */
export const newMark = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type FileRef = { path: string; name: string; mime: string; size: number };
export type RunStatus = 'running' | 'waiting' | 'done' | 'error' | 'stopped';
export type Conversation = { id: string; title: string; model: string; updatedAt: string; unread: boolean; status: RunStatus | 'idle'; /** What a scheduled task had to say, while the user has not seen it. */ reminder: { taskId: string | null; title: string; text: string; person: string; /** It is meant to be heard. */ spoken: boolean } | null };
export type Decision = { approved: boolean; question: string };
export type ToolCall = { id: string; name: string; args: Record<string, unknown> };
export type Message = { id: number; createdAt: string; runId: string } & (
  | { role: 'user'; text: string; files?: FileRef[]; source?: 'task' | 'checkin' | 'helper'; relayed?: boolean; from?: string }
  | { role: 'assistant'; text: string; thinking?: string; toolCalls: ToolCall[]; model?: string }
  | { role: 'tool'; callId: string; name: string; result: string; isError?: boolean; clipped?: boolean; files?: { path: string; size: number }[]; decision?: Decision });
export type ConversationDetail = Conversation & {
  messages: Message[]; more: boolean; live: { text: string; thinking: string } | null;
  /** While it waits for a provider that has a problem, "retryAt" is set and "error" says what is wrong. */
  run: { id: string; status: RunStatus; error: string | null; retryAt: string | null } | null;
  parentId: string | null; taskId: string | null; /** The user is done with what the task said. */ settled: boolean; browser: { url: string } | null; remembered: { id: number; text: string; /** What it said before this corrected it. */ replaced: string | null }[]; helpers: { id: string; title: string; status: RunStatus }[];
  /** Sent while the assistant was busy, not read by it yet. */
  queued: string[];
  /** How many times a task still has to run again after the current run. */
  pendingRuns: number;
};
export type Approval = { id: string; conversationId: string; title: string; tool: string; question: string; details: { name: string; text: string }[]; args: Record<string, unknown>; canAlways: boolean };
export type Deleted = { id: number; kind: 'conversation' | 'memory' | 'goal' | 'task' | 'dashboard'; /** The id it had. A task can also be here as it was before a change. */ ref: string; label: string; deletedAt: string };
export type Task = {
  id: string; title: string; /** Who it is for. Empty for everyone. */ person: string; instructions: string; /** Only a message when there is something to know. */ quiet: boolean; /** It keeps a page up to date. */ dashboard: boolean; /** The language in which the result is read aloud, or empty. */ spoken: Language | ''; /** Empty when it only runs when the user asks. */ schedule: string; recurring: boolean; enabled: boolean;
  lastRunAt: string | null; nextRunAt: string | null; failed: boolean; conversationId: string | null; hook: string | null; /** It comes from the organization. */ shared: boolean;
};
export type Block = { title?: string } & (
  | { type: 'figures' | 'list'; items: { label: string; value?: string; change?: string; /** Whether the change is good for the user. */ mood?: 'good' | 'bad' | 'neutral'; note?: string; url?: string }[] }
  | { type: 'chart'; kind: 'line' | 'bar'; unit?: string; labels: string[]; series: { name: string; values: (number | null)[] }[] }
  | { type: 'table'; columns: string[]; rows: string[][] }
  | { type: 'text'; text: string });
/** What a task that is read aloud had to say the last time. */
export type SpokenUpdate = {
  id: string; title: string; language: Language; state: 'making' | 'waiting' | 'failed' | 'ready'; error: string | null; conversationId: string | null; messageId: number | null; at: string | null; text: string;
  voice: string; /** The server can make the sound. Otherwise the device reads the text. */ sound: boolean;
};
/** A task that keeps a page up to date. */
export type Dashboard = Task & {
  state: 'updating' | 'waiting' | 'failed' | 'ready'; error: string | null; updatedAt: string | null;
  content: { attention: string; spoken: string; blocks: Block[]; sources: { title: string; url: string }[] } | null;
};
/** A page, a routine on a schedule: what everyone in the organization gets. */
export type SharedPage = { id: string; title: string; text: string; updatedAt: string };
export type SharedTask = Pick<Task, 'id' | 'title' | 'instructions' | 'schedule' | 'recurring'> & { /** On for everyone until someone pauses it. */ auto: boolean };
export type Memory = { id: number; text: string; createdAt: string };
export type Goal = {
  id: number; title: string; notes: string; nextStep: string; waitingOn: string; due: string; done: boolean;
  progress: { text: string; createdAt: string }[];
};
export type Skill = { name: string; description: string; instructions: string; builtIn: boolean; /** It comes from the organization. */ shared: boolean };
export type Checkins = { enabled: boolean; perDay: number; preferences: string; nextAt: string | null; conversationId: string | null };
export type Permission = 'tasks' | 'browser' | 'code' | 'images' | 'voice' | 'connections' | 'models' | 'members' | 'roles' | 'organization' | 'usage' | 'log' | 'sso' | 'local';
export type Member = { id: string; name: string; email: string; role: string; roleName: string; state: 'active' | 'invited' | 'off'; sso: boolean; canHavePassword: boolean; you: boolean; serverOwner: boolean; manageable: boolean; lastSeenAt: string | null };
export type Role = { id: string; name: string; permissions: Permission[]; builtIn: boolean; assignable: boolean; members: number };
export type Rules = { instructions: string; models: string[]; defaultModel: string; monthly: number; /** The most that whoever runs the server allows for everyone together. */ cap: number };
export type Organization = Branding & { slug: string; rules: Rules };
export type Sso = {
  enabled: boolean; issuer: string; clientId: string; hasSecret: boolean; label: string; autoCreate: boolean; domains: string[]; defaultRole: string;
  groupClaim: string; groups: { group: string; role: string }[]; required: boolean; callback: string;
};
export type Settings = {
  me: { id: string; name: string; email: string; role: string; roleName: string; permissions: Permission[]; serverOwner: boolean; hasPassword: boolean; canHavePassword: boolean; /** Who last made a link with which the password was chosen, or changed how this account signs in. */ accessBy: { how: 'password' | 'address'; who: string; at: string } | null };
  organization: Branding & { slug: string; home: boolean; /** There is more than one person in it. */ shared: boolean; /** More than one account on this server, so signing in takes an email address. */ emails: boolean; /** What whoever manages it asks of the assistant of everyone. */ instructions: string };
  /** The name this person chose. Empty for the one of the organization. */
  ownAssistantName: string;
  /** Who uses this device, and the names on all devices. */
  person: string; people: string[];
  assistantName: string; customInstructions: string; defaultModel: string; backupModel: string; autoMemory: boolean; timezone: string; providers: string[];
  /** Empty until a device has chosen. */
  language: Language | '';
  pushPublicKey: string; /** The server can reach the Android and Apple apps. */ nativePush: boolean; backgroundLimit: number; backgroundBudget: number; version: string; webSearch: boolean; sandbox: boolean; browser: boolean; speech: boolean; /** Meetings can be recorded and written out. */ recorder: boolean; services: Record<string, string>;
  /** Set when the server has a voice service that listens and talks at the same time. */
  live: { provider: string; model: string; voice: string; voices: string[] } | null;
  /** Set when the server can read spoken updates aloud. */
  reading: { provider: string; model: string; voice: string; voices: string[] } | null;
};
export type Usage = { backgroundLimit: number; backgroundToday: number; backgroundBudget: number; backgroundSpent: number; priced: boolean; days: { day: string; model: string; source: string; input: number; output: number; cost: number; estimate: number | null; pictures: number; seconds: number }[] };
export type Device = { id: string; name: string; person: string; current: boolean; createdAt: string; lastSeenAt: string; push: string | null };
export type FileVersion = { id: number; path: string; size: number; reason: 'changed' | 'deleted'; createdAt: string };
export type Found = { conversations: Conversation[]; messages: { id: number; conversationId: string; title: string; createdAt: string; role: string; text: string }[] };
export type Models = { models: { id: string; name: string; provider: string; tier?: 'fast' | 'balanced' | 'smart' }[]; errors: { provider: string; message: string }[] };
export type Tool = { name: string; description: string; source: string; reads: boolean; policy: 'allow' | 'ask' | 'deny' };
export type Connector = { id: string; name: string; url: string; enabled: boolean; hasToken: boolean; signIn: 'done' | 'needed' | null; error: string | null; tools: string[] };

export type Target = { id?: string; send: 'both' | 'notes' | 'transcript' } & (
  | { kind: 'web'; url: string; header: string; hasSecret?: boolean; /** Only when it is new. */ secret?: string }
  | { kind: 'service'; tool: string; instructions: string });
export type MeetingRoutine = { id: string; title: string; instructions: string; keepSound: boolean; targets: Target[]; /** It comes from the organization. Then only the names of the places are known. */ shared?: boolean; places?: { name: string; /** False when this person has to connect the service first. */ ready: boolean }[] };
export type Meeting = {
  id: string; routineId: string | null; title: string; status: 'recording' | 'writing' | 'sending' | 'done' | 'error'; seconds: number; error: string | null; conversationId: string | null; transcript: string | null;
  deliveries: { target: string; name: string; state: 'waiting' | 'sending' | 'sent' | 'failed'; detail: string }[]; createdAt: string; updatedAt: string;
};

export type AppEvent =
  | { type: 'connected' }
  | { type: 'conversation' | 'conversation.deleted'; id: string }
  | { type: 'message'; conversationId: string; message: Message }
  | { type: 'messages.removed'; conversationId: string; from: number }
  | { type: 'delta'; conversationId: string; kind: 'text' | 'thinking'; offset: number; text: string }
  | { type: 'run'; conversationId: string; runId: string; status: RunStatus; error?: string | null; retryAt?: string | null }
  | { type: 'approvals' | 'tasks' | 'memories' | 'goals' | 'skills' | 'meetings' | 'settings' };

const listeners = new Set<(e: AppEvent) => void>();
export const onEvent = (f: (e: AppEvent) => void) => { listeners.add(f); return () => void listeners.delete(f); };
const emit = (e: AppEvent) => listeners.forEach((f) => f(e));

/**
 * Keeps one event stream open while the app is on screen. In the background it is closed, which saves
 * the battery and tells the server to send notifications instead.
 */
export function connectEvents(onStatus: (online: boolean) => void) {
  let controller: AbortController | undefined;
  let stopped = false;
  const run = async () => {
    const own = (controller = new AbortController());
    let wait = 500;
    while (!own.signal.aborted) {
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const attempt = new AbortController();
      const giveUp = () => attempt.abort();
      own.signal.addEventListener('abort', giveUp);
      try {
        const response = await fetch(`${server}/api/v1/events`, { headers: { authorization: `Bearer ${token}` }, signal: attempt.signal });
        if (response.status === 401) return forgetToken();
        if (!response.ok || !response.body) throw new Error();
        onStatus(true);
        wait = 500;
        emit({ type: 'connected' }); // everything on screen reloads, so nothing missed stays missing
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        for (;;) {
          clearTimeout(quiet);
          quiet = setTimeout(giveUp, 40_000); // the server pings every 15 seconds
          const { done, value } = await reader.read();
          if (done) break;
          const parts = (buffer + value).split('\n\n');
          buffer = parts.pop()!;
          for (const part of parts) {
            if (part.startsWith('event: ping')) { if (present()) void send('POST', '/alive').catch(() => {}); continue; }
            const data = part.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim();
            if (data) emit(JSON.parse(data));
          }
        }
      } catch { /* try again below */ } finally {
        clearTimeout(quiet);
        own.signal.removeEventListener('abort', giveUp);
      }
      if (own.signal.aborted) return;
      onStatus(false);
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 15_000);
    }
  };
  const update = () => {
    controller?.abort();
    controller = undefined;
    if (!stopped && document.visibilityState === 'visible') void run();
  };
  document.addEventListener('visibilitychange', update);
  addEventListener('online', update);
  update();
  return () => { stopped = true; document.removeEventListener('visibilitychange', update); removeEventListener('online', update); controller?.abort(); };
}
