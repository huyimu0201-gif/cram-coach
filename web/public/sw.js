const prefix = 'cram-coach-shell-';
const shell = prefix + 'SHELL_VERSION';
const snapshots = 'cram-coach-snapshots-v1';
const files = [
  '/', '/theme.js', '/markdown.js', '/manifest.webmanifest', '/favicon.ico',
  '/assets/mascot-welcome.webp', /* chunks */
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(shell).then(cache => cache.addAll(files)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== shell) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function cacheFirst(request) {
  const cache = await caches.open(shell);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

// Never cache pairing data, live exam state, conversations or general RPC results.
async function networkFirst(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const cached = await (await caches.open(snapshots)).match(request);
    if (cached) return cached;
    throw error;
  }
  const cache = await caches.open(snapshots);
  if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
    await cache.put(request, response.clone()).catch(() => {});
  } else if ([401, 403, 404, 423].includes(response.status)) {
    await cache.delete(request);
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (/^\/api\/mobile\/snapshot\/[^/]+$/.test(path) && !url.search) {
    event.respondWith(networkFirst(request));
  } else if (path === '/' || path === '/index.html') {
    event.respondWith(cacheFirst('/'));
  } else if (!url.search && (files.includes(path) || /^\/(assets|vendor)\//.test(path))) {
    event.respondWith(cacheFirst(request));
  }
});
