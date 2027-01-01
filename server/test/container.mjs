/**
 * Runs inside the container of the app, because the rights on its folders are only there as they really are.
 * First it removes an account. Then it leaves a copy of the old files that was cut off, which the next start has to finish.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const db = () => new DatabaseSync(process.env.DB_PATH);
const setting = (key) => db().prepare('SELECT value FROM kv WHERE key = ?').get(key)?.value;
const spaces = process.env.SPACES_DIR;
if (process.argv.includes('again')) {
  assert.equal(readFileSync(`${spaces}/${setting('folder')}/before.txt`, 'utf8'), 'mine');
  assert.ok(!existsSync(`${spaces}/${setting('folder')}/half.txt`));
} else {
  const call = async (method, path, body, token) => {
    const form = body instanceof FormData;
    const res = await fetch(`http://localhost:${process.env.PORT ?? 8080}/api/v1${path}`, { method, headers: { ...(token && { authorization: `Bearer ${token}` }), ...(!form && { 'content-type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    assert.ok(res.ok, `${method} ${path}: ${res.status}`);
    return res.json();
  };
  const { token } = await call('POST', '/login', { password: process.env.ASSISTANT_PASSWORD });
  const made = await call('POST', '/organization/members', { email: 'tom@example.com', role: 'member', mine: { email: 'me@example.com' } }, token);
  const tom = await call('POST', `/invites/${made.token}`, { name: 'Tom', password: 'a long enough password' });
  const form = new FormData();
  form.set('file', new Blob(['private']), 'secret.txt');
  await call('POST', '/files', form, tom.token);
  const accounts = new DatabaseSync(process.env.DB_PATH.replace(/[^/]+$/, 'accounts.db'));
  const { folder } = accounts.prepare('SELECT folder FROM accounts WHERE id = ?').get(made.member.id);
  assert.ok(existsSync(`${spaces}/${folder}`));
  await call('DELETE', `/organization/members/${made.member.id}`, undefined, token);
  assert.ok(!existsSync(`${spaces}/${folder}`), 'the files of someone who was removed are gone');

  const half = '0123456789ab'.repeat(4);
  mkdirSync(`${spaces}/${half}`);
  writeFileSync(`${spaces}/${half}/half.txt`, 'half');
  writeFileSync(`${process.env.WORKSPACE_DIR}/before.txt`, 'mine');
  db().prepare(`DELETE FROM kv WHERE key = 'folder'`).run();
  db().prepare(`INSERT OR REPLACE INTO kv (key, value) VALUES ('nextFolder', ?)`).run(half);
}
console.log('ok');
process.exit(0);
