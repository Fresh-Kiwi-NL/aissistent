/** Spoken updates: a task whose result is heard, with the sound made by a voice service ahead of the notification. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { harness, sleep } from './harness.ts';
import { startVoice } from './mock-voice.ts';

const cleanups: (() => unknown)[] = [];
after(async () => { for (const f of cleanups.reverse()) await f(); });
const pcm = (ms: number) => Buffer.alloc(ms * 48, 1).toString('base64');
const sent = async (call: any) => (await call.next('conversation.item.create')).item.content[0].text.match(/<text>\n([^]*)\n<\/text>/)[1] as string;

/** Stands in for Firebase, and keeps what was sent to the phone. */
async function phone() {
  const { generateKeyPairSync } = await import('node:crypto');
  const messages: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url === '/token') return res.end(JSON.stringify({ access_token: 'a', expires_in: 3600 }));
    messages.push(JSON.parse(raw).message);
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  return { url, messages, account: JSON.stringify({ project_id: 'p', client_email: 'a@b.c', private_key: key, token_uri: `${url}/token` }) };
}

test('a spoken update is written for the ear, gets its sound first and then the notification', async () => {
  const voice = await startVoice(), fcm = await phone();
  const { writeFileSync } = await import('node:fs');
  let file = '';
  const h = await harness(() => ({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'gpt-realtime-2.1', LIVE_API_KEY: 'k', FCM_URL: fcm.url, FCM_SERVICE_ACCOUNT: file }), (dir) => { file = `${dir}/fcm.json`; writeFileSync(file, fcm.account); });
  cleanups.push(voice.close, h.close);
  const { call } = h;
  const sound = async (id: string) => fetch(`${h.base}/tasks/${id}/sound`, { headers: { authorization: `Bearer ${h.token}` } });
  const device = await h.signIn('phone');
  await call('POST', '/push', { type: 'fcm', token: 'fid' }, device);

  assert.equal((await call('GET', '/settings')).body.reading.voice, 'marin');
  assert.equal((await call('PATCH', '/settings', { readVoice: 'nobody' })).status, 400);
  await call('PATCH', '/settings', { readVoice: 'sage' });
  assert.equal((await call('GET', '/settings')).body.live.voice, 'marin', 'live talking keeps its own');

  assert.equal((await call('POST', '/tasks', { title: 'x', instructions: 'y', cron: '0 7 * * *', spoken: 'klingon' })).status, 400);
  const { body: task } = await call('POST', '/tasks', { title: 'My day', instructions: 'Tell me about today', cron: '30 7 * * *', spoken: 'nl' });
  assert.equal(task.spoken, 'nl');
  assert.equal((await call('GET', `/tasks/${task.id}/update`)).body.text, '');
  assert.equal((await sound(task.id)).status, 404);

  const { conversationId } = (await call('POST', `/tasks/${task.id}/run`)).body;
  await h.until(conversationId, 'done');
  const asked = JSON.stringify(h.mock.seen.at(-1)!.body);
  assert.match(asked, /in Dutch, whatever the language/);
  const shown = (await call('GET', `/tasks/${task.id.slice(0, 8)}/update`)).body;
  assert.deepEqual([shown.text, shown.state, shown.sound, shown.language], ['Hello there', 'ready', true, 'nl']);
  assert.equal((await call('GET', '/conversations')).body.find((c: any) => c.id === conversationId).reminder.spoken, true);

  const line = voice.latest();
  const { session } = await line.next('session.update');
  assert.equal(session.audio.output.voice, 'sage');
  assert.equal(session.audio.input.turn_detection, null);
  assert.match(session.instructions, /word for word/);
  assert.equal(await sent(line), 'Hello there');
  // Someone who is early waits for the same sound instead of starting another one.
  const early = sound(task.id);
  await sleep(200);
  assert.equal(fcm.messages.length, 0, 'the notification waits for the voice');
  // It answers instead of reading, and has to do it again.
  line.emit({ type: 'response.output_audio.delta', delta: pcm(50) });
  line.emit({ type: 'response.output_audio_transcript.delta', delta: 'Hi! How can I help you with this text today?' });
  line.emit({ type: 'response.done', response: { status: 'completed' } });
  assert.equal(await sent(line), 'Hello there');
  line.emit({ type: 'response.output_audio.delta', delta: pcm(1000) });
  line.emit({ type: 'response.output_audio_transcript.delta', delta: 'Hello there' });
  line.emit({ type: 'response.done', response: { status: 'completed' } });
  const wav = await early;
  assert.equal(wav.headers.get('content-type'), 'audio/wav');
  const bytes = Buffer.from(await wav.arrayBuffer());
  assert.equal(bytes.length, 44 + 48_000);
  assert.equal(bytes.readUInt32LE(40), 48_000);
  assert.equal(voice.calls.length, 1);
  for (let i = 0; i < 100 && !fcm.messages.length; i++) await sleep(20);
  assert.equal(fcm.messages[0].data.listenId, task.id);
  assert.deepEqual(fcm.messages[0].notification, { title: 'My day', body: 'Your update is ready to listen to.' });
  assert.equal((await call('GET', '/usage?days=1')).body.days.find((d: any) => d.source === 'aloud').seconds, 1);

  // It is kept, also after a restart. Another voice makes it again.
  await h.stop();
  await h.start();
  assert.equal((await sound(task.id)).status, 200);
  assert.equal(voice.calls.length, 1);
  await call('PATCH', '/settings', { readVoice: 'echo' });
  const other = sound(task.id);
  while (voice.calls.length < 2) await sleep(20);
  await sent(voice.latest());
  voice.latest().emit({ type: 'response.done', response: { status: 'failed', status_details: { error: { message: 'no credit' } } } });
  assert.equal((await other).status, 404, 'then the device reads');
  assert.equal((await sound(task.id)).status, 404);
  assert.equal(voice.calls.length, 2, 'it is not tried again and again');

  const changed = (await call('PATCH', `/tasks/${task.id}`, { spoken: '' })).body;
  assert.equal(changed.spoken, '');
  assert.equal((await call('GET', `/tasks/${task.id}/update`)).status, 404);
});

test('with GPT-Live a Realtime model of OpenAI reads, and without a voice service the device does', async () => {
  const voice = await startVoice();
  const openai = await harness(() => ({ OPENAI_BASE_URL: voice.url }));
  cleanups.push(voice.close, openai.close);
  const settings = (await openai.call('GET', '/settings')).body;
  assert.equal(settings.live.model, 'gpt-live-1.2');
  assert.equal(settings.reading.model, 'gpt-realtime-2.1-mini');
  await openai.call('PATCH', '/settings', { liveVoice: 'willow' });
  assert.equal((await openai.call('GET', '/settings')).body.reading.voice, 'marin', 'this service does not have the voice of live talking');
  const example = fetch(`${openai.base}/voices/coral/example`, { headers: { authorization: `Bearer ${openai.token}` } });
  while (!voice.calls.length) await sleep(20);
  assert.match(voice.latest().url, /^\/realtime\?model=gpt-realtime-2\.1-mini/);
  const text = await sent(voice.latest());
  voice.latest().emit({ type: 'response.output_audio.delta', delta: pcm(100) });
  voice.latest().emit({ type: 'response.output_audio_transcript.delta', delta: text });
  voice.latest().emit({ type: 'response.done', response: { status: 'completed' } });
  assert.equal((await example).status, 200);

  const off = await harness(() => ({ READ_MODEL: 'off' }));
  cleanups.push(off.close);
  assert.equal((await off.call('GET', '/settings')).body.reading, null);
  const { body: task } = await off.call('POST', '/tasks', { title: 'My day', instructions: 'Tell me', cron: '30 7 * * *', spoken: 'de' });
  await off.until((await off.call('POST', `/tasks/${task.id}/run`)).body.conversationId, 'done');
  const { body: shown } = await off.call('GET', `/tasks/${task.id}/update`);
  assert.deepEqual([shown.sound, shown.text], [false, 'Hello there']);
});
