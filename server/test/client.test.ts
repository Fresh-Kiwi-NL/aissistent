/** The web client in a real browser. Needs CHROMIUM_PATH and a built web client. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { harness, PASSWORD, sleep } from './harness.ts';

const { CHROMIUM_PATH } = process.env;
const skip = (!CHROMIUM_PATH || !existsSync('../web/dist/index.html')) && 'set CHROMIUM_PATH and build the web client to run this';
let h: Awaited<ReturnType<typeof harness>>;
let browser: Browser;
let page: Page;
const field = () => page.locator('.composer textarea');
const send = () => page.click('.composer [aria-label="Send"]');

before(async () => {
  if (skip) return;
  h = await harness();
  browser = await chromium.launch({ executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] });
  page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(h.base.replace('/api/v1', '/'));
  await page.fill('input[type=password]', PASSWORD);
  await page.keyboard.press('Enter');
  await field().waitFor();
});
after(async () => { if (skip) return; await browser.close(); await h.close(); });

test('what is typed while a message is on its way stays, and a message that fails comes back', { skip }, async () => {
  await field().fill('hello');
  await send();
  await page.getByText('Copy').first().waitFor();

  await page.route('**/messages', async (route) => { await sleep(500); await route.continue(); });
  await field().fill('first thought');
  await send();
  await field().fill('second thought');
  await page.locator('.composer [role=status]').waitFor({ state: 'detached' });
  assert.equal(await field().inputValue(), 'second thought');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('unsent:')).length), 0);

  await page.unroute('**/messages');
  await page.route('**/messages', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"broken"}' }));
  await send();
  await page.waitForFunction(() => document.querySelector('textarea')!.value === 'second thought');
  await page.unroute('**/messages');
  await field().fill('');
});

test('without a connection a message waits, and is sent once when there is one', { skip }, async () => {
  let tries = 0;
  // The first time it does arrive, but the answer gets lost.
  await page.route('**/messages', async (route) => { if (!tries++) await route.fetch(); await route.abort(); });
  await field().fill('from the train');
  await send();
  await page.getByText('There is no connection.').waitFor();
  await page.unroute('**/messages');
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.locator('.offline-message').waitFor({ state: 'detached' });
  assert.equal(await field().inputValue(), '');
  assert.equal(await page.locator('.mine', { hasText: 'from the train' }).count(), 1);

  await page.route('**/messages', (route) => route.abort());
  await field().fill('not after all');
  await send();
  await page.locator('.offline-message').getByRole('button', { name: 'Edit' }).click();
  assert.equal(await field().inputValue(), 'not after all');
  await field().fill('');
  await page.unroute('**/messages');
});

test('a file added during an upload is added too', { skip }, async () => {
  await page.route('**/files', async (route) => { await sleep(300); await route.continue(); });
  const add = (name: string) => page.setInputFiles('.composer input[type=file]', { name, mimeType: 'text/plain', buffer: Buffer.from('x') });
  await add('one.txt');
  await add('two.txt');
  await page.locator('.chips li').nth(1).waitFor();
  assert.deepEqual(await page.locator('.chips li').allTextContents(), ['one.txt', 'two.txt']);
  await page.unroute('**/files');
});

test('an answer on a screen that nobody looks at stays unread until someone is back', { skip }, async () => {
  const id = page.url().split('/').at(-1)!;
  const unread = async () => (await h.call('GET', `/conversations/${id}`)).body.unread as boolean;
  await page.clock.install();
  await page.clock.fastForward(60_000);
  await h.call('POST', `/conversations/${id}/messages`, { text: 'from another device' });
  await h.until(id, 'done');
  await sleep(700);
  assert.equal(await unread(), true);
  await page.mouse.move(100, 100);
  for (let i = 0; i < 40 && await unread(); i++) await sleep(50);
  assert.equal(await unread(), false);
});

test('a message that fails after the user left the screen is not lost', { skip }, async () => {
  const chat = page.url();
  const home = chat.split('#')[0]!;
  const fail = async (route: any) => { await sleep(300); await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"broken"}' }); };
  for (const [url, pattern] of [[chat, '**/messages'], [`${home}#/`, '**/conversations']] as const) {
    await page.goto(url);
    await page.route(pattern, (route) => (route.request().method() === 'POST' ? fail(route) : route.continue()));
    await field().fill('do not lose this');
    await send();
    await page.goto(`${home}#/tasks`);
    await page.getByText('A message was not sent').waitFor();
    await page.click('text=Open it');
    await page.locator('.composer [role=alert]').waitFor();
    assert.equal(await field().inputValue(), 'do not lose this');
    assert.equal(await page.getByText('A message was not sent').count(), 0);
    await page.unroute(pattern);
    await field().fill('');
  }
  await page.goto(chat);
});

test('nothing is missing after much happened while the app was in the background', { skip }, async () => {
  const id = await h.say('the very first');
  await h.until(id, 'done');
  await page.goto(`${page.url().split('#')[0]}#/c/${id}`);
  await page.getByText('the very first', { exact: true }).last().waitFor();
  const hide = (hidden: boolean) => page.evaluate((hidden) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await hide(true);
  for (let i = 0; i < 40; i++) { await h.call('POST', `/conversations/${id}/messages`, { text: `number ${i}` }); await h.until(id, 'done'); }
  await hide(false);
  await page.getByText('number 39', { exact: true }).waitFor();
  await page.click('.earlier');
  await page.locator('.earlier').waitFor({ state: 'detached' });
  const shown = await page.locator('.mine').allTextContents();
  assert.equal(shown.filter((t) => /the very first|number \d+/.test(t)).length, 41);
});

const ask = async (text: string) => {
  const id = await h.say(text);
  await h.until(id, 'done');
  await page.goto(`${page.url().split('#')[0]}#/c/${id}`);
  await page.locator('.actions').waitFor();
  return id;
};

test('while the answer is written the kiwi keeps its size and the question its place', { skip }, async () => {
  await page.goto(`${page.url().split('#')[0]}#/`);
  await page.locator('.composer textarea').fill('SLOW and steady');
  await page.keyboard.press('Enter');
  await page.locator('.messages').getByText(/one two/).waitFor();
  // Its mouth is only for a voice that is heard.
  assert.equal(await page.locator('.mascot.talking').count(), 0);
  const kiwi = (await page.locator('.messages .mascot.thinking').boundingBox())!;
  assert.ok(kiwi.height < 80 && kiwi.width < 80, JSON.stringify(kiwi));
  const place = async () => Math.round((await page.locator('.mine-row').last().boundingBox())!.y);
  await sleep(300); // the page glides in
  const before = await place();
  await page.locator('.actions').waitFor();
  const after = await place();
  assert.ok(Math.abs(after - before) <= 2, `${before} became ${after}`);
});

test('the work folds away, and what came out of it is under the answer', { skip }, async () => {
  const write = (path: string, content: string) => `CALL ${JSON.stringify({ name: 'write_file', args: { path, content } })}`;
  await ask(['make a list', write('helper.py', 'print(1)'), write('list.csv', 'thing,price\n"apples, red",2'), write('list.csv', 'thing,price\n"apples, red",3')].join('\n'));
  assert.match(await page.locator('.work > summary').innerText(), /Steps: 3/);
  assert.equal(await page.locator('.work .step').first().isVisible(), false);
  await page.click('.work > summary');
  assert.equal(await page.locator('.work .step').count(), 3);
  // Only the latest version, and not the program that helped, which the answer does not name.
  assert.equal(await page.locator('.made .file-card').count(), 1);
  await page.click('.made .file-card');
  await page.locator('.preview').waitFor();
  assert.deepEqual(await page.locator('.preview tbody td').allTextContents(), ['apples, red', '3']);
  await page.keyboard.press('Escape');
});

test('someone who plans something is offered notifications once', { skip }, async () => {
  await ask('SCHEDULE');
  await page.getByRole('button', { name: 'Not now' }).click();
  await ask('SCHEDULE');
  assert.equal(await page.getByText('Get a notification?').count(), 0);
});

test('a permission is set for a whole subject at once', { skip }, async () => {
  await page.goto(`${page.url().split('#')[0]}#/settings/permissions`);
  await page.locator('.subjects summary').filter({ hasText: 'Your files' }).click();
  await page.getByLabel('Permission for Your files').selectOption('deny');
  const files = async () => ((await h.call('GET', '/tools')).body as { name: string; policy: string }[]).filter((x) => /_files?$/.test(x.name) && x.name !== 'download_file');
  for (let i = 0; i < 60 && (await files()).some((x) => x.policy !== 'deny'); i++) await sleep(50);
  assert.ok((await files()).length > 3 && (await files()).every((x) => x.policy === 'deny'));
});

test('a message that was waiting is still sent after the app was closed', { skip }, async () => {
  const home = `${page.url().split('#')[0]}#/`;
  await page.goto(home);
  await page.route('**/api/v1/conversations', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
  await field().fill('written in the tunnel');
  await send();
  await page.getByText('There is no connection.').waitFor();
  await page.goto(`${home}tasks`);
  await page.getByText('A message waits for the connection').waitFor();
  await page.unroute('**/api/v1/conversations');
  await page.reload();
  const sent = async () => ((await h.call('GET', '/conversations')).body as { title: string }[]).filter((c) => c.title === 'written in the tunnel').length;
  for (let i = 0; i < 100 && !(await sent()); i++) await sleep(50);
  assert.equal(await sent(), 1);
  await page.goto(home);
  await field().waitFor();
  assert.equal(await field().inputValue(), '');
});

test('deleting can be taken back for a moment', { skip }, async () => {
  await h.call('POST', '/memories', { text: 'Likes blue' });
  await h.call('POST', '/memories', { text: 'Likes red' });
  await page.goto(`${page.url().split('#')[0]}#/memory`);
  const forget = async (text: string) => { await page.locator('.memories li').filter({ hasText: text }).getByLabel('More').click(); await page.getByLabel(`Delete: ${text}`).click(); };
  await forget('Likes blue');
  await page.getByText('Likes blue').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Likes blue').waitFor();
  await forget('Likes red');
  // Putting the app away does not bring it back.
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  const left = async () => ((await h.call('GET', '/memories')).body as { text: string }[]).map((m) => m.text);
  for (let i = 0; i < 60 && (await left()).length > 1; i++) await sleep(50);
  assert.deepEqual(await left(), ['Likes blue']);
  await page.goto(h.base.replace('/api/v1', '/'));
  await field().waitFor();
});

test('the app opens while the server cannot be reached, and shows what was read before', { skip }, async () => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  const id = await h.say('shopping list please');
  await h.until(id, 'done');
  await page.goto(`${page.url().split('#')[0]}#/c/${id}`);
  await page.reload();
  await page.locator('.mine', { hasText: 'shopping list please' }).waitFor();
  await sleep(300);
  await h.stop();
  await page.reload();
  await page.locator('.mine', { hasText: 'shopping list please' }).waitFor();
  await page.getByText('No connection to your server.').waitFor();
  await page.evaluate(() => { location.hash = '/tasks'; });
  await page.locator('.tabs').waitFor();
  await h.start();
});
