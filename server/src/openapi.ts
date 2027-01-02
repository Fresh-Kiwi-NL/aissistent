/**
 * The description of the API for the Android and Apple apps, served at /api/v1/openapi.json.
 * A test checks that it lists exactly the routes that exist.
 */
import { readFileSync } from 'node:fs';
import { LANGUAGES } from '../../languages/translate.mts';
import { MANAGE, PERMISSIONS, SIGN_INS, USE } from './permissions.ts';

export const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

type Schema = Record<string, unknown>;
const s = { type: 'string' }, n = { type: 'integer' }, b = { type: 'boolean' };
const orNull = (x: Schema) => ({ anyOf: [x, { type: 'null' }] });
const list = (items: Schema) => ({ type: 'array', items });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const one = (...values: string[]) => ({ type: 'string', enum: values });
/** Fields whose name ends in "?" may be left out. */
const obj = (fields: Record<string, Schema>): Schema => ({
  type: 'object', required: Object.keys(fields).filter((k) => !k.endsWith('?')),
  properties: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k.replace(/\?$/, ''), v])),
});

const ok = obj({ ok: b });
const status = one('running', 'waiting', 'done', 'error', 'stopped');
const file = obj({ path: s, name: s, mime: s, size: n });
const resend = { 'clientId?': { ...s, description: 'Any unique text. Sending it again gives the first answer and does nothing twice.' } };
const newMessage = { 'text?': s, 'files?': list(file), 'spoken?': b, ...resend };
const page = { messages: list(ref('Message')), more: { ...b, description: 'There are earlier messages.' } };
const taskFields = { 'title?': s, 'instructions?': s, 'cron?': { ...s, description: 'Five fields, in the time zone of the server.' }, 'at?': { ...s, description: 'Date and time with UTC offset.' }, 'on_event?': b, 'manual?': { ...b, description: 'Only for a dashboard: update it when the user asks, without a schedule.' }, 'quiet?': { ...b, description: 'Only tell the user when there is something to know.' }, 'spoken?': { ...one('', ...Object.keys(LANGUAGES)), description: 'The language in which the result is read aloud, or empty for one that is only read on the screen. Not for a dashboard.' }, 'person?': { ...s, description: 'Who it is for. Empty for everyone. Left out, it is for the person of this device.' } };
const send = { ...one('both', 'notes', 'transcript'), description: 'What goes there.' };
const routineFields = { 'instructions?': s, 'keepSound?': b, 'targets?': { ...list(obj({ 'id?': { ...s, description: 'Of one that was there already, to keep its key.' }, kind: one('web', 'service'), 'send?': send, 'url?': s, 'header?': s, 'secret?': { ...s, description: 'Is never sent back. Left out, the saved one stays.' }, 'tool?': s, 'instructions?': s })), description: 'All of them, because they replace the ones there were.' } };
const sharedTask = { 'cron?': taskFields['cron?'], 'at?': taskFields['at?'], 'auto?': b };
const goalFields = { 'notes?': s, 'nextStep?': s, 'waitingOn?': s, 'due?': { ...s, description: 'A date like 2027-01-31, or empty.' } };

const permission = { ...one(...PERMISSIONS), description: `What a role allows. About using the assistant: ${USE.join(', ')}. About running the organization: ${MANAGE.join(', ')}.` };
const color = { ...s, description: 'Such as #1a2b3c, or empty for the colour of the app.' };
const wantedLook = { 'assistantName?': s, 'color?': color, 'second?': color, 'mascot?': one('kiwi', 'cat', 'robot', 'drop', 'letter', 'picture') };
const wantedRules = { 'instructions?': s, 'models?': list(s), 'defaultModel?': s, 'monthly?': { type: 'number' } };
const wantedMember = { 'name?': s, 'email?': s, 'role?': s };
const tenant = obj({ id: s, name: s, slug: s, home: b, members: n, cap: { type: 'number', description: 'Dollars a month for everyone in it together at most. 0 for no limit.' }, cost: { type: 'number', description: 'Dollars in the last 30 days.' }, month: { type: 'number', description: 'Dollars in this month.' }, createdAt: s });
const link = { ...s, description: 'Give the person the address of the app with /#/invite/ and this behind it. It works for 7 days.' };
const wantedSso = {
  'enabled?': b, 'issuer?': { ...s, description: 'The address of the OpenID Connect service.' }, 'clientId?': s, 'clientSecret?': { ...s, description: 'Is never sent back. Left out, the saved one stays.' }, 'label?': { ...s, description: 'The text on the button.' },
  'autoCreate?': { ...b, description: 'People with an address at one of "domains" get an account when they first sign in.' }, 'domains?': list(s), 'defaultRole?': s, 'groupClaim?': s, 'groups?': list(obj({ group: s, role: s })), 'required?': { ...b, description: 'Only owners can still use a password.' },
};
const filled = (fields: Record<string, Schema>) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k.replace('?', ''), v]));
const member = obj({ id: s, name: s, email: s, role: s, roleName: s, state: one('active', 'invited', 'off'), sso: { ...b, description: 'Signed in with the service of the organization.' }, canHavePassword: b, you: b, serverOwner: b, manageable: { ...b, description: 'Whether you may change this account.' }, lastSeenAt: orNull(s) });
const role = obj({ id: s, name: s, permissions: list(permission), builtIn: b, assignable: { ...b, description: 'Whether you may give it. Nobody can give more than they have.' }, members: n });

const taskShown = { id: s, title: s, person: { ...s, description: 'Who it is for. Empty for everyone.' }, instructions: s, quiet: { ...b, description: 'The user only hears about it when there is something to know.' }, dashboard: { ...b, description: 'It keeps a page up to date. See GET /dashboards.' }, spoken: { ...s, description: 'The language in which the result is read aloud. Empty for one that is only read on the screen. See GET /tasks/{id}/update.' }, schedule: { ...s, description: 'Empty for a dashboard that is only updated when the user asks.' }, recurring: b, enabled: b, shared: { ...b, description: 'It comes from the organization, so it can be paused and not changed or deleted.' }, lastRunAt: orNull(s), failed: { ...b, description: 'The last time ended without a result.' }, nextRunAt: orNull(s), conversationId: orNull(s), hook: orNull(s) };

const schemas: Record<string, Schema> = {
  Look: obj({ assistantName: s, color, second: color, mascot: wantedLook['mascot?'], picture: { ...s, description: 'Changes with the picture. Empty without one. The picture is at /organizations/{id}/picture.' } }),
  Organization: obj({ id: s, name: s, slug: { ...s, description: 'The short name, for the address of the sign-in screen: /#/at/ and this.' }, look: ref('Look'), rules: { ...obj({ ...filled(wantedRules), cap: { type: 'number', description: 'The most that whoever runs the server allows per month for everyone together.' } }), description: 'What counts for everyone: instructions for the assistant, the models people may use (empty for all), the model of new people, and dollars per person per month (0 for no limit).' } }),
  Door: obj({ id: s, name: s, slug: s, look: ref('Look'), sso: orNull(obj({ label: s, required: b })) }),
  Sso: obj({ ...Object.fromEntries(Object.entries(filled(wantedSso)).filter(([k]) => k !== 'clientSecret')), hasSecret: b, callback: { ...s, description: 'The path of the redirect address to fill in at the service.' } }),
  Error: obj({ error: { ...s, description: 'What went wrong, in words for the user.' }, code: one('invalid', 'signed_out', 'not_allowed', 'not_found', 'conflict', 'too_large', 'too_many', 'service_failed', 'server_error') }),
  Conversation: obj({ id: s, title: s, model: s, updatedAt: s, unread: b, status: one('idle', 'running', 'waiting'), reminder: { ...orNull(obj({ taskId: orNull(s), title: s, text: s, person: s, spoken: { ...b, description: 'It is a spoken update. See GET /tasks/{id}/update.' } })), description: 'Set while the user has not seen what a scheduled task had to say. Show it on every screen, with a way to hear it again later.' } }),
  Run: obj({ id: s, status, error: orNull(s), retryAt: { ...orNull(s), description: 'Set while the run waits to try its model provider again; "error" then says why.' } }),
  Message: {
    description: 'One of three kinds, told apart by "role".', oneOf: [
      obj({ id: n, createdAt: s, runId: orNull(s), role: one('user'), text: s, 'files?': list(file), 'spoken?': b, 'from?': { ...s, description: 'Who uses the device it came from, when that was filled in.' }, 'relayed?': { ...b, description: 'Work that the voice handed over during live talking, not words of the user.' }, 'sentAt?': { ...s, description: 'When it was sent, in the time zone of the server.' }, 'source?': one('task', 'checkin', 'helper') }),
      obj({ id: n, createdAt: s, runId: { ...orNull(s), description: 'Empty for what was said during live talking.' }, role: one('assistant'), text: s, 'thinking?': s, toolCalls: list(obj({ id: s, name: s, args: { type: 'object' } })), 'model?': s }),
      obj({ id: n, createdAt: s, runId: s, role: one('tool'), callId: s, name: s, result: s, 'isError?': b, 'clipped?': { ...b, description: 'The result is shortened; GET /messages/{id} has all of it.' }, 'files?': { ...list(obj({ path: s, size: n })), description: 'Files that this made or changed.' }, 'decision?': { ...obj({ approved: b, question: s }), description: 'The user was asked about this step, and what they said.' } }),
    ],
  },
  Task: obj(taskShown),
  Dashboard: { ...obj({
    ...taskShown, state: { ...one('updating', 'waiting', 'failed', 'ready'), description: '"waiting" means that it needs the user, in its conversation. "failed" means that the page still shows what it had before.' }, error: orNull(s), updatedAt: orNull(s),
    content: { ...orNull(ref('DashboardContent')), description: 'Empty until it was filled once.' },
  }), description: 'A task that keeps a page up to date. Change, pause, run and delete it as a task.' },
  DashboardContent: obj({
    attention: { ...s, description: 'What the user has to know now. Empty when nothing stands out.' }, spoken: { ...s, description: 'What to read aloud.' }, sources: list(obj({ title: s, url: s })),
    blocks: { ...list({ oneOf: [
      obj({ type: one('figures', 'list'), 'title?': s, items: list(obj({ label: s, 'value?': s, 'change?': s, 'mood?': { ...one('good', 'bad', 'neutral'), description: 'Whether the change is good for the user.' }, 'note?': s, 'url?': s })) }),
      obj({ type: one('chart'), 'title?': s, kind: one('line', 'bar'), 'unit?': s, labels: list(s), series: list(obj({ name: s, values: { ...list({ anyOf: [{ type: 'number' }, { type: 'null' }] }), description: 'One for each label.' } })) }),
      obj({ type: one('table'), 'title?': s, columns: list(s), rows: list(list(s)) }),
      obj({ type: one('text'), 'title?': s, text: { ...s, description: 'With Markdown.' } }),
    ] }), description: 'In the order in which to show them.' },
  }),
  MeetingRoutine: obj({ id: s, title: s, instructions: { ...s, description: 'What to make of the transcript. Empty for only the transcript.' }, keepSound: b, targets: { ...list(ref('MeetingTarget')), description: 'Empty for one of the organization. "places" says where that goes.' }, 'shared?': { ...b, description: 'It comes from the organization, so it cannot be changed here.' }, 'places?': list(obj({ name: s, ready: { ...b, description: 'False when this person has to connect the service first.' } })) }),
  SharedPage: obj({ id: s, title: s, text: s, updatedAt: s }),
  SharedTask: obj({ id: s, title: s, instructions: s, schedule: s, recurring: b, auto: { ...b, description: 'On for everyone until someone pauses it. Otherwise everyone turns it on themselves.' } }),
  MeetingTarget: { description: 'Where the result goes.', oneOf: [
    obj({ id: s, kind: one('web'), send, url: s, header: { ...s, description: 'The header in which a key goes along, such as Authorization. Empty for none.' }, hasSecret: b }),
    obj({ id: s, kind: one('service'), send, tool: { ...s, description: 'A tool of a connected service, by its name in GET /tools. In this routine it does not ask first.' }, instructions: s }),
  ] },
  Meeting: obj({
    id: s, routineId: orNull(s), title: s, status: { ...one('recording', 'writing', 'sending', 'done', 'error'), description: 'After "error", POST /meetings/{id}/retry goes on where it stopped.' }, seconds: n, error: orNull(s), conversationId: { ...orNull(s), description: 'Where the result is.' }, transcript: { ...orNull(s), description: 'The path of the file.' },
    deliveries: list(obj({ target: s, name: s, state: one('waiting', 'sending', 'sent', 'failed'), detail: { ...s, description: 'What the service said, or why it failed.' } })), createdAt: s, updatedAt: s,
  }),
  Approval: obj({ id: s, conversationId: s, title: s, tool: s, question: { ...s, description: 'What the user decides about, in the language of the app. Empty when there is nothing better than the name of the tool.' }, details: list(obj({ name: { ...s, description: 'Empty when the text speaks for itself.' }, text: s })), args: { type: 'object', description: 'Exactly what the assistant asked for.' }, canAlways: { ...b, description: 'Whether "always" changes anything. It does not when only this step needs approval, such as an order.' }, callKey: s, createdAt: s }),
  Connector: obj({ id: s, name: s, url: s, enabled: b, hasToken: b, signIn: orNull(one('done', 'needed')), error: orNull(s), tools: list(s) }),
  Settings: obj({
    me: { ...obj({ id: s, name: s, email: s, role: s, roleName: s, permissions: list(permission), serverOwner: b, hasPassword: b, canHavePassword: b, accessBy: { ...orNull(obj({ how: one('password', 'address'), who: s, at: s })), description: 'The last time that someone else did something with which they could get in: they made the link with which the password was chosen, or changed the email address or the link to the sign-in service.' } }), description: 'The account that is signed in.' },
    organization: obj({ id: s, name: s, slug: s, home: { ...b, description: 'The organization of whoever runs the server.' }, shared: { ...b, description: 'There is more than one person in this organization.' }, emails: { ...b, description: 'There is more than one account on this server, so signing in takes an email address.' }, look: ref('Look'), instructions: { ...s, description: 'What whoever manages the organization asks of the assistant of everyone.' } }),
    ownAssistantName: { ...s, description: 'The name that this person chose. Empty for the one of the organization.' },
    person: { ...s, description: 'Who uses this device. Empty when that was not filled in.' }, people: { ...list(s), description: 'The names on all devices.' },
    assistantName: s, customInstructions: s, language: { ...s, description: 'The language of the app and of notifications, such as "nl". Empty until a client sets it.' }, defaultModel: s, backupModel: { ...s, description: 'Used when the model of a conversation keeps failing. Empty for none.' }, timezone: s, providers: list(s), pushPublicKey: s, nativePush: b, backgroundLimit: { ...n, description: 'Tokens a day for work in the background with models whose price is not known.' }, backgroundBudget: { type: 'number', description: 'Dollars a day for work in the background with models whose price is known.' }, autoMemory: { ...b, description: 'Lasting facts from conversations are saved without being asked.' },
    version: s, webSearch: b, browser: b, speech: b, recorder: { ...b, description: 'Meetings can be recorded and written out.' }, sandbox: b, services: { type: 'object', additionalProperties: s, description: 'Names of the connected services, by the first part of the names of their tools.' }, live: { ...orNull(obj({ provider: s, model: s, voice: s, voices: list(s) })), description: 'Set when live talking works. It goes over a WebSocket at /live, described in docs/live-voice.md.' },
    reading: { ...orNull(obj({ provider: s, model: s, voice: s, voices: list(s) })), description: 'Set when the server can read spoken updates aloud. Without it, the app uses the voice of the device.' },
  }),
  Event: {
    description: 'Sent over GET /events as server-sent events. "delta" adds text at "offset" to the answer that is being written.', oneOf: [
      obj({ type: one('conversation', 'conversation.deleted'), id: s }), obj({ type: one('message'), conversationId: s, message: ref('Message') }),
      { ...obj({ type: one('messages.removed'), conversationId: s, from: n }), description: 'The message with this id and all later ones are gone, because the user sent it again or changed it.' },
      obj({ type: one('delta'), conversationId: s, kind: one('text', 'thinking'), offset: n, text: s }),
      obj({ type: one('run'), conversationId: s, runId: s, status, 'error?': orNull(s), 'retryAt?': orNull(s) }),
      obj({ type: one('approvals', 'tasks', 'memories', 'goals', 'skills', 'meetings', 'settings') }),
    ],
  },
};
const checkins = obj({ enabled: b, perDay: n, preferences: s, nextAt: orNull(s), conversationId: orNull(s) });
const browserView = obj({ url: s, title: s, image: { ...s, contentEncoding: 'base64', contentMediaType: 'image/jpeg' }, width: n, height: n, secret: { ...b, description: 'The selected field is for a password, code or card number, so hide what the user types.' }, focused: { ...s, description: 'What is selected on the page, for people who cannot see the picture. Empty when nothing is.' }, dialog: { ...s, description: 'A question of the site that got no for an answer. Send a step of the type "yes" to agree after all, or "no" to leave it.' }, said: { ...s, description: 'What the site said in a window.' } });
const browserInput = {
  description: 'One step by the user. "x" and "y" are positions in the picture, in the "width" and "height" of the answer.', oneOf: [
    obj({ type: one('click'), x: { type: 'number' }, y: { type: 'number' } }), obj({ type: one('text'), text: s }),
    obj({ type: one('key'), text: one('Enter', 'Tab', 'Shift+Tab', 'Backspace', 'Escape', 'ArrowUp', 'ArrowDown') }),
    obj({ type: one('scroll'), y: { type: 'number' } }), obj({ type: one('back') }), obj({ type: one('open'), url: s }),
  ],
};
/** Marks a body that is sent as form data. */
const upload = obj({ file: { type: 'string', format: 'binary' } });

type Route = [method: string, path: string, summary: string, answer: Schema, body?: Schema, query?: string[]];
const open = new Set(['GET /health', 'GET /openapi.json', 'POST /login', 'GET /connectors/callback', 'GET /hooks/{secret}', 'POST /hooks/{secret}', 'GET /sign-in', 'GET /organizations/{id}/picture', 'GET /invites/{token}', 'POST /invites/{token}', 'POST /sso/start', 'GET /sso/callback', 'POST /sso/finish']);
export const routes: Route[] = [
  ['GET', '/health', 'Whether the server runs, and its version', obj({ ok: b, version: s })],
  ['GET', '/openapi.json', 'This description', { type: 'object' }],
  ['POST', '/login', 'Sign in and get a token for this device. Without "email" it is the password of the server', obj({ 'token?': s, 'organizations?': { ...list(obj({ slug: s, name: s })), description: 'Instead of a token, when the same address and password work in more than one organization. Ask which one and send its short name as "organization".' }, 'service?': { ...obj({ slug: s, name: s }), description: 'Instead of a token, when the password is right but this organization only signs in with its own service.' } }), obj({ 'email?': s, password: s, 'organization?': s, 'device?': s })],
  ['GET', '/sign-in', 'What the sign-in screen needs: how the organization looks, and whether an email address is needed', obj({ organization: orNull(ref('Door')), email: b, others: { ...b, description: 'There are more organizations on this server.' }, alone: { ...b, description: 'There is one account on this server.' } }), undefined, ['organization']],
  ['GET', '/organizations/{id}/picture', 'The picture of an organization', { type: 'string', format: 'binary' }],
  ['GET', '/invites/{token}', 'Who an invitation or a link for a new password is for', obj({ organization: ref('Door'), name: s, email: s, isNew: b, invitedBy: { ...s, description: 'Who made the invitation, when that is known.' }, password: { ...b, description: 'Whether this person can have a password. Otherwise they sign in with the service of the organization.' } })],
  ['POST', '/invites/{token}', 'Choose a password and sign in', obj({ token: s }), obj({ password: s, 'name?': s, 'device?': s })],
  ['POST', '/sso/start', 'Start single sign-on. Keep "key" on the device and open "url" in a browser. It comes back at /#/signed-in/{code}', obj({ url: s, key: s }), obj({ organization: s, origin: s, 'device?': s })],
  ['GET', '/sso/callback', 'Where the sign-in service sends the browser back to', s],
  ['POST', '/sso/finish', 'Trade the code and the key for a token', obj({ token: s }), obj({ code: s, key: s })],
  ['PATCH', '/account', 'Change your own name, email address or password', ok, obj({ 'name?': s, 'email?': s, 'password?': s, 'current?': { ...s, description: 'The password until now.' } })],
  ['GET', '/organization', 'Your organization', ref('Organization')],
  ['PATCH', '/organization', 'Change your organization', ref('Organization'), obj({ 'name?': s, 'slug?': s, 'look?': obj(wantedLook), 'rules?': obj(wantedRules) })],
  ['PUT', '/organization/picture', 'Use a picture as mascot: PNG, JPEG, GIF or WebP of at most 1 MB. Form data with the field "file"', ref('Organization'), upload],
  ['GET', '/organization/members', 'Who is in your organization, and the roles', obj({ members: list(member), roles: list(role) })],
  ['POST', '/organization/members', 'Invite someone', obj({ member, token: link }), obj({ ...wantedMember, email: s, 'mine?': { ...obj({ 'name?': s, 'email?': s, 'organization?': s }), description: 'With the first invitation: your own name and email address, and a name for the organization.' } })],
  ['PATCH', '/organization/members/{id}', 'Change someone, or turn their account off and on with "active"', member, obj({ ...wantedMember, 'active?': b, 'unlink?': { ...b, description: 'Forget who this is at the sign-in service, for someone who got another account there.' } })],
  ['DELETE', '/organization/members/{id}', 'Remove someone, with everything the assistant kept for them', ok],
  ['POST', '/organization/members/{id}/link', 'A new link with which someone chooses a password', obj({ token: link })],
  ['GET', '/organization/roles', 'The roles', list(role)],
  ['POST', '/organization/roles', 'Add a role', list(role), obj({ name: s, permissions: list(permission) })],
  ['PATCH', '/organization/roles/{id}', 'Change a role', list(role), obj({ 'name?': s, 'permissions?': list(permission) })],
  ['DELETE', '/organization/roles/{id}', 'Remove a role that nobody has', ok],
  ['GET', '/organization/sso', 'The settings of single sign-on', ref('Sso')],
  ['PATCH', '/organization/sso', 'Change single sign-on. When it is on, the service is asked first whether it works', ref('Sso'), obj(wantedSso)],
  ['GET', '/organization/usage', 'What each person used, never what for', obj({ monthly: { type: 'number' }, cap: { type: 'number', description: 'For everyone together, set by whoever runs the server.' }, month: { type: 'number', description: 'Dollars in this month, of everyone together.' }, gone: { ...obj({ tokens: n, cost: { type: 'number' }, unpriced: n }), description: 'Of people who were removed.' }, members: list(obj({ id: s, name: s, tokens: n, cost: { type: 'number' }, unpriced: { ...n, description: 'Tokens of models without a known price.' }, month: { type: 'number', description: 'Dollars in this month.' } })) }), undefined, ['days']],
  ['GET', '/organization/log', 'What was changed in the organization, and who signed in or tried to. "kind" is "changes" or "sign-ins"; without it you get both. Of a sign-in "about" says from where', list(obj({ id: n, at: s, who: s, action: one('invited', 'joined', 'role', 'off', 'on', 'removed', 'link', 'password', 'password_link', 'unlinked', 'no_groups', 'email', 'role_saved', 'role_removed', 'look', 'rules', 'named', 'sso', 'shared_saved', 'shared_removed', ...SIGN_INS), about: s })), undefined, ['before', 'limit', 'kind']],
  ['GET', '/organization/pages', 'What the organization wrote down for the assistant of everyone. Everyone in it can read this', list(ref('SharedPage'))],
  ['POST', '/organization/pages', 'Add a page for everyone', ref('SharedPage'), obj({ title: s, text: s, ...resend })],
  ['PATCH', '/organization/pages/{id}', 'Change a page', ref('SharedPage'), obj({ 'title?': s, 'text?': s })],
  ['DELETE', '/organization/pages/{id}', 'Remove a page', ok],
  ['GET', '/organization/skills', 'The skills that everyone gets', list(obj({ name: s, description: s, instructions: s }))],
  ['PUT', '/organization/skills/{name}', 'Add or change a skill for everyone', ok, obj({ description: s, instructions: s })],
  ['DELETE', '/organization/skills/{name}', 'Remove a skill for everyone', ok],
  ['GET', '/organization/tasks', 'The routines that the assistant of everyone does on a schedule', list(ref('SharedTask'))],
  ['POST', '/organization/tasks', 'Add a routine for everyone. Give "cron" or "at"', ref('SharedTask'), obj({ ...sharedTask, title: s, instructions: s, ...resend })],
  ['PATCH', '/organization/tasks/{id}', 'Change a routine for everyone', ref('SharedTask'), obj({ ...sharedTask, 'title?': s, 'instructions?': s })],
  ['DELETE', '/organization/tasks/{id}', 'Remove a routine for everyone', ok],
  ['GET', '/organization/meeting-routines', 'The routines for meetings that everyone can use, with everything whoever manages them needs', list(ref('MeetingRoutine'))],
  ['POST', '/organization/meeting-routines', 'Add a routine for meetings for everyone', ref('MeetingRoutine'), obj({ title: s, ...routineFields, ...resend })],
  ['PATCH', '/organization/meeting-routines/{id}', 'Change a routine for meetings for everyone', ref('MeetingRoutine'), obj({ 'title?': s, ...routineFields })],
  ['DELETE', '/organization/meeting-routines/{id}', 'Remove a routine for meetings for everyone', ok],
  ['GET', '/organizations', 'All organizations on this server. Only for whoever runs it', list(tenant)],
  ['POST', '/organizations', 'Add an organization and invite its first owner', obj({ organization: tenant, token: link }), obj({ name: s, email: s, 'mine?': { ...s, description: 'Your own email address, when you had none yet.' } })],
  ['PATCH', '/organizations/{id}', 'Set the most that everyone in it together may use in a month, in dollars', tenant, obj({ cap: { type: 'number' } })],
  ['POST', '/organizations/{id}/link', 'A new link for the first owner', obj({ token: link, email: s })],
  ['DELETE', '/organizations/{id}', 'Remove an organization with everyone in it and everything that was kept for them', ok],
  ['GET', '/connectors/callback', 'Where a connected service sends the browser back to. It passes the answer on to the app, at /#/connected/', s, undefined, ['state', 'code']],
  ['GET', '/hooks/{secret}', 'Start a task from another program', ok],
  ['POST', '/hooks/{secret}', 'Start a task from another program, with any text as body', ok],
  ['POST', '/logout', 'Sign out this device, or all of them', ok, undefined, ['everywhere']],
  ['GET', '/devices', 'Signed-in devices', list(obj({ id: s, name: s, person: { ...s, description: 'Who uses it. Empty when not filled in.' }, current: b, createdAt: s, lastSeenAt: s, push: orNull(one('web', 'fcm')) }))],
  ['PATCH', '/devices/{id}', 'Say who uses a device, so the assistant knows who is talking', ok, obj({ person: s })],
  ['DELETE', '/devices/{id}', 'Sign out one device', ok],
  ['POST', '/alive', 'Answer to a ping in the event stream, only while the user touched the app in the last 45 seconds. Without it the device counts as unattended and gets notifications', ok],
  ['GET', '/events', 'Stream of events. Close it when the app goes to the background; reload what is on screen after connecting', ref('Event')],
  ['GET', '/settings', 'Settings and what this server can do', ref('Settings')],
  ['PATCH', '/settings', 'Change settings', ok, obj({ 'assistantName?': s, 'customInstructions?': s, 'language?': one(...Object.keys(LANGUAGES)), 'defaultModel?': s, 'backupModel?': s, 'backgroundLimit?': n, 'backgroundBudget?': { type: 'number' }, 'autoMemory?': b, 'liveVoice?': s, 'readVoice?': { ...s, description: 'The voice for spoken updates, one of "reading.voices".' } })],
  ['GET', '/models', 'Models of all providers', obj({ models: list(obj({ id: s, name: s, provider: s, 'context?': n, 'maxOutput?': n, 'images?': b, 'tier?': { ...one('fast', 'balanced', 'smart'), description: 'Set on the few models that suit most people.' } })), errors: list(obj({ provider: s, message: s })) }), undefined, ['refresh', 'all']],
  ['GET', '/usage', 'Tokens used per day, model and kind of work', obj({ backgroundLimit: n, backgroundToday: { ...n, description: 'Tokens of models without a known price.' }, backgroundBudget: { type: 'number' }, backgroundSpent: { type: 'number', description: 'Dollars, for models with a known price.' }, priced: { ...b, description: 'The price of the default model is known, so the limit in dollars counts for it.' }, days: list(obj({ day: s, model: s, source: s, input: n, output: n, cached: { ...n, description: 'Part of the input that came from the cache of the provider.' }, written: n, pictures: n, seconds: { ...n, description: 'Time of live talking.' }, cost: { type: 'number', description: 'Dollars, for providers that report them.' }, estimate: { ...orNull({ type: 'number' }), description: 'Dollars at most, by a public list of prices.' } })) }), undefined, ['days']],
  ['GET', '/search', 'Search conversations and messages', obj({ conversations: list(ref('Conversation')), messages: list(obj({ id: n, conversationId: s, title: s, createdAt: s, role: s, text: s })) }), undefined, ['q']],
  ['GET', '/conversations', 'Conversations, newest first. For the next page, pass the last "updatedAt" as "before"', list(ref('Conversation')), undefined, ['limit', 'before']],
  ['POST', '/conversations', 'Start a conversation with a first message', ref('Conversation'), obj({ ...newMessage, 'model?': s })],
  ['GET', '/conversations/{id}', 'A conversation with its latest messages', obj({
    id: s, title: s, model: s, updatedAt: s, unread: b, status: s, reminder: orNull(obj({ taskId: orNull(s), title: s, text: s, person: s, spoken: { ...b, description: 'It is a spoken update. See GET /tasks/{id}/update.' } })), taskId: { ...orNull(s), description: 'The scheduled task that ran last in this conversation.' }, settled: { ...b, description: 'The user is done with what that task said.' }, ...page, live: orNull(obj({ text: s, thinking: s })), queued: list(s), pendingRuns: { ...n, description: 'Runs of a scheduled task that wait for this one.' }, parentId: orNull(s), remembered: { ...list(obj({ id: n, text: s, replaced: orNull(s) })), description: 'Saved in memory since the last message of the user.' },
    browser: orNull(obj({ url: s })), helpers: list(obj({ id: s, title: s, status })), run: orNull(ref('Run')),
  }), undefined, ['limit']],
  ['PATCH', '/conversations/{id}', 'Rename, mark as read or choose another model. "settled" says that the user is done with a reminder', ref('Conversation'), obj({ 'title?': s, 'unread?': b, 'settled?': b, 'model?': s })],
  ['DELETE', '/conversations/{id}', 'Delete a conversation', ok],
  ['GET', '/conversations/{id}/messages', 'Earlier messages: those before the message "before"', obj(page), undefined, ['limit', 'before']],
  ['POST', '/conversations/{id}/messages', 'Send a message. While the assistant works, it reads it before its next step. "replaces" removes one of your messages and everything after it first', obj({ runId: s }), obj({ ...newMessage, 'replaces?': n })],
  ['GET', '/messages/{id}', 'One message in full', ref('Message')],
  ['POST', '/conversations/{id}/stop', 'Stop the work', ok],
  ['POST', '/runs/{id}/retry', 'Continue after an error, or try the provider again right away', ok],
  ['GET', '/conversations/{id}/browser', 'What the browser shows', browserView],
  ['POST', '/conversations/{id}/browser', 'Click, type or scroll in the browser yourself', browserView, browserInput],
  ['DELETE', '/browser', 'Sign out of all sites in the browser', ok],
  ['POST', '/speech', 'Turn a recording into text. Form data with the field "file"', obj({ text: s }), upload],
  ['GET', '/meeting-routines', 'What happens with recordings of meetings', list(ref('MeetingRoutine'))],
  ['POST', '/meeting-routines', 'Add a routine', ref('MeetingRoutine'), obj({ title: s, ...routineFields, ...resend })],
  ['PATCH', '/meeting-routines/{id}', 'Change a routine', ref('MeetingRoutine'), obj({ 'title?': s, ...routineFields })],
  ['DELETE', '/meeting-routines/{id}', 'Delete a routine', ok],
  ['GET', '/meetings', 'The latest recordings', list(ref('Meeting'))],
  ['POST', '/meetings', 'Start a recording. With "file", the path of a file that was uploaded, that one is written out', ref('Meeting'), obj({ routineId: s, 'title?': s, 'file?': s, ...resend })],
  ['POST', '/meetings/{id}/sound', 'Add a piece of sound to part "part", counted from 1, at byte "from". Start a new part, which is a file of its own, about every ten minutes. "type" is webm, mp4 or ogg. Form data with the field "file". "size" is what is there now', obj({ size: n }), upload, ['part', 'from', 'type']],
  ['POST', '/meetings/{id}/finish', 'All sound is there. Write it out and pass it on', ref('Meeting'), obj({ seconds: { type: 'number' } })],
  ['POST', '/meetings/{id}/retry', 'Go on after an error. With "target", send it to that place again', ref('Meeting'), obj({ 'target?': s })],
  ['DELETE', '/meetings/{id}', 'Delete a recording with its files. The files can be put back for 30 days', ok],
  ['GET', '/approvals', 'What waits for a decision', list(ref('Approval'))],
  ['POST', '/approvals/{id}', 'Approve or decline. "always" allows the tool from now on', ok, obj({ approve: b, 'always?': b })],
  ['GET', '/memories', 'Memories', list(obj({ id: n, text: s, createdAt: s }))],
  ['POST', '/memories', 'Add a memory', ok, obj({ text: s, ...resend })],
  ['PATCH', '/memories/{id}', 'Change a memory', ok, obj({ text: s })],
  ['DELETE', '/memories/{id}', 'Delete a memory', ok],
  ['GET', '/deleted', 'Conversations, memories, goals and tasks that were deleted in the last 30 days', list(obj({ id: n, kind: one('conversation', 'memory', 'goal', 'task', 'dashboard'), ref: { ...s, description: 'The id it had. A task that still exists is here as it was before the assistant changed it.' }, label: s, deletedAt: s }))],
  ['POST', '/deleted/{id}/restore', 'Put one back', ok],
  ['DELETE', '/deleted/{id}', 'Delete one for good', ok],
  ['GET', '/goals', 'Goals with their progress', list(obj({ id: n, title: s, notes: s, nextStep: s, waitingOn: s, due: s, done: b, progress: list(obj({ text: s, createdAt: s })) }))],
  ['POST', '/goals', 'Add a goal', ok, obj({ title: s, ...goalFields, ...resend })],
  ['PATCH', '/goals/{id}', 'Change a goal, or mark it as done or open', ok, obj({ 'title?': s, ...goalFields, 'done?': b })],
  ['DELETE', '/goals/{id}', 'Delete a goal', ok],
  ['GET', '/skills', 'Skills', list(obj({ name: s, description: s, instructions: s, builtIn: b, shared: { ...b, description: 'It comes from the organization.' } }))],
  ['PUT', '/skills/{name}', 'Add or change a skill', ok, obj({ description: s, instructions: s })],
  ['DELETE', '/skills/{name}', 'Remove your version of a skill', ok],
  ['GET', '/checkins', 'Settings of the check-ins', checkins],
  ['PATCH', '/checkins', 'Change the check-ins', checkins, obj({ 'enabled?': b, 'perDay?': n, 'preferences?': s })],
  ['POST', '/checkins/run', 'Check in now', obj({ conversationId: s })],
  ['GET', '/tasks', 'Scheduled tasks', list(ref('Task'))],
  ['POST', '/tasks', 'Add a task. Give one of "cron", "at" or "on_event"', ref('Task'), obj({ ...taskFields, ...resend })],
  ['GET', '/dashboards', 'Pages that the assistant keeps up to date', list(ref('Dashboard'))],
  ['POST', '/dashboards', 'Make a dashboard and fill it for the first time. Give one of "cron", "on_event" or "manual"', ref('Dashboard'), obj({ ...taskFields, ...resend })],
  ['PATCH', '/tasks/{id}', 'Change, pause or resume a task', ref('Task'), obj({ ...taskFields, 'enabled?': b })],
  ['POST', '/tasks/{id}/run', 'Run a task now. "queued" means that it starts after the run that is still going on', obj({ queued: b, conversationId: orNull(s) })],
  ['POST', '/tasks/{id}/later', 'Hear the result of a task again at another moment', ref('Task'), obj({ at: { ...s, description: 'Date and time with UTC offset.' } })],
  ['GET', '/tasks/{id}/update', 'What a task that is read aloud had to say the last time', obj({
    id: s, title: s, language: s, state: { ...one('making', 'waiting', 'failed', 'ready'), description: '"waiting" means that it needs the user, in its conversation. The text is then still that of the time before.' }, error: orNull(s), conversationId: orNull(s),
    messageId: orNull(n), at: orNull(s), text: { ...s, description: 'Empty when there is nothing yet.' }, voice: s, sound: { ...b, description: 'The server can make the sound. When it is false, read the text with the voice of the device.' },
  })],
  ['GET', '/tasks/{id}/sound', 'The sound of that update. It waits while the sound is made. With status 404 there is none, and the app reads the text with the voice of the device', { type: 'string', format: 'binary' }],
  ['GET', '/voices/{name}/example', 'A few words in this voice, in the language of the device', { type: 'string', format: 'binary' }],
  ['DELETE', '/tasks/{id}', 'Delete a task', ok],
  ['GET', '/files', 'Files in the workspace, newest first', list(obj({ path: s, size: n, modifiedAt: s }))],
  ['POST', '/files', 'Upload a file. Form data with the field "file". Pass the answer in "files" of a message', file, upload],
  ['GET', '/files/content', 'Download a file, or the part in the Range header', { type: 'string', format: 'binary' }, undefined, ['path']],
  ['GET', '/files/preview', 'What is in a Word, Excel or PowerPoint file: "text" in Markdown, or "sheets"', obj({ 'text?': s, 'partial?': { ...b, description: 'Something in the file is not in the text, such as a picture.' }, 'sheets?': list(obj({ name: s, more: { ...b, description: 'There are more rows than these.' }, rows: list(list(obj({ text: s, 'bold?': b }))) })) }), undefined, ['path']],
  ['DELETE', '/files', 'Delete a file', ok, undefined, ['path']],
  ['GET', '/files/versions', 'Files that were changed or deleted in the last month', list(obj({ id: n, path: s, size: n, reason: one('changed', 'deleted'), createdAt: s }))],
  ['POST', '/files/versions/{id}/restore', 'Put an old version back', obj({ path: s })],
  ['GET', '/tools', 'Tools and their permission', list(obj({ name: s, description: s, source: s, reads: { ...b, description: 'It only looks something up.' }, policy: one('allow', 'ask', 'deny') }))],
  ['PUT', '/tools/{name}', 'Change a permission. Asking first for "read_page" also turns that on for the other tools that open an address', ok, obj({ policy: one('allow', 'ask', 'deny') })],
  ['GET', '/calendars', 'Calendars that are read through a private link', list(obj({ id: s, name: s }))],
  ['POST', '/calendars', 'Add a calendar by its iCal link', obj({ id: s, name: s }), obj({ name: s, url: s })],
  ['DELETE', '/calendars/{id}', 'Remove a calendar', ok],
  ['GET', '/connectors', 'Connected services', list(ref('Connector'))],
  ['POST', '/connectors', 'Connect a service by the address of its MCP server', list(ref('Connector')), obj({ name: s, url: s, 'token?': s, 'clientId?': s, 'clientSecret?': s })],
  ['POST', '/connectors/finish', 'Finish signing in to a service, as the account that started it', list(ref('Connector')), obj({ answer: { ...s, description: 'What stood behind /#/connected/ in the address where the service sent the browser back to, decoded.' } })],
  ['POST', '/connectors/{id}/sign-in', 'Start signing in to a service. Open the address in a browser', obj({ url: s }), obj({ origin: s })],
  ['PATCH', '/connectors/{id}', 'Turn a connector on or off', list(ref('Connector')), obj({ enabled: b })],
  ['DELETE', '/connectors/{id}', 'Remove a connector', ok],
  ['POST', '/push', 'Receive notifications on this device: a browser subscription, or type "fcm" with the Firebase installation ID as token', ok, obj({ 'type?': one('fcm'), 'token?': s, 'endpoint?': s, 'keys?': obj({ p256dh: s, auth: s }) })],
  ['POST', '/push/test', 'Send a notification to this device after some seconds. The error says why it did not go out', ok, undefined, ['in']],
  ['DELETE', '/push', 'Stop notifications on this device', ok, undefined, ['endpoint']],
];

/** Answers that are not JSON. */
const TYPES: Record<string, string> = { '/tasks/{id}/sound': 'audio/wav', '/voices/{name}/example': 'audio/wav', '/events': 'text/event-stream', '/connectors/callback': 'text/html', '/files/content': 'application/octet-stream', '/organizations/{id}/picture': 'application/octet-stream', '/sso/callback': 'text/html' };
const paths: Record<string, Record<string, unknown>> = {};
for (const [method, path, summary, answer, body, query] of routes) {
  (paths[path] ??= {})[method.toLowerCase()] = {
    summary,
    // For the names of functions in generated clients, such as postConversationsByIdMessages.
    operationId: method.toLowerCase() + path.split('/').filter(Boolean).map((p) => p.replace(/^\{(.)/, (_, c: string) => `By${c.toUpperCase()}`).replace(/[}.]/g, '').replace(/^./, (c) => c.toUpperCase())).join('')
      .replace(/-(.)/g, (_, c: string) => c.toUpperCase()),
    ...(open.has(`${method} ${path}`) ? { security: [] } : {}),
    parameters: [
      ...[...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: s })),
      ...(query ?? []).map((name) => ({ name, in: 'query', schema: s })),
    ],
    ...(body ? { requestBody: { required: true, content: { [body === upload ? 'multipart/form-data' : 'application/json']: { schema: body } } } } : {}),
    responses: {
      '2XX': { description: 'Done', content: { [TYPES[path] ?? 'application/json']: { schema: answer } } },
      default: { description: 'What went wrong, in words for the user', content: { 'application/json': { schema: ref('Error') } } },
    },
  };
}
export const openapi = {
  openapi: '3.1.0', info: { title: 'Aissistent', version }, servers: [{ url: '/api/v1' }], security: [{ token: [] }],
  components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } }, schemas }, paths,
};
