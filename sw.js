// Opens the app also on a bad line: the newest version when the network answers quickly, otherwise the last one.
const CACHE = 'far-desk';
self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE), old = await c.match(e.request, { ignoreSearch: true }); const fresh = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!old) return fresh; e.waitUntil(fresh.catch(() => {})); return Promise.race([fresh.catch(() => old), new Promise(r => setTimeout(() => r(old), 2500))]);
  })());
});
