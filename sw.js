/* BitCheck — service worker: het dashboard opent ook zonder internet.
 *  - Eigen bestanden: eerst het netwerk (zo komt een nieuwe versie direct door), anders de cache.
 *  - Vaste CDN-bestanden en lettertypes: eerst de cache.
 *  - Gegevens (Apps Script, Bitvavo, /api/) gaan nooit via de cache: die bewaart app.js zelf.
 *  - Een adres met ?api=&token= wordt nooit als sleutel in de cache gezet.
 */
const CACHE = 'mijnbtc-v3';
const EIGEN = ['./', 'app.js', 'tw-config.js', 'tw.css', 'manifest.json', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
const CDN = [
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js',
];
const NETWERK_WACHT = 4000; // ms: daarna bij traag internet de bewaarde versie
const CDN_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(EIGEN);
    // CDN-bestanden: mislukt er één, dan toch installeren (wordt later bij gebruik bewaard).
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
    // Sleutel zonder zoekdeel (geen token in de cache); de pagina zelf altijd onder './'.
    const sleutel = req.mode === 'navigate' ? new URL('./', self.registration.scope).href : url.origin + url.pathname;
    e.respondWith((async () => {
      const netwerk = fetch(req).then(async (res) => {
        if (res.ok && !res.redirected) await (await caches.open(CACHE)).put(sleutel, res.clone());
        return res;
      });
      e.waitUntil(netwerk.catch(() => null)); // nieuwe versie ook bewaren als de bewaarde al getoond is
      const oud = await caches.match(sleutel);
      if (!oud) return netwerk; // nog niets bewaard: wachten op het netwerk
      // Traag of geen internet: na NETWERK_WACHT ms de bewaarde versie tonen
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
      // Opaque antwoord (status onzichtbaar, kan een fout zijn): op de achtergrond vernieuwen.
      if (oud.type === 'opaque') e.waitUntil(ophalen().catch(() => null));
      return oud;
    })());
  }
  // Al het andere (Apps Script, Bitvavo): gewoon het netwerk, niets bewaren.
});
