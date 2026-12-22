const CACHE_VERSION = 'vanc-pk-suite-v1';
const RUNTIME_CACHE = 'vanc-pk-suite-runtime-v1';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
  './icons/icon.svg'
];

const EXTERNAL_WARM_ASSETS = [
  'https://cdn.tailwindcss.com',
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap'
];

const CACHEABLE_EXTERNAL_HOSTS = new Set([
  'cdn.tailwindcss.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      await cache.addAll(PRECACHE_ASSETS);

      // Best-effort warm cache for CDN assets so offline mode works right after install
      const runtime = await caches.open(RUNTIME_CACHE);
      await Promise.allSettled(
        EXTERNAL_WARM_ASSETS.map(async (url) => {
          try {
            const req = new Request(url, { mode: 'no-cors' });
            const res = await fetch(req);
            if (res && (res.ok || res.type === 'opaque')) {
              await runtime.put(url, res);
            }
          } catch (_) {
            // Ignore warm-up failure when installing offline
          }
        })
      );
    })()
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;
  const isAllowedExternal = CACHEABLE_EXTERNAL_HOSTS.has(url.hostname);

  if (!isSameOrigin && !isAllowedExternal) return;

  // Navigation requests: network-first, falling back to cached index.html for offline support
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            const cache = await caches.open(CACHE_VERSION);
            cache.put('./index.html', networkResponse.clone());
          }
          return networkResponse;
        } catch (_) {
          const cache = await caches.open(CACHE_VERSION);
          return (
            (await cache.match('./index.html')) ||
            (await cache.match('./')) ||
            Response.error()
          );
        }
      })()
    );
    return;
  }

  // Same-origin assets & trusted CDNs: stale-while-revalidate
  event.respondWith(
    (async () => {
      const targetCacheName = isSameOrigin ? CACHE_VERSION : RUNTIME_CACHE;
      const cache = await caches.open(targetCacheName);
      const cached = await cache.match(request, { ignoreSearch: false });

      const networkFetch = fetch(request)
        .then((response) => {
          if (response && (response.ok || response.type === 'opaque')) {
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }

      const fresh = await networkFetch;
      if (fresh) return fresh;

      // Fallback match without query string for external CDN URLs if needed
      return (await cache.match(request.url)) || Response.error();
    })()
  );
});
