import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { harness } from './harness.ts';

const sound = Buffer.from('the-sound-itself').toString('base64');
const ask = async (h: Awaited<ReturnType<typeof harness>>, name: string, model: string) => {
  const file = await h.upload(name, 'the-sound-itself', 'audio/whatever');
  const text = `CALL ${JSON.stringify({ name: 'transcribe_audio', args: { path: file.path } })}`;
  const { body } = await h.call('POST', '/conversations', { text, files: [file], model });
  return h.until(body.id, 'done', 'error');
};
const heard = (h: Awaited<ReturnType<typeof harness>>) => h.mock.seen.filter((s) => JSON.stringify(s.body).includes(sound));

const h = await harness();
after(() => h.close());

for (const model of ['custom:mock', 'anthropic:mock', 'openai:mock']) {
  test(`${model}: a recording goes once, as sound, to the model that listens`, async () => {
    h.mock.seen.length = 0;
    const done = await ask(h, 'memo.m4a', model);
    assert.equal(done.run.error, null);
    assert.equal(done.messages.at(-1).text, 'Tool said: Hello there');
    const [request, ...more] = heard(h);
    assert.equal(more.length, 0, 'the model of the conversation gets only text');
    assert.equal(request.api, 'openai');
    assert.equal(request.body.model, 'gpt-6.3-astra');
    assert.deepEqual(request.body.input[0].content[0], { type: 'input_audio', audio_url: `data:audio/mp4;base64,${sound}` });
    assert.match(JSON.stringify(h.mock.seen[0].body), /it is a recording, so use transcribe_audio/);
  });
}

test('a recording that cannot be sent gives a reason', async () => {
  assert.match((await ask(h, 'song.flac', 'custom:mock')).messages.at(-1).text, /does not take AAC and FLAC/);
});

test('AUDIO_MODEL picks a model of another service', async () => {
  const other = await harness(() => ({ AUDIO_MODEL: 'custom:listener' }));
  try {
    await ask(other, 'voice.opus', 'custom:mock');
    const [request] = heard(other);
    assert.equal(request.body.model, 'listener');
    assert.deepEqual(request.body.messages.at(-1).content[1], { type: 'input_audio', input_audio: { data: sound, format: 'ogg' } });
  } finally { await other.close(); }
});

test('without a model that can listen, the assistant knows that', async () => {
  const deaf = await harness(() => ({ AUDIO_MODEL: 'off' }));
  try {
    const file = await deaf.upload('memo.mp3', 'the-sound-itself', 'audio/mpeg');
    const { body } = await deaf.call('POST', '/conversations', { text: 'hi', files: [file], model: 'custom:mock' });
    await deaf.until(body.id, 'done');
    const sent = JSON.stringify(deaf.mock.seen.at(-1)!.body);
    assert.ok(sent.includes('no model that can listen is set up') && !sent.includes('transcribe_audio'));
  } finally { await deaf.close(); }
});
