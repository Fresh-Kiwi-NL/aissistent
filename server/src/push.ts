import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Agent } from 'node:https';
import * as webpush from 'web-push';
import { isFor, isSignedIn, lastUsed } from './auth.ts';
import { config } from './config.ts';
import { all, exec, get, getConversation, kv, primary } from './db.ts';
import { watchingDevices } from './events.ts';
import { inLanguage, say } from './languages.ts';
import { inSpace, perSpace } from './space.ts';
import { publicLookup } from './web.ts';

/** One pair for the whole server. */
const keys = inSpace(primary, () => {
  if (!kv.get('vapid')) kv.set('vapid', JSON.stringify(webpush.generateVAPIDKeys()));
  return JSON.parse(kv.get('vapid')!) as { publicKey: string; privateKey: string };
});
export const pushPublicKey = keys.publicKey;

type Payload = { title: string; body: string; conversationId: string; kind: 'answer' | 'approval' | 'notice'; /** Only when one approval is waiting, so an app can offer the buttons. */ approvalId?: string; /** The dashboard that this is about, to open that instead. */ dashboardId?: string; /** The task whose update can be heard, and the words for the button that starts it. */ listenId?: string; listen?: string };
type Row = { endpoint: string; body: string; kind: 'web' | 'fcm'; session_id: string | null };
/** The name of a push service comes from the device, and could lead into the network of the server. */
const toPublic = new Agent({ lookup: publicLookup });
/** Thrown when a device can no longer be reached, so it is not tried again. */
class Gone extends Error { message = 'This device is no longer registered. Turn notifications off and on again.'; }

async function sendWeb(row: Row, payload: Payload) {
  try {
    await webpush.sendNotification(JSON.parse(row.body), JSON.stringify(payload), { TTL: 86_400, timeout: 15_000, agent: toPublic, vapidDetails: { subject: config.vapidSubject, ...keys } });
  } catch (error) {
    if ([404, 410].includes((error as { statusCode?: number }).statusCode ?? 0)) throw new Gone();
    throw error;
  }
}

/** Firebase delivers to both Android and Apple devices, for the native apps. */
type ServiceAccount = { project_id: string; client_email: string; private_key: string; token_uri: string };
const account = config.fcmAccount ? JSON.parse(readFileSync(config.fcmAccount, 'utf8')) as ServiceAccount : undefined;
export const nativePush = !!account;
let access: { token: string; until: number } | undefined;

async function fcmAccess({ client_email, private_key, token_uri }: ServiceAccount) {
  if (access && access.until > Date.now()) return access.token;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const at = Math.floor(Date.now() / 1000);
  const claim = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: token_uri, iat: at, exp: at + 3600 })}`;
  const assertion = `${claim}.${createSign('RSA-SHA256').update(claim).sign(private_key, 'base64url')}`;
  const response = await fetch(token_uri, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Google refused the Firebase service account (status ${response.status}).`);
  const { access_token, expires_in } = await response.json() as { access_token: string; expires_in: number };
  access = { token: access_token, until: Date.now() + (expires_in - 60) * 1000 };
  return access_token;
}

async function sendFcm(row: Row, { title, body, conversationId, kind, approvalId, dashboardId, listenId }: Payload) {
  if (!account) throw new Error('FCM_SERVICE_ACCOUNT is not set.');
  const tag = conversationId || 'notice';
  const response = await fetch(`${config.fcmUrl}/v1/projects/${account.project_id}/messages:send`, {
    method: 'POST', signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${await fcmAccess(account)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: {
      fid: row.body, notification: { title, body }, data: { conversationId, kind, ...(approvalId ? { approvalId } : {}), ...(dashboardId ? { dashboardId } : {}), ...(listenId ? { listenId } : {}) },
      android: { priority: 'high', collapse_key: tag, notification: { tag } },
      apns: { headers: { 'apns-collapse-id': tag }, payload: { aps: { sound: 'default', 'thread-id': tag } } },
    } }),
  });
  if (response.ok) return;
  const problem = await response.text();
  if (response.status === 404 || problem.includes('UNREGISTERED')) throw new Gone();
  let reason = '';
  try { reason = JSON.parse(problem).error.message; } catch { /* not JSON */ }
  throw new Error(`Firebase answered with status ${response.status}. ${reason}`.trim());
}

/** Push services are public hosts, so an address inside the home network is refused. */
export function addWebPush(session: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
  const url = new URL(sub.endpoint);
  if (url.protocol !== 'https:' || !url.hostname.includes('.') || /^[\d.]+$|^\[/.test(url.hostname)) throw new Error('Not a push service address.');
  save(session, 'web', sub.endpoint, JSON.stringify(sub));
}
export const addFcm = (session: string, token: string) => save(session, 'fcm', `fcm:${token}`, token);
function save(session: string, kind: Row['kind'], endpoint: string, body: string) {
  exec(`INSERT INTO push_subscriptions (endpoint, body, kind, session_id) VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET body = excluded.body, kind = excluded.kind, session_id = excluded.session_id`, endpoint, body, kind, session);
  // What still has to be sent to this device goes to its new address.
  exec('UPDATE unsent_notifications SET endpoint = ? WHERE endpoint IN (SELECT endpoint FROM push_subscriptions WHERE session_id = ? AND endpoint != ?)', endpoint, session, endpoint);
  exec('DELETE FROM push_subscriptions WHERE session_id = ? AND endpoint != ?', session, endpoint);
}
export const canNotify = () => !!get('SELECT 1 FROM push_subscriptions LIMIT 1');
export const removePush = (session: string, endpoint: string) => exec('DELETE FROM push_subscriptions WHERE session_id = ? OR endpoint = ?', session, endpoint);

/** An open stream does not prove that someone is there: people walk away from a screen, and a lost connection stays open for minutes. */
const inUseUntil = (device: string | null) => (device && watchingDevices().has(device) ? lastUsed(device) + config.inUseMs : 0);

/** Seconds between tries when a push service or the connection of the server fails. The last one repeats, for a day in total. */
const PAUSES = [15, 60, 300, 900, 1800, 3600];
const DAY = 86_400_000;

/**
 * Tells every device in its own language, or only those of one person. While someone uses the app on one of them, the others wait a few seconds, and that device
 * itself waits until it is not used any more. Nobody is told what they have already seen.
 */
export function notify(make: () => Payload, person = '', /** Waits this long for something else to be ready, or until hurry() is called. */ holdMs = 0) {
  const at = Date.now();
  const busy = [...watchingDevices()].some((d) => inUseUntil(d) > at);
  for (const { endpoint, session_id, language } of all<Row & { language: string | null }>('SELECT p.*, s.language FROM push_subscriptions p LEFT JOIN sessions s ON s.id = p.session_id')) {
    if (session_id && !isSignedIn(session_id)) continue;
    if (person && session_id && !isFor(person, session_id)) continue;
    const message = inLanguage(language, make);
    const body = JSON.stringify({ ...message, body: message.body.slice(0, 300) });
    exec('INSERT INTO unsent_notifications (endpoint, message, next_at, created_at) VALUES (?, ?, ?, ?)', endpoint, body, at + Math.max(holdMs, busy ? config.notifyDelayMs : 0), at);
  }
  void deliver();
}

/** What a notification about this conversation waited for is ready. */
export function hurry(conversationId: string) {
  const at = Date.now(), busy = [...watchingDevices()].some((d) => inUseUntil(d) > at);
  exec(`UPDATE unsent_notifications SET next_at = min(next_at, ?) WHERE tries = 0 AND json_extract(message, '$.conversationId') = ?`, at + (busy ? config.notifyDelayMs : 0), conversationId);
  void deliver();
}

function stillNews({ kind, conversationId }: Payload) {
  if (!conversationId || kind === 'notice') return true;
  if (kind === 'answer') return !!getConversation(conversationId)?.unread;
  return !!get(`SELECT 1 FROM approvals WHERE conversation_id = ? AND status = 'pending'`, conversationId);
}

type Unsent = Row & { id: number; message: string; tries: number; created_at: number };
const state = perSpace(() => ({ sending: new Set<number>(), timer: undefined as ReturnType<typeof setTimeout> | undefined }));
/** Sends what is due. What fails is kept in the database, so it also survives a restart. */
export async function deliver() {
  const own = state();
  const { sending } = own;
  const drop = (id: number) => exec('DELETE FROM unsent_notifications WHERE id = ?', id);
  const later = (id: number, at: number) => exec('UPDATE unsent_notifications SET next_at = ? WHERE id = ?', at, id);
  const due = all<Unsent>(
    'SELECT u.*, p.body, p.kind, p.session_id FROM unsent_notifications u JOIN push_subscriptions p ON p.endpoint = u.endpoint WHERE u.next_at <= ? ORDER BY u.id', Date.now(),
  ).filter((u) => !sending.has(u.id));
  await Promise.all(due.map(async (row) => {
    const payload = JSON.parse(row.message) as Payload;
    if (Date.now() - row.created_at > DAY || !stillNews(payload)) return drop(row.id);
    const until = inUseUntil(row.session_id);
    if (until > Date.now()) return later(row.id, until);
    sending.add(row.id);
    try {
      await (row.kind === 'fcm' ? sendFcm : sendWeb)(row, payload);
      drop(row.id);
    } catch (error) {
      if (error instanceof Gone) return exec('DELETE FROM push_subscriptions WHERE endpoint = ?', row.endpoint);
      console.error('Push failed, trying again later:', (error as Error).message);
      exec('UPDATE unsent_notifications SET tries = tries + 1 WHERE id = ?', row.id);
      later(row.id, Date.now() + PAUSES[Math.min(row.tries, PAUSES.length - 1)] * config.retryUnitMs);
    } finally { sending.delete(row.id); }
  }));
  const next = all<{ id: number; next_at: number }>('SELECT id, next_at FROM unsent_notifications ORDER BY next_at').find((u) => !sending.has(u.id));
  clearTimeout(own.timer);
  if (next) own.timer = setTimeout(() => void deliver(), Math.min(Math.max(50, next.next_at - Date.now()), 3_600_000)).unref();
}

/** Sends one to this device, also when the app is open, and says what went wrong. */
export async function testPush(session: string, waitMs: number) {
  const row = get<Row & { language: string | null }>('SELECT p.*, s.language FROM push_subscriptions p LEFT JOIN sessions s ON s.id = p.session_id WHERE p.session_id = ?', session);
  if (!row) throw new Error('Notifications are not turned on for this device.');
  await new Promise((r) => setTimeout(r, waitMs));
  try {
    await (row.kind === 'fcm' ? sendFcm : sendWeb)(row, inLanguage(row.language, () => ({ title: say('Notifications work'), body: say('This is how you will hear from me.'), conversationId: '', kind: 'notice' as const })));
  } catch (error) {
    if (error instanceof Gone) exec('DELETE FROM push_subscriptions WHERE endpoint = ?', row.endpoint);
    throw error;
  }
}
