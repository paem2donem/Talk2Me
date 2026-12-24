// Önce ağ, çevrimdışıysa önbellek; görseller ve mic.js (kayda başlarken beklenmesin) önce önbellekten. Google isteklerine dokunmaz.
const CACHE = 'talk2me-v5';
const PICS = ['chatbots', 'bugs', 'opensource', 'recommend', 'maps', 'passwords', 'phishing', 'cables', 'deepfakes', 'hackers', 'voyager', 'station', 'tardigrade', 'drones', 'blackbox',
  'bridges', 'robots', 'qr', 'octopus', 'sky', 'interview', 'meetings', 'remote', 'feedback', 'salary', 'greeting', 'gifts', 'interpreters', 'seating', 'treaty',
  'istanbul', 'gobekli', 'coffee', 'bazaar', 'marathon', 'habits', 'strangers', 'cats', 'steps', 'theseus', 'ev', 'wind', 'trees', 'water', 'waste'];
const FILES = ['./', 'index.html', 'style.css', 'account.js', 'app.js', 'cloud.js', 'dom.js', 'live.js', 'logic.js', 'mic.js', 'sync.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
  ...['index', 'ai', 'cyber', 'space', 'science', 'work', 'protocol', 'history', 'mind', 'green'].map((n) => `lessons/${n}.json`),
  ...PICS.map((n) => `img/${n}-s.webp`)];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE)
  .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'no-cache' })))).then(() => self.skipWaiting())));
// Aynı adresteki başka uygulamaların önbelleğine dokunmaz.
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((keys) => Promise.all(keys.filter((k) => k.startsWith('talk2me-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const load = () => fetch(e.request.url, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  });
  const saved = () => caches.match(e.request);
  e.respondWith(/\/img\/|\/mic\.js$/.test(url.pathname) ? saved().then((r) => r ?? load())
    : load().catch(async () => (await saved()) ?? Response.error()));
});
