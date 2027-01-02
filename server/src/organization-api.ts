import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  accountOf, accountsDb, activate, addAccount, announce, byEmail, can, checkPassword, cleanEmail, cleanName, deactivate, hash, hashPassword, isHome, label, linkedAccount, lookOf, manyAccounts, linkedBy, MASCOTS, me, members, myOrganization, myRules,
  newLink, organizationAt, organizationOf, organizations, owners, publicLook, record, Refused, removeAccount, removeOrganization, roleOf, rolesOf, reopen, rulesOf, useLink, type Account, type Organization, type Role,
} from './accounts.ts';
import { endPasswordSessions, newSession, signOutEverywhere, signOutOthers, throttled } from './auth.ts';
import { get, kv, now, OWNER } from './db.ts';
import { randomUUID } from 'node:crypto';
import { PERMISSIONS, SIGN_INS, type Permission } from './permissions.ts';
import { loadPrices } from './prices.ts';
import { providers } from './providers/index.ts';
import { address, bad, body, type Ctx, type Env, missing, needs, number, param, refused, text, stillMay } from './requests.ts';
import { inSpace, spaceOf } from './space.ts';
import { answer, callbackAt, connect, DAYS, finish, ssoOf, start, works, type Sso } from './sso.ts';
import { day, monthStart, usedSince } from './usage.ts';

const { all, get: find, exec } = accountsDb;
/** Runs something of which the message of an error is meant for the user. */
const attempt = async <T>(work: () => T | Promise<T>): Promise<T> => {
  try { return await work(); } catch (e) {
    if ((e as NodeJS.ErrnoException).syscall) throw e; // about the server itself, so not for the user
    throw e instanceof HTTPException ? e : e instanceof Refused ? new HTTPException(403, { message: e.message }) : bad((e as Error).message);
  }
};
const busy = () => new HTTPException(429, { message: 'Too many attempts. Wait a few seconds and try again.' });
const deviceOf = (input: Record<string, unknown>) => (typeof input.device === 'string' ? input.device : 'Unknown device');

/** What anyone may see of an organization: how its sign-in screen looks. */
const door = (organization: Organization) => {
  const sso = ssoOf(organization);
  return { id: organization.id, name: organization.name, slug: organization.slug, look: publicLook(organization), sso: works(sso) ? { label: sso.label, required: sso.required } : null };
};

/** Sign-ins that were started from each address in the last ten minutes. A whole office can share one, but nobody may push out those of others. */
const started = new Map<string, number[]>();
function tooMany(from: string) {
  const recent = (list: number[]) => list.filter((t) => t > Date.now() - 600_000);
  if (started.size > 1000) for (const [key, list] of started) if (!recent(list).length) started.delete(key);
  const list = recent(started.get(from) ?? []);
  if (list.length >= 200) return true;
  started.set(from, [...list, Date.now()]);
  return false;
}

/** These work without signing in. */
export function openRoutes(api: Hono<Env>) {
  api.get('/sign-in', (c) => {
    const every = organizations();
    const found = organizationAt(c.req.query('organization') ?? '') ?? (every.length === 1 ? every[0] : undefined);
    // Alone just the password is enough, unless the owner filled in an address.
    // Which organizations there are is nobody's business, so with more than one the app needs to know the name.
    return c.json({ organization: found ? door(found) : null, email: manyAccounts() || !!accountOf(OWNER)!.email, others: every.length > 1, alone: !manyAccounts() });
  });
  api.get('/organizations/:id/picture', (c) => {
    const row = find<{ mime: string; content: Uint8Array }>('SELECT * FROM pictures WHERE org_id = ?', param(c));
    if (!row) throw missing();
    return c.body(new Uint8Array(row.content), 200, { 'content-type': row.mime, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cache-control': 'public, max-age=31536000, immutable' });
  });

  api.get('/invites/:token', (c) => {
    const account = linkedAccount(param(c, 'token'));
    if (!account) throw new HTTPException(404, { message: 'This link was already used, or it is too old. Did you choose a password before? Then just sign in. Otherwise ask for a new link.' });
    return c.json({ organization: door(organizationOf(account.org_id)), name: account.name, email: account.email, isNew: account.state === 'invited', invitedBy: find<{ who: string }>(`SELECT who FROM log WHERE org_id = ? AND action = 'invited' AND about IN (?, ?) ORDER BY id DESC`, account.org_id, label(account), account.email)?.who ?? '', password: mayHavePassword(account) });
  });
  api.post('/invites/:token', async (c) => {
    const input = await body(c);
    const password = text(input.password, 'password', 1000);
    const result = await throttled(address(c), () => attempt(async () => {
      const token = param(c, 'token');
      if (!linkedAccount(token)) return null;
      const made = await hashPassword(password);
      // Looked up again, because making the hash takes a moment in which the link can be used or withdrawn.
      const account = linkedAccount(token), by = linkedBy(token);
      if (account?.state === 'active') spaceFor(account);
      if (!account || !useLink(token).changes) return null;
      if (!mayHavePassword(account)) throw new Error('Your organization signs in with its own service.');
      const name = typeof input.name === 'string' ? cleanName(input.name) : '';
      exec('UPDATE accounts SET password = ?, name = ? WHERE id = ?', made, name || account.name, account.id);
      if (account.state === 'active') inSpace(spaceOf(account.id)!, () => {
        signOutEverywhere(); // whoever knew the old password is out
        // Whoever made the link could have used it, so the person gets to see that there was one.
        kv.set('accessBy', JSON.stringify({ how: 'password', who: by, at: now() }));
      });
      const ready = account.state === 'active' ? accountOf(account.id)! : activate(account);
      record(ready.org_id, label(ready), account.state === 'invited' ? 'joined' : 'password_link', by);
      return { token: newSession(ready, deviceOf(input), address(c)) };
    }));
    if (result === 'busy') throw busy();
    if (!result) throw new HTTPException(404, { message: 'This link was already used, or it is too old. Did you choose a password before? Then just sign in. Otherwise ask for a new link.' });
    return c.json(result);
  });

  api.post('/sso/start', async (c) => {
    const input = await body(c);
    if (tooMany(address(c))) throw busy();
    const organization = organizationAt(text(input.organization, 'organization', 100));
    if (!organization) throw missing();
    const origin = text(input.origin, 'origin', 300);
    if (!URL.canParse(origin) || !/^https?:$/.test(new URL(origin).protocol)) throw bad('"origin" must be the address of this server.');
    return c.json(await attempt(() => start(organization, new URL(origin).origin, deviceOf(input))));
  });
  api.get('/sso/callback', async (c) => c.redirect(`/#/signed-in/${await answer(new URL(c.req.url).searchParams, address(c))}`));
  api.post('/sso/finish', async (c) => {
    const input = await body(c);
    const { account, device } = await attempt(() => finish(text(input.code, 'code', 200), text(input.key, 'key', 200)));
    return c.json({ token: newSession(account, device, address(c), DAYS) });
  });
}
/** Owners keep a password when everyone else signs in with the service of the organization, or a mistake there would lock everyone out. */
export const mayHavePassword = (account: Account) => { const sso = ssoOf(organizationOf(account.org_id)); return !sso.required || !works(sso) || account.role === 'owner'; };

/** A role fits when it allows nothing that this person may not do. So nobody can give more than they have. */
const covers = (permissions: readonly Permission[]) => permissions.every((p) => can(p));
const manages = (account: Account) => (account.id !== OWNER || me().id === OWNER) && covers(roleOf(account).permissions);
const member = (c: Ctx) => {
  const account = accountOf(param(c));
  if (!account || account.org_id !== me().org_id || account.state === 'removed') throw missing();
  return account;
};
const other = (c: Ctx) => {
  const account = member(c);
  if (account.id === OWNER) throw new HTTPException(403, { message: 'The account of whoever runs the server cannot be changed here.' });
  if (!manages(account)) throw new HTTPException(403, { message: 'This person may do more than you, so you cannot change their account.' });
  return account;
};
const roleFor = (value: unknown): Role => {
  const role = rolesOf(me().org_id).find((r) => r.id === value);
  if (!role) throw bad('This role does not exist.');
  if (!covers(role.permissions)) throw new HTTPException(403, { message: 'You cannot give a role that allows more than your own.' });
  return role;
};
const notLast = (account: Account) => {
  if (account.role === 'owner' && account.state === 'active' && owners(account.org_id).length < 2) throw bad('An organization needs at least one owner. Make someone else owner first.');
};
export const note = (action: string, about = '') => record(me().org_id, label(me()), action, about);

const seenAt = (id: string) => { const target = spaceOf(id); return target ? inSpace(target, () => get<{ at: string | null }>('SELECT max(coalesce(last_seen, created_at)) AS at FROM sessions')?.at ?? null) : null; };
const publicMember = (account: Account) => ({
  id: account.id, name: account.name, email: account.email, role: account.role, roleName: roleOf(account).name, state: account.state, sso: !!account.subject, canHavePassword: mayHavePassword(account),
  you: account.id === me().id, serverOwner: account.id === OWNER, manageable: account.id !== OWNER && account.id !== me().id && manages(account), lastSeenAt: seenAt(account.id),
});
const roleList = () => rolesOf(me().org_id).map((r) => ({ ...r, permissions: [...r.permissions], assignable: covers(r.permissions), members: members(me().org_id).filter((m) => m.role === r.id).length }));
const permissionList = (value: unknown): Permission[] => {
  if (!Array.isArray(value) || value.some((p) => !PERMISSIONS.includes(p))) throw bad('"permissions" is not valid.');
  const chosen = PERMISSIONS.filter((p) => value.includes(p));
  if (!covers(chosen)) throw new HTTPException(403, { message: 'You cannot give a role that allows more than your own.' });
  return chosen;
};

const COLOR = /^#[0-9a-f]{6}$/i;
const signature = (content: Buffer) => (content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
  : content.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
  : /^GIF8[79]a/.test(content.toString('latin1', 0, 6)) ? 'image/gif'
  : content.toString('latin1', 0, 4) === 'RIFF' && content.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : '');
const organizationAnswer = () => {
  const organization = myOrganization();
  return { id: organization.id, name: organization.name, slug: organization.slug, look: publicLook(organization), rules: rulesOf(organization) };
};
const ssoAnswer = () => {
  const { clientSecret, savedBy: _, local: __, ...rest } = ssoOf(myOrganization());
  return { ...rest, hasSecret: !!clientSecret, callback: callbackAt('https://x').replace('https://x', '') };
};
/** The space of someone. When it cannot be opened nothing about them is changed, because they could not be told. */
const spaceFor = (account: Account) => { const found = reopen(account); if (!found) throw new HTTPException(503, { message: 'Your files could not be opened. Ask who runs this server to look at its log.' }); return found; };
const slugFor = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

const freeSlug = (name: string) => {
  const wish = slugFor(name) || 'organization';
  let slug = wish;
  for (let i = 2; organizationAt(slug); i++) slug = `${wish}-${i}`;
  return slug;
};
/** The short name from before keeps leading here. */
function rename(organization: Organization, name: string, slug: string) {
  if (slug !== organization.slug) {
    exec('INSERT OR REPLACE INTO old_slugs (slug, org_id) VALUES (?, ?)', organization.slug, organization.id);
    exec('DELETE FROM old_slugs WHERE slug = ?', slug);
  }
  exec('UPDATE organizations SET name = ?, slug = ? WHERE id = ?', name, slug, organization.id);
}

/** For people who are signed in. Everything is about their own organization. */
export function accountRoutes(api: Hono<Env>) {
  api.patch('/account', async (c) => {
    const input = await body(c);
    const account = me();
    await attempt(async () => {
      if (typeof input.name === 'string') exec('UPDATE accounts SET name = ? WHERE id = ?', cleanName(input.name), account.id);
      if (typeof input.email === 'string' && input.email.trim().toLowerCase() !== account.email) {
        // With single sign-on the address decides whose account it is, so not everyone can choose theirs.
        if (!can('members')) throw new HTTPException(403, { message: 'Ask who manages your organization to change your email address.' });
        // Alone nobody needs an address, so it can be taken away again.
        if (!input.email.trim() && (account.id !== OWNER || manyAccounts())) throw new Error('Fill in your email address. You need it to sign in next to the others.');
        const email = input.email.trim() ? cleanEmail(input.email) : '';
        if (byEmail(account.org_id, email)) throw new Error('Someone with this email address is already in the organization.');
        exec('UPDATE accounts SET email = ? WHERE id = ?', email, account.id);
        note('email', email || label(accountOf(account.id)!));
      }
      if (typeof input.password === 'string') {
        if (account.id === OWNER) throw new Error('Your password is ASSISTANT_PASSWORD in the file .env on the server. Change it there.');
        if (!mayHavePassword(account)) throw new Error('Your organization signs in with its own service.');
        const right = !account.password || await throttled(address(c), async () => (await checkPassword(String(input.current ?? ''), account.password)) || null);
        if (right === 'busy') throw busy();
        if (!right) throw new Error('Your current password is not right.');
        exec('UPDATE accounts SET password = ? WHERE id = ?', await hashPassword(input.password), account.id);
        exec('DELETE FROM links WHERE account_id = ?', account.id);
        signOutOthers(c.get('device'));
      }
    });
    announce(account.org_id, account.id);
    return c.json({ ok: true });
  });

  api.get('/organization/members', needs('members'), (c) => c.json({ members: members(me().org_id).map(publicMember), roles: roleList() }));
  api.post('/organization/members', needs('members'), async (c) => {
    const input = await body(c);
    const role = roleFor(input.role ?? 'member');
    const { email: mine, organization: named, name: ownName } = (input.mine ?? {}) as { email?: unknown; organization?: unknown; name?: unknown };
    const made = await attempt(() => {
      // Whoever invites the first person needs an address and a name for the organization too. All of it happens, or nothing.
      const email = cleanEmail(text(input.email, 'email', 200)), own = typeof mine === 'string' ? cleanEmail(mine) : me().email;
      if (own === email) throw new Error('This is your own address. Fill in the one of who you invite.');
      if (byEmail(me().org_id, email) || (own !== me().email && byEmail(me().org_id, own))) throw new Error('Someone with this email address is already in the organization.');
      const name = typeof named === 'string' && named.trim() && can('organization') ? text(named, 'name', 60).replace(/[<>\s]+/g, ' ') : myOrganization().name;
      if (typeof ownName === 'string' && cleanName(ownName)) exec('UPDATE accounts SET name = ? WHERE id = ?', cleanName(ownName), me().id);
      const account = addAccount(me().org_id, { email, name: typeof input.name === 'string' ? cleanName(input.name) : '', role: role.id });
      if (own !== me().email) { exec('UPDATE accounts SET email = ? WHERE id = ?', own, me().id); note('email', own); }
      if (name !== myOrganization().name) { rename(myOrganization(), name, myOrganization().slug === 'home' ? freeSlug(name) : myOrganization().slug); note('named', name); }
      return account;
    });
    note('invited', label(made));
    return c.json({ member: publicMember(made), token: newLink(made) }, 201);
  });
  api.post('/organization/members/:id/link', needs('members'), (c) => {
    const account = other(c);
    if (account.id === me().id) throw bad('Change your own password under Account.');
    if (account.state === 'off') throw bad('Turn this account on first.');
    if (account.state === 'active' && !mayHavePassword(account)) throw bad('Your organization signs in with its own service.');
    note('link', label(account));
    return c.json({ token: newLink(account, label(me())) });
  });
  api.patch('/organization/members/:id', needs('members'), async (c) => {
    const account = other(c);
    const input = await body(c);
    const own = account.id === me().id;
    const role = input.role === undefined || input.role === account.role ? undefined : roleFor(input.role);
    if (role) {
      if (own) throw bad('You cannot change your own role.');
      if (role.id !== 'owner') notLast(account);
    }
    if (input.active === false && (own || account.state !== 'active')) throw bad(own ? 'You cannot turn off your own account.' : 'This account is not on.');
    if (input.active === false) notLast(account);
    // Whoever may get in with this has to be able to see it, so it starts with that.
    if (!own && account.state === 'active' && (input.unlink === true || typeof input.email === 'string')) spaceFor(account);
    await attempt(() => {
      const email = typeof input.email === 'string' ? cleanEmail(input.email) : account.email;
      if (email !== account.email && byEmail(account.org_id, email)) throw new Error('Someone with this email address is already in the organization.');
      exec('UPDATE accounts SET name = ?, email = ?, role = ? WHERE id = ?', typeof input.name === 'string' ? cleanName(input.name) : account.name, email, role?.id ?? account.role, account.id);
      if (email === account.email) return;
      // The link went to the old address, so it does not count any more.
      exec('DELETE FROM links WHERE account_id = ?', account.id);
      note('email', `${label(account)} → ${email}`);
    });
    // For someone who got another account at the sign-in service. Their email address links them again.
    if (input.unlink === true) { exec('UPDATE accounts SET subject = NULL WHERE id = ?', account.id); note('unlinked', label(account)); }
    // Both decide who comes in through the sign-in service. So whoever is signed in has to come in again, and the person gets to see it.
    const changed = accountOf(account.id)!;
    const by = label(me());
    if (!own && account.state === 'active' && (changed.email !== account.email || changed.subject !== account.subject)) inSpace(spaceOf(account.id)!, () => {
      signOutEverywhere();
      kv.set('accessBy', JSON.stringify({ how: 'address', who: by, at: now() }));
    });
    if (role) note('role', `${label(account)} → ${role.name}`);
    // Owners may keep a password where others may not.
    if (role && account.role === 'owner' && !mayHavePassword(accountOf(account.id)!)) endPasswordSessions(account.org_id, DAYS);
    if (input.active === false) { deactivate(account); note('off', label(account)); }
    // Someone who was turned off before they ever came in still has to choose a password or sign in with the service.
    if (input.active === true && account.state === 'off') { activate(account); note('on', label(account)); }
    announce(account.org_id, account.id);
    return c.json(publicMember(accountOf(account.id)!));
  });
  api.delete('/organization/members/:id', needs('members'), async (c) => {
    const account = other(c);
    if (account.id === me().id) throw bad('You cannot remove your own account.');
    notLast(account);
    note('removed', label(account));
    await attempt(() => removeAccount(account));
    return c.json({ ok: true });
  });

  api.get('/organization/roles', needs('roles', 'sso'), (c) => c.json(roleList()));
  const custom = (c: Ctx) => {
    const role = rolesOf(me().org_id).find((r) => r.id === param(c));
    if (!role) throw missing();
    if (role.builtIn) throw bad('The standard roles cannot be changed. Add one of your own.');
    if (!covers(role.permissions)) throw new HTTPException(403, { message: 'You cannot give a role that allows more than your own.' });
    return role;
  };
  const roleName = (value: unknown, id = '') => {
    const name = text(value, 'name', 40).replace(/[<>\s]+/g, ' ');
    if (rolesOf(me().org_id).some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) throw bad('There already is a role with that name.');
    return name;
  };
  api.post('/organization/roles', needs('roles'), async (c) => {
    const input = await body(c);
    const name = roleName(input.name);
    exec('INSERT INTO roles (id, org_id, name, permissions) VALUES (?, ?, ?, ?)', randomUUID(), me().org_id, name, JSON.stringify(permissionList(input.permissions)));
    note('role_saved', name);
    return c.json(roleList(), 201);
  });
  api.patch('/organization/roles/:id', needs('roles'), async (c) => {
    const role = custom(c);
    const input = await body(c);
    if (me().role === role.id) throw bad('You cannot change your own role.');
    const name = input.name === undefined ? role.name : roleName(input.name, role.id);
    exec('UPDATE roles SET name = ?, permissions = ? WHERE id = ?', name, JSON.stringify(input.permissions === undefined ? role.permissions : permissionList(input.permissions)), role.id);
    note('role_saved', name);
    announce(me().org_id);
    return c.json(roleList());
  });
  api.delete('/organization/roles/:id', needs('roles'), (c) => {
    const role = custom(c);
    const sso = ssoOf(myOrganization());
    if (members(me().org_id).some((m) => m.role === role.id)) throw bad('Some people still have this role. Give them another one first.');
    if (sso.defaultRole === role.id || sso.groups.some((g) => g.role === role.id)) throw bad('Single sign-on still uses this role.');
    exec('DELETE FROM roles WHERE id = ?', role.id);
    note('role_removed', role.name);
    return c.json({ ok: true });
  });

  api.get('/organization', needs('organization'), (c) => c.json(organizationAnswer()));
  api.patch('/organization', needs('organization'), async (c) => {
    const organization = myOrganization();
    const input = await body(c);
    const name = input.name === undefined ? organization.name : text(input.name, 'name', 60).replace(/[<>\s]+/g, ' ');
    const slug = input.slug === undefined ? organization.slug : text(input.slug, 'slug', 30).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw bad('The short name can only have the letters a to z, numbers and dashes.');
    if ((organizationAt(slug) ?? organization).id !== organization.id) throw bad('This short name is taken.');
    const look = lookOf(organization), rules = rulesOf(organization);
    if (input.look !== undefined) {
      const wanted = input.look as Record<string, unknown>;
      if (typeof wanted?.assistantName === 'string') look.assistantName = wanted.assistantName.replace(/[<>\s]+/g, ' ').trim().slice(0, 40);
      for (const key of ['color', 'second'] as const) {
        if (wanted?.[key] === undefined) continue;
        if (wanted[key] !== '' && !COLOR.test(String(wanted[key]))) throw bad('A colour must look like #1a2b3c.');
        look[key] = String(wanted[key]).toLowerCase();
      }
      if (wanted?.mascot !== undefined) {
        const mascot = MASCOTS.find((m) => m === wanted.mascot);
        if (!mascot) throw bad('This mascot does not exist.');
        if (mascot === 'picture' && !publicLook(organization).picture) throw bad('Add a picture first.');
        look.mascot = mascot;
      }
    }
    if (input.rules !== undefined) {
      const wanted = input.rules as Record<string, unknown>;
      if (typeof wanted?.instructions === 'string') rules.instructions = wanted.instructions.slice(0, 20_000);
      if (wanted?.models !== undefined) {
        if (!Array.isArray(wanted.models) || wanted.models.length > 200 || wanted.models.some((m) => typeof m !== 'string' || !providers.has(m.split(':')[0]))) throw bad('"models" is not valid.');
        rules.models = wanted.models as string[];
      }
      if (typeof wanted?.defaultModel === 'string') {
        if (wanted.defaultModel && !providers.has(wanted.defaultModel.split(':')[0])) throw bad('This model does not exist.');
        rules.defaultModel = wanted.defaultModel;
      }
      if (rules.defaultModel && rules.models.length && !rules.models.includes(rules.defaultModel)) throw bad('The first model of new people has to be one that they may use.');
      if (wanted?.monthly !== undefined) {
        if (typeof wanted.monthly !== 'number' || !(wanted.monthly >= 0)) throw bad('The amount per month must be a number, or 0 for no limit.');
        rules.monthly = wanted.monthly;
      }
    }
    rename(organization, name, slug);
    exec('UPDATE organizations SET look = ?, rules = ? WHERE id = ?', JSON.stringify(look), JSON.stringify(rules), organization.id);
    if (input.look !== undefined) note('look');
    if (input.rules !== undefined) note('rules', rules.instructions !== rulesOf(organization).instructions ? rules.instructions.slice(0, 500) : '');
    if (name !== organization.name || slug !== organization.slug) note('named', name);
    announce(organization.id);
    return c.json(organizationAnswer());
  });
  api.put('/organization/picture', needs('organization'), async (c) => {
    const file = (await c.req.parseBody()).file;
    if (!(file instanceof File)) throw bad('Send one file in the field "file".');
    const content = Buffer.from(await file.arrayBuffer());
    stillMay('organization');
    const mime = signature(content);
    if (!mime) throw bad('Use a picture of the type PNG, JPEG, GIF or WebP.');
    if (content.length > 1024 * 1024) throw new HTTPException(413, { message: 'This picture is too large. Use one of at most 1 MB.' });
    const organization = myOrganization();
    exec('INSERT OR REPLACE INTO pictures (org_id, mime, content, mark) VALUES (?, ?, ?, ?)', organization.id, mime, content, hash(content.toString('base64')).slice(0, 12));
    exec('UPDATE organizations SET look = ? WHERE id = ?', JSON.stringify({ ...lookOf(organization), mascot: 'picture' }), organization.id);
    note('look');
    announce(organization.id);
    return c.json(organizationAnswer());
  });

  api.get('/organization/sso', needs('sso'), (c) => c.json(ssoAnswer()));
  api.patch('/organization/sso', needs('sso'), async (c) => {
    const organization = myOrganization();
    const before = ssoOf(organization);
    const input = await body(c);
    const string = (key: string, old: string, max = 500) => (typeof input[key] === 'string' ? (input[key] as string).trim().slice(0, max) : old);
    const flag = (key: string, old: boolean) => (typeof input[key] === 'boolean' ? input[key] as boolean : old);
    const next: Sso = {
      enabled: flag('enabled', before.enabled), issuer: string('issuer', before.issuer).replace(/\/\.well-known\/openid-configuration$/, ''), clientId: string('clientId', before.clientId),
      clientSecret: string('clientSecret', before.clientSecret, 5000), label: string('label', before.label, 40), autoCreate: flag('autoCreate', before.autoCreate),
      domains: Array.isArray(input.domains) ? [...new Set(input.domains.map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean))].slice(0, 50) : before.domains,
      defaultRole: input.defaultRole === undefined ? before.defaultRole : roleFor(input.defaultRole).id, groupClaim: string('groupClaim', before.groupClaim, 200) || 'groups',
      groups: Array.isArray(input.groups) ? input.groups.slice(0, 50).map((g) => ({ group: text((g as { group?: unknown })?.group, 'group', 300), role: roleFor((g as { role?: unknown })?.role).id })) : before.groups,
      required: flag('required', before.required), savedBy: me().id, local: can('local'),
    };
    if (next.domains.some((d) => !/^[^\s@]+\.[^\s@.]+$/.test(d))) throw bad('A domain looks like example.com.');
    if (next.autoCreate && !next.domains.length) throw bad('Fill in the domains of the email addresses that may join by themselves.');
    // A secret belongs to one service. Someone who changes the address may not get it sent to a place of their own.
    if (next.issuer !== before.issuer && input.clientSecret === undefined) next.clientSecret = '';
    if (next.enabled) {
      if (!next.issuer || !next.clientId) throw bad('Fill in the address and the client ID first.');
      if (/[<>]/.test(next.issuer)) throw bad('Put your own tenant ID in the address of the service.');
      await attempt(() => connect(next, next.local));
      stillMay('sso');
      if (organizationOf(organization.id).sso !== organization.sso) throw new HTTPException(409, { message: 'Someone else changed this in the meantime. Open the page again and look at it.' });
    }
    exec('UPDATE organizations SET sso = ? WHERE id = ?', JSON.stringify(next), organization.id);
    // Who someone is at one service says nothing about another one. Some also call people differently in every app.
    if (next.issuer !== before.issuer || next.clientId !== before.clientId) exec('UPDATE accounts SET subject = NULL WHERE org_id = ?', organization.id);
    if (next.required && next.enabled) endPasswordSessions(organization.id, DAYS);
    note('sso');
    return c.json(ssoAnswer());
  });

  api.get('/organization/usage', needs('usage'), async (c) => {
    await loadPrices();
    const days = number(c.req.query('days'), 30, 366);
    const from = day(new Date(Date.now() - (days - 1) * 86_400_000)), orgId = me().org_id, people = members(orgId);
    const all = usedSince(from, orgId), rows = people.filter((m) => m.state !== 'invited').map((m) => ({ id: m.id, name: label(m), ...usedSince(from, orgId, m.payer), month: usedSince(monthStart(), orgId, m.payer).cost }));
    const total = (key: 'tokens' | 'cost' | 'unpriced') => Math.max(0, all[key] - rows.reduce((sum, row) => sum + row[key], 0));
    return c.json({
      monthly: myRules().monthly, cap: myRules().cap, month: usedSince(monthStart(), orgId).cost,
      members: rows.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
      /** Of people who were removed since. */
      gone: { tokens: total('tokens'), cost: total('cost'), unpriced: total('unpriced') },
    });
  });
  const part = (kind?: string) => (kind === 'sign-ins' || kind === 'changes' ? ` AND action ${kind === 'changes' ? 'NOT ' : ''}IN (${SIGN_INS.map((a) => `'${a}'`).join()})` : '');
  api.get('/organization/log', needs('log'), (c) => c.json(all<{ id: number; at: string; who: string; action: string; about: string }>(`SELECT id, at, who, action, about FROM log WHERE org_id = ? AND id < ?${part(c.req.query('kind'))} ORDER BY id DESC LIMIT ?`, me().org_id, Number(c.req.query('before')) || 2 ** 52, number(c.req.query('limit'), 50, 500))));

  // Organizations next to each other on one server. Only whoever runs it can add and remove them.
  const onlyOwner = async (_c: unknown, next: () => Promise<void>) => { if (me().id !== OWNER) throw refused(); await next(); };
  const publicOrganization = (o: Organization) => ({ id: o.id, name: o.name, slug: o.slug, home: isHome(o.id), members: members(o.id).length, cap: rulesOf(o).cap, cost: usedSince(day(new Date(Date.now() - 29 * 86_400_000)), o.id).cost, month: usedSince(monthStart(), o.id).cost, createdAt: o.created_at });
  api.get('/organizations', onlyOwner, async (c) => { await loadPrices(); return c.json(organizations().map(publicOrganization)); });
  api.post('/organizations', onlyOwner, async (c) => {
    const input = await body(c);
    const name = text(input.name, 'name', 60).replace(/[<>\s]+/g, ' ');
    const email = await attempt(() => cleanEmail(text(input.email, 'email', 200)));
    if (typeof input.mine === 'string') {
      const mine = await attempt(() => cleanEmail(input.mine as string));
      if (byEmail(me().org_id, mine) && mine !== me().email) throw bad('Someone with this email address is already in the organization.');
      if (mine !== me().email) { exec('UPDATE accounts SET email = ? WHERE id = ?', mine, me().id); note('email', mine); }
    }
    const slug = freeSlug(name);
    const id = randomUUID();
    exec('INSERT INTO organizations (id, slug, name, created_at) VALUES (?, ?, ?, ?)', id, slug, name, now());
    const owner = addAccount(id, { email, name: '', role: 'owner' });
    record(id, label(me()), 'invited', email);
    return c.json({ organization: publicOrganization(organizationOf(id)), token: newLink(owner) }, 201);
  });
  api.patch('/organizations/:id', onlyOwner, async (c) => {
    const organization = organizationOf(param(c));
    if (!organization) throw missing();
    const { cap } = await body(c);
    if (typeof cap !== 'number' || !(cap >= 0)) throw bad('The amount per month must be a number, or 0 for no limit.');
    exec('UPDATE organizations SET rules = ? WHERE id = ?', JSON.stringify({ ...rulesOf(organization), cap }), organization.id);
    record(organization.id, label(me()), 'rules', '');
    return c.json(publicOrganization(organizationOf(organization.id)));
  });
  /** A new link for the owner, when the first one was lost. */
  api.post('/organizations/:id/link', onlyOwner, (c) => {
    const owner = members(param(c)).find((m) => m.role === 'owner' && m.state !== 'off');
    if (!owner || owner.id === OWNER) throw missing();
    record(owner.org_id, label(me()), 'link', label(owner));
    return c.json({ token: newLink(owner, label(me())), email: owner.email });
  });
  api.delete('/organizations/:id', onlyOwner, async (c) => {
    const organization = organizationOf(param(c));
    if (!organization) throw missing();
    await attempt(() => removeOrganization(organization));
    return c.json({ ok: true });
  });
}
