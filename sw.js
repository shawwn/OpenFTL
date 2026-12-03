// Offline support: keeps the app's own files (never the player's game data,
// which stays in the browser's IndexedDB) so the game starts without a
// connection. Serves cached files at once and refreshes them in the background.
const CACHE = 'openftl-shell-v2';
const SHELL = [
  './', './index.html', './style.css', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
  './src/main.js', './src/archive.js', './src/xml.js', './src/data.js', './src/combat.js', './src/interior.js',
  './src/ai.js', './src/render.js', './src/fx.js', './src/drones.js', './src/events.js', './src/campaign.js',
  './src/campaign-ui.js', './src/save.js', './src/store.js', './src/audio.js', './src/names.js', './src/hacking.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req, { ignoreSearch: true });
      const fresh = fetch(req).then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => hit);
      return hit ?? fresh;
    }),
  );
});
