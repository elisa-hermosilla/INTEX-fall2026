// Service worker for the SR&C field app (scope: /app, so both /app and
// /app/... are covered; see registerWorker in public/app/js/app.js).
// Hand-written, no build step and no Workbox.
//
// What it does:
//   - On install, downloads the app shell and its files into a cache named
//     after this version.
//   - Serves those files from the cache, so the app opens with no signal.
//   - Never touches /app/api/ requests: the app's own sync code handles those.
//   - Runs the same sync code in the background when the browser supports
//     Background Sync, so uploads continue after the app is closed.
//
// Updates: the server builds VERSION from the app's files. When a file
// changes, this script changes, the browser installs the new worker in the
// background, and it takes over the next time the app is opened. There are
// no update banners and no skipWaiting(), so a running app never has its
// files swapped underneath it.

const VERSION = '__VERSION__';
const CACHE = 'srca-app-' + VERSION;
const PRECACHE = '__PRECACHE__';

// The database and sync code are shared with the page.
importScripts('/app/js/db.js', '/app/js/sync.js');

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // "reload" skips the browser's HTTP cache so we store fresh copies.
      cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('srca-app-') && n !== CACHE).map((n) => caches.delete(n))))
      // Take control of the page that just registered us (first install).
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/app/api/')) return; // sync API: always the network

  // The scope "/app" also matches addresses that merely start with those
  // letters. Only the app's own addresses are ours.
  const inApp = url.pathname === '/app' || url.pathname.startsWith('/app/');

  // Opening the app (/app, /app/ or any address under it) always gets the
  // cached shell, so it opens with no signal.
  if (request.mode === 'navigate') {
    if (!inApp) return;
    event.respondWith(caches.open(CACHE).then((cache) => cache.match('/app/')).then((hit) => hit || fetch(request)));
    return;
  }

  // Everything else: cached copy if we have one, otherwise the network.
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(request, { ignoreSearch: true }))
      .then((hit) => hit || fetch(request))
  );
});

// Background Sync: the browser wakes this worker when signal returns, even
// if the app is closed. If the sync cannot finish, rejecting makes the
// browser try again later.
self.addEventListener('sync', (event) => {
  if (event.tag !== 'srca-sync') return;
  event.waitUntil(
    self.SRCA.sync.run().then((result) => {
      if (result && result.offline) throw new Error('still offline');
    })
  );
});
