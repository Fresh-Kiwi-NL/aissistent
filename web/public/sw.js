// Shows notifications, and keeps the app itself so that it opens at once, also when the server cannot be reached.
// What it kept is only the program. What was read before is kept by api.ts, until the user signs out.
const CACHE = 'app';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function page(request) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(request, { signal: AbortSignal.timeout(5000) });
    if (fresh.ok) {
      // Parts of older versions are no longer needed once a new page is there.
      const html = await fresh.clone().text();
      const old = await cache.match('/');
      if (old && (await old.text()) !== html) await caches.delete(CACHE);
      await (await caches.open(CACHE)).put('/', fresh.clone());
    }
    return fresh;
  } catch (error) {
    const kept = await cache.match('/');
    if (kept) return kept;
    throw error;
  }
}
async function part(request) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(request);
  if (kept) return kept;
  const fresh = await fetch(request);
  if (fresh.ok) await cache.put(request, fresh.clone());
  return fresh;
}
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/') event.respondWith(page(request));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(part(request));
});

self.addEventListener('message', (event) => {
  if (!Array.isArray(event.data?.keep)) return;
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(event.data.keep.map(async (url) => { if (!(await cache.match(url))) await cache.add(url); })).catch(() => {})));
});

self.addEventListener('push', (event) => {
  const { title, body, conversationId, dashboardId, listenId, listen } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, {
    body, icon: '/icon-192.png', tag: conversationId || 'notice', renotify: true, ...(listenId ? { actions: [{ action: 'listen', title: listen }] } : {}), data: { url: listenId ? `/#/listen/${listenId}` : dashboardId ? `/#/dashboards/${dashboardId}` : conversationId ? `/#/c/${conversationId}` : '/#/tasks' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // The button starts the voice. The notification itself opens the page with the same button on it.
  const url = event.notification.data.url + (event.action === 'listen' ? '/play' : '');
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!open) return self.clients.openWindow(url);
    await open.focus();
    open.postMessage({ open: url });
  })());
});
