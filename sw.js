// Önce ağ, çevrimdışıysa önbellek. Google isteklerine dokunmaz.
const CACHE = 'talk2me-v1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'logic.js', 'sync.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'lessons.json',
  ...['book', 'r-cables', 'r-qr', 'r-octopus', 'r-tardigrade', 'r-voyager', 'r-station', 'r-steps', 'r-meetings', 'r-coffee', 'r-greeting', 'r-trees', 'r-gobekli', 'r-cats', 'r-sky', 'r-marathon', 'r-maps', 'r-theseus'].map((n) => `img/${n}.svg`)];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await caches.match(e.request)) ?? Response.error()));
});
