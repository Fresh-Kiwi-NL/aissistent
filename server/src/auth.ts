import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { accountOf, accountsDb, checkPassword, cleanEmail, hash, label, organizationAt, organizationOf, recordSignIn, reopen, type Account, type Organization } from './accounts.ts';
import { config } from './config.ts';
import { all, exec, get, kv, now, OWNER, primary } from './db.ts';
import { inSpace, space, spaceOf, type Space } from './space.ts';

/** Kept with the account of whoever runs the server, because it is about everyone who signs in. */
const shared = { get: (key: string) => inSpace(primary, () => kv.get(key)), set: (key: string, value: string) => inSpace(primary, () => kv.set(key, value)) };

export function initAuth() {
  if (config.password.length < 12) {
    console.error('Set ASSISTANT_PASSWORD to a password of at least 12 characters. The server does not start without it.');
    process.exit(1);
  }
  // Changing the password signs every device of that account out.
  const saved = shared.get('passwordFingerprint') ?? '';
  const [salt, key] = saved.split(':');
  // Earlier versions kept a plain hash, which someone with a copy of the database could guess the password from quickly.
  const plain = saved === hash(`password:${config.password}`);
  if (key && fingerprint(salt) === saved) return;
  if (!plain) inSpace(primary, signOutEverywhere);
  shared.set('passwordFingerprint', fingerprint(randomBytes(16).toString('base64')));
}
/** To see whether the password changed. Slow to guess from, like the passwords of everyone else. */
const fingerprint = (salt: string) => `${salt}:${scryptSync(config.password.normalize('NFKC'), Buffer.from(salt, 'base64'), 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }).toString('base64')}`;

const waiting = new Map<string, { tail: Promise<unknown>; count: number }>();
/** Attempts going on now from everywhere, because an address can be made up. */
let guesses = 0;
/** Where someone signed in before. */
const addresses = () => JSON.parse(shared.get('knownAddresses') ?? '[]') as string[];
const knownFrom = (address: string) => addresses().includes(hash(address));
const remember = (address: string) => shared.set('knownAddresses', JSON.stringify([hash(address), ...addresses().filter((k) => k !== hash(address))].slice(0, 500)));
/** Where this account signed in before. That someone else did so from there says nothing. */
const accountFrom = (account: Account, address: string) => `${account.id} ${placeOf(address)}`;
/** Attempts from one address are handled one at a time and a wrong one costs a second, which makes guessing hopeless. */
async function guarded<T>(from: string, check: () => Promise<T | null>): Promise<T | 'busy' | null> {
  const address = placeOf(from);
  const line = waiting.get(address) ?? { tail: Promise.resolve(), count: 0 };
  // Someone who tries many passwords at once does not keep out the user, who signed in from there before.
  if (line.count >= 5 || (guesses >= 20 && !knownFrom(address))) return 'busy';
  waiting.set(address, line);
  line.count++;
  guesses++;
  const attempt = line.tail.then(async () => {
    const found = await check();
    if (found === null) await new Promise((r) => setTimeout(r, 1000));
    return found;
  });
  line.tail = attempt.catch(() => {}).then(() => { guesses--; if (!--line.count) waiting.delete(address); });
  const found = await attempt;
  if (found !== null) remember(address);
  return found;
}
/** Wrong passwords per account, from anywhere. Someone with many addresses gets no further than someone with one. */
const wrong = new Map<string, { at: number; from: string }[]>();
const HOUR = 3_600_000;
/** From one place fewer, so that one place cannot use up what there is for everyone. */
const MOST = { place: 10, all: 50 };
/** Of a long address the first half says whose it is. Zeros can be left out of it, which "::" stands for. */
function placeOf(address: string) {
  if (address.includes('.') || !address.includes(':')) return address;
  const [start, end] = address.toLowerCase().split('::').map((half) => half.split(':').filter(Boolean));
  const parts = end ? [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : start;
  return parts.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':');
}
/** Whether another attempt is refused. Otherwise it counts, before the password is checked, because that takes a moment in which more attempts come in. */
function tooOften(who: string, address: string) {
  const recent = (wrong.get(who) ?? []).filter((w) => w.at > Date.now() - HOUR), from = placeOf(address);
  if (recent.length >= MOST.all || recent.filter((w) => w.from === from).length >= MOST.place) return undefined;
  const attempt = { at: Date.now(), from };
  if (wrong.size > 10_000) wrong.delete(wrong.keys().next().value!);
  wrong.set(who, [...recent, attempt]);
  return attempt;
}
const LOCKED = () => new HTTPException(429, { message: 'Too many wrong passwords. Wait an hour, or ask who manages your organization for a new link.' });

/** For the log: the address as people know it, without the way in which an IPv4 address is written as an IPv6 one. */
const plainly = (address: string) => address.replace(/^::ffff:(?=.*\.)/i, '').slice(0, 60);
const noteFor = (account: Account, action: 'wrong_password' | 'locked_out' | 'account_off', address: string) =>
  recordSignIn(account.org_id, label(account), action, plainly(address), account.id, action === 'locked_out' ? 1 : undefined);
/** An address that nobody has. What was typed is only kept when it is an email address, because it can also be a password in the wrong field. */
function noteUnknown(typed: string, orgId: string, address: string) {
  let who = '';
  try { who = cleanEmail(typed); } catch { /* something else */ }
  recordSignIn(orgId || accountOf(OWNER)!.org_id, who, 'unknown_address', plainly(address), '');
}

/** Whether this is the password of the server. Every guess at it counts for the owner, also without an address or with one that nobody has. */
function asOwner(isOwners: boolean, address: string): 'yes' | 'no' | 'locked' {
  const owner = accountOf(OWNER)!, attempt = tooOften(OWNER, address);
  if (!attempt && !knownFrom(accountFrom(owner, address))) return 'locked';
  if (!isOwners) return 'no';
  wrong.set(OWNER, (wrong.get(OWNER) ?? []).filter((w) => w !== attempt));
  remember(accountFrom(owner, address));
  return 'yes';
}

/** The password is right, but it does not let them in: the organization has its own sign-in service, or the account is off. */
type Refusal = { service?: Organization; off?: true };
/** Who signs in with this password. Several answers when the same person is in more than one organization. */
export const login = (input: { email: string; password: string; organization: string }, address: string) => guarded(address, async (): Promise<Account[] | Refusal | null> => {
  const isOwners = timingSafeEqual(Buffer.from(hash(input.password)), Buffer.from(hash(config.password)));
  // Whoever runs the server always gets in with the password of the server, whatever else is set.
  if (!input.email) {
    const answer = asOwner(isOwners, address);
    if (answer !== 'yes') noteFor(accountOf(OWNER)!, answer === 'locked' ? 'locked_out' : 'wrong_password', address);
    if (answer === 'locked') throw LOCKED();
    return answer === 'yes' ? [accountOf(OWNER)!] : null;
  }
  const orgId = input.organization ? organizationAt(input.organization)?.id ?? '' : '';
  const candidates = accountsDb.all<Account>(`SELECT * FROM accounts WHERE email = ? AND state IN ('active', 'off') AND (? = '' OR org_id = ?)`, input.email.trim().toLowerCase(), input.organization, orgId);
  // An owner who never filled in an address may type one anyway. That it is locked is not said, or the answer would tell that nobody has this address.
  if (!candidates.length && !accountOf(OWNER)!.email && asOwner(isOwners, address) === 'yes') return [accountOf(OWNER)!];
  // Counts as well, or the answer would tell which addresses have an account.
  if (!candidates.length) { noteUnknown(input.email, orgId, address); if (!tooOften(`? ${hash(input.email.trim().toLowerCase())}`, address)) throw LOCKED(); await checkPassword(input.password, null); return null; }
  const found: Account[] = [];
  const failed: (() => void)[] = [];
  let refusal: Refusal | null = null, locked = false;
  for (const account of candidates.slice(0, 20)) {
    const attempt = tooOften(account.id, address);
    if (!attempt && !knownFrom(accountFrom(account, address))) { locked = true; failed.push(() => noteFor(account, 'locked_out', address)); continue; }
    const { required, enabled } = JSON.parse(organizationOf(account.org_id).sso) as { required?: boolean; enabled?: boolean };
    const right = account.id === OWNER ? isOwners : await checkPassword(input.password, account.password);
    if (!right) { failed.push(() => noteFor(account, 'wrong_password', address)); continue; }
    wrong.set(account.id, wrong.get(account.id)!.filter((w) => w !== attempt));
    if (account.state === 'off') { refusal ??= { off: true }; noteFor(account, 'account_off', address); continue; }
    // Owners keep their password, or a mistake in the settings would lock everyone out.
    if (required && enabled && account.role !== 'owner') { refusal = { service: organizationOf(account.org_id) }; continue; }
    remember(accountFrom(account, address));
    found.push(account);
  }
  // Someone in two organizations has two passwords, and the right one for one is no attempt at the other.
  if (!found.length && !refusal) for (const noteIt of failed) noteIt();
  if (locked && !found.length && !refusal) throw LOCKED();
  return found.length ? found : refusal;
});
/** Someone whom the sign-in service knows, but who does not get in here. */
export const noteRefused = (orgId: string, who: string, address: string) => recordSignIn(orgId, who, 'sso_refused', plainly(address), '');
/** The same brake for the links with which people choose a password. */
export const throttled = guarded;

/** A session that ended is cleared away, so its device gets no notifications any more either. */
setInterval(() => {
  for (const row of accountsDb.all<TokenRow & { token_hash: string }>('SELECT * FROM tokens WHERE expires_at < ?', now())) {
    const target = spaceOf(row.account_id);
    if (target) inSpace(target, () => { const old = get<SessionRow>('SELECT * FROM sessions WHERE token_hash = ?', row.token_hash); if (old) signOut(old.id); });
    accountsDb.exec('DELETE FROM tokens WHERE token_hash = ?', row.token_hash);
  }
}, 600_000).unref();
/** From now on everyone but the owners has to come in through the sign-in service, so sessions with a password do not go on forever. */
export const endPasswordSessions = (orgId: string, days: number) => accountsDb.exec(`UPDATE tokens SET expires_at = ? WHERE expires_at IS NULL AND account_id IN (SELECT id FROM accounts WHERE org_id = ? AND role != 'owner')`, new Date(Date.now() + days * 24 * HOUR).toISOString(), orgId);

/** Signs a device in from an address. "days" is for organizations where the sign-in service has to agree again every so often. */
export function newSession(account: Account, device: string, from: string, days?: number) {
  let target: Space | undefined;
  try { target = reopen(account); } catch (e) { console.error(`The space of account ${account.id} did not open:`, (e as Error).message); }
  if (!target) throw new HTTPException(503, { message: 'Your files could not be opened. Ask who runs this server to look at its log.' });
  const token = randomBytes(32).toString('base64url');
  accountsDb.exec('INSERT INTO tokens (token_hash, account_id, expires_at) VALUES (?, ?, ?)', hash(token), account.id, days ? new Date(Date.now() + days * 24 * HOUR).toISOString() : null);
  inSpace(target, () => exec('INSERT INTO sessions (token_hash, id, device, created_at, last_seen) VALUES (?, ?, ?, ?, ?)', hash(token), randomBytes(8).toString('hex'), device.slice(0, 200), now(), now()));
  const name = device.replace(/[<>\s]+/g, ' ').trim().slice(0, 200);
  recordSignIn(account.org_id, label(account), 'signed_in', name ? `${plainly(from)} (${name})` : plainly(from), account.id);
  return token;
}

type SessionRow = { token_hash: string; id: string; device: string; created_at: string; last_seen: string | null; person: string; language: string | null };
/** When each device last asked for something. Kept in memory, and in the database about once an hour. */
const seen = new Map<string, number>();
export const lastSeen = (sessionId: string) => seen.get(sessionId) ?? 0;

/** When someone last did something on each device. An app that loads by itself does not count. */
const used = new Map<string, number>();
export const lastUsed = (sessionId: string) => used.get(sessionId) ?? 0;
export const markUsed = (sessionId: string) => { used.set(sessionId, Date.now()); };

type TokenRow = { account_id: string; expires_at: string | null };
const tokenOf = (tokenHash: string) => accountsDb.get<TokenRow>('SELECT * FROM tokens WHERE token_hash = ?', tokenHash);
const expired = (row?: TokenRow) => !!row?.expires_at && row.expires_at < now();
/** The device that a token belongs to, and the space it gives access to. */
export function sessionOf(token: string): { device: string; space: Space } | undefined {
  const known = tokenOf(hash(token));
  // Devices from before there were accounts are not in the list. They belong to whoever runs the server.
  const id = known?.account_id ?? OWNER;
  const target = spaceOf(id);
  if (!target || expired(known) || accountOf(id)?.state !== 'active') return undefined;
  const device = inSpace(target, () => deviceOf(token));
  return device ? { device, space: target } : undefined;
}
function deviceOf(token: string): string | undefined {
  const row = get<SessionRow>('SELECT * FROM sessions WHERE token_hash = ?', hash(token));
  if (!row) return undefined;
  seen.set(row.id, Date.now());
  if (Date.now() - Date.parse(row.last_seen ?? row.created_at) > 3_600_000) exec('UPDATE sessions SET last_seen = ? WHERE id = ?', now(), row.id);
  return row.id;
}
/** Who uses a device, when that was filled in. */
export const personOf = (sessionId: string) => get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sessionId)?.person ?? '';
/** The names that were filled in on the devices. */
export const people = () => all<{ person: string }>(`SELECT DISTINCT person FROM sessions WHERE person != '' ORDER BY person`).map((s) => s.person);
/** Whether something for this person belongs on this device. A device without a name gets everything, and so does everyone when that person has no device any more. */
export const isFor = (person: string, device: string) => { const mine = personOf(device); return !person || !mine || mine === person || !people().includes(person); };
const languages = new Map<string, string>();
export function setLanguage(sessionId: string, language: string) {
  if (languages.get(sessionId) === language) return;
  languages.set(sessionId, language);
  exec('UPDATE sessions SET language = ? WHERE id = ?', language, sessionId);
}
export const setPerson = (sessionId: string, person: string) => exec('UPDATE sessions SET person = ? WHERE id = ?', person, sessionId).changes > 0;
export const isSignedIn = (sessionId: string) => {
  const row = get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sessionId);
  return !!row && !expired(tokenOf(row.token_hash)) && accountOf(space().id)?.state === 'active';
};

export const listDevices = (current: string) => all<SessionRow & { push: string | null }>(
  'SELECT s.*, (SELECT kind FROM push_subscriptions p WHERE p.session_id = s.id LIMIT 1) AS push FROM sessions s ORDER BY coalesce(last_seen, created_at) DESC',
).map((s) => ({
  id: s.id, name: s.device, person: s.person, current: s.id === current, createdAt: s.created_at, push: s.push,
  lastSeenAt: lastSeen(s.id) ? new Date(lastSeen(s.id)).toISOString() : s.last_seen ?? s.created_at,
}));

export function signOut(sessionId: string) {
  exec('DELETE FROM push_subscriptions WHERE session_id = ?', sessionId);
  const row = get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sessionId);
  if (row) accountsDb.exec('DELETE FROM tokens WHERE token_hash = ?', row.token_hash);
  return exec('DELETE FROM sessions WHERE id = ?', sessionId).changes > 0;
}
/** Of this account, except the device that asks for it. */
export function signOutOthers(device: string) { for (const { id } of all<SessionRow>('SELECT * FROM sessions WHERE id != ?', device)) signOut(id); }
/** Of this account. */
export function signOutEverywhere() {
  exec('DELETE FROM push_subscriptions');
  exec('DELETE FROM sessions');
  accountsDb.exec('DELETE FROM tokens WHERE account_id = ?', space().id);
}
