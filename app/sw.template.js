/* Lets the sign-in, field and admin pages open without a connection. Built into /sw.js by vite.config.ts, which fills in the
 * version and the list of files the field pages need. Everything else on the domain (public report, print page, videos,
 * tools) and all requests to the database pass through untouched. */
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `app-${VERSION}`;
const APP_PAGES = /^\/(login|field|admin)(\/|$)/;
const PAGE_WAIT_MS = 6000;

self.addEventListener('install', (event) => {
  // cache: 'reload' = straight from the server, never an older copy of the browser
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((url) => new Request(url, { cache: 'reload' })))));
});

// A new version takes over once all tabs of the old one are closed, so an open page never loses its files.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('app-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Server first, so an online user always gets the current version; the stored page only without a (usable) connection. */
async function page(request) {
  try {
    const res = await fetch(request, { signal: AbortSignal.timeout(PAGE_WAIT_MS) });
    if (res.status < 500) return res;
  } catch {
    // no connection, or too slow
  }
  return (await caches.match('/index.html', { cacheName: CACHE })) ?? Response.error();
}

/** File names contain a fingerprint of their content, so a stored copy is never out of date. */
async function file(request) {
  const stored = await caches.match(request, { cacheName: CACHE });
  if (stored) return stored;
  const res = await fetch(request);
  // a file that is gone is answered with index.html by the host: never store that under a script's name
  if (res.ok && !(res.headers.get('content-type') ?? '').includes('text/html')) {
    const copy = res.clone();
    void caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (APP_PAGES.test(url.pathname)) event.respondWith(page(request));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(file(request));
  }
});
