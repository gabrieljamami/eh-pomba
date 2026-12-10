// EH POMBA! service worker: cache-first for the app shell and every asset it fetches, so the
// game works offline after the first visit (GDD §11.6). Bump CACHE to drop old caches.
const CACHE = 'epomba-v4';

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(['./', './index.html', './assets.json', './manifest.webmanifest'])),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // Pages and the asset index: network first (fresh deploys), cache as fallback.
  const fresh = req.mode === 'navigate' || req.url.endsWith('/assets.json');
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      if (fresh) {
        try {
          const res = await fetch(req);
          if (res.ok) cache.put(req, res.clone());
          return res;
        } catch {
          return (await cache.match(req)) ?? (await cache.match('./index.html')) ?? Response.error();
        }
      }
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }),
  );
});
