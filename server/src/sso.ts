import { randomBytes } from 'node:crypto';
import * as oidc from 'openid-client';
import { accountOf, accountsDb, activate, addAccount, byEmail, cleanEmail, cleanName, hash, label, organizationOf, owners, record, rolesOf, type Account, type Organization } from './accounts.ts';
import { endPasswordSessions, noteRefused } from './auth.ts';
import { now, OWNER } from './db.ts';
import { outward } from './web.ts';

/**
 * Signing in with the service that an organization already has, such as Microsoft Entra ID, Google Workspace,
 * Okta or Keycloak, over OpenID Connect. This server only gets to know who someone is, never their password.
 */
export type Sso = {
  enabled: boolean; issuer: string; clientId: string; clientSecret: string;
  /** The text on the button. */
  label: string;
  /** Who gets an account by signing in for the first time: people with an email address at one of these domains. */
  autoCreate: boolean; domains: string[]; defaultRole: string;
  /** Groups at the service that decide the role here. The first one that fits counts. */
  groupClaim: string; groups: { group: string; role: string }[];
  /** Only owners can still use a password. */
  required: boolean;
  /** Who saved this. The account of whoever runs the server only trusts settings of its own. */
  savedBy: string;
  /** They may connect to services in the network of the server. */
  local: boolean;
};
const EMPTY: Sso = { enabled: false, issuer: '', clientId: '', clientSecret: '', label: '', autoCreate: false, domains: [], defaultRole: 'member', groupClaim: 'groups', groups: [], required: false, savedBy: '', local: false };
export const ssoOf = (organization: Organization): Sso => ({ ...EMPTY, ...JSON.parse(organization.sso) as Partial<Sso> });
export const works = (sso: Sso) => sso.enabled && !!sso.issuer && !!sso.clientId;
/** Someone who left the organization loses access here at the latest after this many days. */
export const DAYS = 30;
const PATH = '/api/v1/sso/callback';
export const callbackAt = (origin: string) => new URL(PATH, origin).href;

/** Asks the service how it works. Throws a reason that people can act on. */
export async function connect(sso: Pick<Sso, 'issuer' | 'clientId' | 'clientSecret'>, local: boolean) {
  const issuer = URL.canParse(sso.issuer) ? new URL(sso.issuer) : null;
  if (!issuer || !/^https?:$/.test(issuer.protocol) || (issuer.protocol === 'http:' && !local)) throw new Error('The address of the sign-in service must start with https://.');
  // These accept accounts of every company and of private persons, who could then call themselves anything.
  if (/^login\.microsoftonline\.com$/i.test(issuer.hostname) && /^\/(common|organizations|consumers)(\/|$)/i.test(issuer.pathname)) throw new Error('Use the address with the id of your own Microsoft tenant, not the one that is the same for everyone.');
  const send = outward(local) as unknown as oidc.CustomFetch;
  try {
    const found = await oidc.discovery(issuer, sso.clientId, sso.clientSecret || undefined, sso.clientSecret ? undefined : oidc.None(), {
      timeout: 10, [oidc.customFetch]: send, execute: issuer.protocol === 'http:' ? [oidc.allowInsecureRequests] : [],
    });
    found[oidc.customFetch] = send;
    return found;
  } catch (e) {
    console.error('The sign-in service did not answer:', (e as Error).message, (e as Error).cause ?? '');
    throw new Error('The sign-in service did not answer the way it should. Check its address.');
  }
}
const known = new Map<string, { settings: string; at: number; config: oidc.Configuration }>();
async function connected(organization: Organization, sso: Sso) {
  const settings = JSON.stringify([sso.issuer, sso.clientId, sso.clientSecret]);
  const kept = known.get(organization.id);
  if (kept?.settings === settings && Date.now() - kept.at < 3_600_000) return kept.config;
  const config = await connect(sso, sso.local);
  known.set(organization.id, { settings, at: Date.now(), config });
  return config;
}

type Attempt = { state: string; org_id: string; body: string; code_hash: string | null; account_id: string | null; created_at: string };
type Body = { verifier: string; nonce: string; redirect: string; device: string; key: string; error?: string };
const { get, exec } = accountsDb;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The address where someone signs in, and a key that only this app gets. Without that key the answer is worth nothing, also to someone who sends another person a link. */
export async function start(organization: Organization, origin: string, device: string) {
  const sso = ssoOf(organization);
  if (!works(sso)) throw new Error('This organization does not have single sign-on.');
  const config = await connected(organization, sso);
  exec('DELETE FROM sso_attempts WHERE created_at < ? OR state NOT IN (SELECT state FROM sso_attempts ORDER BY created_at DESC LIMIT 10000)', ago(15));
  const [state, nonce, verifier, key] = [oidc.randomState(), oidc.randomNonce(), oidc.randomPKCECodeVerifier(), randomBytes(24).toString('base64url')];
  const body: Body = { verifier, nonce, redirect: callbackAt(origin), device: device.slice(0, 200), key: hash(key) };
  exec('INSERT INTO sso_attempts (state, org_id, body, created_at) VALUES (?, ?, ?, ?)', state, organization.id, JSON.stringify(body), now());
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: body.redirect, scope: 'openid email profile', state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
  });
  return { url: url.href, key };
}

/** The service sends the user back with an answer. What comes out is a code that works once, for a short time, together with the key. */
export async function answer(query: URLSearchParams, from: string) {
  const state = query.get('state') ?? '';
  const attempt = get<Attempt>('SELECT * FROM sso_attempts WHERE state = ? AND code_hash IS NULL AND created_at > ?', state, ago(15));
  if (!attempt) return '-';
  const code = randomBytes(24).toString('base64url');
  // Taken before the service is asked, so the same answer cannot be used twice.
  if (!exec('UPDATE sso_attempts SET code_hash = ?, created_at = ? WHERE state = ? AND code_hash IS NULL', hash(code), now(), state).changes) return '-';
  const body = JSON.parse(attempt.body) as Body;
  try {
    const organization = organizationOf(attempt.org_id), sso = ssoOf(organization);
    if (!works(sso)) throw new Refusal('This organization does not have single sign-on.');
    if (query.get('error')) throw new Refusal('The sign-in service did not let you in.');
    const config = await connected(organization, sso);
    const address = new URL(body.redirect);
    address.search = query.toString();
    const tokens = await oidc.authorizationCodeGrant(config, address, { pkceCodeVerifier: body.verifier, expectedNonce: body.nonce, expectedState: state, idTokenExpected: true });
    const claims: Record<string, unknown> = { ...tokens.claims() };
    const incomplete = !claims.email || (sso.groups.length && claims[sso.groupClaim] === undefined);
    if ((incomplete || claims.email_verified === undefined) && config.serverMetadata().userinfo_endpoint) {
      const more = await oidc.fetchUserInfo(config, tokens.access_token, String(claims.sub)).catch((e) => { if (incomplete) throw e; return {}; });
      for (const [name, value] of Object.entries(more)) claims[name] ??= value;
    }
    let account: Account;
    try { account = whoIs(organization, sso, claims); } catch (e) {
      if (e instanceof Refusal) noteRefused(organization.id, typeof claims.email === 'string' ? cleanName(claims.email) : '', from);
      throw e;
    }
    exec('UPDATE sso_attempts SET account_id = ?, created_at = ? WHERE state = ?', account.id, now(), state);
  } catch (e) {
    if (!(e instanceof Refusal)) console.error('Single sign-on failed:', (e as Error).message, (e as Error).cause ?? '');
    exec('UPDATE sso_attempts SET body = ? WHERE state = ?', JSON.stringify({ ...body, error: e instanceof Refusal ? e.message : 'Signing in did not work. Try it again, or ask who manages your organization.' }), state);
  }
  return code;
}
class Refusal extends Error {}

/**
 * Anyone can make a personal Google account with an address that is not theirs any more, such as one of a former employer.
 * Google only speaks for addresses of its own, and for those of an organization that uses Google, which it then names in "hd".
 */
export const speaksFor = (issuer: string, email: string, claims: Record<string, unknown>) =>
  new URL(issuer).hostname !== 'accounts.google.com' || !!claims.hd || email.endsWith('@gmail.com');

/** Finds or makes the account that belongs to someone at the service, and gives it the role that the service says. */
function whoIs(organization: Organization, sso: Sso, claims: Record<string, unknown>): Account {
  const subject = String(claims.sub);
  let email = '';
  try { email = cleanEmail(typeof claims.email === 'string' ? claims.email : ''); } catch { /* some services do not tell it */ }
  const sure = claims.email_verified !== false && claims.email_verified !== 'false';
  const name = typeof claims.name === 'string' ? cleanName(claims.name) : '';
  const values = [claims[sso.groupClaim]].flat().filter((g) => typeof g === 'string');
  // A service that says nothing about groups does not say that someone is in none. A mistake in a setting would then take everyone's role away.
  const told = claims[sso.groupClaim] !== undefined;
  const wanted = sso.groups.length && told ? sso.groups.find((g) => values.includes(g.group))?.role ?? sso.defaultRole : '';

  let account = get<Account>('SELECT * FROM accounts WHERE org_id = ? AND subject = ?', organization.id, subject);
  if (!account && email && !speaksFor(sso.issuer, email, claims)) throw new Refusal('This is a personal Google account. Use the one of your work.');
  if (!account && email && sure) {
    account = byEmail(organization.id, email);
    if (account?.subject) throw new Refusal('This email address already belongs to someone else at the sign-in service.');
  }
  if (account?.id === OWNER && sso.savedBy !== OWNER) throw new Refusal('The account of whoever runs the server signs in with its password.');
  if (!account) {
    if (!email) throw new Refusal('The sign-in service did not say what your email address is.');
    if (!sure) throw new Refusal('Confirm your email address at the sign-in service first.');
    if (!sso.autoCreate || !sso.domains.includes(email.split('@').at(-1)!)) throw new Refusal('You do not have an account here yet. Ask who manages your organization to invite you.');
    account = addAccount(organization.id, { email, name, role: wanted || sso.defaultRole });
    record(organization.id, label(account), 'joined', label(account));
  }
  if (account.state === 'off' || account.state === 'removed') throw new Refusal('Your account is turned off. Ask who manages your organization.');
  if (account.subject !== subject) exec('UPDATE accounts SET subject = ? WHERE id = ?', subject, account.id);
  if (!account.name && name) exec('UPDATE accounts SET name = ? WHERE id = ?', name, account.id);
  // There is always someone left who can repair the settings.
  const last = account.role === 'owner' && owners(organization.id).length < 2;
  if (wanted && wanted !== account.role && account.id !== OWNER && !last && rolesOf(organization.id).some((r) => r.id === wanted)) {
    exec('UPDATE accounts SET role = ? WHERE id = ?', wanted, account.id);
    record(organization.id, sso.label || 'SSO', 'role', `${label(account)} → ${rolesOf(organization.id).find((r) => r.id === wanted)!.name}`);
    if (account.role === 'owner' && sso.required) endPasswordSessions(organization.id, DAYS);
  }
  if (sso.groups.length && !told) record(organization.id, sso.label || 'SSO', 'no_groups', label(account));
  exec('DELETE FROM links WHERE account_id = ?', account.id);
  if (account.state === 'invited') { activate(account); record(organization.id, label(accountOf(account.id)!), 'joined', label(accountOf(account.id)!)); }
  return accountOf(account.id)!;
}

/** Trades the code for the account that signed in. */
export function finish(code: string, key: string): { account: Account; device: string } {
  const attempt = get<Attempt>('SELECT * FROM sso_attempts WHERE code_hash = ? AND created_at > ?', hash(code), ago(2));
  const body = attempt && JSON.parse(attempt.body) as Body;
  if (!body || body.key !== hash(key)) throw new Error('This sign-in took too long or was started on another device. Try it again.');
  exec('DELETE FROM sso_attempts WHERE state = ?', attempt.state);
  if (body.error) throw new Error(body.error);
  const account = accountOf(attempt.account_id ?? '');
  if (account?.state !== 'active') throw new Error('Signing in did not work. Try it again, or ask who manages your organization.');
  return { account, device: body.device };
}
