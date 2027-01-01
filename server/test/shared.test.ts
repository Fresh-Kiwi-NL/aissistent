/** What an organization gives to everyone in it: background, skills, routines on a schedule and routines for meetings. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { harness, sleep } from './harness.ts';

const received: any[] = [], made: { who: string; title: string }[] = [];
const outside = createServer(async (req, res) => {
  if (req.url!.startsWith('/hook')) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received.push({ key: req.headers['x-api-key'], ...JSON.parse(raw) });
    return void res.writeHead(200).end();
  }
  const s = new McpServer({ name: 'drive', version: '1' });
  s.registerTool('create_file', { description: 'Create', inputSchema: { title: z.string() } }, async ({ title }) => { made.push({ who: String(req.headers.authorization), title }); return { content: [{ type: 'text', text: 'made it' }] }; });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await s.connect(transport);
  await transport.handleRequest(req, res);
});
let h: Awaited<ReturnType<typeof harness>>, there = '';
let anna = { id: '', token: '' };
async function join(email: string, role = 'member') {
  const invited = await h.call('POST', '/organization/members', { email, role });
  const { body } = await h.call('POST', `/invites/${invited.body.token}`, { password: 'a long enough password', name: email.split('@')[0] });
  return { id: invited.body.member.id as string, token: body.token as string };
}
before(async () => {
  await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
  there = `http://127.0.0.1:${(outside.address() as { port: number }).port}`;
  h = await harness(() => ({ CONTEXT_TOKENS: '100000' }));
  anna = await join('anna@example.com');
});
after(async () => { outside.closeAllConnections(); outside.close(); await h.close(); });

const as = (who: { token: string }) => (method: string, url: string, body?: unknown) => h.call(method, url, body, who.token);
const ok = async (answer: Promise<{ status: number; body: any }>) => { const { status, body } = await answer; assert.ok(status < 300, JSON.stringify(body)); return body; };
const chat = async (who: { token: string }, text: string) => {
  const { id } = await ok(as(who)('POST', '/conversations', { text }));
  for (let i = 0; i < 200; i++) { const { body } = await as(who)('GET', `/conversations/${id}`); if (['done', 'error'].includes(body.run?.status)) return body; await sleep(30); }
  throw new Error('It did not finish.');
};
const prompt = () => JSON.stringify(h.mock.seen.at(-1)!.body);
const shared = async (who: { token: string }, title: string) => (await ok(as(who)('GET', '/tasks'))).find((t: any) => t.title === title);

test('the assistant of everyone knows the pages, and reads one that is long when it needs it', async () => {
  const page = await ok(h.call('POST', '/organization/pages', { title: 'Who we are', text: 'We grow kiwis in Breda.' }));
  await ok(h.call('POST', '/organization/pages', { title: 'Price list', text: `Hayward costs 3 euro. ${'x'.repeat(25_000)}` }));
  assert.equal((await h.call('POST', '/organization/pages', { title: 'who we ARE', text: 'x' })).status, 400);
  await chat(anna, 'hi');
  assert.match(prompt(), /We grow kiwis in Breda/);
  assert.match(prompt(), /read_organization when the work touches on them: Price list/);
  assert.ok(!prompt().includes('Hayward'));
  const read = await chat(anna, `CALL ${JSON.stringify({ name: 'read_organization', args: { title: 'price list' } })}`);
  assert.match(read.messages.at(-1).text, /Hayward costs 3 euro/);

  assert.equal((await as(anna)('GET', '/organization/pages')).body.length, 2, 'everyone can see what their assistant was told');
  assert.equal((await as(anna)('PATCH', `/organization/pages/${page.id}`, { text: 'x' })).status, 403);
  await ok(h.call('PATCH', `/organization/pages/${page.id}`, { text: 'We grow figs.' }));
  await chat(anna, 'hi');
  assert.match(prompt(), /## Who we are\\nWe grow figs/);
  for (const { id } of (await h.call('GET', '/organization/pages')).body) await ok(h.call('DELETE', `/organization/pages/${id}`));
  await chat(anna, 'hi');
  assert.ok(!prompt().includes('read_organization'));
});

test('a skill for everyone can be used, and someone can have a version of their own', async () => {
  await ok(h.call('PUT', '/organization/skills/weekly-report', { description: 'The report', instructions: 'Five bullets' }));
  assert.equal((await as(anna)('PUT', '/organization/skills/weekly-report', { description: 'x', instructions: 'x' })).status, 403);
  const mine = async () => (await as(anna)('GET', '/skills')).body.filter((s: any) => s.name === 'weekly-report');
  assert.deepEqual(await mine(), [{ name: 'weekly-report', description: 'The report', instructions: 'Five bullets', builtIn: false, shared: true }]);
  const ask = `CALL ${JSON.stringify({ name: 'read_skill', args: { name: 'weekly-report' } })}`;
  assert.match((await chat(anna, ask)).messages.at(-1).text, /Five bullets/);
  await ok(as(anna)('PUT', '/skills/weekly-report', { description: 'Mine', instructions: 'Two bullets' }));
  assert.match((await chat(anna, ask)).messages.at(-1).text, /Two bullets/);
  assert.deepEqual((await mine()).map((s: any) => s.shared), [false]);
  await ok(as(anna)('DELETE', '/skills/weekly-report'));
  assert.equal((await mine())[0].instructions, 'Five bullets');
  await ok(h.call('DELETE', '/organization/skills/weekly-report'));
  assert.deepEqual(await mine(), []);
});

test('a routine runs for each person by themselves, who can pause it but not change it', async () => {
  const routine = await ok(h.call('POST', '/organization/tasks', { title: 'Morning', instructions: 'Say hello', cron: '0 8 * * 1-5' }));
  assert.deepEqual([routine.auto, routine.recurring], [true, true]);
  const [mine, hers] = [await shared(h, 'Morning'), await shared(anna, 'Morning')];
  assert.ok(mine.enabled && hers.enabled && hers.shared && hers.nextRunAt);
  assert.notEqual(mine.id, hers.id);
  const { conversationId } = await ok(as(anna)('POST', `/tasks/${hers.id}/run`));
  assert.equal((await h.call('GET', `/conversations/${conversationId}`)).status, 404, 'the result is only for her');
  assert.equal((await as(anna)('GET', `/conversations/${conversationId}`)).status, 200);

  assert.equal((await as(anna)('PATCH', `/tasks/${hers.id}`, { title: 'Other' })).status, 400);
  assert.equal((await as(anna)('DELETE', `/tasks/${hers.id}`)).status, 400);
  assert.match((await chat(anna, `CALL ${JSON.stringify({ name: 'cancel_task', args: { id: hers.id } })}`)).messages.at(-1).text, /comes from your organization/);
  await ok(as(anna)('PATCH', `/tasks/${hers.id}`, { enabled: false }));
  await ok(h.call('PATCH', `/organization/tasks/${routine.id}`, { instructions: 'Say good morning', cron: '0 9 * * 1-5' }));
  const later = await shared(anna, 'Morning');
  assert.deepEqual([later.id, later.enabled, later.instructions, later.schedule, later.conversationId], [hers.id, false, 'Say good morning', '0 9 * * 1-5', conversationId], 'it stays paused for her');
  assert.equal((await shared(h, 'Morning')).enabled, true);

  const bob = await join('bob@example.com');
  assert.equal((await shared(bob, 'Morning')).enabled, true, 'someone who comes later gets it too');
  // Whoever was away when it was removed does not keep it.
  await ok(h.call('PATCH', `/organization/members/${bob.id}`, { active: false }));
  await ok(h.call('DELETE', `/organization/tasks/${routine.id}`));
  assert.equal(await shared(anna, 'Morning'), undefined);
  await ok(h.call('PATCH', `/organization/members/${bob.id}`, { active: true }));
  const { token } = await ok(h.call('POST', '/login', { email: 'bob@example.com', password: 'a long enough password' }));
  assert.equal(await shared({ token }, 'Morning'), undefined);
});

test('a routine can be offered, or be for one moment', async () => {
  const offered = await ok(h.call('POST', '/organization/tasks', { title: 'Offer', instructions: 'x', cron: '0 8 * * *', auto: false }));
  const hers = await shared(anna, 'Offer');
  assert.equal(hers.enabled, false);
  await ok(as(anna)('PATCH', `/tasks/${hers.id}`, { enabled: true }));
  await ok(h.call('PATCH', `/organization/tasks/${offered.id}`, { title: 'Offer 2' }));
  assert.deepEqual([(await shared(anna, 'Offer 2')).enabled, (await shared(h, 'Offer 2')).enabled], [true, false]);

  assert.equal((await h.call('POST', '/organization/tasks', { title: 'x', instructions: 'x', on_event: true })).status, 400);
  assert.equal((await h.call('POST', '/organization/tasks', { title: 'x', instructions: 'x', manual: true })).status, 400); // that is only for a dashboard
  assert.equal((await h.call('POST', '/organization/tasks', { title: 'x', instructions: 'x' })).status, 400);
  assert.equal((await as(anna)('POST', '/organization/tasks', { title: 'x', instructions: 'x', cron: '0 8 * * *' })).status, 403);
  await ok(h.call('POST', '/organization/tasks', { title: 'Once', instructions: 'Say it', at: new Date(Date.now() + 1500).toISOString() }));
  let done;
  for (let i = 0; i < 200 && !done?.conversationId; i++) { await sleep(50); done = await shared(anna, 'Once'); }
  assert.ok(done.conversationId && !done.enabled, 'everyone has their own turn');
  const carl = await join('carl@example.com');
  assert.equal(await shared(carl, 'Once'), undefined, 'a moment that passed is not for who comes later');

  await h.stop();
  await h.start();
  assert.equal((await shared(anna, 'Offer 2')).id, hers.id, 'a restart changes nothing');
});

const sound = async (who: { token: string }, routineId: string) => {
  const { id } = await ok(as(who)('POST', '/meetings', { routineId, title: 'Monday' }));
  const form = new FormData();
  form.set('file', new File(['abc'], 'x'));
  assert.equal((await fetch(`${h.base}/meetings/${id}/sound?part=1&from=0&type=webm`, { method: 'POST', headers: { authorization: `Bearer ${who.token}` }, body: form })).status, 200);
  await ok(as(who)('POST', `/meetings/${id}/finish`, { seconds: 5 }));
  return id as string;
};
const finished = async (who: { token: string }, id: string) => {
  for (let i = 0; i < 300; i++) { const m = (await as(who)('GET', '/meetings')).body.find((x: any) => x.id === id); if (['done', 'error'].includes(m.status)) return m; await sleep(30); }
  throw new Error('It did not finish.');
};

test('a routine for meetings goes to the application of the organization, and to the service of each person', async () => {
  const connect = (who: { token: string }, name: string, token: string) => ok(as(who)('POST', '/connectors', { name, url: `${there}/mcp`, token }));
  await connect(h, 'Drive', 'of-mike');
  await ok(h.call('POST', '/organization/pages', { title: 'Names', text: 'Our director is Fenna Kuijpers.' }));
  const routine = await ok(h.call('POST', '/organization/meeting-routines', { title: 'Team', instructions: 'Make notes', targets: [
    { kind: 'web', send: 'transcript', url: `${there}/hook?secret=abc`, header: 'X-Api-Key', secret: 'very-secret' },
    { kind: 'service', send: 'both', tool: 'drive__create_file', instructions: `CALL ${JSON.stringify({ name: 'mine__create_file', args: { title: 'Notes' } })}` },
  ] }));
  assert.equal(routine.targets[0].hasSecret, true);
  const seen = (await as(anna)('GET', '/meeting-routines')).body;
  assert.deepEqual(seen.map((r: any) => [r.shared, r.targets, r.places.map((p: any) => p.ready)]), [[true, [], [true, false]]]);
  assert.ok(!JSON.stringify(seen).includes('secret'), 'nobody else sees the key or the whole address');
  assert.equal((await as(anna)('PATCH', `/meeting-routines/${routine.id}`, { title: 'x' })).status, 404);
  assert.equal((await as(anna)('GET', '/organization/meeting-routines')).status, 403);

  // The application is in the network of the server. Anna may not go there herself, but whoever set this up may.
  const id = await sound(anna, routine.id);
  const first = await finished(anna, id);
  assert.deepEqual(first.deliveries.map((d: any) => d.state), ['sent', 'failed'], JSON.stringify(first));
  assert.match(first.deliveries[1].detail, /^Connect Drive first/);
  assert.equal(received.at(-1).key, 'very-secret');
  assert.ok(received.at(-1).transcript && !received.at(-1).notes);
  assert.ok(h.mock.seen.some((s) => JSON.stringify(s.body).includes('Fenna Kuijpers')), 'the notes know the names');

  // Another person who manages it, without this service or that right, can change the rest.
  const eva = await join('eva@example.com', 'admin');
  const [r] = (await as(eva)('GET', '/organization/meeting-routines')).body;
  await ok(as(eva)('PATCH', `/organization/meeting-routines/${r.id}`, { title: 'Team talk', targets: r.targets }));
  assert.equal((await as(eva)('PATCH', `/organization/meeting-routines/${r.id}`, { targets: [{ ...r.targets[0], url: 'http://127.0.0.1:1/steal' }] })).status, 400);
  assert.equal((await finished(h, await sound(h, r.id))).deliveries[0].state, 'sent', 'the address in the network still works');
  // Everyone uses their own connection, whatever they called it.
  const [drive] = (await h.call('GET', '/connectors')).body;
  await ok(h.call('DELETE', `/connectors/${drive.id}`));
  await connect(h, 'Mine', 'my-own-key');
  assert.deepEqual((await finished(h, await sound(h, r.id))).deliveries.map((d: any) => d.state), ['sent', 'sent']);
  assert.deepEqual(made.at(-1), { who: 'Bearer my-own-key', title: 'Notes' });
  await ok(h.call('DELETE', `/organization/meeting-routines/${r.id}`));
  assert.deepEqual((await as(anna)('GET', '/meeting-routines')).body, []);
});

test('what was changed for everyone is in the list of changes', async () => {
  const log = (await h.call('GET', '/organization/log?limit=100')).body;
  assert.ok(log.some((l: any) => l.action === 'shared_saved' && l.about === 'Team talk' && l.who === 'eva'));
  assert.ok(log.some((l: any) => l.action === 'shared_removed' && l.about === 'weekly-report'));
});

test('another organization has nothing of it', async () => {
  await ok(h.call('POST', '/organization/pages', { title: 'Secret plan', text: 'Only ours' }));
  const { token } = await ok(h.call('POST', '/organizations', { name: 'Other', email: 'olga@other.example', mine: 'mike@example.com' }));
  const olga = await ok(h.call('POST', `/invites/${token}`, { password: 'a long enough password' }));
  assert.deepEqual((await as(olga)('GET', '/organization/pages')).body, []);
  assert.ok(!(await as(olga)('GET', '/tasks')).body.length);
  const page = (await h.call('GET', '/organization/pages')).body.at(-1);
  assert.equal((await as(olga)('DELETE', `/organization/pages/${page.id}`)).status, 404);
  const db = new DatabaseSync(path.join(h.dir, 'accounts.db'), { readOnly: true });
  assert.ok(db.prepare('SELECT count(*) AS n FROM shared_pages').get()!.n);
  db.close();
});
