const build = /* offline build */ null;
const scope = new URL(self.registration.scope);
const cachePrefix = 'daymark-shell:' + scope.href + ':';
const cacheName = cachePrefix + build.revision;
const shell = new URL(build.shell, scope).href;
const assets = new Set(build.assets.map((asset) => new URL(asset, scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(cacheName);
      await cache.addAll([shell, ...assets].map((url) => new Request(url, { cache: 'reload' })));
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const previous = (await caches.keys()).filter((name) => name.startsWith(cachePrefix) && name !== cacheName);
    // A newer deployment can already be installing while this build activates.
    if (!self.registration.installing && !self.registration.waiting) {
      await Promise.allSettled(previous.map((name) => caches.delete(name)));
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const isShell = request.mode === 'navigate' && url.origin === scope.origin &&
    (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html');
  if (!isShell && !assets.has(url.href)) return;
  event.respondWith((async () => {
    const cached = await caches.open(cacheName)
      .then((cache) => cache.match(isShell ? shell : request))
      .catch(() => undefined);
    return cached ?? fetch(request);
  })());
});
