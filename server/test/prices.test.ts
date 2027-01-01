/** What work costs, with text that a provider keeps in its cache. */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const dir = mkdtempSync(path.join(tmpdir(), 'aissistent-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'a.db'), WORKSPACE_DIR: dir, ASSISTANT_PASSWORD: 'correct horse battery' });
const { kv } = await import('../src/db.ts');
const { overBackgroundLimit, recordUsage, usageReport } = await import('../src/usage.ts');

test('cached text has its own price, and pictures and talking are counted', () => {
  kv.set('prices', JSON.stringify({ at: Date.now(), prices: { mock: [0.001, 0.002, 0.0001, 0.00125], old: [0.001, 0.002] } }));
  recordUsage({ model: 'x:mock', source: 'task' }, { input: 1000, output: 100, cached: 800, written: 100 });
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  near(usageReport(1, 'x:mock').backgroundSpent, 100 * 0.001 + 800 * 0.0001 + 100 * 0.00125 + 100 * 0.002);
  recordUsage({ model: 'x:old', source: 'task' }, { input: 1000, output: 0, cached: 1000 });
  near(usageReport(1, 'x:mock').backgroundSpent, 0.505 + 1);
  assert.equal(overBackgroundLimit('task'), false);
  recordUsage({ model: 'openai:painter', source: 'task' }, { pictures: 40 });
  assert.equal(overBackgroundLimit('task'), true, 'pictures without a price count too');
  recordUsage({ model: 'openai:mock', source: 'live' }, { seconds: 90 });
  const { days } = usageReport(1, 'x:mock');
  assert.deepEqual(days.filter((d) => d.pictures || d.seconds).map((d) => [d.pictures, d.seconds, d.estimate]).sort(), [[0, 90, null], [40, 0, null]]);
});
