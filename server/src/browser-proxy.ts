import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net, { isIP } from 'node:net';
import { pipeline } from 'node:stream';
import { config } from './config.ts';
import { isPublicAddress, publicLookup } from './web.ts';

/**
 * The browser runs in a container without internet access. This proxy is its only way out, and it only
 * connects to public addresses, so a web page can never reach your own network through the browser.
 */
const password = randomBytes(24).toString('hex');
/** The proxy cannot see who a page is opened for. So whoever may use services in the network of the server gets a login of their own, and only that one reaches the exceptions in BROWSER_LOCAL_HOSTS. */
export const proxyLogin = (local: boolean) => ({ username: local ? 'network' : 'browser', password });
const expected = [true, false].map((local) => { const login = proxyLogin(local); return { local, header: Buffer.from(`Basic ${Buffer.from(`${login.username}:${login.password}`).toString('base64')}`) }; });
const PORTS = new Set([80, 443, 8080, 8443]);

function loginOf(header: string | undefined) {
  const given = Buffer.from(header ?? '');
  return expected.find((login) => given.length === login.header.length && timingSafeEqual(given, login.header));
}
/** How to connect to an address, or nothing when it is off limits. */
function route(hostname: string, port: number, local: boolean) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (local && config.browserLocalHosts.includes(host)) return { host, port };
  if (!PORTS.has(port) || (isIP(host) && !isPublicAddress(host))) return undefined;
  return { host, port, lookup: publicLookup };
}

export function startBrowserProxy() {
  const server = http.createServer((req, res) => {
    const login = loginOf(req.headers['proxy-authorization']);
    if (!login) return void res.writeHead(407, { 'proxy-authenticate': 'Basic realm="browser"' }).end();
    const url = URL.canParse(req.url ?? '') ? new URL(req.url!) : undefined;
    const target = url?.protocol === 'http:' && route(url.hostname, Number(url.port || 80), login.local);
    if (!target) return void res.writeHead(403).end('This address is not public, so the browser may not open it.');
    const { 'proxy-authorization': _a, 'proxy-connection': _b, ...headers } = req.headers;
    const out = http.request({ ...target, method: req.method, path: url!.pathname + url!.search, headers }, (answer) => {
      // A website decides what comes back, so nothing here may be trusted to be valid.
      try { res.writeHead(answer.statusCode!, answer.headers); } catch {
        answer.destroy();
        return void res.writeHead(502).end('The website sent an answer that is not valid.');
      }
      pipeline(answer, res, () => {});
    });
    out.on('error', (e) => { if (res.headersSent) res.destroy(); else res.writeHead(502).end(e.message); });
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  server.on('connect', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const login = loginOf(req.headers['proxy-authorization']);
    if (!login) {
      return socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="browser"\r\nContent-Length: 0\r\n\r\n');
    }
    const url = URL.canParse(`http://${req.url}`) ? new URL(`http://${req.url}`) : undefined;
    const target = url && route(url.hostname, Number(req.url!.split(':').at(-1)), login.local);
    if (!target) return socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    const out = net.connect(target, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      out.write(head);
      out.pipe(socket).pipe(out);
    });
    out.on('error', () => socket.destroy());
    out.on('close', () => socket.destroy());
    socket.on('close', () => out.destroy());
  });
  server.on('clientError', (_, socket) => socket.destroy());
  server.listen(config.browserProxyPort);
}
