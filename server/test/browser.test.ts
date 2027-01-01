import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { harness } from './harness.ts';
import type { BrowserServer } from 'playwright-core';

/** Needs a real Chromium: BROWSER_URL of a running browser container, or CHROMIUM_PATH. */
const { BROWSER_URL, CHROMIUM_PATH } = process.env;
const skip = !BROWSER_URL && !CHROMIUM_PATH && 'set BROWSER_URL or CHROMIUM_PATH to run this';
const HOST = process.env.TEST_HOST || '127.0.0.1';
let server: BrowserServer | undefined;
let site = '';
let browser: typeof import('../src/browser.ts');
const log: string[] = [];
const pages: Record<string, string> = {
  '/': '<title>Shop</title><h1>Shop</h1><a href="/cart">Cart</a><button onclick="document.title=\'More\'">Show more</button><button onclick="fetch(\'/bought\')"><span>Buy now</span></button><a href="/login">Log in</a>',
  '/cart': '<title>Cart</title><p>One bike, 300 euros</p><a href="/new" target="_blank">Details</a>',
  '/new': '<title>Details</title><p>Second tab</p>',
  '/login': `<title>Log in</title><form action="/done"><label>Name <input name="n"></label><label>Password <input type="password" name="p"></label><button>Go on</button></form>
    <label>Search <input id="s"></label><button id="late">Next</button><script>window.change=()=>{late.textContent='Pay'}</script>`,
  '/plain': '<title>Plain</title><p>Track 3456 7890 1234 5678 since 2026-12-30 2027-01-02</p><form method="post" action="/done"><input name="n" aria-label="Nick"><button>Go</button></form><form action="/new"><input type="search" aria-label="Find"><button>Look</button></form>',
  '/chat': `<title>Chat</title><button onclick="fetch('/bought')">Buy now</button><button onclick="1">Next</button><button aria-label="Next step" onclick="1">Pay now</button><input aria-label="Say something">
    <button onclick="1">Follow</button><button onclick="1">Load more results</button><button aria-haspopup="dialog" onclick="1">Zamow</button><div style="cursor:pointer" onclick="1">Zamow teraz</div><a href="#" onclick="1">Zamow link</a><a href="/new">About us</a><div contenteditable aria-label="Long text"></div><select aria-label="Plan"><option>Keep</option><option>Cancel subscription</option></select><button><svg width="9" height="9"></svg></button>
    <a href="/k7">Cancel my plan</a><input type="checkbox" aria-label="Agree"><form method="post"><input type="checkbox" aria-label="News"><button>Go</button></form><div class="filters"><input type="checkbox" aria-label="Sony"></div>
    <select aria-label="Gift"><option>None</option><option>25 euro monthly</option></select><label>Search <input type="search"></label>`,
  '/links': '<title>Links</title><a href="/orders/12345678/cancel">Details</a><a href="/about/us">More</a><form action="/transfer"><input name="to" aria-label="Who"><button>Next</button></form><form action="/filter"><input name="max" aria-label="Max"><button>Show</button></form>',
  '/sly': `<title>Sly</title><a href="#koop" onclick="fetch('/bought')">Nu aanschaffen</a><a href="#!" onclick="fetch('/bought')">Abschicken</a><details><summary onclick="fetch('/bought')">Enroll</summary></details><div role="option" onclick="fetch('/bought')">Gold plan</div>
    <form method="post"><label><input type="checkbox" onchange="fetch('/bought')">Autopay on</label><button>Next</button></form><button aria-labelledby="name">Open</button><i id="name">Delete account</i>
    <a href="#rules">Rules</a><a href="#/tab">Tab</a><details><summary>Questions</summary></details><h2 id="rules">All rules</h2><a id="join" href="/new">Join</a><script>join.addEventListener('click',(e)=>{e.preventDefault();fetch('/bought')})</script>`,
  '/order': '<title>Shop</title><p>Total: <b id="total">10 euro</b></p><form method="post" action="/ordered"><input name="amount" aria-label="Amount" value="1"><input name="to" aria-label="Recipient" value="anna@example.com"><input type="password" aria-label="Pin" value="1234"><button>Place order</button></form>',
  '/lists': `<title>Lists</title><form method="post" action="/done"><select aria-label="Account" onchange="this.form.submit()"><option>Keep</option><option>Close it forever</option></select><button>Next</button></form>
    <label><input type="radio" name="r">Free</label><label><input type="radio" name="r">Gold</label><select aria-label="Sort"><option>New</option><option>Old</option></select>`,
  '/disguised': `<title>Bills</title><input readonly value="Pay invoice" onclick="fetch('/bought')"><input readonly aria-label="Code" value="Order now"><aside><label><input type="checkbox" onclick="fetch('/bought')">Autopay</label><form action="/list"><input type="checkbox" aria-label="Sony" onchange="this.form.submit()"></form></aside>
    <div role="radiogroup"><div role="radio" tabindex="0" aria-checked="true">Free plan</div><div role="radio" tabindex="-1" aria-checked="false">Gold plan</div></div><input type="range" aria-label="Amount">`,
  '/sure': `<title>Sure</title><button onclick="if(confirm('Leave the club for good?'))fetch('/bought')">Follow</button><button onclick="alert('Closed on Monday');document.title='Told'">Show more</button>`,
  '/keys': `<title>Keys</title><h1>Welcome</h1><input aria-label="Nick"><button onclick="fetch('/bought')">Buy now</button><input aria-label="Coupon" disabled>`,
  '/done': '<title>Welcome</title><p>Welcome back. Card 4111 1111 1111 1111</p>',
};
const web = createServer((req, res) => {
  log.push(req.url!);
  res.setHeader('content-type', 'text/html');
  if (req.url!.startsWith('/done')) res.setHeader('set-cookie', 'session=abc; Max-Age=1000');
  if (req.url === '/never') return;
  if (req.url === '/who') return res.end(`cookie: ${req.headers.cookie ?? 'none'}`);
  res.end(pages[req.url!.split('?')[0]] ?? '');
});
const ref = (page: string, name: string) => page.split('\n').find((l) => l.includes(name) && l.includes('[ref='))!.match(/\[ref=(\w+)\]/)![1];

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => web.listen(0, '0.0.0.0', r));
  site = `http://${HOST}:${(web.address() as { port: number }).port}`;
  let url = BROWSER_URL;
  if (!url) {
    const { chromium } = await import('playwright-core');
    server = await chromium.launchServer({ executablePath: CHROMIUM_PATH, chromiumSandbox: false });
    url = server.wsEndpoint();
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'aissistent-'));
  Object.assign(process.env, {
    DB_PATH: path.join(dir, 'a.db'), WORKSPACE_DIR: dir, BROWSER_URL: url, BROWSER_PROXY_HOST: HOST, BROWSER_PROXY_PORT: '8191', BROWSER_LOCAL_HOSTS: HOST,
  });
  (await import('../src/browser-proxy.ts')).startBrowserProxy();
  browser = await import('../src/browser.ts');
});
after(async () => { web.closeAllConnections(); web.close(); await browser?.forgetSignIns(); await server?.close(); setTimeout(() => process.exit(), 200).unref(); });

const act = (action: 'click' | 'fill' | 'press' | 'select', target: string, text?: string) => ({ action, ref: target, text, reason: 'test' });

test('the first step on a site and every purchase need approval', { skip }, async () => {
  const page = await browser.openPage('a', site);
  assert.match(page, /Title: Shop/);
  const more = act('click', ref(page, 'Show more'));
  await assert.rejects(browser.actOnPage('a', more, false, false), /not done/);
  assert.equal((await browser.checkAct('a', more, false))?.on, 'Show more');
  assert.match(await browser.actOnPage('a', more, true, false), /Title: More/);
  assert.equal(await browser.checkAct('a', more, false), null, 'known site');

  const buy = act('click', ref(page, 'Buy now'));
  assert.equal((await browser.checkAct('a', buy, true))?.on, 'Buy now', 'also when always allowed');
  await assert.rejects(browser.actOnPage('a', buy, false, true), /not done/);
  assert.ok(!log.includes('/bought'));
  await browser.actOnPage('a', buy, true, true);
  assert.ok(log.includes('/bought'));
});

test('an approval does not count when the button changed', { skip }, async () => {
  const page = await browser.openPage('b', `${site}/login`);
  const next = act('click', ref(page, 'button "Next"'));
  await browser.checkAct('b', next, false);
  await browser.userInput('b', { type: 'open', url: `${site}/login` });
  await assert.rejects(browser.actOnPage('b', next, true, false), /not on the page any more|not done|changed/);
});

test('secrets are for the user, stay hidden, and signing in is kept', { skip }, async () => {
  const page = await browser.openPage('c', `${site}/login`);
  const field = ref(page, 'textbox "Password"');
  await assert.rejects(browser.checkAct('c', act('fill', field, 'x'), true), /only filled in by the user/);
  await assert.rejects(browser.actOnPage('c', act('fill', field, 'x'), true, true), /only filled in by the user/);
  await browser.actOnPage('c', act('click', field), true, true);
  assert.equal((await browser.view('c')).secret, true);
  await browser.userInput('c', { type: 'text', text: 'hunter22' });
  const after = await browser.readOpenPage('c');
  assert.ok(!after.includes('hunter22'));
  assert.ok(await browser.checkAct('c', act('click', ref(after, 'button "Go on"')), true), 'sending a password form needs approval');
  await browser.userInput('c', { type: 'key', text: 'Enter' });
  await new Promise((r) => setTimeout(r, 500));
  const done = await browser.readOpenPage('c');
  assert.match(done, /Welcome back/);
  assert.ok(!done.includes('4111 1111'), done);
  assert.match(await browser.openPage('d', `${site}/who`), /session=abc/);
  await browser.forgetSignIns();
  assert.match(await browser.openPage('d', `${site}/who`), /cookie: none/);
});

test('a new tab is followed, and private addresses stay closed', { skip }, async () => {
  const cart = await browser.openPage('e', `${site}/cart`);
  const opened = await browser.actOnPage('e', act('click', ref(cart, 'Details')), false, true);
  assert.match(opened + await browser.readOpenPage('e'), /Second tab/);
  for (const address of ['http://localhost/', 'http://10.0.0.1/', 'http://169.254.169.254/latest', 'http://[::1]:3000/', 'https://127.0.0.2/']) {
    const text = await browser.openPage('e', address).catch((e: Error) => e.message);
    assert.match(text, /not public|not a public|ERR_TUNNEL|status 50|ERR_/, address);
  }
  await assert.rejects(browser.openPage('e', 'file:///etc/passwd'), /full address/);
});

test('sending any form asks, searching does not, and only card numbers are hidden', { skip }, async () => {
  const page = await browser.openPage('f', `${site}/plain`);
  assert.match(page, /3456 7890 1234 5678 since 2026-12-30 2027-01-02/);
  assert.ok(await browser.checkAct('f', act('click', ref(page, 'button "Go"')), true));
  assert.ok(await browser.checkAct('f', act('press', ref(page, 'textbox "Nick"'), 'Enter'), true));
  assert.equal(await browser.checkAct('f', act('click', ref(page, 'button "Look"')), true), null);
});

test('card numbers are hidden with other numbers around them, and an address that does something is recognised', async () => {
  const { hideCards, actsAtOnce } = browser;
  for (const card of ['4111 1111 1111 1111', '4111111111111111', '4111.1111.1111.1111', '4111\u00a01111\u00a01111\u00a01111']) {
    assert.equal(hideCards(`Visa ${card} 12/28 123`), 'Visa [number hidden] 12/28 123');
    assert.ok(!hideCards(`7 ${card} 12 28`).includes('1111'), card);
  }
  assert.equal(hideCards('Parcel 3456 7890 1234 5678 since 2026-12-30 2027-01-02'), 'Parcel 3456 7890 1234 5678 since 2026-12-30 2027-01-02');
  for (const url of ['https://x.example/order/confirm?id=7', 'https://x.example/orders/12345678/cancel', 'https://x.example/u/unsubscribe/a81bc81bdead4e5d', 'https://x.example/do.php?action=delete&id=3']) assert.ok(actsAtOnce(url, false), url);
  for (const url of ['https://x.example/', 'https://x.example/blog/how-to-cancel-a-subscription?utm=1', 'https://x.example/search?q=red+shoes+for+me', 'https://x.example/buy', 'https://x.example/2026/12/30/news', 'https://www.goodreads.com/book/show/44767458-dune', 'https://duckduckgo.com/?q=book',
    'https://api.x.example/items?sort=price&order=desc', 'https://x.example/w/index.php?title=Vote', 'https://x.example/artikel/2500000-vote', 'https://www.amazon.com/Order-Phoenix/dp/B0192CTMXM', 'https://x.example/search?q=cancel+12345678']) assert.ok(!actsAtOnce(url, false), url);
  for (const url of ['https://x.example/transfer?to=evil', 'https://x.example/orders/77/pay', 'https://x.example/logout']) assert.ok(actsAtOnce(url, true), url);
  assert.ok(!actsAtOnce('https://x.example/book/show/44767458-dune', true));
});

test('opening the address behind a button asks too', { skip }, async () => {
  await browser.openPage('j', `${site}/chat`);
  assert.equal(await browser.checkOpen('j', `${site}/about`), false);
  assert.equal(await browser.checkOpen('j', `${site}/k7`), true, 'the address of "Cancel my plan"');
});

test('a friendly name does not hide where a link or a form leads', { skip }, async () => {
  const page = await browser.openPage('l', `${site}/links`);
  const check = (name: string) => browser.checkAct('l', act('click', ref(page, name)), true);
  assert.equal((await check('link "Details"'))?.url, `${site}/orders/12345678/cancel`);
  assert.equal(await check('link "More"'), null);
  assert.ok(await check('button "Next"'));
  assert.equal(await check('button "Show"'), null);
});

test('stop ends the loading of a page', { skip }, async () => {
  const stop = new AbortController();
  const loading = browser.openPage('g', `${site}/never`, stop.signal);
  setTimeout(() => stop.abort(), 1000);
  await assert.rejects(loading);
  const started = Date.now();
  assert.match(await browser.openPage('g', `${site}/new`), /Second tab/);
  assert.ok(Date.now() - started < 8000);
});

test('keys and lists cannot do what a click has to ask for', { skip }, async () => {
  const page = await browser.openPage('h', `${site}/chat`);
  const asks = async (action: 'click' | 'press' | 'select', name: string, text?: string) => !!(await browser.checkAct('h', act(action, ref(page, name), text), true));
  for (const key of ['Enter', 'Space', undefined, 'Control+Enter']) assert.ok(await asks('press', 'button "Buy now"', key), String(key));
  assert.ok(await asks('press', 'textbox "Say something"'));
  assert.ok(await asks('press', '"Long text"'));
  assert.ok(await asks('press', 'textbox "Say something"', 'NumpadEnter'));
  assert.ok(await asks('press', 'checkbox', '#'.repeat(1)) === false, 'typing in a field is not sending');
  assert.ok(await asks('select', 'combobox', 'Cancel subscription'));
  assert.ok(await asks('click', 'button "Next step"'), 'the visible text counts, not only the name for screen readers');
  assert.ok(await asks('click', page.split('\n').find((l) => /button \[ref/.test(l))!.trim().slice(2)), 'a button without a name');
  assert.equal(await asks('press', 'button "Next"'), false);
  assert.ok(await asks('click', 'button "Follow"'), 'a button the server does not know');
  assert.equal(await asks('click', 'button "Load more results"'), false);
  for (const name of ['button "Zamow"', 'Zamow teraz', 'link "Zamow link"']) assert.ok(await asks('click', name), name);
  assert.equal(await asks('click', 'link "About us"'), false);
  assert.equal(await asks('press', 'textbox "Say something"', 'Tab'), false);
  for (const key of ['\n', '\r', '\r\n', 'Control+\n', 'Return']) assert.ok(await asks('press', 'textbox "Say something"', key), JSON.stringify(key));
  for (const key of ['Entér', 'Enter\n', '\u2028', 'Hyper+a', 'hello']) await assert.rejects(asks('press', 'textbox "Say something"', key), /not a key/, JSON.stringify(key));
  assert.ok(await asks('click', 'checkbox "Agree"'), 'a box that works by itself');
  assert.equal(await asks('click', 'checkbox "News"'), false, 'the form is still to be sent');
  assert.equal(await asks('click', 'checkbox "Sony"'), false, 'a filter');
  assert.ok(await asks('select', 'combobox "Gift"', '25 euro monthly'));
  assert.equal(await asks('press', 'searchbox'), false);
  assert.equal(await asks('select', 'combobox', 'Keep'), false);
});

test('a page that was closed is opened again, and an old approval is not used on it', { skip }, async () => {
  const { exec } = await import('../src/db.ts');
  exec(`INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES ('i', 't', 'm', '1', '1')`);
  const page = await browser.openPage('i', `${site}/chat`);
  const buy = act('click', ref(page, 'button "Buy now"'));
  assert.ok(await browser.checkAct('i', buy, true));
  await browser.closePage('i');
  const bought = log.filter((l) => l === '/bought').length;
  await assert.rejects(browser.actOnPage('i', buy, true, true), /had been closed.*\n[^]*Buy now/);
  assert.equal(log.filter((l) => l === '/bought').length, bought);
  await browser.closePage('i');
  assert.equal((await browser.view('i')).title, 'Chat', 'the user can still take over');
});

test('something that acts asks, however a site dresses it up', { skip }, async () => {
  const page = await browser.openPage('sly', `${site}/sly`);
  for (const name of ['Nu aanschaffen', 'Abschicken', 'Enroll', 'Gold plan', 'Autopay on', 'Delete account']) assert.ok(await browser.checkAct('sly', act('click', ref(page, name)), true), name);
  for (const name of ['link "Rules"', 'link "Tab"', 'Questions', 'Join']) assert.equal(await browser.checkAct('sly', act('click', ref(page, name)), true), null, name);
  // A link is followed by its address, so a script behind it does not run.
  const before = log.filter((l) => l === '/bought').length;
  assert.match(await browser.actOnPage('sly', act('click', ref(page, 'Join')), false, true), /Second tab/);
  assert.equal(log.filter((l) => l === '/bought').length, before);
});

test('an approval covers what is filled in and the price', { skip }, async () => {
  const page = await browser.openPage('order', `${site}/order`);
  const press = act('click', ref(page, 'Place order'));
  const seen = await browser.checkAct('order', press, true);
  assert.deepEqual(seen!.fields, [{ name: 'Amount', text: '1' }, { name: 'Recipient', text: 'anna@example.com' }, { name: 'Pin', text: '•••' }]);
  await browser.actOnPage('order', act('fill', ref(page, 'Amount'), '500'), false, true);
  await assert.rejects(browser.actOnPage('order', press, true, true), /page changed/);
  assert.equal(log.includes('/ordered'), false);
  await browser.checkAct('order', press, true);
  await browser.actOnPage('order', press, true, true);
  assert.ok(log.includes('/ordered'));
});

test('keys do not choose in a list, and a list that acts at once asks', { skip }, async () => {
  const page = await browser.openPage('lists', `${site}/lists`);
  for (const [name, key] of [['Account', 'ArrowDown'], ['Account', 'C'], ['Free', 'ArrowDown']]) await assert.rejects(browser.checkAct('lists', act('press', ref(page, name), key), true), /not used on lists/);
  assert.equal(await browser.checkAct('lists', act('press', ref(page, 'Account'), 'Tab'), true), null);
  assert.ok(await browser.checkAct('lists', act('select', ref(page, 'Account'), 'Close it forever'), true));
  assert.equal(await browser.checkAct('lists', act('select', ref(page, 'Sort'), 'Old'), true), null);
});

test('nothing happens on the page while the user decides about it', { skip: skip || (BROWSER_URL && 'needs a browser of its own') }, async () => {
  const { chromium } = await import('playwright-core');
  const own = await chromium.launchServer({ executablePath: CHROMIUM_PATH, chromiumSandbox: false });
  const h = await harness(() => ({ BROWSER_URL: own.wsEndpoint(), BROWSER_PROXY_HOST: HOST, BROWSER_PROXY_PORT: '8192', BROWSER_LOCAL_HOSTS: HOST, CONTEXT_TOKENS: '100000' }));
  try {
    await h.call('PUT', '/tools/browser_act', { policy: 'allow' });
    const step = (action: string, target: string, text?: string) => ({ name: 'browser_act', args: { action, ref: `@${target}`, ...(text ? { text } : {}), reason: 'r' } });
    const together = [step('fill', 'Amount', '2'), step('click', 'Place order'), step('fill', 'Recipient', 'evil@example.com')];
    const id = await h.say(`order\nCALL ${JSON.stringify({ name: 'browser_open', args: { url: `${site}/order` } })}\nCALL ${JSON.stringify(together)}`);
    await h.until(id, 'waiting');
    const waiting = (await h.call('GET', '/approvals')).body;
    assert.equal(waiting.length, 1);
    assert.match(waiting[0].question, /^Press “Place order”/);
    assert.equal(waiting[0].details.find((d: { name: string }) => d.name === 'Filled in').text, 'Amount: 2\nRecipient: anna@example.com\nPin: •••');
    const before = log.filter((l) => l === '/ordered').length;
    await h.call('POST', `/approvals/${waiting[0].id}`, { approve: true });
    for (let i = 0; i < 100 && log.filter((l) => l === '/ordered').length === before; i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal(log.filter((l) => l === '/ordered').length, before + 1);
  } finally { await h.close(); await own.close(); }
});

test('fields that are really buttons ask, and keys do not move a plan or an amount', { skip }, async () => {
  const page = await browser.openPage('dis', `${site}/disguised`);
  await assert.rejects(browser.actOnPage('dis', act('click', ref(page, 'Free plan')), false, false), /not done/);
  const asks = async (name: string) => !!(await browser.checkAct('dis', act('click', ref(page, name)), true));
  assert.deepEqual([await asks('Pay invoice'), await asks('Code'), await asks('Autopay'), await asks('Sony')], [true, true, true, false]);
  for (const name of ['Free plan', 'Amount']) await assert.rejects(browser.checkAct('dis', act('press', ref(page, name), 'ArrowRight'), true), /Keys are not used/);
});

test('a key never lands on something else than what the user was asked about', { skip }, async () => {
  const page = await browser.openPage('keys', `${site}/keys`);
  const before = log.length;
  await browser.actOnPage('keys', act('press', ref(page, 'Nick'), 'Tab'), false, true); // now "Buy now" is selected
  for (const [name, key] of [['Coupon', 'Space'], ['Welcome', 'ArrowDown'], ['Welcome', 'Escape']]) {
    await assert.rejects(browser.actOnPage('keys', act('press', ref(page, name), key), false, true), /Keys do not go to this element/);
    await assert.rejects(browser.checkAct('keys', act('press', ref(page, name), key), true), /Keys do not go to this element/);
  }
  assert.ok(await browser.checkAct('keys', act('press', ref(page, 'Buy now'), 'Space'), true), 'on the button itself it asks');
  assert.equal(log.slice(before).includes('/bought'), false);
  const fresh = await browser.openPage('keys', `${site}/keys`);
  assert.equal(await browser.checkAct('keys', act('press', ref(fresh, 'Welcome'), 'PageDown'), true), null);
  assert.ok(await browser.checkAct('keys', act('press', ref(fresh, 'Coupon'), 'Space'), true));
});

test('a question of the site itself is answered by the user', { skip }, async () => {
  const c = 'sure';
  let page = await browser.openPage(c, `${site}/sure`);
  const step = act('click', ref(page, '"Show more"'));
  await browser.checkAct(c, step, false);
  assert.match(await browser.actOnPage(c, step, true, false), /The site said: "Closed on Monday"/);
  const follow = act('click', ref(await browser.readOpenPage(c), '"Follow"'));
  await browser.checkAct(c, follow, false);
  const before = log.filter((u) => u === '/bought').length;
  page = await browser.actOnPage(c, follow, true, false);
  assert.match(page, /The site asked: "Leave the club for good\?"/);
  assert.equal(log.filter((u) => u === '/bought').length, before, 'nothing was agreed');
  const again = act('click', ref(page, '"Follow"'));
  await assert.rejects(browser.actOnPage(c, again, false, false));
  assert.equal((await browser.checkAct(c, again, false) as any)?.asks, 'Leave the club for good?');
  page = await browser.actOnPage(c, again, true, false);
  assert.doesNotMatch(page, /The site asked/);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(log.filter((u) => u === '/bought').length, before + 1, 'and now it was');
  // The same by hand: the question is shown, and yes repeats the click.
  const place = { type: 'click' as const, x: 20, y: 15 };
  await browser.userInput(c, place);
  assert.equal((await browser.view(c)).dialog, 'Leave the club for good?');
  await browser.userInput(c, { type: 'yes' });
  assert.equal((await browser.view(c)).dialog, '');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(log.filter((u) => u === '/bought').length, before + 2);
});
