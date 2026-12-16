/* BitCheck — service worker: the dashboard also opens without internet.
 *  - Own files: network first (so a new version comes through right away), otherwise the cache.
 *  - Fixed CDN files and fonts: cache first.
 *  - Data (Apps Script, Bitvavo, /api/) never goes through the cache: app.js stores that itself.
 *  - An address with ?api=&token= is never used as a cache key.
 */
const CACHE = 'bitcheck-v4';
const EIGEN = ['./', 'app.js', 'tw-config.js', 'tw.css', 'manifest.json', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
const CDN = [
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js',
];
const NETWERK_WACHT = 4000; // ms: after that, on slow internet, the saved version
const CDN_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(EIGEN);
    // CDN files: if one fails, install anyway (it is saved later when used).
    await Promise.all(CDN.map((u) => fetch(new Request(u, { mode: 'cors', credentials: 'omit' }))
      .then((r) => (r.ok ? c.put(u, r) : null))
      .catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const namen = await caches.keys();
    await Promise.all(namen.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/')) return;
    // Key without query string (no token in the cache); the page itself always under './'.
    const sleutel = req.mode === 'navigate' ? new URL('./', self.registration.scope).href : url.origin + url.pathname;
    e.respondWith((async () => {
      const netwerk = fetch(req).then(async (res) => {
        if (res.ok && !res.redirected) await (await caches.open(CACHE)).put(sleutel, res.clone());
        return res;
      });
      e.waitUntil(netwerk.catch(() => null)); // also save the new version when the saved one was already shown
      const oud = await caches.match(sleutel);
      if (!oud) return netwerk; // nothing saved yet: wait for the network
      // Slow or no internet: show the saved version after NETWERK_WACHT ms
      const traag = new Promise((klaar) => setTimeout(() => klaar(null), NETWERK_WACHT));
      const res = await Promise.race([netwerk.catch(() => null), traag]);
      return res || oud;
    })());
    return;
  }

  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const ophalen = () => fetch(req).then(async (res) => {
        if (res.ok || res.type === 'opaque') await (await caches.open(CACHE)).put(req.url, res.clone());
        return res;
      });
      const oud = await caches.match(req.url);
      if (!oud) return ophalen();
      // Opaque response (status hidden, may be an error): refresh in the background.
      if (oud.type === 'opaque') e.waitUntil(ophalen().catch(() => null));
      return oud;
    })());
  }
  // Everything else (Apps Script, Bitvavo): just the network, save nothing.
});
