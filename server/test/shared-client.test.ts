/** Setting something up for everyone in the web client, and what the others see of it. Needs CHROMIUM_PATH and a built web client. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { harness } from './harness.ts';

const { CHROMIUM_PATH, SHOTS } = process.env;
const skip = (!CHROMIUM_PATH || !existsSync('../web/dist/index.html')) && 'set CHROMIUM_PATH and build the web client to run this';
let h: Awaited<ReturnType<typeof harness>>, browser: Browser, home: string;
before(async () => {
  if (skip) return;
  h = await harness();
  home = h.base.replace('/api/v1', '/');
  browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] });
});
after(async () => { if (skip) return; await browser.close(); await h.close(); });

const open = async (token: string, width: number) => {
  const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript((t) => localStorage.setItem('token', t), token);
  return page;
};
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };

test('a page, a skill and routines are set up for everyone, and someone else has them', { skip }, async () => {
  const owner = await open(h.token, 1200);
  await owner.goto(`${home}#/settings`);
  // Also someone who is alone can get it ready first.
  await owner.getByRole('link', { name: /^For everyone/ }).click();
  const part = (title: string) => owner.locator('section.card', { has: owner.getByRole('heading', { name: title, exact: true }) });
  const add = async (title: string, name: string, fill: Record<string, string>) => {
    await part(title).getByRole('button', { name: /^Add/ }).click();
    const sheet = owner.locator('dialog[open]');
    await sheet.getByLabel('Name', { exact: true }).fill(name);
    for (const [label, text] of Object.entries(fill)) await sheet.getByLabel(label).fill(text);
    if (title === 'Routines') await shot(owner, 'routine');
    await button(owner, 'Save').click();
    await part(title).getByText(name, { exact: true }).waitFor();
  };
  await add('What to know', 'Who we are', { 'What everyone’s assistant should know': 'We grow kiwis in Breda, with twelve people.' });
  await add('Skills', 'Answer a complaint', { 'When to use it': 'A customer is not happy', Instructions: 'Say sorry first.' });
  await add('Routines', 'Start of the day', { 'What I should do': 'Look at my calendar' });
  await add('Routines for meetings', 'Team meeting', { 'What I make of it': 'Decisions' });
  await part('Routines').getByText('On for everyone').waitFor();
  await shot(owner, 'shared');

  const { body } = await h.call('POST', '/organization/members', { email: 'anna@example.com', name: 'Anna', mine: { name: 'Mike', email: 'mike@example.com', organization: 'Fresh Kiwi' } });
  const { token } = (await h.call('POST', `/invites/${body.token}`, { password: 'a long enough password' })).body;
  const anna = await open(token, 390);
  await anna.goto(`${home}#/settings/general`);
  await anna.getByText('What I know about Fresh Kiwi').waitFor();
  await anna.getByText('Who we are').click();
  await anna.getByText('We grow kiwis in Breda').waitFor();
  await shot(anna, 'member-general');
  await anna.goto(`${home}#/settings/shared`);
  await anna.getByRole('link', { name: /^General/ }).waitFor();

  await anna.goto(`${home}#/settings/skills`);
  const skill = anna.locator('li', { hasText: 'Answer a complaint' });
  await skill.getByText('Fresh Kiwi').waitFor();
  await shot(anna, 'member-skills');

  await anna.goto(`${home}#/tasks`);
  const task = anna.locator('article', { hasText: 'Start of the day' });
  await task.getByText('Fresh Kiwi').waitFor();
  await shot(anna, 'member-tasks');
  await task.locator('summary').click();
  assert.equal(await button(anna, 'Delete').count(), 0);
  await button(anna, 'Pause').click();
  await task.getByText(/Paused/).waitFor();
  await task.locator('summary').click();
  await button(anna, 'Turn on').waitFor();

  await anna.goto(`${home}#/tasks/meetings`);
  const routine = anna.locator('article', { hasText: 'Team meeting' });
  await routine.getByText('Fresh Kiwi').waitFor();
  await shot(anna, 'member-meetings');

  // Taken away for everyone.
  await part('Routines').getByText('Start of the day').waitFor();
  await part('Routines').locator('summary').click();
  await owner.getByRole('button', { name: 'Remove: Start of the day' }).click();
  await owner.locator('dialog[open]').getByRole('button', { name: 'Remove' }).click();
  await part('Routines').getByText('Start of the day').waitFor({ state: 'detached' });
  await anna.goto(`${home}#/tasks`);
  await anna.getByText('Things I do on a schedule.', { exact: false }).waitFor();
});
