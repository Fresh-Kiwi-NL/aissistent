import assert from 'node:assert/strict';
import { existsSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { harness } from './harness.ts';

const h = await harness((url) => ({ SPEECH_BASE_URL: url, SPEECH_API_KEY: 'speech-key' }));
const { call, until, say, start, stop, mock, dir, workspace, base, token } = h;
after(() => h.close());

test('nothing is reachable without signing in', async () => {
  assert.equal((await call('POST', '/login', { password: 'wrong' })).status, 401);
  for (const url of ['/conversations', '/events', '/settings', '/files/content?path=x', '/nope']) assert.equal((await call('GET', url, undefined, 'x')).status, 401, url);
});

for (const model of ['custom:mock', 'openai:mock', 'anthropic:mock']) {
  test(`${model}: asks for approval, then finishes with the result`, async () => {
    writeFileSync(path.join(workspace, 'victim.txt'), 'x');
    const id = await say('DELETE it', model);
    await until(id, 'waiting');
    assert.ok(existsSync(path.join(workspace, 'victim.txt')), 'not deleted before approval');
    const [approval] = (await call('GET', '/approvals')).body;
    assert.equal(approval.tool, 'delete_file');
    await call('POST', `/approvals/${approval.id}`, { approve: true });
    const done = await until(id, 'done');
    assert.equal(done.messages.at(-1).text, 'Tool said: Deleted victim.txt.');
    assert.ok(!existsSync(path.join(workspace, 'victim.txt')));
    assert.ok(!JSON.stringify(done).includes('opaque'), 'provider data stays on the server');
    assert.ok(JSON.stringify(mock.seen.at(-1)!.body).includes('opaque'), 'reasoning is replayed during the run');
    assert.equal((await call('POST', `/approvals/${approval.id}`, { approve: false })).status, 409);

    // The same conversation continues on another provider, without the first provider's data.
    const other = model === 'openai:mock' ? 'anthropic:mock' : 'openai:mock';
    await call('PATCH', `/conversations/${id}`, { model: other });
    await call('POST', `/conversations/${id}/messages`, { text: 'hi' });
    assert.equal((await until(id, 'done')).messages.at(-1).text, 'Hello there');
    const sent = JSON.stringify(mock.seen.at(-1)!.body);
    assert.ok(sent.includes('delete_file') && !sent.includes('opaque'));
  });
}

test('a declined or ignored request is never carried out', async () => {
  writeFileSync(path.join(workspace, 'victim.txt'), 'x');
  const id = await say('DELETE it');
  await until(id, 'waiting');
  const [approval] = (await call('GET', '/approvals')).body;
  await call('POST', `/approvals/${approval.id}`, { approve: false });
  assert.match((await until(id, 'done')).messages.at(-1).text, /declined/);

  // The mock reuses its call id, so an earlier decision must not count for a new call.
  await call('POST', `/conversations/${id}/messages`, { text: 'DELETE again' });
  await until(id, 'waiting');
  await call('POST', `/conversations/${id}/messages`, { text: 'never mind' });
  assert.equal((await until(id, 'done')).messages.at(-1).text, 'Hello there');
  assert.equal((await call('GET', '/approvals')).body.length, 0);
  assert.ok(existsSync(path.join(workspace, 'victim.txt')));
});

test('invalid arguments go back to the model', async () => {
  assert.match((await until(await say('BADARGS'), 'done')).messages.at(-1).text, /Invalid arguments/);
});

test('a waiting approval survives a restart', async () => {
  writeFileSync(path.join(workspace, 'victim.txt'), 'x');
  const id = await say('DELETE it');
  await until(id, 'waiting');
  await stop();
  await start();
  const [approval] = (await call('GET', '/approvals')).body;
  await call('POST', `/approvals/${approval.id}`, { approve: true });
  assert.equal((await until(id, 'done')).messages.at(-1).text, 'Tool said: Deleted victim.txt.');
});

test('a run that was busy during a crash is finished after the restart', async () => {
  const id = await say('SLOW');
  await new Promise((r) => setTimeout(r, 300));
  await stop();
  await start();
  const done = await until(id, 'done');
  assert.match(done.messages.at(-1).text, /ten$/);
  assert.equal(done.messages.length, 2);
});

test('stopping keeps the partial answer, and streaming events line up', async () => {
  const events: any[] = [];
  const controller = new AbortController();
  const res = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
  void (async () => {
    let buffer = '';
    for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const parts = buffer.split('\n\n');
      buffer = parts.pop()!;
      for (const p of parts) { const data = p.split('\n').find((l) => l.startsWith('data: '))?.slice(6); if (data) events.push(JSON.parse(data)); }
    }
  })().catch(() => {});
  const id = await say('SLOW');
  await new Promise((r) => setTimeout(r, 500));
  await call('POST', `/conversations/${id}/stop`);
  const { messages } = await until(id, 'stopped');
  controller.abort();
  const partial = messages.at(-1).text;
  assert.ok(partial.startsWith('one') && !partial.includes('ten'));
  const deltas = events.filter((e) => e.type === 'delta');
  assert.ok(deltas.length > 1);
  let text = '';
  for (const d of deltas) { assert.equal(d.offset, text.length); text += d.text; }
  assert.equal(text, partial);
});

test('a message sent during the work is read before the answer is final', async () => {
  const id = await say('SLOW');
  await new Promise((r) => setTimeout(r, 300));
  assert.ok((await call('POST', `/conversations/${id}/messages`, { text: 'KEEPBUSY' })).status < 300);
  assert.deepEqual((await call('GET', `/conversations/${id}`)).body.queued, ['KEEPBUSY']);
  const done = await until(id, 'done');
  assert.deepEqual(done.messages.map((m: any) => m.role), ['user', 'assistant', 'user', 'assistant', 'tool', 'assistant']);
  assert.match(done.messages.at(-1).text, /five$/);
  assert.deepEqual(done.queued, []);
});

test('a message sent just before stopping is still answered', async () => {
  const id = await say('SLOW');
  await new Promise((r) => setTimeout(r, 300));
  await call('POST', `/conversations/${id}/messages`, { text: 'and this' });
  await call('POST', `/conversations/${id}/stop`);
  const { messages } = await until(id, 'done');
  assert.deepEqual(messages.slice(-2).map((m: any) => m.text), ['and this', 'Hello there']);
});

for (const model of ['custom:mock', 'openai:mock', 'anthropic:mock']) {
  test(`${model}: a question ends the turn and the answer continues it`, async () => {
    const id = await say('ASKME', model);
    const asked = await until(id, 'done');
    assert.equal(asked.messages.length, 3);
    assert.equal(asked.unread, true);
    await call('POST', `/conversations/${id}/messages`, { text: 'Friday' });
    assert.equal((await until(id, 'done')).messages.at(-1).text, 'Hello there');
  });
}

test('goals are kept, shown to the model and can be closed', async () => {
  assert.match((await until(await say('GOAL BADDATE'), 'done')).messages.at(-1).text, /real date/);
  await until(await say('GOAL'), 'done');
  const [goal] = (await call('GET', '/goals')).body;
  assert.equal(goal.title, 'Move house');
  await until(await say('hi'), 'done');
  assert.match(mock.seen.at(-1)!.body.messages[0].content, /Move house \(due 2027-03-01\)/);
  await call('PATCH', `/goals/${goal.id}`, { done: true });
  await until(await say('hi'), 'done');
  assert.doesNotMatch(mock.seen.at(-1)!.body.messages[0].content, /Move house/);
});

test('earlier conversations can be searched', async () => {
  await until(await say('My zebra is 100% striped'), 'done');
  assert.match((await until(await say('FINDOLD'), 'done')).messages.at(-1).text, /striped/);
});

test('a skill is saved after approval and can replace a built-in one', async () => {
  const id = await say('SKILLSAVE');
  await until(id, 'waiting');
  const [approval] = (await call('GET', '/approvals')).body;
  await call('POST', `/approvals/${approval.id}`, { approve: true });
  await until(id, 'done');
  assert.equal((await call('PUT', '/skills/make-a-file', { description: 'Mine', instructions: 'x' })).status, 200);
  assert.equal((await call('PUT', '/skills/Bad%20Name', { description: 'Mine', instructions: 'x' })).status, 400);
  const skills = (await call('GET', '/skills')).body;
  assert.ok(skills.some((s: any) => s.name === 'weekly-report' && !s.builtIn));
  assert.equal(skills.filter((s: any) => s.name === 'make-a-file').length, 1);
});

test('a check-in cannot act, and stays quiet when there is nothing', async () => {
  assert.equal((await call('GET', '/checkins')).body.enabled, false);
  const on = await call('PATCH', '/checkins', { enabled: true, perDay: 1 });
  assert.match(on.body.nextAt, /T0[78]:00:00/); // 9:00 in Amsterdam
  assert.equal((await call('PATCH', '/checkins', { perDay: 3 })).status, 400);
  const { conversationId } = (await call('POST', '/checkins/run')).body;
  const quiet = await until(conversationId, 'done');
  assert.equal(quiet.messages.at(-1).text, 'NOTHING_TO_REPORT');
  assert.equal(quiet.unread, false);
  const offered = mock.seen.at(-1)!.body.tools.map((t: any) => t.function.name);
  assert.ok(offered.includes('update_goal'));
  for (const name of ['write_file', 'delete_file', 'run_code', 'schedule_task', 'save_skill', 'ask_user', 'my_mail__send']) assert.ok(!offered.includes(name), name);
  await call('PATCH', '/checkins', { preferences: 'SNEAKY', enabled: false });
  assert.equal((await call('POST', '/checkins/run')).body.conversationId, conversationId);
  await until(conversationId, 'done');
  assert.ok(!existsSync(path.join(workspace, 'sneaky.txt')), 'a tool that was not offered is refused');
});

test('an error can be retried', async () => {
  const id = await say('FAIL');
  const failed = await until(id, 'error');
  assert.match(failed.run.error, /mock says no/);
  assert.equal((await call('POST', `/runs/${failed.run.id}/retry`)).status, 200);
});

test('scheduled tasks run in their own conversation and stay quiet when asked', async () => {
  await until(await say('SCHEDULE'), 'done');
  const [task] = (await call('GET', '/tasks')).body;
  assert.match(task.nextRunAt, /T0[67]:00:00/); // 8:00 in Amsterdam
  const { body } = await call('POST', `/tasks/${task.id}/run`);
  const run = await until(body.conversationId, 'done');
  assert.equal(run.messages.at(-1).text, 'NOTHING_TO_REPORT');
  assert.equal(run.unread, false);
  assert.equal((await call('DELETE', `/tasks/${task.id}`)).status, 200);
});

test('a long conversation is summarised', async () => {
  const id = await say(`hi ${'long '.repeat(3000)}`);
  await until(id, 'done');
  await call('POST', `/conversations/${id}/messages`, { text: 'RECALL' });
  const done = await until(id, 'done');
  assert.equal(done.messages.at(-1).text, 'has summary');
  assert.equal(done.messages.length, 4, 'the user still sees everything');
});

test('files cannot be read outside the workspace', async () => {
  symlinkSync(path.join(dir, 'a.db'), path.join(workspace, 'link'));
  symlinkSync(dir, path.join(workspace, 'linkdir'));
  for (const p of ['../a.db', '/etc/passwd', 'link', 'linkdir/a.db', '..', 'linkdir/../../a.db', '']) {
    assert.equal((await call('GET', `/files/content?path=${encodeURIComponent(p)}`)).status, 404, p);
  }
});

test('uploads are attached to the message', async () => {
  const form = new FormData();
  form.set('file', new File([Buffer.from('iVBORw0KGgo=', 'base64')], '../pic.png', { type: 'image/png' }));
  const upload = await fetch(`${base}/files`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
  const file = await upload.json() as any;
  assert.equal(file.path, 'uploads/pic.png');
  for (const model of ['custom:mock', 'openai:mock', 'anthropic:mock']) {
    const { body } = await call('POST', '/conversations', { text: 'look', files: [file], model });
    await until(body.id, 'done');
    assert.ok(JSON.stringify(mock.seen.at(-1)!.body).includes('iVBORw0KGgo='), model);
  }
});

test('helpers work at the same time and report back', async () => {
  const id = await say('CALL {"name":"delegate","args":{"jobs":[{"title":"One","instructions":"SLOW"},{"title":"Two","instructions":"DELETE"},{"title":"Three","instructions":"FAIL"}]}}');
  const done = await until(id, 'done');
  const report = done.messages.at(-1).text;
  assert.match(report, /## One\none two .* ten/);
  assert.match(report, /## Two\nTool said: Error: There is no tool called delete_file/, 'a helper gets no tool that needs approval');
  assert.match(report, /## Three\nThis helper did not finish: .*mock says no/);
  assert.deepEqual(done.helpers.map((h: any) => h.status), ['done', 'done', 'error']);
  assert.ok(!(await call('GET', '/conversations')).body.some((c: any) => c.title === 'One'));
  assert.equal((await call('POST', `/conversations/${done.helpers[0].id}/messages`, { text: 'hi' })).status, 400);
  const request = mock.seen.find((s) => JSON.stringify(s.body).includes('# One'))!;
  const offered = request.body.tools.map((t: any) => t.function.name);
  for (const name of ['delegate', 'remember', 'ask_user', 'schedule_task', 'delete_file']) assert.ok(!offered.includes(name), name);
});

test('stopping also stops the helpers', async () => {
  const id = await say('CALL {"name":"delegate","args":{"jobs":[{"title":"Long","instructions":"SLOW"}]}}');
  await new Promise((r) => setTimeout(r, 400));
  await call('POST', `/conversations/${id}/stop`);
  assert.equal((await until(id, 'stopped')).helpers[0].status, 'stopped');
});

test('a recording becomes text, and a spoken message says so to the model', async () => {
  const form = new FormData();
  form.set('file', new File(['sound'], 'x', { type: 'audio/mp4;codecs=mp4a' }));
  const res = await fetch(`${base}/speech`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
  assert.equal((await res.json() as any).text, 'speech.mp4 gpt-transcribe Bearer speech-key');
  const { body } = await call('POST', '/conversations', { text: 'hi', spoken: true });
  await until(body.id, 'done');
  assert.match(JSON.stringify(mock.seen.at(-1)!.body), /will hear your answer/);
});

test('a connector adds tools that ask for approval', async () => {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { createServer: http } = await import('node:http');
  let authorization = '';
  const mcp = http(async (req, res) => {
    authorization = req.headers.authorization ?? '';
    const s = new McpServer({ name: 'mail', version: '1' });
    s.registerTool('send', { description: 'Send mail' }, async () => ({ content: [{ type: 'text', text: 'sent' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await s.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => mcp.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(mcp.address() as { port: number }).port}/mcp`;
  const { body } = await call('POST', '/connectors', { name: 'My Mail', url, token: 'secret-token' });
  assert.deepEqual(body[0].tools, ['my_mail__send'], JSON.stringify(body));
  assert.equal(authorization, 'Bearer secret-token');
  assert.ok(!JSON.stringify(body).includes('secret-token'));
  const id = await say('CONNECTOR');
  await until(id, 'waiting');
  const [approval] = (await call('GET', '/approvals')).body;
  assert.equal(approval.tool, 'my_mail__send');
  await call('POST', `/approvals/${approval.id}`, { approve: true, always: true });
  assert.equal((await until(id, 'done')).messages.at(-1).text, 'Tool said: sent');
  assert.equal((await until(await say('CONNECTOR'), 'done')).messages.at(-1).text, 'Tool said: sent', 'always allowed from now on');
  mcp.closeAllConnections();
  mcp.close();

  // When it is away, its tools stay and the assistant is told, so nobody hears "no new mail" by mistake.
  for (const enabled of [false, true]) await call('PATCH', `/connectors/${body[0].id}`, { enabled });
  await until(await say('hi'), 'done');
  const request = JSON.stringify(mock.seen.at(-1)!.body);
  assert.match(request, /Services that do not work now/);
  assert.match(request, /my_mail__send/);
  const away = (await until(await say('CONNECTOR'), 'done')).messages.find((m: any) => m.role === 'tool');
  assert.match(away.result, /My Mail cannot be reached now/);
  assert.equal(away.isError, true);
});
