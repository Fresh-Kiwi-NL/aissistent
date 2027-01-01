/** Dashboards: pages that the assistant fills and keeps up to date. */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { harness, sleep } from './harness.ts';

const h = await harness();
const { call } = h;
after(() => h.close());

const fill = (args: object) => `CALL ${JSON.stringify({ name: 'fill_dashboard', args: { spoken: 'It is dry today.', blocks: [{ type: 'figures', items: [{ label: 'Rain', value: '0 mm' }] }], ...args } })}`;
const make = async (input: object) => {
  const { status, body } = await call('POST', '/dashboards', { title: 'Garden', cron: '0 7 * * *', ...input });
  assert.equal(status, 201, JSON.stringify(body));
  return body.id as string;
};
const find = async (id: string) => (await call('GET', '/dashboards')).body.find((d: any) => d.id.startsWith(id));
const settled = async (id: string, state: string) => {
  for (let i = 0; i < 300; i++) { const d = await find(id); if (d?.state === state) return d; await sleep(30); }
  throw new Error(`Not ${state}: ${JSON.stringify(await find(id))}`);
};
const toolsOf = (body: any) => body.tools.map((t: any) => t.function.name) as string[];

test('a new dashboard is filled at once, with everything it can show', async () => {
  const id = await make({ instructions: fill({
    attention: 'Frost tonight.', sources: [{ title: 'KNMI', url: 'https://www.knmi.nl' }, { title: 'Bad', url: 'javascript:alert(1)' }],
    blocks: [
      { type: 'figures', items: [{ label: 'Rain', value: '0 mm', change: '-2 mm', mood: 'bad', url: 'javascript:alert(1)' }] },
      { type: 'chart', title: 'Temperature', kind: 'line', unit: '°C', labels: ['Mon', 'Tue', 'Wed'], series: [{ name: 'Day', values: [4, null, 6.5] }] },
      { type: 'table', columns: ['Plant', 'Water'], rows: [['Fig', 'no']] }, { type: 'list', items: [{ label: 'Prune the vine', note: 'before March' }] }, { type: 'text', text: '**Quiet** week.' },
    ],
  }) });
  const d = await settled(id, 'ready');
  assert.deepEqual([d.content.attention, d.content.spoken, d.schedule, d.dashboard, d.error], ['Frost tonight.', 'It is dry today.', '0 7 * * *', true, null]);
  assert.deepEqual(d.content.blocks.map((b: any) => b.type), ['figures', 'chart', 'table', 'list', 'text']);
  assert.deepEqual(d.content.blocks[0].items[0], { label: 'Rain', value: '0 mm', change: '-2 mm', mood: 'bad' }, 'an address that is not of a website is left out');
  assert.deepEqual(d.content.sources, [{ title: 'KNMI', url: 'https://www.knmi.nl' }]);
  assert.ok(d.updatedAt && d.nextRunAt);
  assert.equal((await call('GET', '/tasks')).body.find((t: any) => t.id === id).dashboard, true);
});

test('only the conversation of a dashboard can fill it', async () => {
  await h.until(await h.say('hi'), 'done');
  const usual = toolsOf(h.mock.seen.at(-1)!.body);
  assert.ok(usual.includes('make_dashboard') && usual.includes('read_dashboard') && !usual.includes('fill_dashboard'));
  const { conversationId } = await find('');
  await call('POST', `/conversations/${conversationId}/messages`, { text: 'hello there' });
  await h.until(conversationId, 'done');
  assert.ok(toolsOf(h.mock.seen.at(-1)!.body).includes('fill_dashboard'));
});

test('content that cannot be shown is refused with the reason, and an update that fails keeps the page', async () => {
  const id = await make({ title: 'Money', instructions: fill({}) });
  const before = await settled(id, 'ready');
  const wrong = fill({ blocks: [{ type: 'chart', kind: 'bar', labels: ['a', 'b'], series: [{ name: 'Gold', values: [1] }] }] });
  assert.equal((await call('PATCH', `/tasks/${id}`, { instructions: wrong })).status, 200, 'and it is updated right away');
  const d = await settled(id, 'failed');
  assert.deepEqual([d.content, d.updatedAt], [before.content, before.updatedAt]);
  assert.match(JSON.stringify((await call('GET', `/conversations/${d.conversationId}`)).body), /has 1 values for 2 labels/);
  await call('PATCH', `/tasks/${id}`, { instructions: 'FAIL' });
  for (let i = 0; i < 100 && !(await find(id)).error; i++) await sleep(30);
  assert.match((await settled(id, 'failed')).error, /mock says no/);
  await call('PATCH', `/tasks/${id}`, { instructions: fill({ spoken: 'Gold is up.' }) });
  assert.equal((await settled(id, 'ready')).content.spoken, 'Gold is up.');
});

test('one without a schedule is updated on request or by another program', async () => {
  const id = await make({ title: 'House', cron: undefined, manual: true, instructions: fill({}) });
  const first = await settled(id, 'ready');
  assert.deepEqual([first.schedule, first.nextRunAt, first.enabled], ['', null, true]);
  await call('POST', `/tasks/${id}/run`);
  for (let i = 0; i < 100 && (await find(id)).updatedAt === first.updatedAt; i++) await sleep(30);
  const second = await settled(id, 'ready');
  assert.ok(second.updatedAt > first.updatedAt);
  const { hook } = (await call('PATCH', `/tasks/${id}`, { on_event: true })).body;
  assert.equal((await fetch(h.base.replace('/api/v1', hook), { method: 'POST', body: '21 degrees' })).status, 202);
  for (let i = 0; i < 100 && (await find(id)).updatedAt === second.updatedAt; i++) await sleep(30);
  assert.ok(JSON.stringify(h.mock.seen.slice(-3)).includes('21 degrees'));
  assert.equal((await call('POST', '/dashboards', { title: 'x', instructions: 'x', at: '2030-01-01T10:00' })).status, 400);
  assert.equal((await call('POST', '/tasks', { title: 'x', instructions: 'x', manual: true })).status, 400, 'a task needs a moment');
});

test('the assistant makes, reads, updates and deletes one from a conversation', async () => {
  const chat = await h.say(`CALL ${JSON.stringify({ name: 'make_dashboard', args: { title: 'Trip', instructions: 'QUIET', quiet: true } })}`);
  const result = JSON.stringify((await h.until(chat, 'done')).messages);
  const short = result.match(/#\/dashboards\/(\w{8})/)![1];
  const { id, quiet } = await settled(short, 'failed'); // it said that there was nothing to tell, and filled nothing
  assert.equal(quiet, true);
  const read = await h.until(await h.say(`CALL ${JSON.stringify({ name: 'read_dashboard', args: { id: short } })}\nCALL ${JSON.stringify({ name: 'refresh_dashboard', args: { id: short } })}`), 'done');
  assert.match(JSON.stringify(read.messages), /not been filled yet.*Started updating/s);
  await settled(id, 'failed');
  await h.until(await h.say(`CALL ${JSON.stringify({ name: 'cancel_task', args: { id: short } })}`), 'done');
  assert.equal(await find(short), undefined);
  const gone = (await call('GET', '/deleted')).body.find((x: any) => x.label === 'Trip');
  assert.equal(gone.kind, 'dashboard');
  await call('POST', `/deleted/${gone.id}/restore`);
  assert.equal((await find(short)).title, 'Trip');
});

test('content and schedule survive a restart', async () => {
  const before = (await call('GET', '/dashboards')).body;
  await h.stop();
  await h.start();
  assert.deepEqual((await call('GET', '/dashboards')).body, before);
});
