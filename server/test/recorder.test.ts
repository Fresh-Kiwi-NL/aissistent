/** Recording a meeting in the browser, on a phone. Needs CHROMIUM_PATH and a built web client; the browser has a microphone that beeps. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { harness, PASSWORD } from './harness.ts';

const { CHROMIUM_PATH, SHOTS } = process.env;
const skip = (!CHROMIUM_PATH || !existsSync('../web/dist/index.html')) && 'set CHROMIUM_PATH and build the web client to run this';

test('a meeting is recorded, survives a lost connection and a pause, and goes to an application', { skip }, async () => {
  const received: any[] = [];
  const outside = createServer(async (req, res) => { let raw = ''; for await (const chunk of req) raw += chunk; received.push(JSON.parse(raw)); res.end(); });
  await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
  const h = await harness();
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
    await page.goto(h.base.replace('/api/v1', '/'));
    await page.fill('input[type=password]', PASSWORD);
    await page.keyboard.press('Enter');
    await page.locator('.tabs').getByText('Tasks').click();
    await shot('1-tasks');
    await page.getByRole('link', { name: /Meetings/ }).click();
    await page.getByRole('button', { name: 'Set up a routine' }).waitFor();
    await shot('2-empty');
    await page.getByRole('button', { name: 'Set up a routine' }).click();
    await page.getByLabel('Name').fill('Team meeting');
    await page.getByRole('button', { name: 'Your own application (API)' }).click();
    await page.getByLabel('Address').fill(`http://127.0.0.1:${(outside.address() as { port: number }).port}/in`);
    await shot('3-routine');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await page.getByLabel('What is it about?').fill('Budget');
    await shot('4-start');
    await page.getByRole('button', { name: 'Start' }).click();
    const bar = page.getByRole('group', { name: 'Recording' });
    await bar.waitFor();
    // It goes on while the user looks at something else.
    await page.locator('.tabs').getByText('Files').click();
    const stored = async () => { const [m] = (await h.call('GET', '/meetings')).body; return (await h.call('GET', '/files')).body.find((f: any) => f.path.includes(m.id.slice(0, 4)))?.size ?? 0; };
    for (let i = 0; i < 50 && !await stored(); i++) await page.waitForTimeout(200);
    const size = await stored();
    assert.ok(size > 0, 'sound arrives while the meeting goes on');

    await context.setOffline(true);
    await page.getByText('What you record stays on this device').waitFor();
    await shot('5-offline');
    await context.setOffline(false);
    await page.getByText('What you record stays on this device').waitFor({ state: 'detached' });
    await bar.getByRole('button', { name: 'Pause' }).click();
    const time = await bar.locator('time').textContent();
    await page.waitForTimeout(1200);
    assert.equal(await bar.locator('time').textContent(), time);
    await bar.getByRole('button', { name: 'Resume' }).click();
    await page.waitForTimeout(1200);
    await page.locator('.tabs').getByText('Tasks').click();
    await page.getByRole('link', { name: /Meetings/ }).click();
    await page.getByText('Is being recorded').waitFor();
    await shot('6-recording');
    await bar.getByRole('button', { name: 'Finish' }).click();
    await page.getByRole('link', { name: 'Open the result' }).waitFor();
    await bar.waitFor({ state: 'detached' });
    await shot('7-done');

    const [m] = (await h.call('GET', '/meetings')).body;
    assert.deepEqual([m.title, m.status, m.deliveries[0].state], ['Budget', 'done', 'sent']);
    assert.ok(m.seconds >= 6 && m.seconds < 40, String(m.seconds));
    assert.equal(received[0].title, 'Budget');
    assert.ok(received[0].notes && received[0].transcript);
    // One file from beginning to end, that a browser can play.
    const sound = readFileSync(path.join(h.workspace, path.dirname(m.transcript), 'sound-01.webm'));
    assert.ok(sound.length > size);
    const length = await page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      return (await new AudioContext().decodeAudioData(bytes.buffer)).duration;
    }, sound.toString('base64'));
    assert.ok(Math.abs(length - m.seconds) < 2.5, `${length} seconds of sound for ${m.seconds}`);
    await page.getByRole('link', { name: 'Open the result' }).click();
    await page.getByRole('link', { name: 'Transcript' }).waitFor();
    await shot('8-result');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await h.close(); outside.closeAllConnections(); outside.close(); }
});

test('a long meeting is cut in parts, and one that was started by mistake can be thrown away', { skip }, async () => {
  const h = await harness();
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, permissions: ['microphone'] });
    page.setDefaultTimeout(15_000);
    await page.goto(h.base.replace('/api/v1', '/'));
    await page.fill('input[type=password]', PASSWORD);
    await page.keyboard.press('Enter');
    await page.locator('aside').getByText('Tasks').waitFor();
    await page.evaluate(() => { location.hash = '/tasks/meetings'; });
    const begin = async () => { await page.getByRole('button', { name: 'Start' }).click(); await page.getByRole('group', { name: 'Recording' }).waitFor(); };
    await page.getByRole('button', { name: 'Record a meeting' }).click();
    await begin();
    // Eleven minutes pass at once.
    await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 11 * 60_000; });
    await page.waitForTimeout(6500);
    await page.getByRole('button', { name: 'Finish' }).click();
    await page.getByRole('link', { name: 'Open the result' }).waitFor();
    const files = (await h.call('GET', '/files')).body.map((f: any) => f.path.split('/').at(-1)).filter((f: string) => f.startsWith('sound')).sort();
    assert.deepEqual(files, ['sound-01.webm', 'sound-02.webm']);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/9-wide.png` });

    // What a connected service can do there, without what only reads or was forbidden.
    const tool = (name: string, more = {}) => ({ name, description: '', source: 'Google Drive', reads: false, policy: 'ask', ...more });
    await page.route('**/api/v1/tools', (route) => route.fulfill({ json: [tool('google_drive__create_file'), tool('google_drive__search_files', { reads: true }), tool('google_drive__trash_file', { policy: 'deny' }), tool('write_file')] }));
    await page.getByRole('button', { name: 'Add a routine' }).click();
    await page.getByRole('button', { name: 'A connected service' }).click();
    assert.deepEqual(await page.getByLabel('What I use there').locator('option').allTextContents(), ['Choose…', 'Create file (google drive)']);
    if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/10-service.png` }); }
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await begin();
    await page.locator('article', { hasText: 'Is being recorded' }).locator('summary').click();
    await page.getByRole('button', { name: 'Throw away' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Throw away' }).click();
    await page.getByRole('group', { name: 'Recording' }).waitFor({ state: 'detached' });
    assert.equal((await h.call('GET', '/meetings')).body.length, 1);
  } finally { await browser.close(); await h.close(); }
});
