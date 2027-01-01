/** Dashboards in the browser, on a phone. Needs CHROMIUM_PATH and a built web client. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { harness, PASSWORD } from './harness.ts';

const { CHROMIUM_PATH, SHOTS } = process.env;
const skip = (!CHROMIUM_PATH || !existsSync('../web/dist/index.html')) && 'set CHROMIUM_PATH and build the web client to run this';
const days = Array.from({ length: 22 }, (_, i) => `${i + 1} Dec`);
const content = (spoken: string) => ({
  spoken, attention: 'Gold moved more than 3% today.', sources: [{ title: 'Euronext', url: 'https://www.euronext.com' }],
  blocks: [
    { type: 'figures', items: [{ label: 'AEX', value: '942.10', change: '+0.4% today', mood: 'good' }, { label: 'S&P 500', value: '6,310', change: '-0.8% today', mood: 'bad' }, { label: 'Gold', value: '€3,410', change: '+3.2% today', mood: 'good' }, { label: 'Euro in dollars', value: '1.17', change: '0.0% today', mood: 'neutral' }] },
    { type: 'chart', title: 'This month, in % since 1 December', kind: 'line', unit: '%', labels: days, series: [{ name: 'AEX', values: days.map((_, i) => Math.round(Math.sin(i / 3) * 20 + i * 2) / 10) }, { name: 'S&P 500', values: days.map((_, i) => (i === 9 ? null : Math.round(Math.cos(i / 4) * 15 - i) / 10)) }] },
    { type: 'chart', title: 'Spent per week', kind: 'bar', unit: '€', labels: ['Week 49', 'Week 50', 'Week 51', 'Week 52'], series: [{ name: 'Spent', values: [310, 275, 402.5, 190] }] },
    { type: 'list', title: 'News', items: [{ label: 'Central bank keeps the rate at 2%', note: 'As most people expected.', url: 'https://example.com/a' }, { label: 'Dividend of ASML', value: '14 January' }] },
    { type: 'table', title: 'Your shares', columns: ['Share', 'Number', 'Value'], rows: [['ASML', '3', '€2,730'], ['Shell', '40', '€1,310']] },
    { type: 'text', title: 'Why', text: 'Gold rose because the **dollar** fell.' },
  ],
});

test('a dashboard is made, filled, read aloud with the mascot, and updated while it is on another page', { skip }, async () => {
  const h = await harness();
  const browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    // A voice that starts at once and talks until the test ends it.
    await context.addInitScript(() => {
      const said: string[] = [], w = window as any;
      let now: any;
      w.said = said;
      w.endVoice = () => { const u = now; now = undefined; u?.onend?.(new Event('end')); u?.dispatchEvent?.(new Event('end')); };
      const voice = { getVoices: () => [], cancel: () => w.endVoice(), addEventListener() {}, removeEventListener() {}, get speaking() { return !!now; }, resume() {}, pause() {}, speak: (u: any) => { now = u; said.push(u.text); setTimeout(() => { u.onstart?.(new Event('start')); u.dispatchEvent?.(new Event('start')); }); } };
      Object.defineProperty(window, 'speechSynthesis', { value: voice });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = async (name: string, tall = false) => {
      if (!SHOTS) return;
      const { width, height } = page.viewportSize()!;
      if (tall) await page.setViewportSize({ width, height: 1900 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/${name}.png` });
      if (tall) await page.setViewportSize({ width, height });
    };
    await page.goto(h.base.replace('/api/v1', '/'));
    await page.fill('input[type=password]', PASSWORD);
    await page.keyboard.press('Enter');
    await page.locator('.tabs').getByText('Dashboards').click();
    await page.getByRole('button', { name: 'Financial update' }).waitFor();
    await shot('1-empty');
    await page.getByRole('button', { name: 'Financial update' }).click();
    assert.equal(await page.getByLabel('Name').inputValue(), 'Financial update');
    await shot('2-form');
    await page.getByLabel('What it should show').fill(`CALL ${JSON.stringify({ name: 'fill_dashboard', args: content('Gold rose three percent today.') })}`);
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('heading', { name: 'This month' }).waitFor();
    await page.getByText('Gold moved more than 3% today.').waitFor();
    assert.equal((await h.call('GET', '/dashboards')).body[0].schedule, '0 18 * * 1-5');
    await shot('3-page', true);

    // The values of one moment, by keyboard.
    await page.locator('.plot svg').first().focus();
    await page.keyboard.press('ArrowRight');
    assert.match(await page.locator('.tip').innerText(), /1 Dec[^]*0%[^]*1\.5%/);
    await shot('4-values');

    await page.getByRole('button', { name: 'Listen' }).click();
    await page.locator('.board-actions .mascot.talking').waitFor();
    assert.deepEqual(await page.evaluate('said.join(" ")'), 'Gold rose three percent today.');
    await page.evaluate('endVoice()');
    await page.getByRole('button', { name: 'Listen' }).waitFor();
    assert.equal(await page.locator('.mascot.talking').count(), 0, 'the mouth is still without a voice');

    await page.locator('summary[aria-label="More: Financial update"]').click();
    await page.getByRole('button', { name: 'Read updates aloud here' }).click();
    await page.getByText('I read each update aloud on this device').waitFor();
    await page.locator('.tabs').getByText('Tasks').click();
    await page.getByRole('heading', { name: 'Tasks' }).waitFor();
    assert.equal(await page.locator('main').getByText('Financial update').count(), 0, 'it has a section of its own');
    const [{ id }] = (await h.call('GET', '/dashboards')).body;
    await h.call('PATCH', `/tasks/${id}`, { instructions: `CALL ${JSON.stringify({ name: 'fill_dashboard', args: content('Gold fell again.') })}` });
    const bar = page.getByRole('group', { name: 'Reading aloud' });
    await bar.locator('.mascot.talking').waitFor();
    assert.match(await page.evaluate('said.join(" ")'), /Gold fell again\.$/);
    await shot('5-aloud');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await bar.waitFor({ state: 'detached' });

    await page.locator('.tabs').getByText('Dashboards').click();
    await page.locator('.card.board').waitFor();
    await shot('6-list');
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const at of ['dashboards', `dashboards/${id}`]) {
        await page.goto(`${page.url().split('#')[0]}#/${at}`);
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false, `${at} fits ${width}`);
      }
    }
    if (SHOTS) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await shot('7-wide', true);
      await page.emulateMedia({ colorScheme: 'dark' });
      await shot('8-dark', true);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${page.url().split('#')[0]}#/`);
      await shot('9-home');
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await h.close(); }
});
