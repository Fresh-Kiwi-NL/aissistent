/** Where live talking is heard on an Android phone. Needs CHROMIUM_PATH and a built web client; the phone's sound choices are imitated. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { harness, PASSWORD } from './harness.ts';
import { startVoice } from './mock-voice.ts';

const { CHROMIUM_PATH } = process.env;
// GPT-Live sends one stream of sound without ids. Realtime gives every answer an id.
const SERVICES = {
  'gpt-live-x': (delta: string) => ({ type: 'session.output_audio.delta', delta }),
  'gpt-realtime-x': (delta: string) => ({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'a1', delta }),
};
const skip = (!CHROMIUM_PATH || !existsSync('../web/dist/index.html')) && 'set CHROMIUM_PATH and build the web client to run this';

test('on Android the sound opens after the microphone, and can move between speaker and earpiece', { skip }, async () => {
  const voice = await startVoice();
  const h = await harness(() => ({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'gpt-realtime-x' }));
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 }, permissions: ['microphone'],
      userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    });
    await page.addInitScript(() => {
      const w = window as any;
      const media = navigator.mediaDevices;
      const open = media.getUserMedia.bind(media);
      let busy = 0;
      w.did = []; w.onlyOne = false;
      media.enumerateDevices = async () => ['Speakerphone', 'Headset earpiece'].map((label) => ({ kind: 'audioinput', deviceId: label, label })) as any;
      media.getUserMedia = async (asked: any) => {
        if (w.onlyOne && busy) throw new DOMException('busy', 'NotReadableError');
        const { deviceId, ...audio } = asked.audio;
        const label = deviceId?.exact ?? 'Default';
        const stream = await open({ audio });
        const [track] = stream.getAudioTracks();
        const stop = track.stop.bind(track);
        busy++;
        Object.defineProperty(track, 'label', { value: label });
        track.stop = () => { busy--; w.did.push(`stop ${label}`); stop(); };
        w.did.push(`microphone ${label}`);
        return stream;
      };
      w.AudioContext = class extends AudioContext { constructor(options: any) { super(options); w.did.push('sound'); } };
    });
    const did = async (steps: string[]) => {
      await page.waitForFunction((n) => (window as any).did.length >= n, steps.length);
      assert.deepEqual(await page.evaluate(() => (window as any).did.splice(0)), steps);
    };
    await page.goto(h.base.replace('/api/v1', '/'));
    await page.fill('input[type=password]', PASSWORD);
    await page.keyboard.press('Enter');
    await page.click('[aria-label=Talk]');
    await page.getByText('I am listening').waitFor();
    await did(['microphone Default', 'sound']);

    const output = page.getByLabel('Sound from');
    assert.equal(await output.inputValue(), 'Speakerphone');
    await output.selectOption('Headset earpiece');
    await did(['microphone Headset earpiece', 'stop Default']);

    // A phone that opens only one microphone at a time.
    await page.evaluate(() => { (window as any).onlyOne = true; });
    await output.selectOption('Speakerphone');
    await did(['stop Headset earpiece', 'microphone Speakerphone']);
    assert.equal(voice.latest().closed, false);
  } finally { await browser.close(); await h.close(); voice.close(); }
});

for (const [model, sound] of Object.entries(SERVICES)) test(`what ${model} says comes out of the browser, from beginning to end`, { skip }, async () => {
  const voice = await startVoice();
  const h = await harness(() => ({ LIVE_BASE_URL: voice.url, LIVE_MODEL: model }));
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] });
    // Listens in on what is sent to the loudspeaker, because the screen can say that it talks while nothing is heard.
    await page.addInitScript(() => {
      const connect = AudioNode.prototype.connect as any;
      (AudioNode.prototype as any).connect = function (to: AudioNode, ...rest: unknown[]) {
        if (to instanceof AudioDestinationNode) {
          const w = window as any;
          const meter = this.context.createAnalyser();
          connect.call(this, meter);
          (w.meters ??= []).push(meter);
          w.loudness = () => Math.max(...w.meters.map((m: AnalyserNode) => { const x = new Float32Array(m.fftSize); m.getFloatTimeDomainData(x); return Math.max(...x); }));
        }
        return connect.call(this, to, ...rest);
      };
    });
    await page.goto(h.base.replace('/api/v1', '/'));
    await page.fill('input[type=password]', PASSWORD);
    await page.keyboard.press('Enter');
    await page.click('[aria-label=Talk]');
    await page.getByText('I am listening').waitFor();
    const tone = Buffer.alloc(24_000 * 2 * 1.5);
    for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.sin(i / 24_000 * 2 * Math.PI * 300) * 9000, i * 2);
    // A service can go on sending silence when it has nothing to say.
    const said = Buffer.concat([tone, Buffer.alloc(24_000 * 2 * 4)]);
    for (const _again of [1, 2]) {
      for (let i = 0; i < said.length; i += 9600) voice.latest().emit(sound(said.subarray(i, i + 9600).toString('base64')));
      await page.getByText('You can interrupt me').waitFor();
      await page.waitForFunction(() => (window as any).loudness() > 0.2, undefined, { timeout: 1400 });
      assert.equal(await page.locator('.talk .mascot.talking').count(), 1);
      // The silence after it still plays for seconds, but nobody is talking any more.
      await page.getByText('I am listening').waitFor({ timeout: 3000 });
      assert.equal(await page.locator('.talk .mascot.talking').count(), 0);
    }
  } finally { await browser.close(); await h.close(); voice.close(); }
});
