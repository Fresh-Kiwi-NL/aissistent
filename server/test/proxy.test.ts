import assert from 'node:assert/strict';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { after, test } from 'node:test';

/** Sends back exactly what the path asks for, which a normal server would not allow. */
const site = net.createServer((socket) => {
  socket.on('error', () => {});
  socket.once('data', (d) => {
    if (String(d).includes('/bad')) socket.end('HTTP/1.1 099 Odd\r\nContent-Length: 2\r\n\r\nhi');
    else if (String(d).includes('/short')) socket.end('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhi');
    else socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi');
  });
});
await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
const probe = net.createServer().listen(0);
const port = (probe.address() as AddressInfo).port;
await new Promise((r) => probe.close(r));
Object.assign(process.env, { BROWSER_LOCAL_HOSTS: '127.0.0.1', BROWSER_PROXY_PORT: String(port) });
const { proxyLogin, startBrowserProxy } = await import('../src/browser-proxy.ts');
startBrowserProxy();
after(() => { site.close(); setImmediate(() => process.exit()); });

const get = (path: string, { username, password } = proxyLogin(true)) => new Promise<string>((resolve) => {
  const req = http.request({
    host: '127.0.0.1', port, path: `http://127.0.0.1:${(site.address() as AddressInfo).port}${path}`,
    headers: { 'proxy-authorization': `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` },
  }, (res) => { let n = 0; res.on('data', (d) => { n += d.length; }); res.on('error', () => {}); res.on('close', () => resolve(`${res.statusCode} ${n} ${res.complete}`)); });
  req.on('error', () => resolve('error'));
  req.end();
});

test('strange answers of a website do not bring the proxy down', async () => {
  assert.equal(await get('/ok'), '200 2 true');
  assert.match(await get('/bad'), /^502/);
  assert.equal(await get('/short'), '200 2 false', 'a broken download ends instead of hanging');
  assert.equal(await get('/ok'), '200 2 true');
});
test('the proxy is only for the browser', async () => assert.match(await get('/ok', { username: 'x', password: 'y' }), /^407/));
test('the exceptions in the network of the server are only for who may use that', async () => assert.match(await get('/ok', proxyLogin(false)), /^403/));
