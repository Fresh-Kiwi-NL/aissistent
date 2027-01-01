import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchPage, htmlToText, isPublicAddress, outward } from '../src/web.ts';

test('private and special addresses are refused', async () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.2', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:10.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::a00:1', '2002:a00:1::', 'x']) {
    assert.equal(isPublicAddress(a), false, a);
  }
  for (const a of ['1.1.1.1', '93.184.216.34', '2606:4700::1111']) assert.equal(isPublicAddress(a), true, a);
  const { signal } = new AbortController();
  for (const url of ['http://localhost:8080/', 'http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'file:///etc/passwd']) {
    await assert.rejects(fetchPage(url, signal), url);
  }
});

test('pages become readable text', () => {
  const text = htmlToText('<title>T</title><style>x{}</style><h1>Hi</h1><p>See <a href="/a">this</a></p><script>bad()</script><ul><li>one</li></ul>', 'https://e.com/b');
  assert.match(text, /^Title: T/);
  assert.match(text, /# Hi/);
  assert.match(text, /this \(https:\/\/e\.com\/a\)/);
  assert.doesNotMatch(text, /bad|x\{/);
});

test('a page that is nested very deeply does not hold up the server', () => {
  const start = Date.now();
  assert.match(htmlToText(`<p>Before</p>${'<div>'.repeat(300_000)}deep`, 'https://e.com'), /Before/);
  assert.ok(Date.now() - start < 1500);
});

test('someone without the permission for it cannot connect to the own network, whatever leads there', async () => {
  // The check is where the connection is made, so it counts for every step of a redirect too.
  for (const url of ['http://127.0.0.1:8123/', 'http://[::1]:8123/', 'http://localhost:8123/', 'http://2130706433:8123/']) await assert.rejects(outward(false)(url), /not a public address/, url);
});
