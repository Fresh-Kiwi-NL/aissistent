/** A spoken update in the browser, on a phone: made on the Tasks page, heard with one tap. Needs CHROMIUM_PATH and a built web client. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { harness, PASSWORD } from './harness.ts';
import { startVoice } from './mock-voice.ts';

const { CHROMIUM_PATH, SHOTS } = process.env;
const skip = (!CHROMIUM_PATH || !existsSync('../web/dist/index.html')) && 'set CHROMIUM_PATH and build the web client to run this';

test('a daily spoken update is set up, comes with a button to listen, and is read by the server or the device', { skip }, async () => {
  const voice = await startVoice();
  const h = await harness(() => ({ LIVE_BASE_URL: voice.url, LIVE_MODEL: 'gpt-realtime-2.1', LIVE_API_KEY: 'k' }));
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] });
  // A voice service that reads three seconds of a soft tone, until it is told to stop working.
  let works = true;
  const tone = Buffer.alloc(3 * 48_000);
  for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(Math.sin(i / 12) * 3000), i * 2);
  const answered = new Set<unknown>();
  const service = setInterval(() => {
    for (const call of voice.calls) for (const e of call.sent) {
      if (e.type !== 'conversation.item.create' || answered.has(e)) continue;
      answered.add(e);
      if (works) call.emit({ type: 'response.output_audio.delta', delta: tone.toString('base64') });
      call.emit({ type: 'response.done', response: { status: works ? 'completed' : 'failed' } });
    }
  }, 50);
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1, permissions: ['notifications'] });
    await context.addInitScript(() => {
      const w = window as any;
      w.said = [];
      const voices = [{ voiceURI: 'en', lang: 'en-US', name: 'Sam', default: true }, { voiceURI: 'nl', lang: 'nl-NL', name: 'Fenna' }];
      Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => voices, cancel() {}, addEventListener() {}, removeEventListener() {}, speaking: false, speak: (u: any) => { w.said.push([u.lang, u.text]); setTimeout(() => { u.onstart?.(new Event('start')); setTimeout(() => u.onend?.(new Event('end')), 50); }); } } });
      // The real utterance does not take a made-up voice.
      w.SpeechSynthesisUtterance = class { text: string; constructor(text: string) { this.text = text; } };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/Content Security/.test(m.text())) errors.push(m.text()); });
    const shot = async (name: string) => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
    const home = h.base.replace('/api/v1', '/');
    await page.goto(home);
    await page.fill('input[type=password]', PASSWORD);
    await page.keyboard.press('Enter');
    await page.locator('.tabs').getByText('Tasks').click();
    await shot('1-tasks');
    await page.getByRole('button', { name: 'Daily spoken update' }).click();
    assert.equal(await page.getByLabel('Name').inputValue(), 'My daily update');
    await page.getByLabel('Spoken language').selectOption('nl');
    await page.getByLabel('Spoken language').scrollIntoViewIfNeeded();
    await shot('2-form');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Spoken: Nederlands').waitFor();
    const [task] = (await h.call('GET', '/tasks')).body;
    assert.deepEqual([task.spoken, task.schedule], ['nl', '30 7 * * *']);

    await page.goto(`${home}#/listen/${task.id}`);
    await page.getByText('There is nothing to hear yet.').waitFor();
    // On a slow connection it takes a while before the server knows that the update was seen.
    await page.route('**/api/v1/conversations/*', async (route) => { if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 700)); await route.continue(); });
    // Counts every moment that the bar for a reminder is there, however short.
    await page.evaluate(() => { const w = window as any; w.bars = 0; new MutationObserver(() => { if (location.hash.startsWith('#/listen/') && document.querySelector('.reminder.floating')) w.bars++; }).observe(document.body, { childList: true, subtree: true }); });
    await page.getByRole('button', { name: 'Make a new one now' }).click();
    const listen = page.getByRole('button', { name: 'Listen', exact: true });
    await page.waitForFunction(() => document.querySelector('.listen button:not(:disabled)'));
    await page.getByText('Hello there').waitFor();
    await shot('3-ready');
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => (window as any).bars), 0, 'no reminder of the update that is on screen');
    await listen.click();
    await page.getByRole('button', { name: 'Pause' }).waitFor();
    assert.equal(await page.locator('.listen .mouth').count(), 1, 'the mascot talks');
    await shot('4-playing');
    await page.getByRole('button', { name: 'Pause' }).click();
    await listen.waitFor();
    assert.equal(await page.locator('.listen .mouth').count(), 0);

    // The notification has a button, and leads to this page.
    const origin = new URL(home).origin;
    const cdp = await context.newCDPSession(page);
    const registration = new Promise<string>((resolve) => cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => { if (registrations[0]) resolve(registrations[0].registrationId); }));
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId: await registration, data: JSON.stringify({ title: 'My daily update', body: 'Your update is ready to listen to.', conversationId: task.id, kind: 'answer', listenId: task.id, listen: 'Listen' }) });
    const shown = await page.evaluate(async () => {
      for (let i = 0; i < 100; i++) {
        const [n] = await (await navigator.serviceWorker.ready).getNotifications();
        if (n) return { url: n.data.url, actions: (n as any).actions.map((a: any) => [a.action, a.title]) };
        await new Promise((r) => setTimeout(r, 30));
      }
      return null;
    });
    assert.deepEqual(shown, { url: `/#/listen/${task.id}`, actions: [['listen', 'Listen']] });

    // The button of the notification leads here, and then it starts by itself.
    await page.evaluate((id) => { location.hash = `/`; setTimeout(() => { location.hash = `/listen/${id}/play`; }, 300); }, task.id);
    await page.getByRole('button', { name: 'Pause' }).waitFor();
    assert.ok(!page.url().endsWith('/play'), 'going back to it does not start it again');

    // The voice in the settings, with an example.
    await page.goto(`${home}#/settings/voice`);
    await page.getByLabel('Voice').first().selectOption('coral');
    await page.waitForFunction(() => !document.querySelector<HTMLSelectElement>('.pane select')!.disabled);
    await page.getByRole('button', { name: 'Hear this voice' }).first().click();
    await shot('5-settings');
    assert.equal((await h.call('GET', '/settings')).body.reading.voice, 'coral');

    // When the service fails, the device reads, in the language of the update and with a voice that speaks it.
    works = false;
    await page.goto(`${home}#/listen/${task.id}`);
    await page.getByText('This is read with the voice of your device.').waitFor();
    await listen.click();
    await page.waitForFunction(() => (window as any).said.length > 0);
    assert.deepEqual(await page.evaluate(() => (window as any).said[0]), ['nl-NL', 'Hello there']);
    await page.goto(`${home}#/tasks`);
    await page.locator('a.result').getByText('Listen').waitFor();
    await shot('6-in-tasks');
    assert.deepEqual(errors, []);
  } finally {
    clearInterval(service);
    await browser.close();
    await h.close();
    voice.close();
  }
});
