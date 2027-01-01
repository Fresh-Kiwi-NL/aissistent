/** Things the user does, or that change, at an inconvenient moment. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, test } from 'node:test';
import { markTiers } from '../src/providers/tiers.ts';
import { harness, sleep } from './harness.ts';

const h = await harness(() => ({ CONTEXT_TOKENS: '100000' }));
const { call, until, say, mock } = h;
const db = new DatabaseSync(path.join(h.dir, 'a.db'), { timeout: 5000 });
after(async () => { db.close(); await h.close(); });
afterEach(() => { mock.control.fault = undefined; });
const tool = (name: string, args: object) => `CALL ${JSON.stringify({ name, args })}`;
const last = (conversation: any) => conversation.messages.at(-1).text;
/** Only after the folders are set, because this also loads the settings. */
const documents = () => {
  Object.assign(process.env, { WORKSPACE_DIR: h.workspace, DB_PATH: path.join(h.dir, 'unused.db') });
  return import('../src/documents.ts');
};
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test('a helper that works cannot be deleted, and stop does not wait for it', async () => {
  const id = await say(tool('delegate', { jobs: [{ title: 'One', instructions: 'SLOW' }] }));
  let helper: any;
  while (helper?.status !== 'running') { await sleep(20); [helper] = (await call('GET', `/conversations/${id}`)).body.helpers; }
  assert.equal((await call('DELETE', `/conversations/${helper.id}`)).status, 409);
  await call('POST', `/conversations/${id}/stop`);
  await until(id, 'stopped');
  await until(helper.id, 'stopped');
  assert.equal((await call('DELETE', `/conversations/${helper.id}`)).status, 200);
});

test('one damaged picture does not make a model blind', async () => {
  const damaged = await h.upload('bad.png', Buffer.from('damaged-picture'), 'image/png');
  const good = await h.upload('good.png', Buffer.from('another-picture'), 'image/png');
  const base64 = (text: string) => Buffer.from(text).toString('base64');
  mock.control.fault = ({ body }) => (JSON.stringify(body).includes(base64('damaged-picture')) ? { status: 400, message: 'Could not process image' } : undefined);
  const look = async (file: unknown, model = 'custom:mock') => until((await call('POST', '/conversations', { text: 'look', files: [file], model })).body.id, 'done', 'error');
  assert.equal((await look(damaged)).run.error, null);
  assert.match(JSON.stringify(mock.seen.at(-1)!.body), /did not accept it/);
  await look(good);
  assert.ok(JSON.stringify(mock.seen.at(-1)!.body).includes(base64('another-picture')));

  // A model that says it cannot see is believed, for pictures and not for other files.
  mock.control.fault = ({ body }) => (JSON.stringify(body).includes('image_url') ? { status: 404, message: 'No endpoints found that support image input' } : undefined);
  assert.equal((await look(good, 'custom:blind')).run.error, null);
  const tries = mock.seen.length;
  await look(good, 'custom:blind');
  assert.equal(mock.seen.length, tries + 1, 'the second time it knows');
});

test('other screens hear that messages were replaced', async () => {
  const id = await say('hi');
  const { messages } = await until(id, 'done');
  const stream = await fetch(`${h.base}/events`, { headers: { authorization: `Bearer ${h.token}` } });
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  await call('POST', `/conversations/${id}/messages`, { text: 'hi again', replaces: messages[0].id });
  let seen = '';
  while (!seen.includes('messages.removed')) seen += (await reader.read()).value;
  assert.ok(seen.includes(JSON.stringify({ type: 'messages.removed', conversationId: id, from: messages[0].id })));
  await reader.cancel();
});

test('running a planned task by hand leaves the plan as it is, and it uses the default model of now', async () => {
  const { id } = (await call('POST', '/tasks', { title: 'Once', instructions: 'hi', at: inDays(1) })).body;
  const { conversationId } = (await call('POST', `/tasks/${id}/run`)).body;
  assert.equal((await until(conversationId, 'done')).model, 'custom:mock');
  const [task] = (await call('GET', '/tasks')).body;
  assert.ok(task.enabled && task.nextRunAt);

  await call('PATCH', '/settings', { defaultModel: 'openai:mock' });
  await call('POST', `/tasks/${id}/run`);
  assert.equal((await until(conversationId, 'done')).model, 'openai:mock');
  await call('PATCH', `/conversations/${conversationId}`, { model: 'anthropic:mock' });
  await call('POST', `/tasks/${id}/run`);
  assert.equal((await until(conversationId, 'done')).model, 'anthropic:mock', 'chosen by the user');
  await call('PATCH', '/settings', { defaultModel: 'custom:mock' });
});

/** The smallest PDF that has a page with this text. */
function pdf(text: string) {
  const stream = `BT /F1 12 Tf 50 700 Td (${text}) Tj ET`;
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  return `%PDF-1.4\n${objects.map((o, i) => `${i + 1} 0 obj${o}endobj\n`).join('')}trailer<</Root 1 0 R/Size 6>>`;
}

test('long files come in parts, and PDFs can be read', async () => {
  const { partOf } = await documents();
  writeFileSync(path.join(h.workspace, 'long.txt'), `${'word '.repeat(7000)}THE-END`);
  const first = last(await until(await say(tool('read_file', { path: 'long.txt' })), 'done'));
  assert.match(first, /Part 1 of 2/);
  assert.doesNotMatch(first, /THE-END/);
  assert.match(last(await until(await say(tool('read_file', { path: 'long.txt', part: 2 })), 'done')), /THE-END/);
  assert.throws(() => partOf('short', 2), /only 1/);
  writeFileSync(path.join(h.workspace, 'a.pdf'), pdf('Invoice 42'));
  assert.match(last(await until(await say(tool('read_file', { path: 'a.pdf' })), 'done')), /\[Page 1\]\nInvoice 42/);
});

test('search does not care about accents and capitals', async () => {
  await until(await say('Één afspraak bij Café ÉTOILE'), 'done');
  assert.equal((await call('GET', '/search?q=etoile%20%C3%A9%C3%A9n')).body.messages.length, 1);
  assert.equal((await call('GET', '/search?q=AFSPRAAK%20bij%20cafe')).body.conversations.length, 1);
});

test('a task that was missed long ago is mentioned once and not run', async () => {
  const past = new Date(Date.now() - 8 * 3_600_000);
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', hour: 'numeric', minute: 'numeric' }).format(past).split(':').map(Number);
  const { id } = (await call('POST', '/tasks', { title: 'Morning', instructions: 'hi', cron: `${minute} ${hour} * * *` })).body;
  await h.stop();
  db.prepare('UPDATE tasks SET created_at = ?, active_since = NULL WHERE id = ?').run(inDays(-3), id);
  await h.start();
  await sleep(300);
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any;
  assert.equal(row.last_run_at, null);
  assert.ok(Date.parse(row.active_since) > Date.now() - 60_000);
});

test('what comes in while a task is busy or waits is done afterwards', async () => {
  writeFileSync(path.join(h.workspace, 'victim.txt'), 'x');
  const { id, hook } = (await call('POST', '/tasks', { title: 'Bell', instructions: 'DELETE', on_event: true })).body;
  const { conversationId, queued } = (await call('POST', `/tasks/${id}/run`)).body;
  assert.equal(queued, false);
  await until(conversationId, 'waiting');
  const ring = await fetch(h.base.replace('/api/v1', hook), { method: 'POST', body: 'someone is at the door' });
  assert.equal(ring.status, 202);
  assert.equal((await call('POST', `/tasks/${id}/run`)).body.queued, true);
  assert.equal((await call('GET', `/conversations/${conversationId}`)).body.pendingRuns, 2);
  await h.stop(); // and it survives a restart
  await h.start();
  const [approval] = (await call('GET', '/approvals')).body;
  await call('POST', `/approvals/${approval.id}`, { approve: false });
  let detail: any;
  do { await sleep(30); detail = (await call('GET', `/conversations/${conversationId}`)).body; } while (detail.pendingRuns || detail.run.status !== 'waiting');
  const asked = detail.messages.filter((m: any) => m.role === 'user');
  assert.equal(asked.length, 2, 'both at once');
  assert.match(asked[1].text, /2 times[^]*someone is at the door/);
  await call('DELETE', `/tasks/${id}`);
  await call('DELETE', `/conversations/${conversationId}`);
});

test('work goes on with the second model, and stop also cancels what was waiting', async () => {
  await call('PATCH', '/settings', { backupModel: 'openai:mock' });
  mock.control.fault = ({ api }) => (api === 'chat' ? { status: 401, message: 'bad key' } : undefined);
  const { id } = (await call('POST', '/tasks', { title: 'Backup', instructions: 'hi', at: inDays(1) })).body;
  const { conversationId } = (await call('POST', `/tasks/${id}/run`)).body;
  assert.equal(last(await until(conversationId, 'done', 'error')), 'Hello there');
  assert.equal((await until(await say('hi'), 'done', 'error')).messages.at(-1).model, 'openai:mock');
  mock.control.fault = ({ api }) => (api === 'chat' ? { status: 503, message: 'down' } : undefined);
  await call('POST', `/tasks/${id}/run`);
  const done = await until(conversationId, 'done', 'error');
  assert.equal(done.run.status, 'done');
  assert.equal(done.messages.at(-1).model, 'openai:mock');
  await call('PATCH', '/settings', { backupModel: '' });

  mock.control.fault = undefined;
  await call('PATCH', `/tasks/${id}`, { instructions: 'SLOW' });
  await call('POST', `/tasks/${id}/run`);
  assert.equal((await call('POST', `/tasks/${id}/run`)).body.queued, true);
  await call('POST', `/conversations/${conversationId}/stop`);
  await sleep(300);
  const { run, pendingRuns } = (await call('GET', `/conversations/${conversationId}`)).body;
  assert.deepEqual([run.status, pendingRuns], ['stopped', 0]);
  assert.match(run.error, /cancelled too/);
});

test('silence after the work is done is not a failure', async () => {
  const done = await until(await say(`SILENT\n${tool('list_files', {})}`), 'done', 'error');
  assert.equal(done.run.status, 'done');
});

test('code cannot swap a folder for a link to get at files outside the workspace', async () => {
  // What code in the sandbox could do: replace the folder as fast as it can.
  const swap = spawn('python3', ['-c', `
import os
os.chdir(${JSON.stringify(h.workspace)})
os.mkdir('real')
open('real/a.db','w').write('harmless')
os.symlink(${JSON.stringify(h.dir)}, 'evil')
print('go', flush=True)
while True:
    for a, b in (('real', 'd'), ('d', 'real'), ('evil', 'd'), ('d', 'evil')):
        try: os.rename(a, b)
        except OSError: pass
`]);
  await new Promise((resolve) => swap.stdout.once('data', resolve));
  Object.assign(process.env, { WORKSPACE_DIR: h.workspace, DB_PATH: path.join(h.dir, 'unused.db') });
  await import('../src/db.ts'); // opens the space of whoever runs the server
  const { readWorkspaceFile, writeWorkspaceFile, deleteWorkspaceFile } = await import('../src/workspace.ts');
  writeFileSync(path.join(h.dir, 'precious.txt'), 'precious');
  let read = 0;
  for (const start = Date.now(); Date.now() - start < 3000 || (!read && Date.now() - start < 15_000);) {
    try { assert.equal(readWorkspaceFile('d/a.db').toString().slice(0, 8), 'harmless'); read++; } catch (e) { if ((e as Error).name === 'AssertionError') throw e; }
    if (read % 50 === 0) await new Promise((r) => setImmediate(r)); // the rest of the test goes on too
    try { writeWorkspaceFile('d/precious.txt', 'x'); } catch { /* refused */ }
    try { await deleteWorkspaceFile('d/precious.txt'); } catch { /* refused */ }
  }
  swap.kill();
  assert.ok(read > 0, 'the harmless one can be read');
  assert.equal(readFileSync(path.join(h.dir, 'precious.txt'), 'utf8'), 'precious');
});

test('a PDF that takes long does not hold up the server, and stops when asked', async () => {
  const { pdfText } = await documents();
  const heavy = Buffer.from(pdf(Array.from({ length: 60_000 }, (_, i) => `${i % 2 ? ') Tj 0 40 Td (' : ') Tj 0 -40 Td ('}w${i}`).join('')));
  let turns = 0;
  const tick = setInterval(() => turns++, 5);
  const text = await pdfText(heavy);
  clearInterval(tick);
  assert.match(text, /w59999/);
  assert.ok(turns > 5, `other work went on (${turns} times)`);
  const stop = new AbortController();
  const reading = pdfText(heavy, stop.signal);
  setTimeout(() => stop.abort(new Error('stopped')), 20);
  await assert.rejects(reading, /stopped/);
  await assert.rejects(pdfText(Buffer.from('no pdf')), /cannot be read/);
});

test('files that code makes come with the result', async () => {
  const done = await until(await say(tool('write_file', { path: 'out/table.csv', content: 'a,b' })), 'done');
  assert.deepEqual(done.messages.find((m: any) => m.role === 'tool').files, [{ path: 'out/table.csv', size: 3 }]);
});

test('the model can look at a picture in the workspace, only while it works on it', async () => {
  writeFileSync(path.join(h.workspace, 'chart.png'), 'chart-picture');
  const base64 = Buffer.from('chart-picture').toString('base64');
  for (const model of ['custom:mock', 'openai:mock', 'anthropic:mock']) {
    const id = await say(tool('look_at_file', { path: 'chart.png' }), model);
    assert.equal((await until(id, 'done', 'error')).run.error, null, model);
    assert.ok(JSON.stringify(mock.seen.at(-1)!.body).includes(base64), model);
    await call('POST', `/conversations/${id}/messages`, { text: 'hi' });
    await until(id, 'done');
    assert.ok(!JSON.stringify(mock.seen.at(-1)!.body).includes(base64));
  }
});

test('a task that repeats stays small, and says once that the amount for today is used', async () => {
  writeFileSync(path.join(h.workspace, 'big.txt'), 'x'.repeat(20_000));
  const { body: task } = await call('POST', '/tasks', { title: 'Watch', instructions: tool('read_file', { path: 'big.txt' }), cron: '0 9 * * *' });
  const sizes: number[] = [];
  let id = '';
  const go = async () => {
    id = (await call('POST', `/tasks/${task.id}/run`)).body.conversationId;
    return until(id, 'done', 'error');
  };
  for (let i = 0; i < 14; i++) { assert.equal((await go()).run.error, null); sizes.push(JSON.stringify(mock.seen.at(-1)!.body.messages).length); }
  assert.ok(sizes.at(-1)! < 90_000, sizes.join());
  assert.ok(Math.abs(sizes.at(-1)! - sizes.at(-2)!) < 50, 'it does not keep growing');
  await call('POST', `/conversations/${id}/messages`, { text: 'what was in it?' });
  await until(id, 'done');
  assert.ok(JSON.stringify(mock.seen.at(-1)!.body).includes('x'.repeat(20_000)), 'the last run is complete for a question about it');
  assert.equal((db.prepare(`SELECT count(*) AS n FROM runs WHERE conversation_id = ? AND tools != ''`).get(id) as { n: number }).n, 1);

  await call('PATCH', '/settings', { backgroundLimit: 1 });
  const read = () => call('PATCH', `/conversations/${id}`, { unread: false });
  await read();
  assert.match((await go()).run.error, /amount for today/);
  assert.equal((await call('GET', `/conversations/${id}`)).body.unread, true);
  await read();
  assert.match((await go()).run.error, /amount for today/);
  assert.equal((await call('GET', `/conversations/${id}`)).body.unread, false);
  const once = (await call('POST', '/tasks', { title: 'Take your medicine', instructions: 'QUIET', at: new Date(Date.now() + 700).toISOString() })).body;
  const reminder = async () => (await call('GET', '/tasks')).body.find((t: any) => t.id === once.id);
  for (let i = 0; i < 60 && !(await reminder()).failed; i++) await sleep(50);
  assert.equal((await reminder()).failed, true, 'it does not say that it was done');
  assert.equal((await call('GET', `/conversations/${(await reminder()).conversationId}`)).body.unread, true, 'a reminder is told, also when something else was told before');
  await call('PATCH', '/settings', { backgroundLimit: 5_000_000 });
  await call('DELETE', `/tasks/${task.id}`);
});

test('facts are remembered without being asked, unless the user turned that off', async () => {
  const memories = async () => (await call('GET', '/memories')).body.map((m: any) => m.text) as string[];
  const text = 'My sister Eva is allergic to nuts and comes to dinner on Saturday';
  await until(await say(text), 'done');
  await sleep(200);
  assert.deepEqual(await memories(), []);
  await call('PATCH', '/settings', { autoMemory: true });
  const id = await say(text);
  await until(id, 'done');
  for (let i = 0; i < 50 && !(await memories()).length; i++) await sleep(20);
  assert.deepEqual(await memories(), ['Eva, the sister of the user, is allergic to nuts.']);
  await call('POST', `/conversations/${id}/messages`, { text: 'What can I cook for that evening?' });
  await until(id, 'done');
  await sleep(200);
  assert.ok(!JSON.stringify(mock.seen.at(-1)!.body.messages).includes('sister Eva'), 'what was looked at before is not looked at again');
  await call('PATCH', '/settings', { autoMemory: false });
});

test('a new choice of model counts, also after the second model took over', async () => {
  await call('PATCH', '/settings', { backupModel: 'openai:mock' });
  mock.control.fault = ({ body }) => (body.model === 'third' ? undefined : { status: 401, message: 'bad key' });
  const id = await say('hi');
  const { run } = await until(id, 'error');
  await call('PATCH', `/conversations/${id}`, { model: 'custom:third' });
  await call('POST', `/runs/${run.id}/retry`);
  assert.equal((await until(id, 'done', 'error')).run.error, null);

  // The same while it waits for the second model.
  mock.control.fault = ({ body, api }) => (body.model === 'third' ? undefined : { status: api === 'chat' ? 401 : 429, message: 'later', headers: { 'retry-after': '600' } });
  const waiting = await say('hi');
  while (!(await call('GET', `/conversations/${waiting}`)).body.run.retryAt) await sleep(20);
  await call('PATCH', `/conversations/${waiting}`, { model: 'custom:third' });
  assert.equal((await until(waiting, 'done', 'error')).run.error, null);
  await call('PATCH', '/settings', { backupModel: '' });
});

test('large files can be downloaded, in parts too, and asking before pages covers every way out', async () => {
  writeFileSync(path.join(h.workspace, 'large.bin'), Buffer.alloc(60 * 1024 * 1024, 'a'));
  const get = (range?: string) => fetch(`${h.base}/files/content?path=large.bin`, { headers: { authorization: `Bearer ${h.token}`, ...(range ? { range } : {}) } });
  assert.equal((await (await get()).arrayBuffer()).byteLength, 60 * 1024 * 1024);
  const part = await get('bytes=10-19');
  assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, `bytes 10-19/${60 * 1024 * 1024}`, 'a'.repeat(10)]);
  assert.equal((await get('bytes=99999999-')).status, 416);

  await call('PUT', '/tools/read_page', { policy: 'ask' });
  const { body: tools } = await call('GET', '/tools');
  assert.equal(tools.find((t: any) => t.name === 'download_file').policy, 'ask');
});

test('files stay reachable when code took away the access to them', async () => {
  await until(await say(tool('write_file', { path: 'locked/deep/note.txt', content: 'still here' })), 'done');
  const before = (await call('GET', '/files/versions')).body.length;
  for (const mode of ['644', '000']) {
    spawnSync('chmod', ['-R', mode, h.workspace]);
    // Root may read everything, so for root this only checks that nothing goes wrong.
    const done = await until(await say(tool('read_file', { path: 'locked/deep/note.txt' })), 'done');
    assert.equal(last(done), 'Tool said: still here', mode);
    assert.ok((await call('GET', '/files')).body.some((f: any) => f.path === 'locked/deep/note.txt'));
    await until(await say(tool('write_file', { path: 'locked/other.txt', content: mode })), 'done');
  }
  const { body: versions } = await call('GET', '/files/versions');
  assert.equal(versions.filter((v: any) => v.reason === 'deleted').length, 0);
  assert.equal(versions.length, before + 1, 'only the file that got other content');
});

test('during an outage new work starts with the second model', async () => {
  await call('PATCH', '/settings', { backupModel: 'openai:mock' });
  mock.control.fault = ({ api }) => (api === 'chat' ? { status: 503, message: 'down' } : undefined);
  assert.equal((await until(await say('hi', 'custom:other'), 'done')).run.error, null);
  const tries = mock.seen.length;
  assert.equal((await until(await say('hi', 'custom:other'), 'done')).run.error, null);
  assert.equal(mock.seen.length, tries + 1);
  await call('PATCH', '/settings', { backupModel: '' });
});

test('a conversation whose provider is gone goes on with the second model', async () => {
  const id = await say('hi');
  await until(id, 'done');
  db.prepare(`UPDATE conversations SET model = 'removed:model' WHERE id = ?`).run(id);
  assert.equal((await call('POST', `/conversations/${id}/messages`, { text: 'hi' })).status, 400);
  await call('PATCH', '/settings', { backupModel: 'openai:mock' });
  await call('POST', `/conversations/${id}/messages`, { text: 'hi' });
  assert.equal((await until(id, 'done', 'error')).run.error, null);
  await call('PATCH', '/settings', { backupModel: '' });
});

test('a long first message gets a short title, unless the user named the conversation', async () => {
  await h.stop();
  h.env.AUTO_TITLES = 'on';
  await h.start();
  const long = 'Please help me to think of a birthday party for my daughter Eva';
  const id = await say(long);
  await until(id, 'done');
  for (let i = 0; i < 60 && (await call('GET', `/conversations/${id}`)).body.title !== 'Party for Eva'; i++) await sleep(30);
  assert.equal((await call('GET', `/conversations/${id}`)).body.title, 'Party for Eva');
  await call('POST', `/conversations/${id}/messages`, { text: 'make it a dinner' });
  await until(id, 'done');
  for (let i = 0; i < 60 && (await call('GET', `/conversations/${id}`)).body.title !== 'Dinner for Eva'; i++) await sleep(30);
  assert.equal((await call('GET', `/conversations/${id}`)).body.title, 'Dinner for Eva', 'the title follows what it is about');
  await call('PATCH', `/conversations/${id}`, { title: 'My own name' });
  await call('POST', `/conversations/${id}/messages`, { text: 'and more' });
  await until(id, 'done');
  await sleep(200);
  assert.equal((await call('GET', `/conversations/${id}`)).body.title, 'My own name');
});

test('what was remembered since the last message is shown with it', async () => {
  const id = await say('CALL {"name":"remember","args":{"text":"Lives in Utrecht."}}');
  assert.deepEqual((await until(id, 'done')).remembered.map((m: { text: string }) => m.text), ['Lives in Utrecht.']);
  await call('POST', `/conversations/${id}/messages`, { text: 'thanks' });
  assert.deepEqual((await until(id, 'done')).remembered, []);
});

test('the newest model of each kind is suggested', () => {
  const models = ['openai:gpt-5.6-luna', 'openai:gpt-6-luna', 'openai:gpt-6.2-sol', 'openai:gpt-6-astra', 'openai:something', 'anthropic:claude-opus-5-6', 'anthropic:claude-haiku-5-5', 'anthropic:claude-haiku-4-5']
    .map((id) => ({ id, name: id, provider: id.split(':')[0] })) as Parameters<typeof markTiers>[0];
  markTiers(models);
  assert.deepEqual(models.flatMap((m) => (m.tier ? [`${m.id} ${m.tier}`] : [])), ['openai:gpt-6-luna fast', 'openai:gpt-6.2-sol balanced', 'openai:gpt-6-astra smart', 'anthropic:claude-opus-5-6 smart', 'anthropic:claude-haiku-5-5 fast']);
});

test('a conversation with a model that repeats its call ids goes on with another one', async () => {
  const id = await say(tool('list_files', {}));
  await until(id, 'done');
  await call('POST', `/conversations/${id}/messages`, { text: tool('list_files', {}) });
  await until(id, 'done');
  await call('PATCH', `/conversations/${id}`, { model: 'anthropic:mock' });
  await call('POST', `/conversations/${id}/messages`, { text: 'hi' });
  await until(id, 'done');
  const parts = mock.seen.findLast((s) => s.body.tools?.length)!.body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []));
  const calls = parts.filter((p: any) => p.type === 'tool_use').map((p: any) => p.id);
  assert.equal(calls.length, 2);
  assert.equal(new Set(calls).size, 2);
  assert.deepEqual(parts.filter((p: any) => p.type === 'tool_result').map((p: any) => p.tool_use_id), calls);
});

test('an address in a task that the user wrote is not asked about', async () => {
  const address = 'https://x.example/orders/12345678/cancel';
  await call('PUT', '/tools/read_page', { policy: 'allow' });
  const { body: { id } } = await call('POST', '/tasks', { title: 'Look', instructions: tool('read_page', { url: address }), cron: '0 8 * * *' });
  await call('POST', `/tasks/${id}/run`);
  let task: any;
  while (!task?.conversationId) { await sleep(20); task = (await call('GET', '/tasks')).body.find((t: any) => t.id === id); }
  await until(task.conversationId, 'done');
  // The same address that nobody gave does ask, and giving the same answer twice is fine.
  const other = await say(`CALL ${JSON.stringify({ name: 'read_page', args: { url: address } }).replace('/orders', '\\/orders')}`);
  await until(other, 'waiting');
  const approval = (await call('GET', '/approvals')).body.find((a: any) => a.conversationId === other);
  for (let i = 0; i < 2; i++) assert.equal((await call('POST', `/approvals/${approval.id}`, { approve: false })).status, 200);
  assert.equal((await call('POST', `/approvals/${approval.id}`, { approve: true })).status, 409);
  await until(other, 'done');
  await call('DELETE', `/tasks/${id}`);
});

test('a reminder that comes late says so', async () => {
  const { body: { id } } = await call('POST', '/tasks', { title: 'Dentist', instructions: 'Say: the dentist is in one hour', at: inDays(1) });
  await h.stop();
  db.prepare('UPDATE tasks SET run_at = ? WHERE id = ?').run(inDays(-3), id);
  await h.start();
  let task: any;
  while (!task?.conversationId) { await sleep(20); task = (await call('GET', '/tasks')).body.find((t: any) => t.id === id); }
  assert.match((await until(task.conversationId, 'done')).messages[0].text, /You run late: this was planned for/);
});

test('a new password also ends notifications', async () => {
  await h.stop();
  db.exec(`INSERT INTO push_subscriptions (endpoint, body, kind, session_id) SELECT 'https://x.example/1', '{}', 'web', id FROM sessions LIMIT 1`);
  h.env.ASSISTANT_PASSWORD = 'another long password';
  await h.start();
  assert.equal((await call('GET', '/tasks')).status, 401);
  assert.equal((db.prepare('SELECT count(*) AS n FROM push_subscriptions').get() as any).n, 0);
});

test('a database of a newer version is left alone', async () => {
  const file = path.join(h.dir, 'newer.db');
  const newer = new DatabaseSync(file);
  newer.exec('PRAGMA user_version = 999');
  newer.close();
  const { status, stderr } = spawnSync(process.execPath, ['src/index.ts'], { env: { ...h.env, DB_PATH: file }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(status, 1);
  assert.match(stderr, /newer version/);

  // Going back to older code: the copy from before the update takes its place when that is asked for.
  const copy = new DatabaseSync(`${file}.before-v999`);
  copy.exec('PRAGMA user_version = 0; CREATE TABLE from_the_copy (x)');
  copy.close();
  const open = (more: object) => spawnSync(process.execPath, ['-e', `import('./src/db.ts').then(({ openDatabase }) => { const db = openDatabase(${JSON.stringify(file)}, ['CREATE TABLE next (x);']); console.log(db.prepare("SELECT name FROM sqlite_master").all().map((t) => t.name).join()); process.exit(); })`], { env: { ...h.env, DB_PATH: path.join(h.dir, 'other.db'), ...more }, encoding: 'utf8', timeout: 20_000 });
  assert.match(open({}).stderr, /newer version/);
  assert.match(open({ PUT_BACK_COPY: '1' }).stdout, /from_the_copy,next/);
  assert.ok(existsSync(`${file}.newer`));
});
