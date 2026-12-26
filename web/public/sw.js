const prefix = 'naiwa-coach-shell-';
const shell = prefix + 'SHELL_VERSION';
const files = [
  '/', '/theme.js', '/markdown.js', '/manifest.webmanifest', '/favicon.ico',
  '/assets/app-icon.png', '/assets/app-icon-192.png', '/assets/mascot-welcome.webp', /* chunks */
];

self.addEventListener('install', event => {
  // Install atomically. Never claim an existing tab until its old build closes.
  event.waitUntil(caches.open(shell).then(cache => cache.addAll(files)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if ((key.startsWith(prefix) && key !== shell) || key.startsWith('cram-coach-shell-')
          || key === 'cram-coach-snapshots-v1') await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function cacheFirst(path) {
  const cache = await caches.open(shell);
  const cached = await cache.match(path);
  if (cached) return cached;
  const response = await fetch(path);
  if (response.ok) await cache.put(path, response.clone()).catch(() => {});
  return response;
}

// One private storage boundary. Course snapshots live only in IndexedDB, where
// rename, removal and restore can atomically invalidate them with local drafts.
// No API responses, media, pairing cookies or linked files enter Cache Storage.
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/api/mobile/courses' && !url.search) {
    // A freshly launched PWA can report online while the LAN is unreachable.
    // Signal transport loss explicitly. Never cache or replace server replies
    // (including authorization errors) and never intercept score submissions.
    event.respondWith(fetch(request).catch(() => new Response(null, {
      status: 204, headers: { 'X-NaiWa-Offline': '1', 'Cache-Control': 'no-store' },
    })));
  } else if (url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(cacheFirst('/'));
  } else if (!url.search && files.includes(url.pathname)) {
    event.respondWith(cacheFirst(url.pathname));
  }
});
