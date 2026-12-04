importScripts('./environment.js?v=vc03');
const CACHE = VCEnv.cachePrefix + 'vc03';
const ASSETS = [
  './',
  './index.html',
  './environment.js?v=vc03',
  './data-layer.js?v=vc03',
  './backup-before-update.html',
  './styles.css?v=15.2-r1',
  './storage-guard.js?v=vc03',
  './app.js?v=vc03',
  './planner.js?v=vc03',
  './english.js?v=vc03',
  './manifest.webmanifest?v=vc03',
  './icon-192.png',
  './icon-512.png',
  './calendar.js?v=vc03',
  './design.js?v=vc03',
  './diagnostics.js?v=vc03',
  './english-diagnostic-bank-v1.json?v=15.1-d1',
  './via-classica-events-current.json?v=14.8-p2',
  './sw.js?v=vc03'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith(VCEnv.cachePrefix) && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(VCEnv.scope)) return;

  // Network-first keeps GitHub Pages/PWA updates from serving stale JS or HTML.
  event.respondWith(
    fetch(request, {cache: 'no-store'})
      .then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(request);
        if (cached) return cached;
        // Only document navigations can safely fall back to the app shell.
        // Returning index.html for a missing JS/CSS/JSON request disguises
        // an offline error as a successful resource with the wrong content.
        if (request.mode === 'navigate') {
          const shell = await cache.match('./index.html');
          if (shell) return shell;
        }
        return new Response('Ресурс недоступен офлайн.', {status: 503, headers: {'Content-Type':'text/plain; charset=utf-8'}});
      })
  );
});
