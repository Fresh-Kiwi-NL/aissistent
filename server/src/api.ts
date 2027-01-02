import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { HTTPException } from 'hono/http-exception';
import { streamSSE } from 'hono/streaming';
import { isFor, isSignedIn, listDevices, login, markUsed, newSession, people, personOf, sessionOf, setLanguage, setPerson, signOut, signOutEverywhere } from './auth.ts';
import { forgetSignIns, pageInfo, userInput, view } from './browser.ts';
import { checkinSettings, runCheckinNow, saveCheckinSettings } from './checkins.ts';
import { can, isHome, manyAccounts, me, members, myOrganization, organizationOf, publicLook, roleOf, rulesOf } from './accounts.ts';
import { accountRoutes, mayHavePassword, openRoutes } from './organization-api.ts';
import { sharedRoutes } from './shared-api.ts';
import { address, attempt, bad, body, type Ctx, type Env, isUpload, missing, needs, number, once, param, refused, stillMay, taskInput, text } from './requests.ts';
import { bound, findSpace, inSpace } from './space.ts';
import { config } from './config.ts';
import { createDashboard, dashboardIn, listDashboards } from './dashboards.ts';
import { addCalendar, listCalendars, removeCalendar } from './calendars.ts';
import { disconnect, freePrefix, listConnectors, removeConnector, serviceNames } from './connectors.ts';
import { activeRun, all, exec, fold, get, getConversation, kv, messagePage, now, OWNER, primary, publicMessage, type ConnectorRow, type ConversationRow, type MemoryRow, type MessageRow, type RunRow } from './db.ts';
import { Conflict, Missing, checkStart, createConversation, decide, deleteConversation, liveState, pendingApprovals, pendingRuns, queuedMessages, reminderOf, retryRun, rewind, settle, startRun, stopRun, wake } from './engine.ts';
import { publish, subscribe } from './events.ts';
import { createGoal, deleteGoal, listGoals, updateGoal } from './goals.ts';
import { addSound, deleteMeeting, deleteRoutine, finishMeeting, getMeeting, listMeetings, listRoutines, publicMeeting, retryMeeting, saveRoutine, startMeeting } from './meetings.ts';
import { canListen } from './audio.ts';
import { learns } from './learn.ts';
import { openapi, version } from './openapi.ts';
import { isLanguage } from '../../languages/translate.mts';
import { appLanguage, inLanguage } from './languages.ts';
import { loadPrices } from './prices.ts';
import { knownReadVoice, readSettings, saveReadVoice } from './live/reader.ts';
import { liveSettings, saveLiveVoice } from './live/settings.ts';
import { example, publicUpdate, soundOf } from './updates.ts';
import { finishSignIn, startSignIn } from './oauth.ts';
import { assistantName } from './prompt.ts';
import { defaultModel, listModels, mayUse, providers, resolveModel } from './providers/index.ts';
import { addFcm, addWebPush, nativePush, pushPublicKey, removePush, testPush } from './push.ts';
import { findMessages, findTitles } from './recall.ts';
import { deleteSkill, listSkills, saveSkill } from './skills.ts';
import { transcribe } from './speech.ts';
import { firstTitle } from './titles.ts';
import { deleteForGood, keepMemory, listDeleted, putBack } from './deleted.ts';
import { Busy, canRun, hasPreview, preview } from './sandbox.ts';
import { chooseTask, createTask, deleteTask, findTask, fire, fireHook, getTask, hasHook, listTasks, remindLater, resumeTask, taskOf, updateTask } from './tasks.ts';
import { knowsTool, listMemories, listToolPolicies, policyFor, setPolicy } from './tools.ts';
import type { FileRef } from './types.ts';
import { monthlyStop, backgroundBudget, backgroundLimit, usageReport } from './usage.ts';
import { listVersions, restoreVersion, withVersions } from './versions.ts';
import { deleteWorkspaceFile, listWorkspace, openWorkspaceFile, readWorkspaceFile, saveUpload } from './workspace.ts';

const conversation = (c: Ctx) => {
  const row = getConversation(param(c));
  if (!row) throw missing();
  return row;
};

/** A reminder for someone else is not shown on this device, and does not count as something new there. */
const summary = (row: ConversationRow, c: Ctx) => {
  const reminder = reminderOf(row);
  const person = reminder?.person ?? dashboardIn(row.id)?.person;
  const mine = !person || isFor(person, c.get('device'));
  return { id: row.id, title: row.title, model: row.model, updatedAt: row.updated_at, unread: !!row.unread && mine, status: activeRun(row.id)?.status ?? 'idle', reminder: mine ? reminder : null };
};

/** Everything the web client can do goes through this API, and the native apps use the same one. */
export const api = new Hono<Env>();

api.use(cors({ origin: config.corsOrigins, allowHeaders: ['authorization', 'content-type', 'accept-language'], allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] }));
api.use(bodyLimit({ maxSize: config.maxUploadBytes + 1024 * 1024, onError: () => { throw new HTTPException(413, { message: `That is too large. One message or file can be ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB at most.` }); } }));
/** Stable names, so an app can show its own text. */
export const CODES: Record<number, string> = { 400: 'invalid', 401: 'signed_out', 403: 'not_allowed', 404: 'not_found', 409: 'conflict', 413: 'too_large', 429: 'too_many', 502: 'service_failed' };
api.onError((error, c) => {
  const answer = (status: ContentfulStatusCode, message: string) => c.json({ error: message, code: CODES[status] ?? 'server_error' }, status);
  if (error instanceof HTTPException) return answer(error.status as ContentfulStatusCode, error.message);
  if (error instanceof Missing) return answer(404, error.message);
  if (error instanceof Conflict) return answer(409, error.message);
  console.error(error);
  return answer(500, 'Something went wrong on the server.');
});

api.get('/health', (c) => c.json({ ok: true, version }));
api.get('/openapi.json', (c) => c.json(openapi));
api.post('/login', async (c) => {
  const input = await body(c);
  const email = typeof input.email === 'string' ? input.email.trim() : '';
  const found = await login({ email, password: text(input.password, 'password', 1000), organization: typeof input.organization === 'string' ? input.organization : '' }, address(c));
  if (found === 'busy') throw new HTTPException(429, { message: 'Too many attempts. Wait a few seconds and try again.' });
  if (!found) throw new HTTPException(401, { message: email ? 'That email address or password is not right.' : 'That password is not right.' });
  if (!Array.isArray(found)) {
    if (!found.service) throw new HTTPException(403, { message: 'Your account is turned off. Ask who manages your organization.' });
    return c.json({ service: { slug: found.service.slug, name: found.service.name } });
  }
  // The same address and password in more than one organization: the app asks which one, and sends it along.
  if (found.length > 1) return c.json({ organizations: found.map((a) => { const { slug, name } = organizationOf(a.org_id); return { slug, name }; }) });
  return c.json({ token: newSession(found[0], typeof input.device === 'string' ? input.device : 'Unknown device', address(c)) });
});
openRoutes(api);

/**
 * A service sends the browser back here after signing in. That can be the browser of someone who only got the link sent, so
 * nothing is connected yet: the app passes it on, and it only counts for the account that started it.
 */
api.get('/connectors/callback', async (c) => {
  const answer = new URL(c.req.url).searchParams;
  // With one account there is nobody to confuse them with, so it also works in a browser that is not signed in.
  if (!manyAccounts()) try { await inSpace(primary, async () => disconnect((await finishSignIn(Object.fromEntries(answer))).id)); return c.redirect('/#/settings/connections'); } catch { /* the app says what is wrong */ }
  return c.redirect(`/#/connected/${encodeURIComponent(answer.toString())}`);
});

/** Lets another program start a task. The address itself is the secret. */
api.on(['GET', 'POST'], '/hooks/:secret', async (c) => {
  const payload = c.req.method === 'POST' ? await c.req.text() : new URL(c.req.url).search.slice(1);
  const target = findSpace(() => hasHook(param(c, 'secret')))?.space;
  const result = target ? await inSpace(target, () => fireHook(param(c, 'secret'), payload)) : 'unknown';
  if (result === 'unknown') throw missing();
  if (result === 'off') throw new HTTPException(409, { message: 'This task is paused.' });
  if (result === 'busy') throw new HTTPException(429, { message: 'This task was started less than ten seconds ago.' });
  return c.json({ ok: true }, 202);
});

api.use(async (c, next) => {
  const token = c.req.header('authorization')?.replace(/^Bearer /, '') ?? '';
  let found = token ? sessionOf(token) : undefined;
  // A request can take minutes to arrive, and in that time someone can be signed out or lose a right. So nothing is looked up before all of it is here.
  if (found && c.req.method !== 'GET' && !isUpload(c)) { await c.req.text(); found = sessionOf(token); }
  if (!found) throw new HTTPException(401, { message: 'Sign in first.' });
  const { device } = found;
  // From here on everything works in the space of this account, and nothing can reach another one.
  await inSpace(found.space, async () => {
  c.set('device', device);
  if (c.req.method !== 'GET') markUsed(device);
  const { locale } = sender(c);
  if (locale) setLanguage(device, locale.slice(0, 2));
  await inLanguage(locale?.slice(0, 2), next);
  });
});
accountRoutes(api);
sharedRoutes(api);

/** What a role has to allow. Looking at what is there and deleting it is always possible. */
for (const path of ['/tasks', '/dashboards', '/tasks/:id/run', '/tasks/:id/later', '/checkins/run'] as const) api.post(path, needs('tasks'));
api.patch('/tasks/:id', needs('tasks'));
api.patch('/checkins', needs('tasks'));
for (const path of ['/calendars', '/connectors', '/connectors/finish', '/connectors/:id/sign-in'] as const) api.post(path, needs('connections'));
api.patch('/connectors/:id', needs('connections'));
api.get('/conversations/:id/browser', needs('browser'));
api.post('/conversations/:id/browser', needs('browser'));
api.post('/speech', needs('voice'));
for (const path of ['/meetings', '/meetings/:id/sound', '/meetings/:id/finish', '/meetings/:id/retry', '/meeting-routines'] as const) api.post(path, needs('voice'));
api.patch('/meeting-routines/:id', needs('voice'));

api.post('/logout', async (c) => {
  if (c.req.query('everywhere')) signOutEverywhere(); else signOut(c.get('device'));
  return c.json({ ok: true });
});
api.get('/devices', (c) => c.json(listDevices(c.get('device'))));
api.patch('/devices/:id', async (c) => {
  const { person } = await body(c);
  if (typeof person !== 'string') throw bad('"person" must be a name, or empty.');
  if (!setPerson(param(c) === 'current' ? c.get('device') : param(c), person.replace(/[<>\s]+/g, ' ').trim().slice(0, 40))) throw missing();
  return c.json({ ok: true });
});
api.delete('/devices/:id', (c) => {
  if (!signOut(param(c))) throw missing();
  return c.json({ ok: true });
});

/** A client answers a ping with this while someone is using it. */
api.post('/alive', (c) => c.json({ ok: true }));
api.get('/events', (c) => {
  c.header('X-Accel-Buffering', 'no');
  return streamSSE(c, async (stream) => {
    const device = c.get('device');
    const signedIn = bound(isSignedIn);
    let closed = false;
    const unsubscribe = subscribe(device, (event) => { void stream.writeSSE({ data: JSON.stringify(event) }); });
    stream.onAbort(() => { closed = true; unsubscribe(); });
    try {
      while (!closed && signedIn(device)) {
        await stream.writeSSE({ event: 'ping', data: '' });
        await stream.sleep(15_000);
      }
    } finally {
      unsubscribe();
    }
  });
});

/** Who this is, and what they may do. */
function whoAmI() {
  const account = me(), role = roleOf(account), organization = myOrganization();
  return {
    me: { id: account.id, name: account.name, email: account.email, role: role.id, roleName: role.name, permissions: role.permissions, serverOwner: account.id === OWNER, hasPassword: account.id === OWNER || !!account.password, canHavePassword: mayHavePassword(account), accessBy: JSON.parse(kv.get('accessBy') || 'null') as { how: 'password' | 'address'; who: string; at: string } | null },
    organization: { id: organization.id, name: organization.name, slug: organization.slug, home: isHome(organization.id), shared: members(organization.id).length > 1, emails: manyAccounts(), look: publicLook(organization), instructions: rulesOf(organization).instructions },
  };
}
api.get('/settings', (c) => c.json({
  ...whoAmI(),
  person: personOf(c.get('device')), people: people(),
  assistantName: assistantName(), ownAssistantName: kv.get('assistantName') ?? '', customInstructions: kv.get('customInstructions') ?? '', language: appLanguage() ?? '', defaultModel: defaultModel(), backupModel: kv.get('backupModel') ?? '',
  timezone: config.timezone, providers: [...providers.values()].map((p) => p.label), pushPublicKey, nativePush, backgroundLimit: backgroundLimit(), backgroundBudget: backgroundBudget(), autoMemory: learns(), version,
  webSearch: !!config.searxngUrl, browser: !!config.browserUrl && can('browser'), speech: !!config.speechUrl && can('voice'), recorder: canListen && can('voice'), live: can('voice') ? liveSettings() : null, reading: can('voice') ? readSettings() : null, sandbox: canRun(), services: serviceNames(),
}));
api.patch('/settings', async (c) => {
  const input = await body(c);
  if ((input.defaultModel !== undefined || input.backupModel !== undefined) && !can('models')) throw refused();
  if (typeof input.assistantName === 'string') kv.set('assistantName', input.assistantName.trim().slice(0, 40));
  if (typeof input.customInstructions === 'string') kv.set('customInstructions', input.customInstructions.slice(0, 20_000));
  if (input.language !== undefined) {
    if (!isLanguage(input.language)) throw bad('This language is not available.');
    kv.set('language', input.language);
  }
  if (typeof input.liveVoice === 'string') {
    try { saveLiveVoice(input.liveVoice); } catch (e) { throw bad((e as Error).message); }
  }
  if (typeof input.readVoice === 'string') {
    try { saveReadVoice(input.readVoice); } catch (e) { throw bad((e as Error).message); }
  }
  if (input.backgroundLimit !== undefined) {
    if (!Number.isInteger(input.backgroundLimit) || Number(input.backgroundLimit) < 0) throw bad('"backgroundLimit" must be a whole number, or 0 for no limit.');
    kv.set('backgroundLimit', String(input.backgroundLimit));
  }
  if (input.backgroundBudget !== undefined) {
    if (typeof input.backgroundBudget !== 'number' || !(input.backgroundBudget >= 0)) throw bad('"backgroundBudget" must be an amount in dollars, or 0 for no limit.');
    kv.set('backgroundBudget', String(input.backgroundBudget));
  }
  if (typeof input.autoMemory === 'boolean') kv.set('autoMemory', input.autoMemory ? 'on' : 'off');
  if (typeof input.backupModel === 'string') {
    if (input.backupModel) try { resolveModel(input.backupModel); } catch (e) { throw bad((e as Error).message); }
    kv.set('backupModel', input.backupModel);
  }
  if (typeof input.defaultModel === 'string') {
    try { resolveModel(input.defaultModel); } catch (e) { throw bad((e as Error).message); }
    kv.set('defaultModel', input.defaultModel);
  }
  return c.json({ ok: true });
});
/** Only what this person can choose from. Whoever manages the organization can ask for all of them. */
api.get('/models', async (c) => {
  const found = await listModels(!!c.req.query('refresh'));
  const everything = c.req.query('all') && can('organization');
  const wanted = (id: string) => everything || (can('models') ? mayUse(id) : id === defaultModel());
  return c.json({ ...found, models: found.models.filter((m) => wanted(m.id)) });
});

api.get('/usage', async (c) => { await loadPrices(); return c.json(usageReport(number(c.req.query('days'), 30, 366), defaultModel())); });

/** Finds conversations by their name, and messages by their words. */
api.get('/search', (c) => {
  const query = c.req.query('q')?.trim() ?? '';
  if (!query) throw bad('"q" is required.');
  return c.json({
    conversations: findTitles(query).map((r) => summary(r, c)),
    messages: findMessages(query).map((m) => ({ id: m.messageId, conversationId: m.conversation, title: m.title, createdAt: m.date, role: m.who, text: m.text })),
  });
});

api.get('/conversations', (c) => c.json(all<ConversationRow>(
  'SELECT * FROM conversations WHERE parent_id IS NULL AND updated_at < ? ORDER BY updated_at DESC LIMIT ?', c.req.query('before') ?? '9', number(c.req.query('limit'), 200, 10_000)).map((r) => summary(r, c))));
/** Who writes, when that was filled in for the device, and in which language and regional form that device shows the app. */
const sender = (c: Ctx): { from: string; locale?: string } => {
  const locale = c.req.header('accept-language')?.split(/[,;]/)[0].trim() ?? '';
  return { from: personOf(c.get('device')), ...(/^[a-z]{2}(-[A-Za-z0-9]{2,8})*$/.test(locale) && isLanguage(locale.slice(0, 2)) ? { locale } : {}) };
};
api.post('/conversations', async (c) => {
  const input = await body(c);
  // Someone who cannot choose a model gets the usual one, also when an app sends another.
  const model = typeof input.model === 'string' && input.model && can('models') ? input.model : defaultModel();
  attempt(() => { resolveModel(model); checkStart(model); });
  const message = readMessage(input);
  return c.json(once(c, input, () => {
    const row = createConversation(firstTitle(message.text || message.files[0].name), model);
    startRun(row.id, { ...message, ...sender(c) });
    return summary(getConversation(row.id)!, c);
  }), 201);
});
/** What was saved in memory since the last message of the user, so the app can say so. */
const remembered = (id: string) => all<MemoryRow>(`SELECT * FROM memories WHERE conversation_id = ?
  AND created_at >= (SELECT max(created_at) FROM messages WHERE conversation_id = ? AND json_extract(body, '$.role') = 'user') ORDER BY id`, id, id).map((m) => ({ id: m.id, text: m.text, replaced: m.replaced }));
api.get('/conversations/:id', (c) => {
  const row = conversation(c);
  const run = get<RunRow>('SELECT * FROM runs WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1', row.id);
  return c.json({
    ...summary(row, c), ...messagePage(row.id, number(c.req.query('limit'), 100, 1000)), live: liveState(row.id),
    queued: run?.status === 'running' || run?.status === 'waiting' ? queuedMessages(run.id).map((m) => m.text || m.files?.map((f) => f.name).join(', ')) : [],
    pendingRuns: pendingRuns(row.id).length, parentId: row.parent_id, taskId: taskOf(row.id)?.id ?? null, settled: !!run?.settled, browser: pageInfo(row.id), remembered: remembered(row.id),
    helpers: all<ConversationRow>('SELECT * FROM conversations WHERE parent_id = ? ORDER BY rowid', row.id).map((h) => ({
      id: h.id, title: h.title, status: get<RunRow>('SELECT * FROM runs WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1', h.id)?.status ?? 'stopped',
    })),
    run: run ? { id: run.id, status: run.status, error: run.error, retryAt: run.status === 'running' ? run.retry_at : null } : null,
  });
});
api.get('/conversations/:id/messages', (c) => c.json(messagePage(conversation(c).id, number(c.req.query('limit'), 100, 1000), Number(c.req.query('before')) || undefined)));
api.get('/messages/:id', (c) => {
  const row = get<MessageRow>('SELECT * FROM messages WHERE id = ?', Number(param(c)) || 0);
  if (!row) throw missing();
  return c.json(publicMessage(row));
});
api.patch('/conversations/:id', async (c) => {
  const row = conversation(c);
  const input = await body(c);
  if (typeof input.title === 'string' && input.title.trim()) exec('UPDATE conversations SET title = ? WHERE id = ?', input.title.trim().slice(0, 200), row.id);
  if (input.settled === true) settle(row.id);
  if (typeof input.unread === 'boolean') exec('UPDATE conversations SET unread = ? WHERE id = ?', input.unread ? 1 : 0, row.id);
  if (typeof input.model === 'string') {
    if (!can('models')) throw refused();
    try { resolveModel(input.model); } catch (e) { throw bad((e as Error).message); }
    exec('UPDATE conversations SET model = ?, own_model = 1 WHERE id = ?', input.model, row.id);
    wake(row.id); // a run that waits for its provider goes on with the new model
  }
  publish({ type: 'conversation', id: row.id });
  return c.json(summary(getConversation(row.id)!, c));
});
api.delete('/conversations/:id', (c) => {
  deleteConversation(conversation(c).id);
  return c.json({ ok: true });
});

function readMessage(input: Record<string, unknown>) {
  const sent = Array.isArray(input.files) ? input.files : [];
  if (sent.length > 10) throw bad('A message can have 10 files at most.');
  const files = sent.map((f): FileRef => {
    if (typeof f?.path !== 'string' || typeof f?.name !== 'string' || typeof f?.mime !== 'string') throw bad('An attachment is not valid.');
    let size;
    try { size = readWorkspaceFile(f.path).length; } catch { throw bad(`The attachment ${f.name} is no longer there.`); }
    return { path: f.path, name: f.name, mime: f.mime, size };
  });
  const spoken = input.spoken === true;
  if (!files.length) return { text: text(input.text, 'text'), files, spoken };
  return { spoken, text: typeof input.text === 'string' ? input.text.trim() : '', files };
}
api.post('/conversations/:id/messages', async (c) => {
  const row = conversation(c);
  if (row.parent_id) throw bad('This is the work of a helper. Reply in the main conversation.');
  const input = await body(c);
  const message = readMessage(input);
  attempt(() => checkStart(row.model));
  return c.json(once(c, input, () => {
    if (typeof input.replaces === 'number') rewind(row.id, input.replaces);
    return { runId: startRun(row.id, { ...message, ...sender(c) }) };
  }), 202);
});
api.post('/conversations/:id/stop', (c) => { stopRun(conversation(c).id); return c.json({ ok: true }); });
api.post('/runs/:id/retry', (c) => {
  if (!attempt(() => retryRun(param(c)))) throw missing();
  return c.json({ ok: true });
});

api.get('/conversations/:id/browser', async (c) => {
  try { return c.json(await view(conversation(c).id)); } catch (e) { throw e instanceof HTTPException ? e : bad((e as Error).message); }
});
api.post('/conversations/:id/browser', async (c) => {
  const { id } = conversation(c);
  const input = await body(c);
  try { await userInput(id, input); return c.json(await view(id)); } catch (e) { throw bad(/Timeout|net::/.test((e as Error).message) ? 'This page does not load.' : (e as Error).message.split('\n')[0]); }
});
api.delete('/browser', async (c) => { await forgetSignIns(); return c.json({ ok: true }); });

api.post('/speech', async (c) => {
  if (!config.speechUrl) throw bad('Speech is not set up on this server.');
  const file = (await c.req.parseBody()).file;
  stillMay('voice');
  const stop = monthlyStop();
  if (stop) throw bad(stop);
  if (!(file instanceof File)) throw bad('Send a recording in the field "file".');
  try { return c.json({ text: await transcribe(file) }); } catch (e) { throw new HTTPException(502, { message: (e as Error).message }); }
});

const meeting = (c: Ctx) => {
  const row = getMeeting(param(c));
  if (!row) throw missing();
  return row;
};
api.get('/meeting-routines', (c) => c.json(listRoutines()));
api.post('/meeting-routines', async (c) => { const input = await body(c); return c.json(once(c, input, () => attempt(() => saveRoutine(input)!)), 201); });
api.patch('/meeting-routines/:id', async (c) => {
  const input = await body(c);
  const saved = attempt(() => saveRoutine(input, param(c)));
  if (!saved) throw missing();
  return c.json(saved);
});
api.delete('/meeting-routines/:id', (c) => { if (!deleteRoutine(param(c))) throw missing(); return c.json({ ok: true }); });
api.get('/meetings', (c) => c.json(listMeetings()));
api.post('/meetings', async (c) => {
  const input = await body(c);
  const sound = input.file === undefined ? undefined : text(input.file, 'file', 1000);
  if (sound) try { openWorkspaceFile(sound).close(); } catch { throw missing(); }
  return c.json(once(c, input, () => attempt(() => startMeeting({ routineId: text(input.routineId, 'routineId', 100), title: typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim().slice(0, 100) : '', person: personOf(c.get('device')), sound }))), 201);
});
/** The sound comes in small pieces while the meeting goes on. A piece that is sent again changes nothing. */
api.post('/meetings/:id/sound', async (c) => {
  meeting(c);
  const { file } = await c.req.parseBody();
  if (!(file instanceof File)) throw bad('Send one file in the field "file".');
  const content = Buffer.from(await file.arrayBuffer());
  stillMay('voice');
  const { id } = meeting(c);
  return c.json({ size: attempt(() => addSound(id, Number(c.req.query('part')), Number(c.req.query('from')), c.req.query('type') ?? '', content)) });
});
api.post('/meetings/:id/finish', async (c) => {
  const { id } = meeting(c);
  const { seconds } = await body(c);
  attempt(() => finishMeeting(id, typeof seconds === 'number' && seconds > 0 ? Math.min(Math.round(seconds), 86_400) : 0));
  return c.json(publicMeeting(getMeeting(id)!));
});
api.post('/meetings/:id/retry', async (c) => {
  const { id } = meeting(c);
  const { target } = await body(c);
  attempt(() => retryMeeting(id, typeof target === 'string' ? target : undefined));
  return c.json(publicMeeting(getMeeting(id)!));
});
api.delete('/meetings/:id', async (c) => { await deleteMeeting(meeting(c).id); return c.json({ ok: true }); });

api.get('/approvals', (c) => c.json(pendingApprovals()));
api.post('/approvals/:id', async (c) => {
  const { approve, always } = await body(c);
  if (typeof approve !== 'boolean') throw bad('"approve" must be true or false.');
  decide(param(c), approve, always === true);
  return c.json({ ok: true });
});

const publicMemory = (m: MemoryRow) => ({ id: m.id, text: m.text, createdAt: m.created_at });
api.get('/memories', (c) => c.json(listMemories().map(publicMemory)));
api.post('/memories', async (c) => {
  const input = await body(c);
  const memory = text(input.text, 'text', 5000);
  return c.json(once(c, input, () => {
    exec('INSERT INTO memories (text, created_at) VALUES (?, ?)', memory, now());
    publish({ type: 'memories' });
    return { ok: true };
  }), 201);
});
api.patch('/memories/:id', async (c) => {
  if (!exec('UPDATE memories SET text = ? WHERE id = ?', text((await body(c)).text, 'text', 5000), param(c)).changes) throw missing();
  publish({ type: 'memories' });
  return c.json({ ok: true });
});
api.delete('/memories/:id', (c) => {
  keepMemory(Number(param(c)) || 0);
  if (!exec('DELETE FROM memories WHERE id = ?', param(c)).changes) throw missing();
  publish({ type: 'memories' });
  return c.json({ ok: true });
});

/** Conversations, memories, goals and tasks that were deleted in the last month. */
api.get('/deleted', (c) => c.json(listDeleted()));
api.post('/deleted/:id/restore', (c) => {
  const back = putBack(Number(param(c)) || 0);
  if (!back) throw missing();
  if (back.kind === 'task') resumeTask(back.ref);
  return c.json({ ok: true });
});
api.delete('/deleted/:id', (c) => {
  if (!deleteForGood(Number(param(c)) || 0)) throw missing();
  return c.json({ ok: true });
});

const goal = (c: Ctx) => { if (!get('SELECT 1 FROM goals WHERE id = ?', Number(param(c)) || 0)) throw missing(); };
const goalInput = (input: Record<string, unknown>) => ({
  ...(input.title === undefined ? {} : { title: text(input.title, 'title', 200) }),
  ...Object.fromEntries(([['notes', 'notes'], ['nextStep', 'next_step'], ['waitingOn', 'waiting_on'], ['due', 'due']] as const)
    .filter(([name]) => typeof input[name] === 'string').map(([name, column]) => [column, String(input[name]).trim().slice(0, 5000)])),
});
api.get('/goals', (c) => c.json(listGoals()));
api.post('/goals', async (c) => {
  const input = await body(c);
  return c.json(once(c, input, () => { attempt(() => createGoal({ notes: '', next_step: '', ...goalInput(input), title: text(input.title, 'title', 200) })); return { ok: true }; }), 201);
});
api.patch('/goals/:id', async (c) => {
  goal(c);
  const input = await body(c);
  if (input.done !== undefined && typeof input.done !== 'boolean') throw bad('"done" must be true or false.');
  attempt(() => updateGoal(Number(param(c)), { ...goalInput(input), ...(input.done === undefined ? {} : { done: input.done as boolean }) }));
  return c.json({ ok: true });
});
api.delete('/goals/:id', (c) => { goal(c); deleteGoal(Number(param(c))); return c.json({ ok: true }); });

api.get('/skills', (c) => c.json(listSkills()));
api.put('/skills/:name', async (c) => {
  const input = await body(c);
  try { saveSkill(param(c, 'name'), text(input.description, 'description', 500), text(input.instructions, 'instructions', 20_000)); } catch (e) { throw bad((e as Error).message); }
  return c.json({ ok: true });
});
api.delete('/skills/:name', (c) => { deleteSkill(param(c, 'name')); return c.json({ ok: true }); });

api.get('/checkins', (c) => c.json(checkinSettings()));
api.patch('/checkins', async (c) => {
  try { saveCheckinSettings(await body(c)); } catch (e) { throw bad((e as Error).message); }
  return c.json(checkinSettings());
});
api.post('/checkins/run', async (c) => {
  if (!defaultModel()) throw bad('Choose a default model first.');
  return c.json({ conversationId: await runCheckinNow() });
});

const task = (c: Ctx) => {
  const row = getTask(param(c));
  if (!row) throw missing();
  return row;
};
api.get('/tasks', (c) => c.json(listTasks()));
api.post('/tasks', async (c) => {
  const all = await body(c);
  const input = taskInput(all);
  return c.json(once(c, all, () => attempt(() => createTask({ person: personOf(c.get('device')), ...input, title: text(input.title, 'title'), instructions: text(input.instructions, 'instructions') }, true))), 201);
});
/** Tasks that keep a page up to date. Changing, pausing, running and deleting one goes through /tasks. */
api.get('/dashboards', (c) => c.json(listDashboards()));
api.post('/dashboards', async (c) => {
  const all = await body(c);
  const input = taskInput(all);
  return c.json(once(c, all, () => {
    const { id } = attempt(() => createDashboard({ person: personOf(c.get('device')), ...input, title: text(input.title, 'title'), instructions: text(input.instructions, 'instructions') }, true));
    return listDashboards().find((d) => d.id === id)!;
  }), 201);
});
api.patch('/tasks/:id', async (c) => {
  const row = task(c);
  const { enabled, ...input } = await body(c);
  const changes = taskInput(input);
  if (Object.keys(changes).length) attempt(() => updateTask(row.id, changes, true));
  if (typeof enabled === 'boolean') {
    const { run_at } = getTask(row.id)!;
    if (enabled && run_at && new Date(run_at) <= new Date()) throw bad('The moment of this task has passed. Give it a new one.');
    chooseTask(row.id, enabled);
  }
  return c.json(listTasks().find((t) => t.id === row.id));
});
api.post('/tasks/:id/run', async (c) => {
  const { id } = task(c);
  const queued = await fire(id, undefined, false);
  return c.json({ queued, conversationId: getTask(id)?.conversation_id ?? null });
});
api.post('/tasks/:id/later', async (c) => {
  const row = task(c);
  const { at } = await body(c);
  const planned = attempt(() => remindLater(row.id, text(at, 'at')));
  if (row.conversation_id) settle(row.conversation_id);
  return c.json(planned);
});
/** The assistant only knows the first part of an id, so a link of it has that. */
const spoken = (c: Ctx) => { let row; try { row = findTask(param(c)); } catch { /* not there */ } if (!row?.spoken) throw missing(); return row; };
const wav = (c: Ctx, sound: Buffer) => c.body(new Uint8Array(sound), 200, { 'content-type': 'audio/wav', 'cache-control': 'private, no-store' });
/** What a task that is read aloud had to say the last time. */
api.get('/tasks/:id/update', (c) => c.json(publicUpdate(spoken(c))));
/** Waits while the sound is made. Without one, the app reads the text with the voice of the device. */
api.get('/tasks/:id/sound', async (c) => {
  const sound = await soundOf(spoken(c));
  if (!sound) throw new HTTPException(404, { message: 'This update has no sound. Read the text aloud on the device.' });
  return wav(c, sound);
});
api.get('/voices/:name/example', needs('voice'), async (c) => {
  const voice = param(c, 'name'), stop = monthlyStop();
  if (!knownReadVoice(voice)) throw missing();
  if (stop) throw bad(stop);
  try { return wav(c, await example(voice)); } catch (e) { throw new HTTPException(502, { message: (e as Error).message }); }
});
api.delete('/tasks/:id', (c) => { const { id } = task(c); attempt(() => deleteTask(id)); return c.json({ ok: true }); });

api.get('/files', async (c) => c.json(await listWorkspace()));
api.post('/files', async (c) => {
  const file = (await c.req.parseBody()).file;
  if (!(file instanceof File)) throw bad('Send one file in the field "file".');
  if (file.size > config.maxUploadBytes) throw new HTTPException(413, { message: `That file is too large. A file can be ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB at most.` });
  const content = Buffer.from(await file.arrayBuffer());
  stillMay();
  const saved = saveUpload(file.name, content);
  return c.json({ path: saved, name: file.name, mime: file.type || 'application/octet-stream', size: file.size } satisfies FileRef, 201);
});
api.get('/files/content', (c) => {
  const name = c.req.query('path') ?? '';
  let file;
  try { file = openWorkspaceFile(name); } catch { throw missing(); }
  // Apps ask for a part when a download broke off, or to play a recording.
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '') ?? [];
  const part = !!(from || to) && file.size > 0;
  const start = part ? (from ? Number(from) : Math.max(0, file.size - Number(to))) : 0;
  const end = part && from && to ? Math.min(Number(to), file.size - 1) : file.size - 1;
  if (part && start > end) {
    file.close();
    return c.json({ error: 'That part is not in the file.', code: 'invalid' }, 416, { 'content-range': `bytes */${file.size}` });
  }
  if (!file.size) file.close();
  return c.body(file.size ? Readable.toWeb(file.read(start, end)) as ReadableStream : '', part ? 206 : 200, {
    'accept-ranges': 'bytes', 'content-length': String(end - start + 1), ...(part ? { 'content-range': `bytes ${start}-${end}/${file.size}` } : {}),
    'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(name))}`,
  });
});
/** The contents of an Office file, for a phone that cannot open it. */
api.get('/files/preview', async (c) => {
  const name = c.req.query('path') ?? '';
  try { openWorkspaceFile(name).close(); } catch { throw missing(); }
  if (!hasPreview(name) || !canRun()) throw bad('This kind of file cannot be shown here.');
  try { return c.json(await preview(name)); } catch (e) {
    console.error('Preview failed:', (e as Error).message.slice(0, 500));
    if (e instanceof Busy) throw new HTTPException(502, { message: 'I am too busy to open this file now. Try again in a moment.' });
    throw bad('This kind of file cannot be shown here.');
  }
});
api.delete('/files', async (c) => {
  try { await withVersions(() => deleteWorkspaceFile(c.req.query('path') ?? '')); } catch { throw missing(); }
  return c.json({ ok: true });
});

/** What was changed or deleted in the last month, and can be put back. */
api.get('/files/versions', (c) => c.json(listVersions()));
api.post('/files/versions/:id/restore', async (c) => {
  const restored = await restoreVersion(Number(param(c)) || 0);
  if (!restored) throw missing();
  return c.json({ path: restored });
});

api.get('/tools', async (c) => c.json(await listToolPolicies()));
api.put('/tools/:name', async (c) => {
  const { policy } = await body(c);
  if (policy !== 'allow' && policy !== 'ask' && policy !== 'deny') throw bad('"policy" must be allow, ask or deny.');
  if (!(await knowsTool(param(c, 'name')))) throw missing();
  setPolicy(param(c, 'name'), policy);
  // Text can leave through any address that is opened, so asking for one and not for the others would not help.
  if (param(c, 'name') === 'read_page' && policy === 'ask') for (const other of ['browser_open', 'download_file']) if (policyFor(other) === 'allow') setPolicy(other, 'ask');
  return c.json({ ok: true });
});

api.get('/calendars', (c) => c.json(listCalendars()));
api.post('/calendars', async (c) => {
  const input = await body(c);
  try { return c.json(await addCalendar(text(input.name, 'name', 40), text(input.url, 'url', 2000)), 201); } catch (e) { throw e instanceof HTTPException ? e : bad((e as Error).message); }
});
api.delete('/calendars/:id', (c) => { if (!removeCalendar(param(c))) throw missing(); return c.json({ ok: true }); });

api.get('/connectors', async (c) => c.json(await listConnectors()));
api.post('/connectors', async (c) => {
  const input = await body(c);
  const name = text(input.name, 'name', 40);
  const url = text(input.url, 'url', 2000);
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw bad('The address must start with https:// or http://.');
  if (get('SELECT 1 FROM connectors WHERE name = ?', name)) throw bad('There already is a connector with that name.');
  const optional = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 5000) : '');
  const clientId = optional(input.clientId);
  const client = clientId ? { client: { client_id: clientId, ...(optional(input.clientSecret) ? { client_secret: optional(input.clientSecret) } : {}) } } : {};
  exec('INSERT INTO connectors (id, prefix, name, url, token, oauth) VALUES (?, ?, ?, ?, ?, ?)', randomUUID(), freePrefix(name), name, url, optional(input.token), JSON.stringify(client));
  return c.json(await listConnectors(), 201);
});
api.post('/connectors/finish', async (c) => {
  const answer = new URLSearchParams(text((await body(c)).answer, 'answer', 10_000));
  const row = await finishSignIn(Object.fromEntries(answer)).catch((e: Error) => { throw bad(e.message); });
  disconnect(row.id);
  return c.json(await listConnectors());
});
api.post('/connectors/:id/sign-in', async (c) => {
  const row = get<ConnectorRow>('SELECT * FROM connectors WHERE id = ?', param(c));
  if (!row) throw missing();
  const origin = text((await body(c)).origin, 'origin', 300);
  if (!URL.canParse(origin) || !/^https?:$/.test(new URL(origin).protocol)) throw bad('"origin" must be the address of this server.');
  try { return c.json({ url: await startSignIn(row, new URL(origin).origin) }); } catch (e) { throw bad(`Signing in did not start: ${(e as Error).message}`); }
});
api.patch('/connectors/:id', async (c) => {
  const { enabled } = await body(c);
  if (!exec('UPDATE connectors SET enabled = ? WHERE id = ?', enabled ? 1 : 0, param(c)).changes) throw missing();
  disconnect(param(c));
  return c.json(await listConnectors());
});
api.delete('/connectors/:id', (c) => {
  if (!removeConnector(param(c))) throw missing();
  return c.json({ ok: true });
});

/** A browser sends its push subscription; the native apps send { "type": "fcm", "token": their Firebase installation ID }. */
api.post('/push', async (c) => {
  const input = await body(c) as { type?: unknown; token?: unknown; endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (input.type === 'fcm') {
    if (!nativePush) throw bad('This server has no Firebase key yet. Set FCM_SERVICE_ACCOUNT.');
    addFcm(c.get('device'), text(input.token, 'token', 4000));
    return c.json({ ok: true }, 201);
  }
  const endpoint = text(input.endpoint, 'endpoint', 2000);
  try {
    addWebPush(c.get('device'), { endpoint, keys: { p256dh: text(input.keys?.p256dh, 'p256dh', 500), auth: text(input.keys?.auth, 'auth', 500) } });
  } catch { throw bad('That is not a valid push subscription.'); }
  return c.json({ ok: true }, 201);
});
api.post('/push/test', async (c) => {
  try { await testPush(c.get('device'), Math.min(Number(c.req.query('in')) || 0, 30) * 1000); } catch (error) { throw bad((error as Error).message); }
  return c.json({ ok: true });
});
api.delete('/push', (c) => { removePush(c.get('device'), c.req.query('endpoint') ?? ''); return c.json({ ok: true }); });
api.all('*', () => { throw missing(); });
