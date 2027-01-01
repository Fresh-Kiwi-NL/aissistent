/** What people at home meet every day: reminders, approvals in plain words, a calendar, and services next to each other. */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { harness, PASSWORD, sleep } from './harness.ts';

process.env.TZ = 'Europe/Amsterdam';
const DAY = 86_400_000;
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(Date.now() + n * DAY);
const outside = createServer(async (req, res) => {
  if (req.url === '/prices') return void res.end(JSON.stringify({ data: [{ id: 'other/mock-20260101', pricing: { prompt: '0.001', completion: '0.002', input_cache_read: '0.0001' } }] }));
  if (req.url === '/basic.ics') {
    return void res.end(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'BEGIN:VEVENT', 'UID:1', 'SUMMARY:Swimming', 'LOCATION:Pool', `DTSTART;TZID=Europe/Amsterdam:${day(-7).replaceAll('-', '')}T170000`,
      `DTEND;TZID=Europe/Amsterdam:${day(-7).replaceAll('-', '')}T180000`, 'RRULE:FREQ=WEEKLY', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:2', 'SUMMARY:Holiday', `DTSTART;VALUE=DATE:${day(1).replaceAll('-', '')}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
  }
  if (req.url !== '/mcp') return void res.end('hello');
  const s = new McpServer({ name: 'x', version: '1' });
  s.registerTool('send', { description: 'Send' }, async () => ({ content: [{ type: 'text', text: 'sent' }] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await s.connect(transport);
  await transport.handleRequest(req, res);
});
await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
const there = `http://127.0.0.1:${(outside.address() as { port: number }).port}`;
const h = await harness(() => ({ PRICES_URL: `${there}/prices`, PLAIN_AFTER_MS: '1500' }));
const { call, say, until } = h;
after(async () => { outside.closeAllConnections(); outside.close(); await h.close(); });
const tool = (name: string, args: object, before = '') => `${before}CALL ${JSON.stringify({ name, args })}`;
const waiting = async () => (await call('GET', '/approvals')).body as any[];

test('services with names in another script keep their own tools and permissions', async () => {
  const names = async () => (await call('GET', '/tools')).body.filter((t: any) => t.name.includes('__')).map((t: any) => [t.name, t.source, t.policy]);
  await call('POST', '/connectors', { name: 'Почта', url: `${there}/mcp` });
  await call('PUT', '/tools/service__send', { policy: 'allow' });
  await call('POST', '/connectors', { name: 'Банк', url: `${there}/mcp` });
  await call('POST', '/connectors', { name: 'Home mail', url: `${there}/mcp` });
  await call('POST', '/connectors', { name: 'Home-mail', url: `${there}/mcp` });
  assert.deepEqual((await names()).sort(), [['home_mail_2__send', 'Home-mail', 'ask'], ['home_mail__send', 'Home mail', 'ask'], ['service_2__send', 'Банк', 'ask'], ['service__send', 'Почта', 'allow']]);
  const id = await say(tool('service_2__send', {}));
  await until(id, 'waiting');
  assert.equal((await waiting())[0].question, 'Send in Банк?');
  await call('POST', `/conversations/${id}/stop`);
  assert.equal((await call('GET', '/settings')).body.services.service_2, 'Банк');
  const mail = (await call('GET', '/connectors')).body.find((c: any) => c.name === 'Почта');
  await call('DELETE', `/connectors/${mail.id}`);
  await call('POST', '/connectors', { name: 'Музыка', url: `${there}/mcp` });
  assert.deepEqual((await names()).find((x: any) => x[1] === 'Музыка'), ['service__send', 'Музыка', 'ask'], 'a new service never gets an old permission');
});

test('an approval says in plain words what will happen', async () => {
  const task = (await call('POST', '/tasks', { title: 'Pay the rent', instructions: 'Remind me to pay', cron: '0 10 1 * *' })).body;
  await call('POST', '/memories', { text: 'We eat vegetarian' });
  const [memory] = (await call('GET', '/memories')).body;
  for (const name of ['update_task', 'forget', 'cancel_task']) await call('PUT', `/tools/${name}`, { policy: 'ask' });
  const asked = async (name: string, args: object) => {
    const id = await say(tool(name, args));
    await until(id, 'waiting');
    const { question, details } = (await waiting()).find((a) => a.conversationId === id);
    await call('POST', `/conversations/${id}/stop`);
    return [question, ...details.map((d: any) => `${d.name}: ${d.text}`)];
  };
  assert.deepEqual(await asked('update_task', { id: task.id, cron: '0 9 * * 1#1' }), ['Change the task “Pay the rent”?', 'When it is now: Every month on day 1 at 10:00', 'When it will be: Every first Monday of the month at 9:00']);
  assert.deepEqual(await asked('forget', { id: memory.id }), ['Forget this?', ': We eat vegetarian']);
  assert.deepEqual(await asked('cancel_task', { id: task.id }), ['Delete the task “Pay the rent”?', 'When: Every month on day 1 at 10:00']);
  await call('PATCH', '/settings', { language: 'nl' });
  assert.deepEqual(await asked('cancel_task', { id: task.id }), ['De taak “Pay the rent” verwijderen?', 'Wanneer: Elke maand op dag 1 om 10:00']);
  await call('PATCH', '/settings', { language: 'en' });
});

test('a reminder stays in sight until it is seen, and can come back later', async () => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const { id } = (await call('POST', '/tasks', { title: 'Stove', instructions: 'Say: turn off the stove', at: at(600) })).body;
  const reminder = async () => {
    for (let i = 0; i < 100; i++) { const c = (await call('GET', '/conversations')).body.find((x: any) => x.title === 'Stove'); if (c?.reminder) return c; await sleep(50); }
    throw new Error('no reminder');
  };
  const first = await reminder();
  assert.equal(first.reminder.taskId, id);
  assert.ok(first.reminder.text);
  assert.equal((await call('POST', `/tasks/${id}/later`, { at: 'soon' })).status, 400);
  const planned = (await call('POST', `/tasks/${id}/later`, { at: at(2500) })).body;
  assert.equal(planned.id, id);
  assert.equal(planned.enabled, true);
  assert.equal((await call('GET', `/conversations/${first.id}`)).body.reminder, null, 'it is out of the way until then');
  await reminder();
  assert.match(JSON.stringify(h.mock.seen.at(-1)!.body), /asked to hear it again now/);
  await call('PATCH', `/conversations/${first.id}`, { unread: false });
  assert.equal((await call('GET', '/conversations')).body.find((c: any) => c.id === first.id).reminder, null);

  // Something that repeats keeps its own times.
  const weekly = (await call('POST', '/tasks', { title: 'Bins', instructions: 'Say: bins out', cron: '0 9 * * 1' })).body;
  const { conversationId } = (await call('POST', `/tasks/${weekly.id}/run`)).body;
  await until(conversationId, 'done');
  const extra = (await call('POST', `/tasks/${weekly.id}/later`, { at: at(3_600_000) })).body;
  assert.notEqual(extra.id, weekly.id);
  assert.equal(extra.conversationId, conversationId);
  assert.equal((await call('GET', '/tasks')).body.find((t: any) => t.id === weekly.id).schedule, '0 9 * * 1');
});

test('a calendar is read through its link, and its address stays private', async () => {
  assert.ok(!(await call('GET', '/tools')).body.some((t: any) => t.name === 'read_calendar'));
  assert.match((await call('POST', '/calendars', { name: 'Wrong', url: `${there}/page` })).body.error, /no calendar behind this link/);
  const { id, ...rest } = (await call('POST', '/calendars', { name: 'Family', url: `${there}/basic.ics` })).body;
  assert.deepEqual(rest, { name: 'Family' });
  const done = await until(await say(tool('read_calendar', { from: day(0), to: day(1) })), 'done');
  const { calendars: [{ events }] } = JSON.parse(done.messages.find((m: any) => m.role === 'tool').result);
  assert.deepEqual(events.map((e: any) => [e.title, e.start.slice(4), e.place, e.allDay]), [['Swimming', `${day(0)} 17:00`, 'Pool', undefined], ['Holiday', day(1), undefined, true]]);
  assert.ok(!JSON.stringify(h.mock.seen.at(-1)!.body).includes('basic.ics'));
  await call('DELETE', `/calendars/${id}`);
  assert.deepEqual((await call('GET', '/calendars')).body, []);
});

test('no more than four helpers work at the same moment', async () => {
  const jobs = [1, 2, 3, 4].map((n) => ({ title: `Job ${n}`, instructions: 'SLOW' }));
  const ids = await Promise.all([say(tool('delegate', { jobs })), say(tool('delegate', { jobs }))]);
  let most = 0, finished = 0;
  for (let i = 0; i < 400 && finished < 8; i++) {
    const helpers = (await Promise.all(ids.map((id) => call('GET', `/conversations/${id}`)))).flatMap((r) => r.body.helpers);
    most = Math.max(most, helpers.filter((x: any) => x.status === 'running').length);
    finished = helpers.filter((x: any) => x.status === 'done').length;
    await sleep(10);
  }
  assert.equal(finished, 8);
  assert.equal(most, 4);
});

test('ten files at most, and usage in money', async () => {
  const file = { path: 'x', name: 'x', mime: 'text/plain' };
  assert.match((await call('POST', '/conversations', { text: 'hi', files: Array(11).fill(file) })).body.error, /10 files at most/);
  await until(await say('hi'), 'done');
  const { days } = (await call('GET', '/usage?days=1')).body;
  const row = days.find((d: any) => d.model === 'custom:mock');
  assert.ok(Math.abs(row.estimate - (row.input * 0.001 + row.output * 0.002)) < 1e-6);
});

test('only a whole address counts as given by the user', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aissistent-'));
  Object.assign(process.env, { DB_PATH: path.join(dir, 'a.db'), WORKSPACE_DIR: dir });
  const { addMessage, exec } = await import('../src/db.ts');
  const { gaveAddress } = await import('../src/recall.ts');
  exec(`INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES ('c', 't', 'm', '', '')`);
  addMessage('c', null, { role: 'user', text: 'Open https://x.example/confirm?id=12345678, then (https://y.example/a) and [this](https://z.example/b/). Also shop.example/cart!' });
  addMessage('c', null, { role: 'user', text: 'What does this mail want from me? Dear customer, we noticed something odd with your account today. Please confirm at https://mail.example/confirm?id=99999999 or your account closes.' });
  addMessage('c', null, { role: 'user', text: 'https://relayed.example/confirm?id=99999999', relayed: true });
  for (const url of ['https://x.example/confirm?id=12345678', 'https://y.example/a', 'https://z.example/b', 'https://shop.example/cart']) assert.ok(gaveAddress('c', url), url);
  for (const url of ['https://x.example/confirm?id=1234', 'https://x.example/confirm', 'https://y.example/', 'https://example/cart', 'https://mail.example/confirm?id=99999999', 'https://relayed.example/confirm?id=99999999']) assert.ok(!gaveAddress('c', url), url);
});

test('a reminder is said in the conversation where it was asked, and elsewhere when that is busy', async () => {
  const plan = (title: string) => tool('schedule_task', { title, instructions: 'Say it', at: new Date(Date.now() + 1500).toISOString() }, 'remind me\n');
  const quiet = await say(plan('Tea'));
  await until(quiet, 'done');
  const busy = await say(plan('Coffee'));
  await until(busy, 'done');
  await call('POST', `/conversations/${busy}/messages`, { text: 'DELETE' }); // waits for an approval
  await until(busy, 'waiting');
  const due = async (title: string) => { for (let i = 0; i < 150; i++) { const c = (await call('GET', '/conversations')).body.find((x: any) => x.reminder?.title === title); if (c) return c.id; await sleep(40); } };
  assert.equal(await due('Tea'), quiet);
  const other = await due('Coffee');
  assert.ok(other && other !== busy);
  await call('POST', `/conversations/${busy}/stop`);
});

test('search finds other forms of a word, names of files and conversations', async () => {
  const eggs = await say('How long do I cook a soft-boiled egg?');
  await until(eggs, 'done');
  const form = new FormData();
  form.set('file', new File(['x'], 'receipt.txt', { type: 'text/plain' }));
  const file = await (await fetch(`${h.base}/files`, { method: 'POST', headers: { authorization: `Bearer ${h.token}` }, body: form })).json();
  const bill = (await call('POST', '/conversations', { text: 'What did we pay?', files: [file] })).body.id;
  await until(bill, 'done');
  await call('PATCH', `/conversations/${bill}`, { title: 'Groceries of Friday' });
  const find = async (q: string) => { const { conversations, messages } = (await call('GET', `/search?q=${encodeURIComponent(q)}`)).body; return new Set([...conversations.map((c: any) => c.id), ...messages.map((m: any) => m.conversationId)]); };
  for (const q of ['eggs', 'boiling eggs', 'cooking egg', 'egg soft']) assert.ok((await find(q)).has(eggs), q);
  for (const q of ['receipt', 'grocery friday', 'Friday groceries']) assert.ok((await find(q)).has(bill), q);
  assert.equal((await find('xylophone')).size, 0);
});

test('a changed appointment is on its new day only', async () => {
  process.env.DB_PATH ??= path.join(mkdtempSync(path.join(tmpdir(), 'aissistent-')), 'a.db');
  const { eventsIn } = await import('../src/calendars.ts');
  const event = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x',
    ...event('UID:1', 'SUMMARY:Choir', 'DTSTART;TZID=Europe/Amsterdam:20270107T100000', 'DTEND;TZID=Europe/Amsterdam:20270107T110000', 'RRULE:FREQ=WEEKLY'),
    ...event('UID:1', 'SUMMARY:Choir early', 'RECURRENCE-ID:20270121T090000Z', 'DTSTART;TZID=Europe/Amsterdam:20270119T150000', 'DTEND;TZID=Europe/Amsterdam:20270119T160000'),
    ...event('UID:1', 'SUMMARY:Choir late', 'RECURRENCE-ID;TZID=Europe/Amsterdam:20270114T100000', 'DTSTART;TZID=Europe/Amsterdam:20270601T100000', 'DTEND;TZID=Europe/Amsterdam:20270601T110000'),
    ...event('UID:1', 'STATUS:CANCELLED', 'RECURRENCE-ID;TZID=Europe/Amsterdam:20270128T100000', 'DTSTART;TZID=Europe/Amsterdam:20270128T100000', 'DTEND;TZID=Europe/Amsterdam:20270128T110000'),
    ...event('UID:2', 'SUMMARY:Pill', 'DTSTART:20200101T000000Z', 'DTEND:20200101T000500Z', 'RRULE:FREQ=HOURLY'), 'END:VCALENDAR'].join('\r\n');
  const on = (from: string, to = from) => eventsIn(ics, new Date(`${from}T00:00:00+01:00`), new Date(`${to}T23:59:59+01:00`)).filter((e) => e.title !== 'Pill').map((e) => `${e.title} ${e.start}`);
  assert.deepEqual(on('2027-01-19'), ['Choir early Tue 2027-01-19 15:00']);
  assert.deepEqual(on('2027-01-13', '2027-01-31'), ['Choir early Tue 2027-01-19 15:00']);
  assert.deepEqual(on('2027-06-01'), ['Choir late Tue 2027-06-01 10:00']);
  assert.equal(eventsIn(ics, new Date('2027-01-19T00:00Z'), new Date('2027-01-20T00:00Z')).filter((e) => e.title === 'Pill').length, 24);
});

test('work in the background stops at an amount of money', async () => {
  const { spent } = { spent: (await call('GET', '/usage')).body };
  assert.equal(spent.priced, true);
  assert.ok(spent.backgroundSpent > 0 && spent.backgroundBudget === 5);
  await call('PATCH', '/settings', { backgroundBudget: 0.0001 });
  const { id } = (await call('POST', '/tasks', { title: 'Costly', instructions: 'x', cron: '0 9 * * 1' })).body;
  const { conversationId } = (await call('POST', `/tasks/${id}/run`)).body;
  assert.match((await until(conversationId, 'error')).run.error, /used its amount for today/);
  await call('PATCH', '/settings', { backgroundBudget: 5 });
});

test('goals can be added and changed by hand', async () => {
  await call('POST', '/goals', { title: 'Paint the shed', due: '2027-05-01' });
  const [goal] = (await call('GET', '/goals')).body;
  assert.equal((await call('PATCH', `/goals/${goal.id}`, { due: '2027-02-31' })).status, 400);
  await call('PATCH', `/goals/${goal.id}`, { nextStep: 'Buy paint' });
  const { title, nextStep, due } = (await call('GET', '/goals')).body[0];
  assert.deepEqual([title, nextStep, due], ['Paint the shed', 'Buy paint', '2027-05-01']);
  assert.equal((await call('POST', '/approvals/nothing', { approve: true })).status, 404);
});

const single = async (title: string, instructions: string) => (await call('POST', '/tasks', { title, instructions, at: new Date(Date.now() + 700).toISOString() })).body;
const reminderNamed = async (title: string) => {
  for (let i = 0; i < 200; i++, await sleep(30)) {
    const found = (await call('GET', '/conversations')).body.find((c: any) => c.reminder?.title === title);
    if (found) return found;
  }
  throw new Error('The reminder never came.');
};
test('a reminder arrives in its own words when the model does not answer', async () => {
  h.mock.control.fault = () => ({ status: 503, message: 'down', headers: { 'retry-after': '1' } });
  await single('Pills', 'Remind me to take the heart pills. QUIET');
  const shown = await reminderNamed('Pills');
  assert.equal(shown.reminder.text, 'Remind me to take the heart pills. QUIET');
  h.mock.control.fault = undefined;
  await until(shown.id, 'done');
  assert.ok(await reminderNamed('Pills'), 'it stays when the model has nothing to add');
  assert.match(h.mock.seen.at(-1)!.body.messages[0].content, /already showed the user the plain text/);
  await call('PATCH', `/conversations/${shown.id}`, { settled: true });
  const after = (await call('GET', `/conversations/${shown.id}`)).body;
  assert.deepEqual([after.reminder, after.settled, after.unread], [null, true, false]);

  h.mock.control.fault = () => ({ status: 401, message: 'no' });
  await single('Dentist', 'Remind me of the dentist');
  assert.equal((await reminderNamed('Dentist')).status, 'idle');
  h.mock.control.fault = undefined;
});

test('each approval works by itself, and the log says what was decided', async () => {
  const files = ['a.txt', 'b.txt'];
  for (const f of files) await until(await say(tool('write_file', { path: f, content: f })), 'done');
  const id = await say(`CALL ${JSON.stringify(files.map((path) => ({ name: 'delete_file', args: { path } })))}`);
  await until(id, 'waiting');
  const [first, second] = await waiting();
  assert.ok(first.canAlways);
  await call('POST', `/approvals/${second.id}`, { approve: true });
  const paths = async () => (await call('GET', '/files')).body.map((f: any) => f.path);
  for (let i = 0; i < 100 && (await paths()).includes('b.txt'); i++) await sleep(30);
  assert.ok((await paths()).includes('a.txt') && !(await paths()).includes('b.txt'), 'the second is done while the first still waits');
  await until(id, 'waiting');
  await call('POST', `/approvals/${first.id}`, { approve: false });
  const { messages } = await until(id, 'done');
  const results = messages.filter((m: any) => m.role === 'tool');
  assert.deepEqual(results.map((m: any) => [m.decision.approved, m.result]), [[true, 'Deleted b.txt.'], [false, 'The user declined this: Delete a.txt?']]);
  const told = h.mock.seen.at(-1)!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
  assert.match(told[0], /declined.*a\.txt/);
  assert.match(told[1], /Deleted b\.txt/);
});

test('what was deleted can be put back for a month', async () => {
  const id = await say('Remember the zebra');
  await until(id, 'done');
  await call('POST', '/memories', { text: 'Likes zebras' });
  const memory = (await call('GET', '/memories')).body.at(-1);
  await call('POST', '/goals', { title: 'See a zebra' });
  const goal = (await call('GET', '/goals')).body.find((g: any) => g.title === 'See a zebra');
  await call('DELETE', `/conversations/${id}`);
  await call('DELETE', `/memories/${memory.id}`);
  await call('DELETE', `/goals/${goal.id}`);
  assert.equal((await call('GET', `/conversations/${id}`)).status, 404);
  assert.equal((await call('GET', '/search?q=zebra')).body.messages.length, 0, 'nothing deleted is found');
  const gone = (await call('GET', '/deleted')).body;
  assert.deepEqual(gone.slice(0, 3).map((d: any) => [d.kind, d.label]), [['goal', 'See a zebra'], ['memory', 'Likes zebras'], ['conversation', 'Remember the zebra']]);
  for (const d of gone.slice(0, 3)) assert.equal((await call('POST', `/deleted/${d.id}/restore`)).status, 200);
  assert.equal((await call('GET', `/conversations/${id}`)).body.messages.at(-1).text, 'Hello there');
  assert.ok((await call('GET', '/memories')).body.some((m: any) => m.id === memory.id));
  assert.ok((await call('GET', '/goals')).body.some((g: any) => g.id === goal.id));
  await call('DELETE', `/memories/${memory.id}`);
  const [last] = (await call('GET', '/deleted')).body;
  await call('DELETE', `/deleted/${last.id}`);
  assert.equal((await call('POST', `/deleted/${last.id}/restore`)).status, 404);
});

test('the assistant knows who uses a device', async () => {
  const [device] = (await call('GET', '/devices')).body.filter((d: any) => d.current);
  await call('PATCH', `/devices/${device.id}`, { person: 'Emma <b>' });
  const id = await say('I am vegetarian');
  const { messages } = await until(id, 'done');
  assert.equal(messages[0].from, 'Emma b');
  assert.match(JSON.stringify(h.mock.seen.at(-1)!.body.messages.at(-1)), /<from>Emma b<\/from>/);
  await call('PATCH', `/devices/${device.id}`, { person: '' });
});

const over = async (check: () => Promise<unknown>) => { for (let i = 0; i < 150; i++, await sleep(30)) if (await check()) return; throw new Error('This took too long.'); };
test('a reminder does not get lost when the model says nothing useful, or nothing at all', async () => {
  await single('Drops', 'Remind me of the eye drops. QUIET');
  assert.equal((await reminderNamed('Drops')).reminder.text, 'Remind me of the eye drops. QUIET');
  h.mock.control.fault = () => 'hang';
  await single('Oven', 'Turn off the oven');
  const shown = await reminderNamed('Oven');
  assert.equal(shown.status, 'running', 'it is shown while the model still has to answer');
  h.mock.control.fault = undefined;
  await call('POST', `/conversations/${shown.id}/stop`);
  // Something it only keeps an eye on stays quiet.
  const id = await say(tool('schedule_task', { title: 'Rain', instructions: 'Only tell me if it rains. QUIET', quiet: true, at: new Date(Date.now() + 900).toISOString() }));
  await until(id, 'done');
  await over(async () => (await call('GET', '/tasks')).body.find((t: any) => t.title === 'Rain')?.lastRunAt);
  assert.equal((await until(id, 'done')).reminder, null);
});

test('tasks can be put back, also as they were before a change', async () => {
  for (const name of ['update_task', 'cancel_task']) await call('PUT', `/tools/${name}`, { policy: 'allow' });
  const id = await say(tool('schedule_task', { title: 'Walk the dog', instructions: 'Tell me to walk the dog', cron: '0 9 * * 1#1' }));
  const { messages } = await until(id, 'done');
  const made = JSON.parse(messages.find((m: any) => m.role === 'tool').result);
  assert.equal(made.when, 'Every first Monday of the month at 9:00');
  assert.match(made.next, /^Monday,? \d+ \w+ \d{4}.* 09:00$/);
  const find = async () => (await call('GET', '/tasks')).body.find((t: any) => t.id.startsWith(made.id));
  const back = async () => { const d = (await call('GET', '/deleted')).body.find((x: any) => x.ref.startsWith(made.id)); assert.equal((await call('POST', `/deleted/${d.id}/restore`)).status, 200); };
  await until(await say(tool('update_task', { id: `${made.id}-badly-copied`, cron: '0 7 * * *' })), 'done');
  assert.match(h.mock.seen.at(-1)!.body.messages[0].content, /# What is planned[\s\S]*- Walk the dog: Every first Monday/);
  assert.equal((await find()).schedule, '0 7 * * *');
  await back();
  assert.equal((await find()).schedule, '0 9 * * 1#1');
  await until(await say(tool('cancel_task', { id: made.id })), 'done');
  assert.equal(await find(), undefined);
  await back();
  assert.ok((await find()).nextRunAt, 'it runs again');
  await call('DELETE', `/tasks/${(await find()).id}`);
  assert.equal((await call('POST', '/tasks', { title: 'x', instructions: 'x', cron: '0 9 1-7 * 1' })).status, 400);
});

test('a conversation that comes back does not go on by itself', async () => {
  const id = await say('SLOW please');
  await call('DELETE', `/conversations/${id}`);
  const d = (await call('GET', '/deleted')).body.find((x: any) => x.ref === id);
  await call('POST', `/deleted/${d.id}/restore`);
  assert.equal((await call('GET', `/conversations/${id}`)).body.run.status, 'stopped');
});

test('a fact only takes the place of another one when it says the same with a change', async () => {
  const facts = async () => (await call('GET', '/memories')).body.map((m: any) => m.text);
  await call('PATCH', '/settings', { autoMemory: true });
  await call('POST', '/memories', { text: 'Tom is allergic to peanuts and needs his EpiPen' });
  await call('POST', '/memories', { text: 'Lives in Utrecht' });
  const [peanuts, home] = (await call('GET', '/memories')).body.slice(-2);
  h.mock.control.learned = JSON.stringify([{ text: 'Tom is allergic to eggs', replaces: peanuts.id }, { text: 'Lives in Leiden', replaces: home.id }]);
  const id = await say('We moved to Leiden and Tom cannot have eggs either');
  await until(id, 'done');
  await over(async () => (await facts()).includes('Lives in Leiden'));
  h.mock.control.learned = undefined;
  assert.deepEqual((await facts()).slice(-3), ['Tom is allergic to peanuts and needs his EpiPen', 'Tom is allergic to eggs', 'Lives in Leiden']);
  assert.equal((await call('GET', `/conversations/${id}`)).body.remembered.at(-1).replaced, 'Lives in Utrecht');
  assert.equal((await call('GET', '/deleted')).body[0].label, 'Lives in Utrecht');
});

test('an approval for a service shows who it is for, and "Never" also counts for what was waiting', async () => {
  const id = await say(tool('service_2__send', { toId: 'NL99', amount: 500 }));
  await until(id, 'waiting');
  const asked = (await waiting()).find((a) => a.conversationId === id);
  assert.deepEqual(asked.details.map((d: any) => d.text), ['500', 'NL99']);
  await call('PUT', '/tools/service_2__send', { policy: 'deny' });
  assert.equal((await call('POST', `/approvals/${asked.id}`, { approve: true })).status, 409);
  await call('POST', `/approvals/${asked.id}`, { approve: false });
  await until(id, 'done');
});

test('a reminder is for the person who asked, and each device has its own language', async () => {
  const raw = (method: string, url: string, token: string, body?: object, language = 'en-GB') => fetch(`${h.base}${url}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'accept-language': language }, ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => ({ status: r.status, body: await r.json() as any }));
  const enter = async (person: string) => {
    const { body } = await raw('POST', '/login', '', { password: PASSWORD, device: person || 'tablet' });
    if (person) await raw('PATCH', '/devices/current', body.token, { person });
    return body.token as string;
  };
  const [anna, bob, tablet] = [await enter('Anna'), await enter('Bob'), await enter('')];
  const settings = (await raw('GET', '/settings', anna)).body;
  assert.equal(settings.person, 'Anna');
  assert.ok(settings.people.includes('Bob'));

  const { body: conversation } = await raw('POST', '/conversations', anna, { model: 'custom:mock', text: tool('schedule_task', { title: 'Gift for Bob', instructions: 'Buy the gift for Bob', at: `${day(3)}T10:00:00+01:00` }) });
  await until(conversation.id, 'done');
  const task = (await raw('GET', '/tasks', anna)).body.find((t: any) => t.title === 'Gift for Bob');
  assert.equal(task.person, 'Anna');
  assert.equal((await raw('POST', '/tasks', bob, { title: 'x', instructions: 'x', at: `${day(3)}T10:00:00+01:00` })).body.person, 'Bob');
  assert.equal((await raw('POST', '/tasks', bob, { title: 'Bins', instructions: 'x', person: '', at: `${day(3)}T10:00:00+01:00` })).body.person, '');

  await raw('POST', `/tasks/${task.id}/run`, anna);
  const seen = async (token: string) => (await raw('GET', '/conversations', token)).body.find((c: any) => c.reminder?.taskId === task.id);
  for (let i = 0; i < 100 && !await seen(anna); i++) await sleep(50);
  assert.ok(await seen(anna), 'the one who asked sees it');
  assert.equal(await seen(bob), undefined, 'the other one does not');
  assert.ok(await seen(tablet), 'a shared device without a name shows everything');

  await call('PUT', '/tools/write_file', { policy: 'ask' });
  const id = await say(tool('write_file', { path: 'a.txt', content: 'x' }));
  await until(id, 'waiting');
  const question = async (language: string) => (await raw('GET', '/approvals', anna, undefined, language)).body.find((a: any) => a.conversationId === id).question;
  const [english, dutch] = [await question('en-GB'), await question('nl-NL')];
  assert.notEqual(english, dutch);
  assert.match(dutch, /a\.txt/);
  await call('POST', `/conversations/${id}/stop`);
});

test('a date that does not exist is refused', async () => {
  const plan = (at: string) => call('POST', '/tasks', { title: 'x', instructions: 'x', at });
  assert.equal((await plan('2028-02-30T10:00:00+01:00')).status, 400);
  assert.equal((await plan('2028-02-29T00:30:00+01:00')).status, 201);
});
