/** Accounts, roles and the look of an organization in the web client. Needs CHROMIUM_PATH and a built web client. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { harness, PASSWORD } from './harness.ts';
import { service } from './sign-in-service.ts';

const { CHROMIUM_PATH } = process.env;
const skip = (!CHROMIUM_PATH || !existsSync('../web/dist/index.html')) && 'set CHROMIUM_PATH and build the web client to run this';
let h: Awaited<ReturnType<typeof harness>>;
let browser: Browser;
let owner: Page;
let home: string;
const visit = async () => { const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage(); page.setDefaultTimeout(8000); return page; };
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const composer = (page: Page) => page.locator('.composer textarea');

before(async () => {
  if (skip) return;
  h = await harness();
  home = h.base.replace('/api/v1', '/');
  browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] });
  owner = await visit();
  await owner.goto(home);
});
after(async () => { if (skip) return; await browser.close(); await h.close(); });

test('someone alone signs in with only the password, and invites a guest who sees only what their role allows', { skip }, async () => {
  assert.equal(await owner.getByLabel('Email address').count(), 0);
  await owner.getByLabel('Password').fill(PASSWORD);
  await owner.keyboard.press('Enter');
  await composer(owner).waitFor();
  await composer(owner).fill('A secret of the owner');
  await owner.keyboard.press('Enter');
  await owner.getByText('Copy').first().waitFor();

  // Alone an address is a choice: with one, the sign-in screen asks for it.
  await owner.goto(`${home}#/settings/account`);
  await owner.getByLabel('Email address').fill('boss@example.com');
  await button(owner, 'Save').click();
  await owner.getByText('Saved.').waitFor();
  const again = await visit();
  await again.goto(home);
  await again.getByLabel('Email address').fill('boss@example.com');
  assert.equal(await again.getByText('Forgot your password?').count(), 0, 'there is nobody to ask');
  await again.getByLabel('Password').fill(PASSWORD);
  await again.keyboard.press('Enter');
  await composer(again).waitFor();
  await again.context().close();
  await owner.getByLabel('Email address').fill('');
  await button(owner, 'Save').click();
  await owner.getByText('Saved.').waitFor();

  await owner.goto(`${home}#/settings`);
  await owner.getByRole('link', { name: /^People and roles/ }).waitFor();
  for (const later of [/^Rules and limits/, /^Single sign-on/, /^Usage per person/, /^Changes/]) assert.equal(await owner.getByRole('link', { name: later }).count(), 0, `alone: ${later}`);
  await owner.getByRole('link', { name: /^Sign-ins/ }).click();
  await owner.getByText(/signed in from .*127\.0\.0\.1 \(Chrome on \w+\)/).first().waitFor();
  await owner.goto(`${home}#/settings/people`);
  await button(owner, 'Invite someone').click();
  await owner.getByLabel('Their email address').fill('sam@example.com');
  await owner.getByRole('radio', { name: 'Guest' }).check();
  await owner.getByLabel('Your name').fill('Mike');
  await owner.getByLabel('Your own email address').fill('boss@example.com');
  await owner.getByLabel('Name of the organization').fill('Greenhouse');
  await button(owner, 'Make an invitation').click();
  const link = (await owner.locator('.whole-link').textContent())!;
  await owner.getByText('This address only works on the server itself').waitFor();
  await owner.getByRole('link', { name: /^Usage per person/ }).waitFor();

  // On the computer of the owner, where the owner is still signed in: nothing of the owner stays behind.
  const sam = await owner.context().newPage();
  await sam.goto(link);
  await sam.getByRole('heading', { name: 'Welcome to Greenhouse' }).waitFor();
  await sam.getByText(/Mike.* invited you/).waitFor();
  await sam.getByText('Someone is already signed in here').waitFor();
  await sam.getByLabel('Your name').fill('Sam');
  await sam.getByLabel('Password').fill('short');
  await button(sam, 'Start').click();
  assert.equal(await composer(sam).count(), 0, 'twelve characters are needed');
  await sam.getByLabel('Password').fill('a long enough password');
  await button(sam, 'Start').click();
  await sam.getByRole('heading', { name: /Sam/ }).waitFor();
  assert.equal(await sam.getByText('A secret of the owner').count(), 0);
  assert.equal(await sam.locator('.composer .model').count(), 0, 'a guest does not choose a model');
  await sam.goto(`${home}#/settings`);
  await sam.getByRole('link', { name: /^Account/ }).waitFor();
  for (const hidden of [/^People and roles/, /^Models/, /^Connected services/, /^Single sign-on/, /^Organizations/]) assert.equal(await sam.getByRole('link', { name: hidden }).count(), 0, String(hidden));
  await sam.goto(`${home}#/tasks`);
  await sam.getByText('Your role does not include tasks').waitFor();
  assert.equal(await button(sam, 'Add a task').count(), 0);
  await sam.goto(link);
  await sam.reload();
  await sam.getByRole('heading', { name: 'This link does not work' }).waitFor();
  await sam.close();
});

test('with more people the sign-in asks for an email address, and the server password still works', { skip }, async () => {
  const page = await visit();
  await page.goto(home);
  await page.getByLabel('Email address', { exact: true }).fill('sam@example.com');
  await page.getByLabel('Password').fill('not this one at all');
  await button(page, 'Sign in').click();
  await page.getByRole('alert').waitFor();
  await page.getByLabel('Password').fill('a long enough password');
  await button(page, 'Sign in').click();
  await composer(page).waitFor();
  await page.context().close();

  const back = await visit();
  await back.goto(home);
  await button(back, 'I run this server').click();
  await back.getByLabel('Password of the server').fill(PASSWORD);
  await button(back, 'Sign in').click();
  await composer(back).waitFor();
  await back.context().close();
});

test('every colour stays readable, and a look counts for everyone only once it is saved', { skip }, async () => {
  const page = await visit();
  await page.goto(home);
  await button(page, 'I run this server').click();
  await page.getByLabel('Password of the server').fill(PASSWORD);
  await button(page, 'Sign in').click();
  await composer(page).waitFor();
  await page.goto(`${home}#/settings/look`);
  const plain = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent'));
  await page.getByRole('button', { name: 'Your own', exact: true }).click();
  const worst = () => page.evaluate(() => {
    const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const light = (name: string) => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = `var(${name})`;
      paint.fillStyle = getComputedStyle(probe).color;
      probe.remove();
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...paint.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= .04045 ? v / 255 / 12.92 : ((v / 255 + .055) / 1.055) ** 2.4));
      return .2126 * r + .7152 * g + .0722 * b;
    };
    return Object.fromEntries([['--text', '--bg'], ['--text', '--kiwi'], ['--muted', '--bg'], ['--muted', '--sunken'], ['--accent', '--bg'], ['--accent', '--surface'], ['--on-accent', '--accent'], ['--on-fill', '--fill'], ['--fill', '--surface']].map(([a, b]) => {
      const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
      return [`${a} on ${b}`, (x + .05) / (y + .05)];
    }));
  });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const color of ['#ffff00', '#000000', '#ffffff', '#00ff66', '#ff0000', '#1000ff', '#808080', '#e6a817']) {
      await page.locator('.hex').first().fill('');
      await page.locator('.hex').first().pressSequentially(color.slice(1));
      for (const [pair, contrast] of Object.entries(await worst())) assert.ok(contrast >= (pair === '--fill on --surface' ? 2.95 : 4.45) || (scheme === 'light' && pair === '--fill on --surface'), `${color} ${scheme}: ${pair} is ${contrast.toFixed(2)}`);
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${home}#/settings/general`);
  await page.getByRole('heading', { name: 'General' }).waitFor();
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent')), plain, 'leaving without saving puts it back');

  await page.goto(`${home}#/settings/look`);
  assert.equal(await page.locator('.hex').first().inputValue(), '#e6a817', 'what was not saved is still there');
  await page.getByRole('button', { name: 'Berry' }).click();
  await page.getByRole('button', { name: 'Cat' }).click();
  await page.getByLabel('Name of the assistant').fill('Bloom');
  await button(page, 'Save for everyone').click();
  await page.getByText('Saved.').waitFor();
  await page.context().close();
  const stranger = await visit();
  await stranger.goto(home);
  await stranger.getByRole('heading', { name: 'Bloom' }).waitFor();
  assert.notEqual(await stranger.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent')), plain);
  await stranger.context().close();
});

test('single sign-on from the settings to the first conversation', { skip }, async () => {
  const idp = await service();
  try {
    const page = await visit();
    await page.goto(home);
    await button(page, 'I run this server').click();
    await page.getByLabel('Password of the server').fill(PASSWORD);
    await button(page, 'Sign in').click();
    await composer(page).waitFor();
    await page.goto(`${home}#/settings/sso`);
    await page.getByLabel('Address of the service (issuer)').fill(idp.origin);
    await page.getByLabel('Client ID').fill('client');
    await page.getByLabel('Client secret').fill('hush');
    await page.getByLabel('Name on the button').fill('Work');
    await page.getByRole('switch', { name: 'Colleagues can join without an invitation' }).check();
    await page.getByLabel('Email addresses that end in').fill('work.example');
    await page.getByRole('switch', { name: /Only single sign-on/ }).check();
    await button(page, 'Check and turn on').click();
    await page.getByText('Saved. Single sign-on is on.').waitFor();
    // What was typed and not saved is gone for whoever signs in next in the same window.
    await page.getByLabel('Client secret').fill('not-saved');
    await page.evaluate(() => { location.hash = '#/settings/devices'; });
    await button(page, 'Sign out here').click();
    await button(page, 'I am an owner, use my password').click();
    await button(page, 'I run this server').click();
    await page.getByLabel('Password of the server').fill(PASSWORD);
    await button(page, 'Sign in').click();
    await composer(page).waitFor();
    await page.evaluate(() => { location.hash = '#/settings/sso'; });
    await page.getByLabel('Client secret').waitFor();
    assert.equal(await page.getByLabel('Client secret').inputValue(), '');
    await page.context().close();

    idp.who = { sub: '1', email: 'kim@work.example', email_verified: true, name: 'Kim' };
    const kim = await visit();
    await kim.goto(home);
    await button(kim, 'Sign in with Work').waitFor();
    assert.equal(await kim.getByLabel('Password').count(), 0, 'no password is asked');
    await button(kim, 'Sign in with Work').click();
    await kim.getByRole('heading', { name: /Kim/ }).waitFor();
    await kim.context().close();

    idp.who = { sub: '2', email: 'eve@elsewhere.example', email_verified: true, name: 'Eve' };
    const eve = await visit();
    await eve.goto(home);
    await button(eve, 'Sign in with Work').click();
    await eve.getByRole('heading', { name: 'Signing in did not work' }).waitFor();
    await eve.getByRole('link', { name: 'Try again' }).click();
    await button(eve, 'Sign in with Work').waitFor();
    await eve.context().close();
  } finally { idp.close(); }
});
