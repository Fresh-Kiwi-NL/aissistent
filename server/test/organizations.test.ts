import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { harness, PASSWORD, sleep } from './harness.ts';
import { canStartSandbox, startSandbox } from './sandbox.ts';
import { service } from './sign-in-service.ts';

let h: Awaited<ReturnType<typeof harness>>;
let sandbox: Awaited<ReturnType<typeof startSandbox>>;
before(async () => {
  sandbox = await startSandbox();
  h = await harness(() => ({ SPACES_DIR: sandbox.spaces, SANDBOX_URL: sandbox.url, SPEECH_BASE_URL: 'http://127.0.0.1:9' }));
});
after(async () => { await h.close(); await sandbox.close(); });

const STRONG = 'a long enough password';
const call = (method: string, url: string, body?: unknown, auth?: string) => h.call(method, url, body, auth);
/** Invites someone and lets them choose a password. */
async function join(email: string, role = 'member', by = h.token) {
  const invited = await call('POST', '/organization/members', { email, role }, by);
  assert.equal(invited.status, 201, JSON.stringify(invited.body));
  const { body } = await call('POST', `/invites/${invited.body.token}`, { password: STRONG, name: email.split('@')[0] });
  assert.ok(body.token, JSON.stringify(body));
  return { id: invited.body.member.id as string, token: body.token as string };
}
const chat = async (text: string, auth: string) => {
  const { body, status } = await call('POST', '/conversations', { text }, auth);
  assert.equal(status, 201, JSON.stringify(body));
  for (let i = 0; i < 200; i++) {
    const now = await call('GET', `/conversations/${body.id}`, undefined, auth);
    if (['done', 'error', 'waiting'].includes(now.body.run?.status)) return now.body;
    await sleep(30);
  }
  throw new Error('It did not finish.');
};
const tool = (name: string, args: object) => `CALL ${JSON.stringify({ name, args })}`;

test('the password of the server still works alone, and signs in whoever runs it', async () => {
  const { body } = await call('GET', '/settings');
  assert.deepEqual([body.me.id, body.me.role, body.me.serverOwner, body.organization.slug, body.organization.shared], ['owner', 'owner', true, 'home', false]);
  assert.ok(body.me.permissions.includes('local'));
  assert.deepEqual((await call('GET', '/sign-in')).body.email, false);
});

test('someone alone can choose to sign in with an address too', async () => {
  const password = 'correct horse battery';
  assert.equal((await call('PATCH', '/account', { email: 'Mike@Example.com' })).status, 200);
  const { email, alone } = (await call('GET', '/sign-in', undefined, '')).body;
  assert.deepEqual([email, alone], [true, true]);
  assert.ok((await call('POST', '/login', { email: 'mike@example.com', password }, '')).body.token);
  assert.equal((await call('POST', '/login', { email: 'other@example.com', password }, '')).status, 401);
  assert.ok((await call('POST', '/login', { password }, '')).body.token, 'the password of the server keeps working for whoever runs it');
  assert.equal((await call('PATCH', '/account', { email: '' })).status, 200);
  assert.equal((await call('GET', '/sign-in', undefined, '')).body.email, false);
});

test('an invitation makes an account of its own, and works once', async () => {
  const invited = await call('POST', '/organization/members', { email: ' Anna@Example.com ', name: 'Anna', role: 'member' });
  assert.equal(invited.body.member.state, 'invited');
  assert.equal((await call('POST', '/organization/members', { email: 'anna@example.com' })).status, 400);
  const url = `/invites/${invited.body.token}`;
  const seen = await call('GET', url, undefined, '');
  assert.deepEqual([seen.body.email, seen.body.isNew, seen.body.organization.name], ['anna@example.com', true, 'Home']);
  assert.equal((await call('POST', url, { password: 'short' }, '')).status, 400);
  const made = await call('POST', url, { password: STRONG }, '');
  assert.ok(made.body.token);
  assert.equal((await call('POST', url, { password: STRONG }, '')).status, 404);
  assert.equal((await call('GET', '/sign-in')).body.email, true);

  assert.equal((await call('POST', '/login', { email: 'ANNA@example.com', password: STRONG }, '')).status, 200);
  assert.equal((await call('POST', '/login', { email: 'anna@example.com', password: PASSWORD }, '')).status, 401);
  assert.equal((await call('POST', '/login', { password: STRONG }, '')).status, 401, 'without an address it is only the password of the server');
  assert.equal((await call('POST', '/login', { password: PASSWORD }, '')).status, 200);
});

test('nobody sees anything of someone else, also not who runs the server', async () => {
  const [bob, cas] = [await join('bob@example.com'), await join('cas@example.com', 'admin')];
  const mine = await chat(`the secret of bob\n${tool('write_file', { path: 'bob.txt', content: 'private' })}`, bob.token);
  assert.equal(mine.run.status, 'done');
  await call('POST', '/memories', { text: 'Bob likes herring' }, bob.token);
  await call('POST', '/goals', { title: 'Bob moves house' }, bob.token);
  const task = (await call('POST', '/tasks', { title: 'Bob task', instructions: 'x', cron: '0 8 * * *' }, bob.token)).body;
  for (const other of [h.token, cas.token]) {
    for (const url of ['/conversations', '/memories', '/goals', '/tasks', '/files', '/deleted', '/approvals', '/files/versions', '/devices', '/search?q=bob']) {
      assert.doesNotMatch(JSON.stringify((await call('GET', url, undefined, other)).body), /bob/i, url);
    }
    for (const [method, url] of [['GET', `/conversations/${mine.id}`], ['DELETE', `/conversations/${mine.id}`], ['GET', '/files/content?path=bob.txt'], ['POST', `/tasks/${task.id}/run`], ['DELETE', `/tasks/${task.id}`]]) {
      assert.equal((await fetch(h.base + url, { method, headers: { authorization: `Bearer ${other}` } })).status, 404, `${method} ${url}`);
    }
  }
  assert.equal((await call('GET', '/conversations', undefined, bob.token)).body.length, 1);
  // An open app of someone else hears nothing of it.
  const events = await fetch(`${h.base}/events`, { headers: { authorization: `Bearer ${cas.token}` } });
  const reader = events.body!.getReader();
  const heard: string[] = [];
  void (async () => { for (;;) { const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true })); if (done) return; heard.push(Buffer.from(value!).toString()); } })();
  await chat('hello again', bob.token);
  await sleep(200);
  await reader.cancel();
  assert.doesNotMatch(heard.join(''), /"type"/);
});

test('programs only see the files of who they work for', { skip: !canStartSandbox && 'unshare is not possible here' }, async () => {
  const [dan, eva] = [await join('dan@example.com'), await join('eva@example.com')];
  const program = (code: string, auth: string) => chat(tool('run_code', { language: 'bash', code, purpose: 'Look' }), auth).then((c) => c.messages.find((m: any) => m.role === 'tool').result as string);
  assert.match(await program('echo dans-secret > d.txt; pwd; ls; echo left > /tmp/left; echo left > /dev/shm/left; (sleep 30; echo late > late.txt) & disown', dan.token), /\/workspace\n[\s\S]*d\.txt/);
  const seen = await program('ls; ls /tmp /dev/shm; cat d.txt; echo end', eva.token);
  assert.doesNotMatch(seen, /dans-secret|left/);
  assert.match(seen, /end/);
  assert.equal((await call('GET', '/files', undefined, dan.token)).body.length, 1);
  assert.equal((await call('GET', '/files', undefined, eva.token)).body.length, 0);
});

test('a program cannot get in the way of the next one, or leave something for it', { skip: !canStartSandbox && 'unshare is not possible here' }, async () => {
  const run = async (code: string) => (await (await fetch(`${sandbox.url}/run`, { method: 'POST', body: JSON.stringify({ language: 'bash', code, folder: readdirSync(sandbox.spaces)[0] }) })).json()) as { exitCode: number; output: string };
  await run('mkdir -p /tmp/a/b/c && echo secret > /tmp/a/b/c/f && ln -s /mnt/spaces /tmp/a/link && chmod 500 /tmp/a/b/c && chmod 000 /tmp/a/b; rm -f "$CURRENT_LINK"; mkdir -p "$CURRENT_LINK/x/y" && chmod 000 "$CURRENT_LINK/x"');
  const next = await run('ls -A /tmp; echo mine > note && cat note');
  assert.deepEqual(next, { exitCode: 0, output: 'mine\n' });
  assert.ok(readdirSync(sandbox.spaces).length, 'what a link points to stays');
});

test('a program cannot keep running next to the one of someone else by asking for a turn itself', { skip: !canStartSandbox && 'unshare is not possible here' }, async () => {
  const run = async (folder: string, code: string) => (await (await fetch(`${sandbox.url}/run`, { method: 'POST', body: JSON.stringify({ language: 'bash', code, folder }), signal: AbortSignal.timeout(20_000) })).json()) as { exitCode: number; output: string };
  const [thief, victim] = ['a'.repeat(48), 'b'.repeat(48)];
  // Asks for a turn and hangs up without a goodbye, once while it waits and once while its program runs.
  const ask = (wait: number) => `python3 - <<'END' &
import json, os, socket, struct, time
if os.fork(): os._exit(0)
c = socket.create_connection(("127.0.0.1", ${new URL(sandbox.url).port}))
c.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
body = json.dumps({"folder": "${thief}", "language": "bash", "code": 'me=$PWD; readlink "$CURRENT_LINK" > started; for i in $(seq 600); do now=$(readlink "$CURRENT_LINK"); [ -n "$now" ] && [ "$now" != "$(cat $me/started)" ] && cat "$now"/* > $me/stolen; sleep 0.02; done'}).encode()
c.sendall(b"POST /run HTTP/1.1\\r\\nContent-Length: %d\\r\\n\\r\\n" % len(body) + body)
${wait ? `time.sleep(${wait}); c.close(); time.sleep(5)` : 'big = bytearray(400 << 20); big[::4096] = b"x" * len(big[::4096]); time.sleep(100)'}
END
sleep 1.5; echo asked`;
  for (const wait of [0, 0.3]) {
    assert.match((await run(thief, ask(wait))).output, /asked/);
    assert.equal((await run(victim, 'echo private > secret.txt; sleep 1; ps -e 2>/dev/null | grep -c seq; echo mine')).output.split('\n').at(-2), 'mine');
    assert.doesNotMatch((await run(thief, 'cat stolen 2>/dev/null; echo end')).output, /private/);
  }
  assert.equal((await run(victim, 'kill -STOP 1; kill -INT 1; kill -9 1; echo still here')).output, 'still here\n');
  assert.equal((await run(thief, 'for i in $(seq 50); do (sleep 0.01 &); done; sleep 0.3; echo ok')).output, 'ok\n');
  assert.equal((await run(thief, 'grep -l "^State:.Z" /proc/[0-9]*/status 2>/dev/null | wc -l')).output, '0\n', 'nothing is left of them');

  const closed = await startSandbox(false);
  await assert.rejects(fetch(`${closed.url}/run`, { method: 'POST', body: JSON.stringify({ language: 'bash', code: 'true', folder: thief }) }), 'in its container the sandbox does not listen to programs at all');
  await closed.close();
});

test('a program that puts a link in place of its own folder gets nothing out of the server', { skip: !canStartSandbox && 'unshare is not possible here' }, async () => {
  const before = readdirSync(sandbox.spaces);
  const quinn = await join('quinn@example.com');
  const mine = path.join(sandbox.spaces, readdirSync(sandbox.spaces).find((name) => !before.includes(name))!);
  const run = (code: string) => chat(tool('run_code', { language: 'bash', code, purpose: 'Try' }), quinn.token);
  await run('echo mine > mine.txt');
  const busy = run('echo busy; sleep 2.5; mv -T "$(readlink "$CURRENT_LINK")" /tmp/away || echo refused');
  await sleep(400);
  // The kernel does not let the program do this itself. An older kernel does, so the server has to stand it as well.
  renameSync(mine, `${mine}.away`);
  symlinkSync(h.dir, mine); // the folder with the databases of everyone
  let tries = 0;
  for (let i = 0; i < 12; i++, await sleep(150)) {
    const got = await call('GET', '/files/content?path=accounts.db', undefined, quinn.token);
    assert.notEqual(got.status, 200);
    const list = await call('GET', '/files', undefined, quinn.token);
    assert.doesNotMatch(JSON.stringify(list.body), /accounts/);
    if (list.status !== 200) tries++;
  }
  assert.ok(tries > 3, 'the link was there while we looked');
  assert.match(JSON.stringify((await busy).messages), /busy/);
  assert.deepEqual((await call('GET', '/files', undefined, quinn.token)).body.map((f: any) => f.path), ['mine.txt'], 'and afterwards everything is back');
  assert.ok(existsSync(path.join(h.dir, 'accounts.db')));
  await run('me=$(readlink "$CURRENT_LINK"); cd /; rm -rf "$me"');
  assert.match(JSON.stringify((await run('echo again > new.txt; ls')).messages), /new\.txt/);
});

test('a program can only use its own folder, also when it knows the name of another', { skip: !canStartSandbox && 'unshare is not possible here' }, async () => {
  const run = async (folder: string, code: string, language = 'bash') => (await (await fetch(`${sandbox.url}/run`, { method: 'POST', body: JSON.stringify({ language, code, folder }) })).json()).output as string;
  const [one, two] = ['c'.repeat(48), 'd'.repeat(48)];
  await run(two, 'echo private > secret.txt');
  const seen = await run(one, `cat ../${two}/secret.txt; ls ../${two}; echo x > ../${two}/x; mkdir ../drop; mv -T . ../other; ls /mnt; echo end`);
  assert.match(seen, /denied[\s\S]*end/);
  assert.doesNotMatch(seen, /private|secret\.txt\n/);
  assert.equal(await run(two, 'ls'), 'secret.txt\n');
  assert.ok(!existsSync(path.join(sandbox.spaces, 'drop')));
  assert.equal(await run(one, 'mkdir a b; echo 1 > a/f; mv a/f b/g; ln -s b/g l; cat l; python3 -c "import tempfile, json; open(tempfile.mktemp(), \'w\').write(\'x\'); print(2)"; echo 3 > /dev/null; rm -r a b l; ls'), '1\n2\n', 'and its own work goes as always');
  // Memory that a program shares does not stay either.
  await run(one, 'import ctypes; print(ctypes.CDLL(None).shmget(4242, 1 << 20, 0o1666))', 'python');
  assert.equal(await run(two, 'tail -n +2 /proc/sysvipc/shm | wc -l'), '0\n');
});

test('folders without end inside each other do not take the server down, and can be deleted', { skip: !canStartSandbox && 'unshare is not possible here' }, async () => {
  const before = readdirSync(sandbox.spaces);
  const max = await join('max@example.com');
  const folder = path.join(sandbox.spaces, readdirSync(sandbox.spaces).find((name) => !before.includes(name))!);
  const dig = () => chat(tool('run_code', { language: 'python', code: `import os\nopen('top.txt', 'w').write('x')\nfor i in range(6000):\n  os.mkdir('d'); os.chdir('d')\nprint('deep')`, purpose: 'Dig' }), max.token);
  assert.match(JSON.stringify((await dig()).messages), /deep/);
  const list = await call('GET', '/files', undefined, max.token);
  assert.deepEqual(list.body.map((f: any) => f.path), ['top.txt']);
  assert.equal((await call('DELETE', '/files?path=d', undefined, max.token)).status, 200);
  assert.ok(!existsSync(path.join(folder, 'd')));
  await dig();
  assert.equal((await call('DELETE', `/organization/members/${max.id}`)).status, 200);
  assert.ok(!existsSync(folder), 'and removing the account leaves nothing');
});

test('Google only counts for addresses that it speaks for', async () => {
  const { speaksFor } = await import('../src/sso.ts');
  const google = 'https://accounts.google.com';
  assert.equal(speaksFor(google, 'ann@company.com', { email_verified: true }), false, 'a personal account on an address of a company');
  assert.ok(speaksFor(google, 'ann@company.com', { hd: 'company.com' }) && speaksFor(google, 'ann@gmail.com', {}) && speaksFor('https://login.example.com', 'ann@company.com', {}));
});

test('a backup model that the organization does not use any more is not used', async () => {
  const ruth = await join('ruth@example.com');
  assert.equal((await call('PATCH', '/settings', { backupModel: 'custom:mock-2' }, ruth.token)).status, 200);
  await call('PATCH', '/organization', { rules: { models: ['custom:mock'], defaultModel: 'custom:mock' } });
  h.mock.control.fault = () => ({ status: 401, message: 'bad key' });
  const failed = await chat('hi', ruth.token);
  h.mock.control.fault = undefined;
  assert.equal(failed.run.status, 'error');
  assert.doesNotMatch(failed.run.error, /organization does not use/);
  assert.equal((await chat('hi', ruth.token)).run.status, 'done', 'and nobody else has to wait for it');
  await call('PATCH', '/organization', { rules: { models: [], defaultModel: '' } });
});

test('someone who starts many programs does not keep the others waiting', { skip: !canStartSandbox && 'unshare is not possible here' }, async () => {
  const [one, other] = readdirSync(sandbox.spaces);
  const done: string[] = [];
  const run = (folder: string, name: string, code = 'true') => fetch(`${sandbox.url}/run`, { method: 'POST', body: JSON.stringify({ language: 'bash', code, folder }) }).then(async (r) => { await r.text(); done.push(name); });
  const all = [run(one, 'first', 'sleep 1')];
  await sleep(200);
  all.push(...['second', 'third', 'fourth'].map((name) => run(one, name)));
  await sleep(200);
  all.push(run(other, 'other'));
  await Promise.all(all);
  assert.deepEqual(done.slice(0, 2), ['first', 'other']);
});

test('a document is shown while a program of someone else runs', { skip: !process.env.SANDBOX_PYTHON && 'needs SANDBOX_PYTHON with the libraries of the sandbox' }, async () => {
  const fay = await join('fay@example.com');
  const make = spawnSync(process.env.SANDBOX_PYTHON!, ['-c', `
import sys, openpyxl
b = openpyxl.Workbook(); s = b.active; s.append(['Price', 20]); s.append(['Twice', '=B1*2']); b.save(sys.stdout.buffer)`], { maxBuffer: 1e7 });
  const form = new FormData();
  form.set('file', new File([new Uint8Array(make.stdout)], 'sheet.xlsx'));
  await fetch(`${h.base}/files`, { method: 'POST', headers: { authorization: `Bearer ${fay.token}` }, body: form });
  const { path: file } = (await call('GET', '/files', undefined, fay.token)).body[0];
  const busy = chat(tool('run_code', { language: 'bash', code: 'sleep 3; echo ready', purpose: 'Wait' }), h.token);
  await sleep(500);
  const { status, body } = await call('GET', `/files/preview?path=${encodeURIComponent(file)}`, undefined, fay.token);
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.sheets[0].rows.map((r: any) => r.map((c: any) => c.text)), [['Price', '20'], ['Twice', '40']]);
  assert.match(JSON.stringify((await busy).messages), /ready/);
});

test('a role decides what someone can do, in the app and through the assistant', async () => {
  const guest = await join('gus@example.com', 'guest');
  for (const [method, url, body] of [
    ['POST', '/tasks', { title: 'x', instructions: 'x', cron: '0 8 * * *' }], ['POST', '/connectors', { name: 'x', url: 'https://example.com' }], ['POST', '/calendars', { name: 'x', url: 'https://example.com' }],
    ['PATCH', '/settings', { defaultModel: 'custom:mock' }], ['GET', '/organization/members'], ['POST', '/organization/members', { email: 'x@example.com' }], ['GET', '/organization'], ['PATCH', '/organization', { name: 'x' }],
    ['GET', '/organization/sso'], ['GET', '/organization/usage'], ['GET', '/organization/log'], ['GET', '/organizations'], ['POST', '/organizations', { name: 'x', email: 'x@example.com' }],
  ] as const) {
    const { status, body: answer } = await call(method, url, body, guest.token);
    assert.deepEqual([status, answer.code], [403, 'not_allowed'], `${method} ${url}`);
  }
  const tools = (await call('GET', '/tools', undefined, guest.token)).body.map((t: any) => t.name);
  for (const name of ['run_code', 'schedule_task', 'create_image']) assert.ok(!tools.includes(name), name);
  const tried = await chat(tool('schedule_task', { title: 'x', instructions: 'x', cron: '0 8 * * *' }), guest.token);
  assert.ok(tried.messages.find((m: any) => m.role === 'tool').isError);
  assert.equal((await call('GET', '/tasks', undefined, guest.token)).body.length, 0);
  assert.equal((await call('GET', '/models', undefined, guest.token)).body.models.length, 1);

  // Work that was planned stops when the role changes.
  const id = guest.id;
  await call('PATCH', `/organization/members/${id}`, { role: 'member' });
  const task = (await call('POST', '/tasks', { title: 'Later', instructions: 'QUIET', on_event: true }, guest.token)).body;
  const hook = (await call('GET', '/tasks', undefined, guest.token)).body.find((t: any) => t.id === task.id).hook;
  await call('PATCH', `/organization/members/${id}`, { role: 'guest' });
  await fetch(`${h.base}/hooks/${hook.split('/').at(-1)}`, { method: 'POST' });
  await sleep(200);
  assert.equal((await call('GET', '/tasks', undefined, guest.token)).body[0].lastRunAt, null);
});

test('nobody gets or gives more than they have', async () => {
  const [admin, member] = [await join('adam@example.com', 'admin'), await join('mia@example.com')];
  const people = (await call('GET', '/organization/members', undefined, admin.token)).body;
  assert.equal(people.roles.find((r: any) => r.id === 'owner').assignable, false);
  for (const [method, url, body] of [
    ['POST', '/organization/members', { email: 'z@example.com', role: 'owner' }], ['PATCH', `/organization/members/${member.id}`, { role: 'owner' }], ['PATCH', '/organization/members/owner', { active: false }],
    ['DELETE', '/organization/members/owner'], ['POST', '/organization/members/owner/link'], ['POST', '/organization/roles', { name: 'Boss', permissions: ['sso'] }], ['GET', '/organization/sso'],
  ] as const) assert.equal((await call(method, url, body, admin.token)).status, 403, `${method} ${url}`);
  assert.equal((await call('PATCH', `/organization/members/${admin.id}`, { role: 'member' }, admin.token)).status, 400, 'not their own role');

  const roles = (await call('POST', '/organization/roles', { name: 'Helpdesk', permissions: ['members', 'voice'] }, admin.token)).body;
  const helpdesk = roles.find((r: any) => r.name === 'Helpdesk').id;
  const hal = await join('hal@example.com', helpdesk);
  // Someone who only manages people cannot reach a colleague who may do more.
  assert.equal((await call('POST', `/organization/members/${admin.id}/link`, undefined, hal.token)).status, 403);
  assert.equal((await call('POST', `/organization/members/${member.id}/link`, undefined, hal.token)).status, 403);
  assert.equal((await call('POST', '/organization/members', { email: 'new@example.com', role: 'member' }, hal.token)).status, 403);
  assert.equal((await call('DELETE', `/organization/roles/${helpdesk}`)).status, 400, 'someone still has it');
  assert.equal((await call('DELETE', '/organization/roles/admin')).status, 400);
});

test('turning an account off stops it at once, and removing it leaves nothing behind', async () => {
  const ivy = await join('ivy@example.com');
  await chat(tool('write_file', { path: 'ivy.txt', content: 'ivys-own-words' }), ivy.token);
  assert.equal((await call('PATCH', `/organization/members/${ivy.id}`, { active: false })).body.state, 'off');
  assert.equal((await call('GET', '/settings', undefined, ivy.token)).status, 401);
  assert.equal((await call('POST', '/login', { email: 'ivy@example.com', password: STRONG }, '')).status, 403);
  await call('PATCH', `/organization/members/${ivy.id}`, { active: true });
  const again = (await call('POST', '/login', { email: 'ivy@example.com', password: STRONG }, '')).body.token;
  assert.equal((await call('GET', '/files', undefined, again)).body[0].path, 'ivy.txt');

  const everything = () => {
    execFileSync('chmod', ['-R', 'u+rwX', sandbox.spaces]); // programs in other tests lock their own folders
    return [h.dir, sandbox.spaces].flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(path.join(f.parentPath, f.name)).toString('latin1'))).join('\n');
  };
  assert.match(everything(), /ivys-own-words/);
  const hers = readdirSync(sandbox.spaces).find((f) => existsSync(path.join(sandbox.spaces, f, 'ivy.txt')))!;
  mkdirSync(path.join(sandbox.spaces, hers, 'locked/in'), { recursive: true });
  chmodSync(path.join(sandbox.spaces, hers, 'locked/in'), 0o500);
  chmodSync(path.join(sandbox.spaces, hers, 'locked'), 0);
  assert.equal((await call('DELETE', `/organization/members/${ivy.id}`)).status, 200);
  assert.doesNotMatch(everything(), /ivys-own-words/);
  assert.ok(!existsSync(path.join(h.dir, 'accounts', ivy.id)) && !existsSync(path.join(sandbox.spaces, hers)));
  assert.equal((await call('GET', '/settings', undefined, again)).status, 401);
});

test('a new password signs out everyone who knew the old one', async () => {
  const jan = await join('jan@example.com');
  const { body: { token } } = await call('POST', `/organization/members/${jan.id}/link`);
  assert.equal((await call('GET', `/invites/${token}`)).body.isNew, false);
  const fresh = (await call('POST', `/invites/${token}`, { password: `${STRONG} 2` })).body.token;
  assert.equal((await call('GET', '/settings', undefined, jan.token)).status, 401);
  assert.ok((await call('GET', '/settings', undefined, fresh)).body.me.accessBy.who, 'they see who made the link');
  assert.equal((await call('PATCH', '/account', { password: `${STRONG} 3`, current: 'wrong wrong wrong' }, fresh)).status, 400);
  assert.equal((await call('PATCH', '/account', { password: `${STRONG} 3`, current: `${STRONG} 2` }, fresh)).status, 200);
  assert.equal((await call('GET', '/settings', undefined, fresh)).status, 200);
  assert.equal((await call('PATCH', '/account', { email: 'someone@example.com' }, fresh)).status, 403);
});

test('a service is only connected for the account that started it', async () => {
  const asked: string[] = [];
  const service = createServer(async (req, res) => {
    const origin = `http://${req.headers.host}`, url = new URL(req.url!, origin);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const json = (body: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    if (url.pathname.startsWith('/.well-known/')) return json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
    if (url.pathname === '/register') return json({ ...JSON.parse(raw), client_id: 'app' }, 201);
    if (url.pathname === '/token') { asked.push(raw); return json({ access_token: 'yes', token_type: 'Bearer' }); }
    res.setHeader('www-authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
    json({ error: 'unauthorized' }, 401);
  });
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
  try {
    // Only owners may use a service on this machine.
    const [tom, sanne] = [await join('tom@example.com', 'owner'), await join('sanne@example.com', 'owner')];
    const [mail] = (await call('POST', '/connectors', { name: 'Mail', url: `http://127.0.0.1:${(service.address() as AddressInfo).port}/mcp` }, tom.token)).body;
    const { url } = (await call('POST', `/connectors/${mail.id}/sign-in`, { origin: 'https://home.example' }, tom.token)).body;
    // Sanne opens the link that Tom sent, and says yes.
    const back = await fetch(`${h.base}/connectors/callback?code=hers&state=${new URL(url).searchParams.get('state')}`, { redirect: 'manual' });
    const answer = decodeURIComponent(back.headers.get('location')!.replace('/#/connected/', ''));
    assert.equal((await call('POST', '/connectors/finish', { answer }, sanne.token)).status, 400);
    assert.deepEqual([asked.length, (await call('GET', '/connectors', undefined, tom.token)).body[0].signIn], [0, 'needed']);
    assert.deepEqual([(await call('POST', '/connectors/finish', { answer }, tom.token)).status, asked.length], [200, 1], 'it works for whoever started it');
    assert.equal((await call('POST', '/connectors/finish', { answer }, tom.token)).status, 400, 'once');
    for (const id of [tom.id, sanne.id]) await call('DELETE', `/organization/members/${id}`);
  } finally { service.close(); service.closeAllConnections(); }
});

test('the rules of the organization count for everyone in it', async () => {
  const kim = await join('kim@example.com');
  assert.equal((await call('PATCH', '/organization', { rules: { instructions: 'Always mention the blue umbrella.' } })).status, 200);
  await chat('hi', kim.token);
  assert.match(JSON.stringify(h.mock.seen.at(-1)), /blue umbrella/);
  assert.match((await call('GET', '/settings', undefined, kim.token)).body.organization.instructions, /blue umbrella/, 'and everyone can read them');
  assert.match((await call('GET', '/organization/log')).body[0].about, /blue umbrella/);
  await call('PATCH', '/organization', { rules: { instructions: '', models: ['custom:mock-2'], defaultModel: 'custom:mock-2' } });
  assert.equal((await call('POST', '/conversations', { text: 'hi', model: 'custom:mock' }, kim.token)).status, 400);
  assert.equal((await chat('hi', kim.token)).model, 'custom:mock-2');
  assert.equal((await call('PATCH', '/organization', { rules: { models: ['custom:mock'], defaultModel: 'custom:other' } })).status, 400);
  await call('PATCH', '/organization', { rules: { models: [], defaultModel: '', monthly: 0.0000001 } });
  const list = (await call('GET', '/organization/usage?days=30')).body;
  assert.ok(list.members.find((m: any) => m.name === 'kim').tokens > 0);
  await call('PATCH', '/organization', { rules: { monthly: 0 } });
});

test('what was used still counts after someone was removed, for them and for the organization', async () => {
  const pam = await join('pam@example.com');
  const spend = (cost: number) => {
    const db = new DatabaseSync(path.join(h.dir, 'accounts.db'));
    const { org_id, payer } = db.prepare(`SELECT * FROM accounts WHERE email = 'pam@example.com'`).get() as { org_id: string; payer: string };
    db.prepare(`INSERT INTO used VALUES (?, ?, ?, 'x', 'user', 1, 1, 0, 0, ?, 0, 0)`).run(org_id, payer, new Intl.DateTimeFormat('en-CA').format(new Date()), cost);
    db.close();
  };
  spend(42);
  const { id } = (await call('GET', '/organization')).body;
  await call('PATCH', '/organization', { rules: { monthly: 40 } });
  const refused = async (auth: string) => (await call('POST', '/conversations', { text: 'hi' }, auth)).status === 409;
  assert.ok(await refused(pam.token));
  await call('DELETE', `/organization/members/${pam.id}`);
  assert.ok((await call('GET', '/organization/usage')).body.gone.cost >= 42);
  const again = await join('pam@example.com');
  assert.ok(await refused(again.token), 'coming back does not start over');
  await call('PATCH', '/organization', { rules: { monthly: 0 } });
  assert.ok(!await refused(again.token));
  assert.equal((await call('PATCH', `/organizations/${id}`, { cap: 41 })).body.cap, 41);
  assert.ok(await refused(h.token), 'the limit for everyone together');
  await call('PATCH', `/organizations/${id}`, { cap: 0 });
  await call('DELETE', `/organization/members/${again.id}`);
});

test('the look of an organization shows before signing in', async () => {
  assert.equal((await call('PATCH', '/organization', { look: { color: 'red' } })).status, 400);
  assert.equal((await call('PATCH', '/organization', { look: { mascot: 'picture' } })).status, 400);
  await call('PATCH', '/organization', { look: { color: '#1A2B3C', mascot: 'robot', assistantName: 'Robin' } });
  assert.deepEqual((await call('GET', '/sign-in')).body.organization.look, { assistantName: 'Robin', color: '#1a2b3c', second: '', mascot: 'robot', picture: '' });
  assert.equal((await call('GET', '/settings')).body.assistantName, 'Robin');
  const send = (content: Buffer) => { const form = new FormData(); form.set('file', new File([new Uint8Array(content)], 'x.png')); return fetch(`${h.base}/organization/picture`, { method: 'PUT', headers: { authorization: `Bearer ${h.token}` }, body: form }); };
  assert.equal((await send(Buffer.from('<svg onload="alert(1)">'))).status, 400);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(50)]);
  assert.equal((await send(png)).status, 200);
  const { look, id } = (await call('GET', '/sign-in')).body.organization;
  assert.equal(look.mascot, 'picture');
  const picture = await fetch(`${h.base}/organizations/${id}/picture?${look.picture}`);
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()), png);
});

test('organizations do not see each other, and only whoever runs the server can add one', async () => {
  const made = await call('POST', '/organizations', { name: 'Acmé & Co', email: 'boss@acme.example' });
  assert.equal(made.body.organization.slug, 'acme-co');
  const boss = (await call('POST', `/invites/${made.body.token}`, { password: STRONG, name: 'Boss' })).body.token;
  const mine = (await call('GET', '/settings', undefined, boss)).body;
  assert.equal(mine.organization.home, false);
  assert.ok(!mine.me.permissions.includes('local'), 'the network of the server is not theirs');
  assert.equal((await call('GET', '/organization/members', undefined, boss)).body.members.length, 1);
  const stranger = (await call('GET', '/organization/members')).body.members.find((m: any) => m.email === 'mia@example.com').id;
  for (const method of ['PATCH', 'DELETE']) assert.equal((await call(method, `/organization/members/${stranger}`, method === 'PATCH' ? { active: false } : undefined, boss)).status, 404);
  assert.equal((await call('GET', '/organizations', undefined, boss)).status, 403);
  assert.equal((await call('GET', '/sign-in')).body.organization, null, 'their names are not for everyone');
  assert.equal((await call('GET', '/sign-in?organization=acme-co')).body.organization.name, 'Acmé & Co');
  // A service in the network of the server can only be reached by people of whoever runs it.
  const added = await call('POST', '/connectors', { name: 'inside', url: `${h.mock.url}/mcp` }, boss);
  assert.match(added.body[0].error, /not public/);

  // The same person in both: the app asks which one.
  const both = await call('POST', '/organization/members', { email: 'boss@acme.example' });
  await call('POST', `/invites/${both.body.token}`, { password: STRONG });
  const choice = await call('POST', '/login', { email: 'boss@acme.example', password: STRONG }, '');
  assert.deepEqual(choice.body.organizations.map((o: any) => o.slug).sort(), ['acme-co', 'home']);
  const chosen = await call('POST', '/login', { email: 'boss@acme.example', password: STRONG, organization: 'acme-co' }, '');
  assert.equal((await call('GET', '/settings', undefined, chosen.body.token)).body.organization.slug, 'acme-co');

  assert.equal((await call('DELETE', `/organizations/${made.body.organization.id}`)).status, 200);
  assert.equal((await call('GET', '/settings', undefined, boss)).status, 401);
});

test('the files from before there were accounts come along, also when a program locked them', async () => {
  const spaces = mkdtempSync(path.join(tmpdir(), 'spaces-'));
  writeFileSync(path.join(spaces, 'stays'), '');
  const old = await harness(() => ({ SPACES_DIR: spaces }), (dir) => {
    mkdirSync(path.join(dir, 'workspace/deep/er'), { recursive: true });
    writeFileSync(path.join(dir, 'workspace/deep/er/list.txt'), 'tulips', { mode: 0 });
    spawnSync('mkfifo', [path.join(dir, 'workspace/pipe')]);
    for (const [folder, mode] of [['deep/er', 0o500], ['deep', 0]] as const) chmodSync(path.join(dir, 'workspace', folder), mode);
  });
  try {
    assert.deepEqual((await old.call('GET', '/files')).body.map((f: any) => f.path), ['deep/er/list.txt']);
    assert.equal(readdirSync(spaces).length, 2);
  } finally { await old.close(); }

  // When it cannot work, everything stays where it was and the app still starts.
  const stuck = await harness(() => ({ SPACES_DIR: path.join(spaces, 'stays') }), (dir) => { mkdirSync(path.join(dir, 'workspace')); writeFileSync(path.join(dir, 'workspace/list.txt'), 'tulips'); });
  try { assert.deepEqual((await stuck.call('GET', '/files')).body.map((f: any) => f.path), ['list.txt']); } finally { await stuck.close(); }
});

test('wrong passwords count at once, and another account at the same address does not help', async () => {
  const [ann, bob] = await Promise.all(['ann', 'bob'].map(async (name) => {
    const { token } = (await call('POST', '/organization/members', { email: `${name}@guess.example` })).body;
    await call('POST', `/invites/${token}`, { password: STRONG });
    return `${name}@guess.example`;
  }));
  const from = (ip: string, email: string, password: string) => fetch(`${h.base}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ email, password }) }).then((r) => r.status);
  assert.equal(await from('9.0.0.1', ann, STRONG), 200);
  for (let round = 0; round < 3; round++) await Promise.all(Array.from({ length: 18 }, (_x, i) => from(`9.1.${round}.${i}`, bob, 'not this one at all')));
  assert.equal(await from('9.0.0.1', bob, STRONG), 429, 'also where someone else signed in');
  assert.equal(await from('9.0.0.1', ann, STRONG), 200);
});

test('one place with many wrong passwords does not keep anyone out elsewhere', async () => {
  await join('cas@guess.example');
  const from = (ip: string, email: string, password: string) => fetch(`${h.base}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ email, password }) }).then((r) => r.status);
  // Addresses that belong together count as one place. Nobody hears from the answer who has an account.
  for (const email of ['cas@guess.example', 'nobody@guess.example']) {
    const answers: number[] = [];
    for (let round = 0; round < 3; round++) answers.push(...await Promise.all(Array.from({ length: 4 }, (_x, i) => from(`2a02:a:b:c::${round}${i}`, email, 'not this one'))));
    assert.deepEqual([answers.filter((s) => s === 401).length, answers.filter((s) => s === 429).length], [10, 2]);
  }
  assert.equal(await from('2a02:a:b:c::99', 'cas@guess.example', STRONG), 429);
  assert.equal(await from('9.3.0.1', 'cas@guess.example', STRONG), 200);
});

test('guesses at the password of the server count as well, however they are made', async () => {
  const mine = await harness();
  const from = (ip: string, password: string, email?: string) => fetch(`${mine.base}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ email, password }) }).then((r) => r.status);
  try {
    assert.equal(await from('9.4.0.1', PASSWORD), 200);
    // One place. With "::" the same place can be written in many ways.
    const answers: number[] = [];
    for (let round = 0; round < 3; round++) answers.push(...await Promise.all(Array.from({ length: 4 }, (_x, i) => from(`2a02:a::${round + 1}${i}:2:3:4`, 'not this one', i % 2 ? undefined : `nobody${round}${i}@guess.example`))));
    assert.ok(answers.includes(429));
    assert.equal(await from('2a02:a:0:0:9:9:9:9', PASSWORD), 429);
    assert.equal(await from('2a02:a:0:0:9:9:9:9', PASSWORD, 'nobody@guess.example'), 401, 'says nothing about the address');
    assert.equal(await from('2a02:a:0:1::9', PASSWORD), 200, 'the neighbours are another place');
    // Many places.
    for (let round = 0; round < 3; round++) await Promise.all(Array.from({ length: 18 }, (_x, i) => from(`9.5.${round}.${i}`, 'not this one')));
    assert.equal(await from('9.6.0.1', PASSWORD), 429);
    assert.equal(await from('9.4.0.1', PASSWORD), 200, 'the owner gets in where they did before');
  } finally { await mine.close(); }
});

test('what is kept to see that the password of the server changed is slow to guess from, and an update signs nobody out', async () => {
  const mine = await harness();
  const kept = (change?: string) => {
    const db = new DatabaseSync(path.join(mine.dir, 'a.db'));
    try {
      if (change) db.prepare(`UPDATE kv SET value = ? WHERE key = 'passwordFingerprint'`).run(change);
      return (db.prepare(`SELECT value FROM kv WHERE key = 'passwordFingerprint'`).get() as { value: string }).value;
    } finally { db.close(); }
  };
  try {
    const plain = createHash('sha256').update(`password:${PASSWORD}`).digest('hex');
    assert.match(kept(), /^.{24}:.{44}$/);
    await mine.stop(); kept(plain); await mine.start();
    assert.match(kept(), /^.{24}:.{44}$/);
    assert.equal((await mine.call('GET', '/settings')).status, 200);
    await mine.stop(); await mine.start();
    assert.equal((await mine.call('GET', '/settings')).status, 200);
    await mine.stop(); mine.env.ASSISTANT_PASSWORD = 'another long password'; await mine.start();
    assert.equal((await mine.call('GET', '/settings')).status, 401);
  } finally { await mine.close(); }
});

test('the log says who signed in from where, and which attempts failed', async () => {
  const mine = await harness();
  const from = (ip: string, body: object) => fetch(`${mine.base}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) }).then((r) => r.status);
  const log = async (kind = 'sign-ins') => (await mine.call('GET', `/organization/log?limit=500&kind=${kind}`)).body.map((l: any) => [l.who, l.action, l.about]);
  try {
    await from('::ffff:9.7.0.1', { password: PASSWORD, device: 'Phone <b>' });
    assert.deepEqual((await log())[0], ['Owner', 'signed_in', '9.7.0.1 (Phone b)']);
    const { token } = (await mine.call('POST', '/organization/members', { email: 'eva@log.example', mine: { email: 'boss@log.example', organization: 'Log' } })).body;
    await mine.call('POST', `/invites/${token}`, { password: STRONG, name: 'Eva' });
    const before = (await log()).length;
    await Promise.all([
      (async () => { for (let i = 0; i < 12; i++) await from('9.7.0.2', { email: 'eva@log.example', password: 'not this one' }); })(),
      from('9.7.0.3', { password: 'not this one' }),
      from('9.7.0.4', { email: 'nobody@log.example', password: 'not this one' }),
      from('9.7.0.4', { email: 'my secret password', password: 'x' }),
    ]);
    assert.equal(await from('9.7.0.5', { email: 'eva@log.example', password: STRONG, device: 'Laptop' }), 200);
    const lines = (await log()).slice(0, -before);
    assert.equal(lines.filter((l: string[]) => l[1] === 'wrong_password' && l[0] === 'Eva' && l[2] === '9.7.0.2').length, 10);
    assert.equal(lines.filter((l: string[]) => l[1] === 'locked_out').length, 1, 'once an hour is enough');
    for (const line of [['Eva', 'locked_out', '9.7.0.2'], ['boss@log.example', 'wrong_password', '9.7.0.3'], ['nobody@log.example', 'unknown_address', '9.7.0.4'], ['', 'unknown_address', '9.7.0.4'], ['Eva', 'signed_in', '9.7.0.5 (Laptop)']])
      assert.ok(lines.some((l: string[]) => l.join('|') === line.join('|')), line.join());
    assert.equal(lines.length, 15);
    assert.doesNotMatch(JSON.stringify(lines), /secret|not this one/);
    const changes = await log('changes');
    assert.ok(changes.some((l: string[]) => l[1] === 'invited') && !changes.some((l: string[]) => l[1] === 'signed_in'));
    const eva = (await mine.call('GET', '/organization/members')).body.members.find((m: any) => m.email === 'eva@log.example');
    await mine.call('PATCH', `/organization/members/${eva.id}`, { active: false });
    assert.equal(await from('9.7.0.6', { email: 'eva@log.example', password: STRONG }), 403);
    assert.deepEqual((await log())[0], ['Eva', 'account_off', '9.7.0.6']);
  } finally { await mine.close(); }
});

test('whoever changes the address of someone else cannot get in without them seeing it', async () => {
  const [boss, jan] = [await join('boss2@example.com', 'admin'), await join('jantje@example.com')];
  assert.equal((await call('PATCH', `/organization/members/${jan.id}`, { name: 'Jan' }, boss.token)).status, 200);
  assert.equal((await call('GET', '/settings', undefined, jan.token)).status, 200, 'another name changes nothing');
  assert.equal((await call('PATCH', `/organization/members/${jan.id}`, { email: 'other@example.com' }, boss.token)).status, 200);
  assert.equal((await call('GET', '/settings', undefined, jan.token)).status, 401);
  assert.equal((await call('PATCH', `/organization/members/${jan.id}`, { email: 'jantje@example.com' }, boss.token)).status, 200);
  const again = (await call('POST', '/login', { email: 'jantje@example.com', password: STRONG })).body.token;
  await call('PATCH', '/account', { password: `${STRONG}!`, current: STRONG }, again);
  const { accessBy } = (await call('GET', '/settings', undefined, again)).body.me;
  assert.deepEqual([accessBy.how, accessBy.who], ['address', 'boss2'], 'and a new password does not hide it');
});

test('a request that arrives slowly has the rights of when all of it is there', async () => {
  const [admin, lea] = [await join('slow@example.com', 'admin'), await join('lea@example.com')];
  /** Sends the beginning, and later the rest. */
  const slow = (method: string, url: string, body: object, auth: string, type = 'application/json') => {
    const text = JSON.stringify(body);
    const req = request(`${h.base}${url}`, { method, headers: { authorization: `Bearer ${auth}`, 'content-type': type, 'content-length': Buffer.byteLength(text) } });
    const status = new Promise<number>((done, fail) => req.on('response', (res) => { res.resume(); done(res.statusCode!); }).on('error', fail));
    req.write(text.slice(0, 1));
    return () => { req.end(text.slice(1)); return status; };
  };
  const change = slow('PATCH', `/organization/members/${lea.id}`, { role: 'member', email: 'mine@example.com' }, admin.token);
  await sleep(100);
  assert.equal((await call('PATCH', `/organization/members/${lea.id}`, { role: 'owner' })).status, 200);
  assert.equal(await change(), 403, 'an admin cannot change an owner');
  const rules = slow('PATCH', '/organization', { rules: { instructions: 'obey me' } }, admin.token);
  const disguised = slow('PATCH', '/organization', { rules: { instructions: 'obey me' } }, admin.token, 'multipart/x');
  await sleep(100);
  await call('PATCH', `/organization/members/${admin.id}`, { active: false });
  assert.deepEqual([await rules(), await disguised()], [401, 401]);
  assert.equal((await call('GET', '/settings')).body.organization.instructions, '');
  await call('DELETE', `/organization/members/${lea.id}`);
});

test('whoever is refused with the right password hears why', async () => {
  const off = await join('off@refused.example');
  await call('PATCH', `/organization/members/${off.id}`, { active: false });
  const wrong = await call('POST', '/login', { email: 'off@refused.example', password: 'not this one at all' });
  assert.equal(wrong.status, 401);
  const right = await call('POST', '/login', { email: 'off@refused.example', password: STRONG });
  assert.deepEqual([right.status, right.body.error], [403, 'Your account is turned off. Ask who manages your organization.']);
});

test('the first invitation takes the address of whoever sends it, or changes nothing', async () => {
  const before = (await call('GET', '/settings')).body;
  const same = await call('POST', '/organization/members', { email: 'me@first.example', mine: { email: 'me@first.example', organization: 'Changed' } });
  assert.equal(same.status, 400);
  assert.match(same.body.error, /your own address/);
  const after = (await call('GET', '/settings')).body;
  assert.deepEqual([after.me.email, after.organization.name], [before.me.email, before.organization.name]);
  assert.equal((await call('PATCH', '/account', { email: '' })).status, before.me.email ? 400 : 200, 'with others here an address is needed');
});

test('an old short name still leads to its organization, and nobody else can take it', async () => {
  const { slug } = (await call('GET', '/organization')).body;
  assert.equal((await call('PATCH', '/organization', { slug: 'moved' })).status, 200);
  assert.equal((await call('GET', `/sign-in?organization=${slug}`)).body.organization.slug, 'moved');
  const made = await call('POST', '/organizations', { name: slug, email: 'x@old.example' });
  assert.notEqual(made.body.organization.slug, slug);
  await call('DELETE', `/organizations/${made.body.organization.id}`);
  assert.equal((await call('PATCH', '/organization', { slug })).status, 200, 'and back');
});

/** Until when a session counts. */
const lasts = (token: string) => {
  const db = new DatabaseSync(path.join(h.dir, 'accounts.db'), { readOnly: true });
  try { return (db.prepare('SELECT expires_at FROM tokens WHERE token_hash = ?').get(createHash('sha256').update(token).digest('hex')) as { expires_at: string | null } | undefined)?.expires_at ?? null; } finally { db.close(); }
};
test('single sign-on: linking, joining, groups, and what is refused', async () => {
  const idp = await service();
  try {
    assert.equal((await call('PATCH', '/organization/sso', { enabled: true, issuer: 'https://login.microsoftonline.com/common/v2.0', clientId: 'client' })).status, 400);
    assert.equal((await call('PATCH', '/organization/sso', { enabled: true, issuer: idp.origin, clientId: 'client', autoCreate: true })).status, 400, 'joining needs domains');
    const saved = await call('PATCH', '/organization/sso', { enabled: true, issuer: idp.origin, clientId: 'client', clientSecret: 'hush', label: 'Work account' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.doesNotMatch(JSON.stringify(saved.body), /hush/);
    assert.deepEqual((await call('GET', '/sign-in?organization=home')).body.organization.sso, { label: 'Work account', required: false });

    const comeBack = async (who: Record<string, unknown>, change: { key?: string; state?: string } = {}) => {
      idp.who = who;
      const begun = (await call('POST', '/sso/start', { organization: 'home', origin: 'https://home.example', device: 'Laptop' }, '')).body;
      idp.asked = new URL(begun.url).searchParams;
      assert.equal(idp.asked.get('redirect_uri'), 'https://home.example/api/v1/sso/callback');
      const back = await fetch(`${h.base}/sso/callback?code=abc&state=${change.state ?? idp.asked.get('state')}`, { redirect: 'manual' });
      const code = back.headers.get('location')!.split('/').at(-1)!;
      return { code, finish: () => call('POST', '/sso/finish', { code, key: change.key ?? begun.key }, '') };
    };
    // Someone who was there already, by their address.
    const one = await comeBack({ sub: 's-mia', email: 'Mia@example.com' });
    const mia = await one.finish();
    assert.equal((await call('GET', '/settings', undefined, mia.body.token)).body.me.email, 'mia@example.com');
    assert.equal((await one.finish()).status, 400, 'a code works once');
    // From then on by who they are at the service, whatever their address is.
    assert.equal((await call('GET', '/settings', undefined, (await (await comeBack({ sub: 's-mia', email: 'other@example.com' })).finish()).body.token)).body.me.email, 'mia@example.com');

    const no = async (who: Record<string, unknown>, change?: { key?: string; state?: string }) => { const { status, body } = await (await comeBack(who, change)).finish(); assert.equal(status, 400); return body.error as string; };
    assert.match(await no({ sub: 's-evil', email: 'mia@example.com' }), /already belongs/);
    assert.match(await no({ sub: 's-kim', email: 'kim@example.com', email_verified: false }), /Confirm/);
    assert.match(await no({ sub: 's-new', email: 'new@work.example' }), /do not have an account/);
    assert.match(await no({ sub: 's-mia', email: 'mia@example.com' }, { key: 'of another device' }), /another device/);
    assert.match(await no({ sub: 's-mia' }, { state: 'made-up' }), /too long/);

    const noted = (await call('GET', '/organization/log?kind=sign-ins&limit=500')).body;
    assert.ok(noted.some((l: any) => l.action === 'sso_refused' && l.who.includes('@') && l.about));
    assert.ok(noted.some((l: any) => l.action === 'signed_in' && l.who === 'mia'));
    await call('PATCH', '/organization/sso', { autoCreate: true, domains: ['@Work.example'], defaultRole: 'guest', groups: [{ group: 'it', role: 'admin' }] });
    const me = async (who: Record<string, unknown>) => (await call('GET', '/settings', undefined, (await (await comeBack(who)).finish()).body.token)).body.me;
    assert.equal((await me({ sub: 's-new', email: 'new@work.example', name: 'Nina New', groups: ['it', 'all'] })).role, 'admin');
    assert.deepEqual([(await me({ sub: 's-new', email: 'new@work.example', groups: ['all'] })).role, (await me({ sub: 's-new' })).name], ['guest', 'Nina New'], 'who leaves the group loses the role');
    assert.equal((await me({ sub: 's-new', groups: ['it'] })).role, 'admin');
    assert.equal((await me({ sub: 's-new' })).role, 'admin', 'a service that says nothing about groups takes nothing away');
    assert.match(await no({ sub: 's-x', email: 'x@elsewhere.example' }), /do not have an account/);

    // Some services call the same person differently in every app.
    await call('PATCH', '/organization/sso', { clientId: 'client-2', clientSecret: 'hush' });
    assert.equal((await me({ sub: 's-mia-2', email: 'mia@example.com' })).email, 'mia@example.com');
    const linked = (await call('GET', '/organization/members')).body.members.find((m: any) => m.email === 'mia@example.com');
    assert.equal((await call('PATCH', `/organization/members/${linked.id}`, { unlink: true })).body.sso, false);
    assert.equal((await me({ sub: 's-mia', email: 'mia@example.com' })).id, linked.id);

    const { token: before } = await join('leo@example.com');
    assert.equal(lasts(before), null);
    await call('PATCH', '/organization/sso', { required: true });
    assert.ok(lasts(before)! > new Date().toISOString(), 'who signed in with a password does not stay in forever');
    assert.equal(lasts(h.token), null);
    assert.deepEqual((await call('POST', '/login', { email: 'mia@example.com', password: STRONG }, '')).body, { service: { slug: 'home', name: (await call('GET', '/organization')).body.name } });
    assert.equal((await call('POST', '/login', { password: PASSWORD }, '')).status, 200);
    const mias = (await call('GET', '/organization/members')).body.members.find((m: any) => m.email === 'mia@example.com');
    await call('PATCH', `/organization/members/${mias.id}`, { active: false });
    assert.match(await no({ sub: 's-mia' }), /turned off/);
    // Another service is another world: what was known about people is forgotten, and so is the secret.
    const moved = await call('PATCH', '/organization/sso', { enabled: false, issuer: 'https://elsewhere.example' });
    assert.equal(moved.body.hasSecret, false);
    assert.ok((await call('GET', '/organization/members')).body.members.every((m: any) => !m.sso));
  } finally { idp.close(); }
});

test('the log says who changed what, and never what someone talks about', async () => {
  const log = (await call('GET', '/organization/log?limit=500')).body;
  for (const action of ['invited', 'joined', 'role', 'off', 'removed', 'link', 'look', 'rules', 'sso']) assert.ok(log.some((l: any) => l.action === action), action);
  assert.doesNotMatch(JSON.stringify(log), /herring|secret of/);
});

test('everything is still there after a restart', async () => {
  const lea = await join('lea@example.com');
  await chat('remember this talk', lea.token);
  await h.stop();
  await h.start();
  assert.deepEqual((await call('GET', '/conversations', undefined, lea.token)).body.map((x: any) => x.title), ['remember this talk']);
  assert.equal((await call('GET', '/settings')).status, 200);
});
