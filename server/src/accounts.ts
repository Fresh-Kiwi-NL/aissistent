import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { config } from './config.ts';
import { needed, newFolder, now, openDatabase, OWNER } from './db.ts';
import { publish } from './events.ts';
import { removeFolder, removeFolderNow } from './folders.ts';
import { BUILT_IN, isPermission, SIGN_INS, type Permission } from './permissions.ts';
import { addSpace, dropSpace, inSpace, space, spaceOf } from './space.ts';

/**
 * Who may use this server. This database only has organizations, people, roles and how they sign in.
 * What someone does with the assistant is in their own space, which nobody else in the organization can open.
 */
const steps = [
  `CREATE TABLE organizations (
     id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, look TEXT NOT NULL DEFAULT '{}', rules TEXT NOT NULL DEFAULT '{}',
     sso TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
   CREATE TABLE pictures (org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE, mime TEXT NOT NULL, content BLOB NOT NULL, mark TEXT NOT NULL);
   CREATE TABLE roles (
     id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, name TEXT NOT NULL, permissions TEXT NOT NULL);
   CREATE TABLE accounts (
     id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, email TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
     password TEXT, subject TEXT, folder TEXT NOT NULL, state TEXT NOT NULL, payer TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE UNIQUE INDEX accounts_email ON accounts(org_id, email) WHERE email != '';
   CREATE UNIQUE INDEX accounts_subject ON accounts(org_id, subject);
   CREATE TABLE links (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, made_by TEXT NOT NULL DEFAULT '', expires_at TEXT NOT NULL);
   CREATE TABLE tokens (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at TEXT);
   CREATE TABLE sso_attempts (
     state TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, body TEXT NOT NULL, code_hash TEXT UNIQUE, account_id TEXT, created_at TEXT NOT NULL);
   -- What everyone used, also of people who were removed: somebody pays for it. "payer" stays the same for someone who is removed and invited again.
   CREATE TABLE used (
     org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, payer TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, source TEXT NOT NULL,
     input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL, written INTEGER NOT NULL, cost REAL NOT NULL, pictures INTEGER NOT NULL, seconds REAL NOT NULL,
     PRIMARY KEY (org_id, payer, day, model, source));
   CREATE TABLE leavers (org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, email_hash TEXT NOT NULL, payer TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (org_id, email_hash));
   -- Short names from before, so that the addresses people kept still work.
   CREATE TABLE old_slugs (slug TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE);
   CREATE TABLE log (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, at TEXT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL, about TEXT NOT NULL);`,
  // What an organization gives to the assistant of everyone in it. See shared.ts.
  `CREATE TABLE shared_pages (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, title TEXT NOT NULL, text TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE TABLE shared_skills (
     org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL, instructions TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (org_id, name));
   CREATE TABLE shared_tasks (
     id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, title TEXT NOT NULL, instructions TEXT NOT NULL, cron TEXT, run_at TEXT, auto INTEGER NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE shared_routines (
     id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, title TEXT NOT NULL, instructions TEXT NOT NULL, keep_sound INTEGER NOT NULL, targets TEXT NOT NULL, created_at TEXT NOT NULL);`,
];
const db = needed(path.join(path.dirname(config.dbPath), 'accounts.db'), steps);
export const accountsDb = {
  all: <T>(sql: string, ...params: SQLInputValue[]) => db.prepare(sql).all(...params) as T[],
  get: <T>(sql: string, ...params: SQLInputValue[]) => db.prepare(sql).get(...params) as T | undefined,
  exec: (sql: string, ...params: SQLInputValue[]) => db.prepare(sql).run(...params),
};
const { all, get, exec } = accountsDb;

export type Organization = { id: string; slug: string; name: string; look: string; rules: string; sso: string; created_at: string };
export type Account = {
  id: string; org_id: string; email: string; name: string; role: string; password: string | null;
  /** Who this is at the sign-in service of the organization. */
  subject: string | null;
  /** The name of the folder with their files. Kept secret, because programs of others run in the same container. */
  folder: string; state: 'active' | 'invited' | 'off' | 'removed'; /** Under which their use is kept. */ payer: string; created_at: string;
};
export type Rules = { instructions: string; /** The models people may use. Empty for all. */ models: string[]; defaultModel: string; /** Dollars per person per month. 0 for no limit. */ monthly: number; /** Dollars per month for everyone together, from whoever runs the server. */ cap: number };

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export class Refused extends Error {}

if (!get('SELECT 1 FROM organizations')) {
  const id = randomUUID();
  exec('INSERT INTO organizations (id, slug, name, created_at) VALUES (?, ?, ?, ?)', id, 'home', 'Home', now());
  exec(`INSERT INTO accounts (id, org_id, email, name, role, folder, state, payer, created_at) VALUES (?, ?, '', '', 'owner', '', 'active', ?, ?)`, OWNER, id, OWNER, now());
}

const homeOf = (account: Account) => path.join(path.dirname(config.dbPath), 'accounts', account.id);
const workspaceOf = (account: Account) => path.join(config.spacesDir || path.join(path.dirname(config.workspace), 'spaces'), account.folder);
const opened = (account: Account) => {
  const [home, workspace] = [homeOf(account), workspaceOf(account)];
  const versions = path.join(home, 'versions');
  for (const folder of [versions, workspace]) mkdirSync(folder, { recursive: true });
  return addSpace({ id: account.id, db: openDatabase(path.join(home, 'assistant.db')), workspace, versions });
};
for (const account of all<Account>(`SELECT * FROM accounts WHERE state = 'active' AND id != ?`, OWNER)) {
  try { opened(account); } catch (e) { console.error(`The space of account ${account.id} did not open:`, (e as Error).message); }
}

export const accountOf = (id: string) => get<Account>('SELECT * FROM accounts WHERE id = ?', id);
export const organizationOf = (id: string) => get<Organization>('SELECT * FROM organizations WHERE id = ?', id)!;
export const organizations = () => all<Organization>('SELECT * FROM organizations ORDER BY rowid');
/** Also by a short name it had before. Nobody else can take that one, or they would get the people who still use it. */
export const organizationAt = (slug: string) => get<Organization>('SELECT * FROM organizations WHERE slug = ?1 OR id = (SELECT org_id FROM old_slugs WHERE slug = ?1)', slug.toLowerCase());
/** Whose space the code works in now. */
export const me = () => accountOf(space().id)!;
export const myOrganization = () => organizationOf(me().org_id);
/** The organization of whoever runs the server. */
export const isHome = (orgId: string) => accountOf(OWNER)!.org_id === orgId;

type RoleRow = { id: string; org_id: string; name: string; permissions: string };
export type Role = { id: string; name: string; permissions: readonly Permission[]; builtIn: boolean };
export function rolesOf(orgId: string): Role[] {
  // The network of the server belongs to who runs it. Other organizations never get to it.
  const fits = (p: Permission) => p !== 'local' || isHome(orgId);
  return [
    ...Object.entries(BUILT_IN).map(([id, r]) => ({ id, name: r.name, permissions: r.permissions.filter(fits), builtIn: true })),
    ...all<RoleRow>('SELECT * FROM roles WHERE org_id = ? ORDER BY name', orgId).map((r) => ({ id: r.id, name: r.name, permissions: (JSON.parse(r.permissions) as unknown[]).filter(isPermission).filter(fits), builtIn: false })),
  ];
}
export const roleOf = (account: Account) => rolesOf(account.org_id).find((r) => r.id === account.role) ?? { id: 'guest', name: 'Guest', permissions: [], builtIn: true };
export const allowed = (account: Account, permission: Permission) => account.state === 'active' && roleOf(account).permissions.includes(permission);
/** Whether the person in whose space this runs may do this. */
export const can = (permission: Permission) => { const account = accountOf(space().id); return !!account && allowed(account, permission); };

export const MASCOTS = ['kiwi', 'cat', 'robot', 'drop', 'letter', 'picture'] as const;
export type Look = {
  /** What the assistant is called here. Empty for its own name. */
  assistantName: string;
  /** Two colours like #1a2b3c. Empty for those of the app. */
  color: string; second: string;
  mascot: (typeof MASCOTS)[number];
};
export const lookOf = (organization: Organization): Look => ({ assistantName: '', color: '', second: '', mascot: 'kiwi', ...JSON.parse(organization.look) as Partial<Look> });
/** A mark of the uploaded picture, so that apps can keep it until it changes. */
export const pictureMark = (orgId: string) => get<{ mark: string }>('SELECT mark FROM pictures WHERE org_id = ?', orgId)?.mark ?? '';
export const publicLook = (organization: Organization) => ({ ...lookOf(organization), picture: pictureMark(organization.id) });

export const rulesOf = (organization: Organization): Rules => ({ instructions: '', models: [], defaultModel: '', monthly: 0, cap: 0, ...JSON.parse(organization.rules) as Partial<Rules> });
export const myRules = () => rulesOf(myOrganization());

export const members = (orgId: string) => all<Account>(`SELECT * FROM accounts WHERE org_id = ? AND state != 'removed' ORDER BY rowid`, orgId);
export const owners = (orgId: string) => members(orgId).filter((m) => m.role === 'owner' && m.state === 'active');
export const manyAccounts = () => get<{ n: number }>(`SELECT count(*) AS n FROM accounts WHERE state != 'removed'`)!.n > 1;

/** Tells the open apps of everyone in an organization, or of one person, to look at the settings again. */
export function announce(orgId: string, only?: string) {
  for (const { id } of members(orgId)) {
    const target = (!only || only === id) && spaceOf(id);
    if (target) inSpace(target, () => publish({ type: 'settings' }));
  }
}

/** What happened in the organization, for who manages it. Never what someone does with the assistant. */
export function record(orgId: string, who: string, action: string, about = '') {
  exec('INSERT INTO log (org_id, at, who, action, about) VALUES (?, ?, ?, ?, ?)', orgId, now(), who, action, about);
  exec('DELETE FROM log WHERE at < ?', new Date(Date.now() - 365 * 86_400_000).toISOString());
}
const recent = new Map<string, { since: number; count: number }>();
/** Notes a sign-in, or an attempt. Someone outside can cause these, so of each kind it keeps at most a number an hour for one account, or for everyone without one. */
export function recordSignIn(orgId: string, who: string, action: (typeof SIGN_INS)[number], from: string, accountId: string, most = 60) {
  const key = `${orgId} ${action} ${accountId}`, last = recent.get(key);
  const count = last && last.since > Date.now() - 3_600_000 ? last : { since: Date.now(), count: 0 };
  recent.set(key, count);
  if (++count.count <= most) record(orgId, who, action, from);
}
/** For when it could not be opened at the start of the server, and that was solved since. */
export const reopen = (account: Account) => { if (!spaceOf(account.id) && account.state === 'active') activate(account); return spaceOf(account.id); };
export const label = (account: Account) => account.name || account.email || 'Owner';

// ---- Passwords

const derive = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) => {
  scrypt(password.normalize('NFKC'), salt, 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key)));
});
export async function hashPassword(password: string) {
  if (password.length < 12) throw new Error('Use a password of at least 12 characters.');
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`;
}
const NOBODY = `${randomBytes(16).toString('base64')}:${randomBytes(32).toString('base64')}`;
/** Takes as long for an account that does not exist. */
export async function checkPassword(password: string, saved: string | null) {
  const [salt, key] = (saved ?? NOBODY).split(':').map((x) => Buffer.from(x, 'base64'));
  return timingSafeEqual(await derive(password, salt), key) && !!saved;
}

// ---- People

export const cleanEmail = (value: string) => {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) || email.length > 200) throw new Error('That is not an email address.');
  return email;
};
export const cleanName = (value: string) => value.replace(/[<>\s]+/g, ' ').trim().slice(0, 60);
export const byEmail = (orgId: string, email: string) => get<Account>(`SELECT * FROM accounts WHERE org_id = ? AND email = ? AND email != ''`, orgId, email);

export function addAccount(orgId: string, input: { email: string; name: string; role: string }): Account {
  if (byEmail(orgId, input.email)) throw new Error('Someone with this email address is already in the organization.');
  const id = randomUUID();
  // Someone who comes back goes on with what they already used this month.
  exec('DELETE FROM leavers WHERE at < ?', new Date(Date.now() - 40 * DAY).toISOString());
  const payer = get<{ payer: string }>('SELECT payer FROM leavers WHERE org_id = ? AND email_hash = ?', orgId, hash(input.email))?.payer ?? id;
  exec(`INSERT INTO accounts (id, org_id, email, name, role, folder, state, payer, created_at) VALUES (?, ?, ?, ?, ?, ?, 'invited', ?, ?)`,
    id, orgId, input.email, input.name, input.role, newFolder(), payer, now());
  return accountOf(id)!;
}

const DAY = 86_400_000;
/** A link with which someone chooses a password: a new colleague, or who forgot theirs. An earlier one stops working. */
export function newLink(account: Account, by = '') {
  const token = randomBytes(24).toString('base64url');
  exec('DELETE FROM links WHERE account_id = ? OR expires_at < ?', account.id, now());
  exec('INSERT INTO links (token_hash, account_id, made_by, expires_at) VALUES (?, ?, ?, ?)', hash(token), account.id, by, new Date(Date.now() + 7 * DAY).toISOString());
  return token;
}
export const linkedAccount = (token: string) => get<Account>(`SELECT a.* FROM accounts a JOIN links l ON l.account_id = a.id WHERE l.token_hash = ? AND l.expires_at > ? AND a.state IN ('active', 'invited')`, hash(token), now());
export const linkedBy = (token: string) => get<{ made_by: string }>('SELECT made_by FROM links WHERE token_hash = ?', hash(token))?.made_by ?? '';
export const useLink = (token: string) => exec('DELETE FROM links WHERE token_hash = ?', hash(token));

let begin: () => void = () => {};
let end: () => void = () => {};
/** What has to start and stop with the space of an account, such as its tasks. */
export const onSpaces = (start: () => void, stop: () => void) => { begin = start; end = stop; };

/** Opens the space of an account, if it was not open yet. */
export function activate(account: Account) {
  exec(`UPDATE accounts SET state = 'active' WHERE id = ?`, account.id);
  if (!spaceOf(account.id)) opened(account);
  inSpace(spaceOf(account.id)!, begin);
  return accountOf(account.id)!;
}
/** Everything stops at once and all their devices are signed out. What they had stays, until they are removed. */
export function deactivate(account: Account) {
  exec(`UPDATE accounts SET state = 'off' WHERE id = ?`, account.id);
  exec('DELETE FROM links WHERE account_id = ?', account.id);
  exec('DELETE FROM tokens WHERE account_id = ?', account.id);
  const target = spaceOf(account.id);
  if (target) inSpace(target, end);
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Deletes an account with everything the assistant kept for it. */
export async function removeAccount(account: Account) {
  if (account.id === OWNER) throw new Refused('The account of whoever runs the server cannot be removed.');
  deactivate(account);
  if (account.email) exec('INSERT OR REPLACE INTO leavers (org_id, email_hash, payer, at) VALUES (?, ?, ?, ?)', account.org_id, hash(account.email), account.payer, now());
  // It stays known until its files are gone, so that a restart halfway finishes the job.
  exec(`UPDATE accounts SET state = 'removed', email = '', subject = NULL WHERE id = ?`, account.id);
  const target = spaceOf(account.id);
  if (target) await pause(1500); // work that was stopped a moment ago still writes down that it was
  try { release(account); for (const folder of foldersOf(account)) await removeFolder(folder); forget(account); } catch (e) { leftBehind(account, e); }
}
const leftBehind = (account: Account, e: unknown) => console.error(`The files of account ${account.id} could not all be deleted. The next start tries again:`, (e as NodeJS.ErrnoException).code ?? e);
const foldersOf = (account: Account) => [homeOf(account), workspaceOf(account)];
function release(account: Account) {
  const target = spaceOf(account.id);
  dropSpace(account.id);
  try { target?.db.close(); } catch { /* it was closed */ }
}
const forget = (account: Account) => exec('DELETE FROM accounts WHERE id = ?', account.id);
for (const account of all<Account>(`SELECT * FROM accounts WHERE state = 'removed'`)) {
  try { foldersOf(account).forEach(removeFolderNow); forget(account); } catch (e) { leftBehind(account, e); }
}
export async function removeOrganization(organization: Organization) {
  if (isHome(organization.id)) throw new Refused('The organization of whoever runs the server cannot be removed.');
  await Promise.all(members(organization.id).map(removeAccount));
  // An account of which files are left has to stay known, or nobody would ever delete those.
  exec(`UPDATE accounts SET org_id = ? WHERE org_id = ? AND state = 'removed'`, accountOf(OWNER)!.org_id, organization.id);
  exec('DELETE FROM organizations WHERE id = ?', organization.id);
}
