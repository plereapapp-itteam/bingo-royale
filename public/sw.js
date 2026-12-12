// BINGO ROYALE service worker — caches the app shell so the game installs and loads fast.
// Live game traffic (/api/*, WebSockets) is never cached.
const VERSION = 'bingo-royale-v1.13.0';
const SHELL = [
  './',
  './index.html',
  './style.css?v=1.13.0',
  './app.js?v=1.13.0',
  './config.js?v=1.13.0',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;      // fonts, external Worker API, etc.
  if (url.pathname.startsWith('/api/')) return;         // never cache game traffic

  // Network-first: always pick up the latest deploy, fall back to cache when offline.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html'))),
  );
});
