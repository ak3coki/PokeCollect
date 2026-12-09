// Service worker: app works offline and images load fast.
// App files: network first (updates show up right away), cache as offline fallback.
// Images (cards, artwork): cache first, kept up to MAX_IMAGES.
const APP_CACHE = 'app-v60';
const IMG_CACHE = 'img-v1';
const MAX_IMAGES = 2000;
const APP_FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css',
  'js/app.js', 'js/store.js', 'js/data.js', 'js/api.js', 'js/ui.js', 'js/collection.js',
  'js/pokemon-page.js', 'js/backup.js', 'js/dex-parse.js', 'js/dex-page.js', 'js/bulba.js', 'js/bulba-parse.js', 'js/bulba-build.js', 'js/resolve.js', 'js/links.js', 'js/allcards.js', 'js/collection-tab.js', 'js/missing-tab.js', 'js/review-page.js', 'js/value-page.js', 'js/listings-tab.js', 'js/seal.js', 'js/listing-match.js', 'js/alerts.js', 'js/cloud-backup.js', 'js/market-tab.js', 'js/reference.js', 'js/sales.js', 'js/alert-levels.js', 'js/auction-sales.js', 'js/shops-tab.js', 'js/shops-list.js', 'js/version-rules.js', 'js/session-tab.js', 'js/session-query.js', 'js/sellers.js', 'js/seller-stats.js', 'js/home-tab.js',
  'data/pokemon.json', 'data/sets.json', 'data/ptcg-sets.json', 'data/dex-sets.json', 'data/bulba-sets.json', 'data/version-aliases.json', 'data/manual-links.json', 'icons/icon-192.png',
];
const IMG_HOSTS = ['assets.tcgdex.net', 'images.pokemontcg.io', 'raw.githubusercontent.com']; // Limitless images (no CORS) go straight to the browser cache

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP_CACHE).then(c => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('app-') && k !== APP_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  if (url.origin === location.origin) {
    // Network first, but a weak signal (shop, convention) never blocks the app: after 3 s the saved copy is used
    // and the network answer still refreshes the cache for next time.
    const net = fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(APP_CACHE).then(c => c.put(e.request, copy)); }
      return res;
    });
    const saved = () => caches.match(e.request, { ignoreSearch: true });
    e.respondWith((async () => {
      try {
        const first = await Promise.race([net, new Promise(r => setTimeout(r, 3000))]);
        if (first) return first;
        const hit = await saved();
        if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
        return await net;
      } catch {
        return (await saved()) || (await caches.match('index.html'));
      }
    })());
    return;
  }

  if (IMG_HOSTS.includes(url.hostname) && /\.(png|webp|jpg)$/i.test(url.pathname)) {
    e.respondWith(caches.open(IMG_CACHE).then(async cache => {
      const hit = await cache.match(e.request);
      if (hit) return hit;
      // CORS request (all three hosts allow it) so errors are visible and never cached.
      const res = await fetch(url.href, { mode: 'cors' }).catch(() => fetch(e.request));
      if (res.ok) { cache.put(e.request, res.clone()); trim(cache); }
      return res;
    }));
  }
});

let trimming = false;
async function trim(cache) {
  if (trimming) return;
  trimming = true;
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_IMAGES))) await cache.delete(k);
  trimming = false;
}
