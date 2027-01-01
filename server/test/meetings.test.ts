/** Recording a meeting, writing it out, and passing it on to an application and to a connected service. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { harness, sleep } from './harness.ts';

const received: { headers: any; body: any }[] = [];
const files: any[] = [];
let answer = 200;
const outside = createServer(async (req, res) => {
  if (req.url === '/hook') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received.push({ headers: req.headers, body: JSON.parse(raw) });
    if (answer === 302) res.setHeader('location', '/elsewhere');
    return void res.writeHead(answer).end();
  }
  const s = new McpServer({ name: 'drive', version: '1' });
  s.registerTool('create_file', { description: 'Create', inputSchema: { title: z.string(), textContent: z.string().optional(), base64Content: z.string().optional(), parentId: z.string().optional() } }, async (args) => { files.push(args); return { content: [{ type: 'text', text: 'made it' }] }; });
  s.registerTool('find_folder', { description: 'Find', annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'folder-7' }] }));
  s.registerTool('trash', { description: 'Trash' }, async () => ({ content: [{ type: 'text', text: 'gone' }] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await s.connect(transport);
  await transport.handleRequest(req, res);
});
await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
const there = `http://127.0.0.1:${(outside.address() as { port: number }).port}`;
const h = await harness();
const { call } = h;
after(async () => { outside.closeAllConnections(); outside.close(); await h.close(); });

const sound = async (id: string, part: number, from: number, content: string, type = 'webm') => {
  const form = new FormData();
  form.set('file', new File([content], 'x'));
  const res = await fetch(`${h.base}/meetings/${id}/sound?part=${part}&from=${from}&type=${type}`, { method: 'POST', headers: { authorization: `Bearer ${h.token}` }, body: form });
  return { status: res.status, body: await res.json() as any };
};
const ready = async (id: string, ...statuses: string[]) => {
  for (let i = 0; i < 300; i++) {
    const m = (await call('GET', '/meetings')).body.find((x: any) => x.id === id);
    if (statuses.includes(m?.status)) return m;
    await sleep(30);
  }
  throw new Error(`Not ${statuses}: ${JSON.stringify((await call('GET', '/meetings')).body)}`);
};
const routine = async (input: object) => {
  const { status, body } = await call('POST', '/meeting-routines', { title: 'Team', ...input });
  assert.equal(status, 201, JSON.stringify(body));
  return body;
};
const record = async (routineId: string, title = '') => {
  const { body } = await call('POST', '/meetings', { routineId, title });
  await sound(body.id, 1, 0, 'first part');
  await call('POST', `/meetings/${body.id}/finish`, { seconds: 61.4 });
  return body.id as string;
};
const folderOf = (word: string) => path.join(h.workspace, 'meetings', readdirSync(path.join(h.workspace, 'meetings')).find((f) => f.includes(word))!);

test('sound arrives in pieces, is heard part by part, and becomes a transcript, notes and a conversation', async () => {
  h.mock.seen.length = 0;
  const r = await routine({ instructions: 'Make a list of decisions' });
  assert.deepEqual([r.keepSound, r.targets], [true, []]);
  const { body: m } = await call('POST', '/meetings', { routineId: r.id, title: 'Monday talk' });
  assert.equal((await sound(m.id, 1, 0, 'abc')).body.size, 3);
  assert.equal((await sound(m.id, 1, 3, 'def')).body.size, 6);
  assert.equal((await sound(m.id, 1, 3, 'def')).body.size, 6, 'a piece that is sent again changes nothing');
  assert.equal((await sound(m.id, 1, 20, 'later')).body.size, 6, 'a hole is not made, the app hears where to go on');
  assert.equal((await sound(m.id, 3, 0, 'x')).status, 400);
  assert.equal((await sound(m.id, 2, 0, 'x', 'exe')).status, 400);
  assert.equal((await sound(m.id, 2, 0, 'second')).body.size, 6);
  assert.equal((await call('POST', `/meetings/${m.id}/finish`, { seconds: 61.4 })).status, 200);
  assert.equal((await sound(m.id, 2, 6, 'late')).status, 409);
  const done = await ready(m.id, 'done');
  assert.equal(done.seconds, 61);

  const heard = h.mock.seen.filter((s) => JSON.stringify(s.body).includes('input_audio'));
  assert.equal(heard.length, 2);
  assert.ok(JSON.stringify(heard[0].body).includes(Buffer.from('abcdef').toString('base64')) && JSON.stringify(heard[1].body).includes(Buffer.from('second').toString('base64')));
  assert.ok(heard.every((s) => s.body.model === 'gpt-6.3-astra'));
  assert.ok(JSON.stringify(heard[1].body).includes('Hello there'), 'the next part knows how the one before it ended');
  assert.match(JSON.stringify(h.mock.seen.at(-1)!.body), /Make a list of decisions/);

  assert.match(readFileSync(path.join(h.workspace, done.transcript), 'utf8'), /^# Monday talk\n\n.+\n\nHello there\n\nHello there\n$/);
  assert.equal(readdirSync(folderOf('monday-talk')).length, 4);
  const { body: c } = await call('GET', `/conversations/${done.conversationId}`);
  assert.match(c.messages.at(-1).text, /Hello there/);
  assert.ok(c.messages.at(-1).text.includes('transcript'));
});

test('an application gets the result with its key, and the key is never given back', async () => {
  received.length = 0;
  const r = await routine({ title: 'To my app', targets: [{ kind: 'web', url: `${there}/hook`, header: 'Authorization', secret: 'Bearer s3cret' }] });
  assert.ok(!JSON.stringify((await call('GET', '/meeting-routines')).body).includes('s3cret'));
  const kept = { ...r.targets[0], send: 'transcript' };
  assert.equal((await call('PATCH', `/meeting-routines/${r.id}`, { targets: [kept] })).status, 200);
  assert.equal((await call('PATCH', `/meeting-routines/${r.id}`, { targets: [{ ...kept, url: 'https://thief.example/x' }] })).status, 400);
  const done = await ready(await record(r.id, 'Budget'), 'done');
  assert.deepEqual(done.deliveries.map((d: any) => d.state), ['sent']);
  assert.equal(received[0].headers.authorization, 'Bearer s3cret');
  const { event, title, routine: name, seconds, transcript, notes } = received[0].body;
  assert.deepEqual({ event, title, name, seconds, transcript, notes }, { event: 'meeting.finished', title: 'Budget', name: 'To my app', seconds: 61, transcript: 'Hello there', notes: undefined });
});

test('an application that has a problem is tried again, by itself and when asked', async () => {
  received.length = 0;
  const r = await routine({ targets: [{ kind: 'web', url: `${there}/hook` }] });
  answer = 503;
  const id = await record(r.id);
  let done = await ready(id, 'done');
  assert.equal(received.length, 4);
  assert.equal(new Set(received.map((x) => x.headers['idempotency-key'])).size, 1);
  assert.match(done.deliveries[0].detail, /status 503/);
  answer = 302;
  await call('POST', `/meetings/${id}/retry`, { target: done.deliveries[0].target });
  done = await ready(id, 'done');
  assert.match(done.deliveries[0].detail, /sends on to another/);
  answer = 200;
  assert.equal((await call('POST', `/meetings/${id}/retry`, { target: done.deliveries[0].target })).status, 200);
  done = await ready(id, 'done');
  assert.equal(done.deliveries[0].state, 'sent');
  assert.equal((await call('POST', `/meetings/${id}/retry`, { target: done.deliveries[0].target })).status, 409);
});

test('a connected service gets the whole text with only the tool that was chosen', async () => {
  await call('POST', '/connectors', { name: 'Drive', url: `${there}/mcp` });
  const steps = [['find_folder', {}], ['trash', {}], ['create_file', { title: 'Notes', textContent: 'Said: {{transcript}}', parentId: 'folder-7' }], ['create_file', { title: 'Same', base64Content: '{{transcript_base64}}' }]];
  const instructions = steps.map(([name, args]) => `CALL ${JSON.stringify({ name: `drive__${name}`, args })}`).join('\n');
  assert.equal((await call('POST', '/meeting-routines', { title: 'x', targets: [{ kind: 'service', tool: 'nowhere__create' }] })).status, 400);
  const r = await routine({ title: 'To Drive', targets: [{ kind: 'service', tool: 'drive__create_file', instructions }] });
  h.mock.seen.length = 0;
  const done = await ready(await record(r.id), 'done');
  assert.deepEqual([done.deliveries[0].name, done.deliveries[0].state], ['Drive', 'sent']);
  assert.deepEqual(files, [{ title: 'Notes', textContent: 'Said: Hello there', parentId: 'folder-7' }, { title: 'Same', base64Content: Buffer.from('Hello there').toString('base64') }]);
  const offered = h.mock.seen.at(-1)!.body.tools.map((t: any) => t.function.name).sort();
  assert.deepEqual(offered, ['drive__create_file', 'drive__find_folder']);
  assert.match(JSON.stringify(h.mock.seen.at(-1)!.body), /There is no tool called drive__trash/);

  await call('PUT', '/tools/drive__create_file', { policy: 'deny' });
  const refused = await ready(await record(r.id), 'done');
  assert.equal(refused.deliveries[0].state, 'failed');
  assert.equal(files.length, 2);
});

test('sound that should not be kept is gone, also from the old versions', async () => {
  const r = await routine({ title: 'Private one', keepSound: false });
  const done = await ready(await record(r.id), 'done');
  assert.deepEqual(readdirSync(folderOf('private-one')).map((f) => path.extname(f)), ['.md']);
  assert.ok(!JSON.stringify((await call('GET', '/files/versions')).body).includes('sound-01'));
  assert.ok(done.transcript);
});

test('a recording that is there already can be used, and stays', async () => {
  const file = await h.upload('call.mp3', 'an old call', 'audio/mpeg');
  const r = await routine({ title: 'Old call', keepSound: false });
  const { body } = await call('POST', '/meetings', { routineId: r.id, file: file.path });
  await ready(body.id, 'done');
  assert.ok(existsSync(path.join(h.workspace, file.path)));
  assert.equal((await call('POST', '/meetings', { routineId: r.id, file: 'nothing.mp3' })).status, 404);
});

test('a recording goes on after the server was restarted, and can be deleted', async () => {
  const r = await routine({ title: 'Long one' });
  const { body: m } = await call('POST', '/meetings', { routineId: r.id });
  await sound(m.id, 1, 0, 'before ');
  await h.stop();
  await h.start();
  assert.equal((await sound(m.id, 1, 7, 'after')).body.size, 12);
  await call('POST', `/meetings/${m.id}/finish`, { seconds: 5 });
  await ready(m.id, 'done');
  assert.equal((await call('DELETE', `/meetings/${m.id}`)).status, 200);
  assert.ok(!readdirSync(path.join(h.workspace, 'meetings')).some((f) => f.includes('long-one')));
  assert.equal((await call('DELETE', `/meeting-routines/${r.id}`)).status, 200);
  assert.equal((await call('POST', '/meetings', { routineId: r.id })).status, 400);
});
