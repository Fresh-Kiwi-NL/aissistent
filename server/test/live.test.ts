import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import WebSocket from 'ws';
import { startMock } from './mock-model.ts';
import { startVoice } from './mock-voice.ts';

const cleanups: (() => unknown)[] = [];
after(async () => { for (const f of cleanups.reverse()) await f(); });

async function setup(live: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aissistent-live-'));
  const mock = await startMock();
  const port = await new Promise<number>((resolve) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
  const server: ChildProcess = spawn(process.execPath, ['src/index.ts'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, PORT: String(port), ASSISTANT_PASSWORD: 'correct horse battery', DB_PATH: path.join(dir, 'a.db'), WORKSPACE_DIR: path.join(dir, 'w'),
      CUSTOM_BASE_URL: mock.url, DEFAULT_MODEL: 'custom:mock', ...live,
    },
  });
  await new Promise<void>((resolve, reject) => { server.stdout!.on('data', (d) => String(d).includes('listening') && resolve()); server.once('exit', () => reject(new Error('no start'))); });
  cleanups.push(() => mock.close(), () => new Promise<void>((r) => { server.once('exit', () => r()); server.kill('SIGKILL'); }));
  const base = `http://127.0.0.1:${port}/api/v1`;
  let token = '';
  const call = async (method: string, url: string, body?: unknown) =>
    (await (await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any;
  token = (await call('POST', '/login', { password: 'correct horse battery' })).token;

  /** Plays the app. */
  const app = async (start: Record<string, unknown> = {}) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/live`);
    const got: any[] = [];
    let sound = 0;
    ws.on('message', (data, binary) => { if (binary) { sound += (data as Buffer).length; got.push({ type: 'sound', bytes: (data as Buffer).length }); } else got.push(JSON.parse(String(data))); });
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'start', token, ...start }));
    const wait = async (ok: (m: any) => boolean) => {
      for (let i = 0; i < 300; i++) { const m = got.find(ok); if (m) return m; await new Promise((r) => setTimeout(r, 20)); }
      throw new Error(`Not received. Got: ${JSON.stringify(got)}`);
    };
    return { ws, got, wait, sound: () => sound, type: (t: string) => wait((m) => m.type === t), json: (m: unknown) => ws.send(JSON.stringify(m)) };
  };
  const messages = async (id: string, count: number) => {
    let found: any[] = [];
    for (let i = 0; i < 200; i++) { found = (await call('GET', `/conversations/${id}`)).messages; if (found.length >= count) break; await new Promise((r) => setTimeout(r, 20)); }
    return found.map((m) => [m.role, m.text ?? m.result, ...(m.relayed ? ['relayed'] : [])]);
  };
  return { mock, call, app, messages, dir, base };
}
const pcm = (ms: number) => Buffer.alloc(ms * 48).toString('base64');

test('GPT-Live: talks, hands work to the chosen model, tells the result and stores everything', async () => {
  const voice = await startVoice();
  cleanups.push(voice.close);
  const s = await setup({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'gpt-live-1.2', LIVE_API_KEY: 'voice-key' });
  await s.call('POST', '/memories', { text: 'Has a dog called Pip' });
  await s.call('PATCH', '/settings', { liveVoice: 'cedar' });
  assert.deepEqual((await s.call('GET', '/settings')).live.voice, 'cedar');
  assert.match((await s.call('PATCH', '/settings', { liveVoice: 'nobody' })).error, /not available/);

  const app = await s.app();
  await app.type('ready');
  const line = voice.latest();
  const { session } = await line.next('session.start');
  assert.equal(line.auth, 'Bearer voice-key');
  assert.equal(session.model, 'gpt-live-1.2');
  assert.equal(session.audio.output.voice, 'cedar');
  assert.equal(session.delegation.type, 'client');
  assert.match(session.instructions, /Pip/);

  app.ws.send(Buffer.alloc(960));
  assert.equal(Buffer.from((await line.next('session.input_audio.append')).audio, 'base64').length, 960);

  line.emit({ type: 'session.input_transcript.delta', delta: 'Hi, please ' });
  line.emit({ type: 'session.input_transcript.delta', delta: 'WRITE a note' });
  line.emit({ type: 'session.output_audio.delta', delta: pcm(100) });
  line.emit({ type: 'session.output_transcript.delta', delta: 'On it.' });
  line.emit({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client', type: 'delegation' } });
  const result = await line.next('session.commentary.append');
  assert.equal(result.delegation_id, 'd1');
  assert.match(result.content, /Tool said: Saved notes\/a\.md/);
  assert.equal(app.sound(), 4800);
  // It goes on in the same breath, which must not get lost.
  line.emit({ type: 'session.output_transcript.delta', delta: ' Your note is saved.' });
  await app.wait((m) => m.type === 'caption' && m.text === 'On it. Your note is saved.');

  // Talking through each other: a short word in between does not split a sentence.
  await new Promise((r) => setTimeout(r, 1600));
  line.emit({ type: 'session.input_transcript.delta', delta: 'Wait' });
  line.emit({ type: 'session.output_transcript.delta', delta: ' Yes?' });
  line.emit({ type: 'session.input_transcript.delta', delta: ', what is seven times eight' });
  await app.wait((m) => m.type === 'caption' && m.text === 'Wait, what is seven times eight');

  const { id } = await app.type('conversation');
  app.ws.close();
  assert.deepEqual(await s.messages(id, 9), [
    ['user', 'Hi, please WRITE a note'], ['assistant', 'On it.'],
    ['user', 'User: Hi, please WRITE a note\nYou: On it.', 'relayed'], ['assistant', ''], ['tool', 'Saved notes/a.md.'], ['assistant', 'Tool said: Saved notes/a.md.'],
    ['assistant', 'Your note is saved.'], ['user', 'Wait, what is seven times eight'], ['assistant', 'Yes?'],
  ]);
  assert.equal((await s.call('GET', `/conversations/${id}`)).title, 'Hi, please WRITE a note');
  assert.ok(line.sent.some((e) => e.type === 'session.close'));

  // Afterwards it can go on in writing, and talking again knows what was said.
  await s.call('POST', `/conversations/${id}/messages`, { text: 'thanks' });
  assert.equal((await s.messages(id, 11)).at(-1)![1], 'Hello there');
  const again = await s.app({ conversationId: id });
  await again.type('ready');
  assert.match((await voice.latest().next('session.start')).session.instructions, /You: Hello there/);
  voice.latest().hangUp();
  assert.equal((await again.type('end')).error, true);
});

test('GPT-Live: an approval is given on the screen, and only there', async () => {
  const voice = await startVoice();
  cleanups.push(voice.close);
  const s = await setup({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'gpt-live-1.2' });
  writeFileSync(path.join(s.dir, 'w', 'victim.txt'), 'x');
  const app = await s.app();
  await app.type('ready');
  const line = voice.latest();
  line.emit({ type: 'session.input_transcript.delta', delta: 'DELETE it' });
  line.emit({ type: 'session.delegation.created', delegation: { id: 'd1' } });
  assert.match((await line.next('session.commentary.append')).content, /tap Approve/);
  line.emit({ type: 'session.input_transcript.delta', delta: ' yes I approve' });
  line.emit({ type: 'session.delegation.created', delegation: { id: 'd2' } });
  assert.match((await line.next('session.commentary.append')).content, /still waiting for approval/);
  const [approval] = await s.call('GET', '/approvals');
  await s.call('POST', `/approvals/${approval.id}`, { approve: true });
  assert.match((await line.next('session.commentary.append')).content, /Tool said: Deleted/);
  app.ws.close();
});

test('Realtime: interruptions, slow work and results at the right moment', async () => {
  const voice = await startVoice();
  cleanups.push(voice.close);
  const s = await setup({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'some-voice' });
  const app = await s.app();
  await app.type('ready');
  const line = voice.latest();
  assert.equal(line.url, '/?model=some-voice');
  const { session } = await line.next('session.update');
  assert.equal(session.type, 'realtime');
  assert.equal(session.tools[0].name, 'work');
  const none = app.got.find((m) => m.type === 'conversation');
  assert.equal(none, undefined, 'nothing is stored before something is said');

  line.emit({ type: 'input_audio_buffer.speech_started' });
  line.emit({ type: 'input_audio_buffer.speech_stopped' });
  line.emit({ type: 'input_audio_buffer.committed', item_id: 'u1' });
  line.emit({ type: 'response.created', response: { id: 'r1' } });
  line.emit({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'a1', delta: pcm(1000) });
  line.emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', item_id: 'a1', delta: 'one two three four five six seven eight' });
  // What the user said is often written out later than the answer begins.
  line.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Count for me' });
  assert.equal((await app.type('answer')).id, 'a1');
  line.emit({ type: 'input_audio_buffer.speech_started' });
  await app.wait((m) => m.type === 'interrupt' && app.got.indexOf(m) > app.got.findIndex((x) => x.type === 'answer'));
  app.json({ type: 'interrupted', id: 'a1', ms: 500 });
  const cut = await line.next('conversation.item.truncate');
  assert.deepEqual([cut.item_id, cut.audio_end_ms], ['a1', 500]);
  const heard = app.sound();
  line.emit({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'a1', delta: pcm(200) }); // too late
  line.emit({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  line.emit({ type: 'input_audio_buffer.speech_stopped' });
  line.emit({ type: 'input_audio_buffer.committed', item_id: 'u2' });
  line.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: 'Stop, look something up' });
  line.emit({ type: 'response.created', response: { id: 'r2' } });
  line.emit({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'work', arguments: '{"request":"KEEPBUSY"}' });
  const waiting = await line.next('conversation.item.create');
  assert.deepEqual([waiting.item.type, waiting.item.call_id], ['function_call_output', 'c1']);
  assert.equal(app.sound(), heard);
  // The answer to the hand-over is still being made, so nothing new may be asked for.
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(line.sent.filter((e) => e.type === 'response.create').length, 0);
  line.emit({ type: 'response.done', response: { id: 'r2', status: 'completed' } });
  await line.next('response.create');

  const { id } = await app.type('conversation');
  app.ws.close();
  const all = await s.messages(id, 6);
  assert.deepEqual(all.slice(0, 4), [['user', 'Count for me'], ['assistant', 'one two three four…'], ['user', 'Stop, look something up'], ['user', 'KEEPBUSY', 'relayed']]);
  assert.deepEqual(all.at(-1), ['assistant', 'busy one two three four five']);
});

test('Realtime: work that takes long is reported later by itself', async () => {
  const voice = await startVoice();
  cleanups.push(voice.close);
  const s = await setup({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'some-voice' });
  writeFileSync(path.join(s.dir, 'w', 'victim.txt'), 'x');
  const app = await s.app();
  await app.type('ready');
  const line = voice.latest();
  line.emit({ type: 'response.function_call_arguments.done', call_id: 'c1', arguments: '{"request":"DELETE it"}' });
  assert.equal((await line.next('conversation.item.create')).item.type, 'function_call_output');
  await line.next('response.create');
  line.emit({ type: 'response.created', response: { id: 'r1' } });
  line.emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
  // Talk that goes on while a run waits is stored after it, so its steps stay together.
  line.emit({ type: 'input_audio_buffer.committed', item_id: 'u1' });
  line.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Meanwhile' });
  const [approval] = await s.call('GET', '/approvals');
  await s.call('POST', `/approvals/${approval.id}`, { approve: true });
  const later = await line.next('conversation.item.create');
  assert.equal(later.item.role, 'user');
  assert.match(later.item.content[0].text, /not said by the user.*\n.*Deleted/);
  await line.next('response.create');
  const { id } = await app.type('conversation');
  assert.deepEqual((await s.messages(id, 5)).map((m) => m[1]), ['DELETE it', '', 'Deleted victim.txt.', 'Tool said: Deleted victim.txt.', 'Meanwhile']);
  app.ws.close();
});

test('Realtime: goes on without written-out speech when the service cannot do that', async () => {
  const voice = await startVoice((session) => (session.audio.input.transcription ? 'no transcription here' : undefined));
  cleanups.push(voice.close);
  const s = await setup({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'some-voice' });
  const app = await s.app();
  await app.type('ready');
  assert.equal(voice.calls.length, 2);
  app.ws.send(Buffer.alloc(960));
  await voice.latest().next('input_audio_buffer.append');
  app.ws.close();
  for (let i = 0; i < 100 && !voice.latest().closed; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(voice.latest().closed, 'the paid connection ends with the app');
});

test('refuses strangers, tells why a service says no, and stops when it stays quiet', async () => {
  const voice = await startVoice((session) => (session.instructions.includes('REFUSE') ? 'You have no credit left.' : undefined));
  cleanups.push(voice.close);
  const s = await setup({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'gpt-live-1.2', LIVE_IDLE_SECONDS: '1' });
  assert.equal((await (await s.app({ token: 'nonsense' })).type('end')).reason, 'Sign in first.');
  assert.match((await (await s.app({ conversationId: 'nope' })).type('end')).reason, /does not exist/);
  assert.equal(voice.calls.length, 0);
  assert.match((await (await s.app()).wait((m) => m.type === 'end')).reason, /quiet/);
  await s.call('PATCH', '/settings', { customInstructions: 'REFUSE' });
  assert.equal((await (await s.app()).type('end')).reason, 'You have no credit left.');
  assert.deepEqual(await s.call('GET', '/conversations'), []);
});

test('there is no live talking without a service, or when it is turned off', async () => {
  const s = await setup({ OPENAI_API_KEY: 'k', LIVE_MODEL: 'off' });
  assert.equal((await s.call('GET', '/settings')).live, null);
  assert.match((await (await s.app()).type('end')).reason, /not set up/);
});

test('signing out ends a live conversation, and its words are remembered when you go on in writing', async () => {
  const voice = await startVoice();
  cleanups.push(voice.close);
  const s = await setup({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'gpt-live-1.2', LIVE_IDLE_SECONDS: '2' });
  const app = await s.app();
  await app.type('ready');
  const line = voice.latest();
  line.emit({ type: 'session.output_transcript.delta', delta: 'Good morning.' });
  line.emit({ type: 'session.input_transcript.delta', delta: 'The parrot is called Kees' });
  await app.wait((m) => m.type === 'caption' && m.role === 'user');
  app.ws.close();
  let id = '';
  for (let i = 0; i < 100 && !id; i++) { id = (await s.call('GET', '/conversations'))[0]?.id ?? ''; await new Promise((r) => setTimeout(r, 20)); }
  await s.messages(id, 2);
  await s.call('POST', `/conversations/${id}/messages`, { text: 'thanks' });
  await s.messages(id, 4);
  // The assistant spoke first, which many model APIs do not accept as the beginning.
  const asked = s.mock.seen.map((r) => r.body.messages.filter((m: any) => m.role !== 'system')).find((m: any) => m.some((x: any) => JSON.stringify(x.content).includes('Kees')) && m.length > 2)!;
  assert.deepEqual(asked.map((m: any) => m.role), ['user', 'assistant', 'user', 'user']);

  const again = await s.app({ conversationId: id });
  await again.type('ready');
  await s.call('POST', '/logout');
  assert.equal((await again.type('end')).reason, 'You are signed out.');
});
