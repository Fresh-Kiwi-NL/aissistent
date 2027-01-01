import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { LANGUAGES, translateMessage, type Texts } from '../../languages/translate.mts';
import { harness, sleep } from './harness.ts';

const read = (code: string) => JSON.parse(readFileSync(new URL(`../../languages/${code}.json`, import.meta.url), 'utf8')) as Texts;
const source = (pattern: string) => globSync(pattern, { cwd: new URL('../..', import.meta.url).pathname })
  .map((f) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')).join('\n').replaceAll("\\'", "'");
const names = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
const dutch = read('nl');

for (const code of Object.keys(LANGUAGES).filter((c) => c !== 'en')) {
  test(`${code}: every text is there, with the same names to fill in`, () => {
    const texts = read(code);
    for (const part of ['app', 'server'] as const) {
      assert.deepEqual(Object.keys(texts[part]), Object.keys(dutch[part]));
      for (const [from, to] of Object.entries(texts[part])) {
        assert.ok(to.trim(), from);
        assert.equal(names(to), names(from), from);
      }
    }
  });
}

test('no text is left over after its English original changed', () => {
  const web = source('{web/src/**/*.{ts,tsx},languages/schedule.mts}');
  for (const text of Object.keys(dutch.app)) assert.ok(web.includes(`'${text}'`), text);
  const server = source('{server/src/**/*.ts,languages/schedule.mts}');
  for (const text of Object.keys(dutch.server)) for (const piece of text.split(/\{\w+\}/)) assert.ok(server.includes(piece), text);
});

test('messages of the server are recognised with their names filled in', () => {
  assert.equal(translateMessage('OpenAI is getting too many requests.', dutch), dutch.server['{provider} is getting too many requests.'].replace('{provider}', 'OpenAI'));
  assert.equal(translateMessage('Signing in did not start: You need to sign in.', dutch), dutch.server['Signing in did not start: {reason}'].replace('{reason}', dutch.server['You need to sign in.']));
  assert.equal(translateMessage('Something nobody translated', dutch), 'Something nobody translated');
  assert.equal(translateMessage('toString', dutch), 'toString');
});

test('buttons that commit are recognised in every language of the app', async () => {
  const { COMMITS } = await import('../src/browser.ts');
  for (const label of ['Pay now', 'Nu betalen', 'Jetzt kaufen', 'Envoyer', 'Eliminar', 'Finalizar compra', 'Acquista ora', 'Оплатить', 'إرسال', 'भुगतान करें', '立即购买', '注文を確定する']) assert.ok(COMMITS.test(label), label);
  for (const label of ['Details', 'Meer lezen', 'Weiter lesen', 'Подробнее', 'المزيد', 'और पढ़ें', '详情', '詳しく見る']) assert.ok(!COMMITS.test(label), label);
});

const h = await harness();
after(() => h.close());
test('the chosen language is kept, told to the model and used for what the server writes', async () => {
  const { call } = h;
  assert.equal((await call('GET', '/settings')).body.language, '');
  await h.until(await h.say('hi'), 'done');
  assert.ok(!JSON.stringify(h.mock.seen.at(-1)!.body).includes('Their app is set to'));
  assert.equal((await call('PATCH', '/settings', { language: 'xx' })).status, 400);
  await call('PATCH', '/settings', { language: 'nl' });
  assert.equal((await call('GET', '/settings')).body.language, 'nl');
  await h.until(await h.say('hi'), 'done');
  assert.ok(JSON.stringify(h.mock.seen.at(-1)!.body).includes('Their app is set to Dutch'));

  const { conversationId } = (await call('POST', '/checkins/run')).body;
  assert.equal((await call('GET', `/conversations/${conversationId}`)).body.title, dutch.server['Check-ins']);
  assert.equal((await call('POST', '/login', { password: 'wrong' })).body.error, 'That password is not right.', 'the API itself stays in English');
  await sleep(50);
});
