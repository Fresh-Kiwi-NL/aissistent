import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serve } from '@hono/node-server';
import { Hono, type MiddlewareHandler } from 'hono';
import { compress } from 'hono/compress';
import { api } from './api.ts';
import { initAuth, signOutEverywhere } from './auth.ts';
import { onSpaces } from './accounts.ts';
import { closeBrowser } from './browser.ts';
import { startBrowserProxy } from './browser-proxy.ts';
import { nameOldConnectors } from './connectors.ts';
import { startCheckins, stopCheckins } from './checkins.ts';
import { config } from './config.ts';
import { recoverRuns, reviveRuns, runTask, stopEverything, tellAbout } from './engine.ts';
import { startLive } from './live/index.ts';
import { resumeMeetings, stopMeetings } from './meetings.ts';
import { listModels, providers } from './providers/index.ts';
import { deliver } from './push.ts';
import { inEverySpace, setStandard } from './space.ts';
import { startScheduler, stopScheduler, syncShared } from './tasks.ts';

// One bad answer from outside should not end everything else that is going on.
process.on('uncaughtException', (error) => console.error('Unexpected error:', error));
process.on('unhandledRejection', (error) => console.error('Unexpected error:', error));

initAuth();
if (config.browserUrl) startBrowserProxy();

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
/** Programs of the assistant share a network with this server, but have no business with it. */
const closedOff = new Set<string>();
async function findContainers() {
  for (const url of [config.sandboxUrl, config.browserUrl].filter(Boolean)) {
    const found = await lookup(new URL(url).hostname, { all: true }).catch(() => []);
    for (const { address } of found) if (!/^(127\.|::1$)/.test(address)) closedOff.add(address);
  }
}
const isClosedOff = (address = '') => closedOff.has(address.replace(/^::ffff:/, ''));
const notFromContainers: MiddlewareHandler = async (c, next) => {
  if (isClosedOff(getConnInfo(c).remote.address)) return c.text('Not allowed', 403);
  await next();
};
const app = new Hono();
app.use(notFromContainers);
app.use(compress());
app.route('/api/v1', api);
app.get('*', async (c) => {
  let name;
  try { name = decodeURIComponent(c.req.path); } catch { return c.text('Not found', 404); }
  const wanted = path.join(config.webDir, path.normalize(name));
  const inside = wanted.startsWith(config.webDir + path.sep) && path.extname(wanted);
  const file = inside ? wanted : path.join(config.webDir, 'index.html');
  const content = await readFile(file).catch(() => null);
  if (!content) return c.text('Not found', 404);
  return c.body(new Uint8Array(content), 200, {
    'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'cache-control': c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    // Images only load from this server, so a page the assistant read cannot leak data through an image address.
    'content-security-policy': "default-src 'self'; font-src 'self' data:; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
  });
});

const server = serve({ fetch: app.fetch, port: config.port }, () => {
  console.log(`Aissistent is listening on port ${config.port}.`);
  console.log(providers.size ? `Model providers: ${[...providers.values()].map((p) => p.label).join(', ')}` : 'No model provider is configured yet. Add an API key to .env.');
  void listModels().catch(() => {}); // so the limits of each model are known
  void findContainers();
  setInterval(findContainers, 60_000).unref(); // a container can get another address
  onSpaces(begin, end);
  inEverySpace(begin);
  setInterval(() => inEverySpace(reviveRuns), 60_000).unref();
});
/** What goes on in the background for one account. */
function begin() {
  nameOldConnectors();
  recoverRuns();
  void deliver();
  syncShared();
  startScheduler(runTask, tellAbout);
  startCheckins();
  resumeMeetings();
}
/** The account is turned off. */
function end() {
  signOutEverywhere();
  stopScheduler();
  stopCheckins();
  stopMeetings();
  stopEverything();
  void closeBrowser();
}
// From here on, anything that does not say for whom it works is a mistake, and fails instead of reaching the data of someone.
setStandard();

server.on('error', (error) => { console.error(error.message); process.exit(1); });
startLive(server as import('node:http').Server, isClosedOff);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  // Unfinished runs stay marked as running in the database and continue after the restart.
  process.on(signal, () => { server.close(); process.exit(0); });
}
