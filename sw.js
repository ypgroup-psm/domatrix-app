/* sw.js: keeps the app itself on the device, so it opens without internet. It never stores any data
   from the server; app.js does that. The build fills in the version and the file list. */
const NAME = 'domatrix-app-42b4378914e9', FILES = ["app.css","app.js","config.js","figtree.woff2","index.html","logo-192.png","logo-512.png","logo-apple.png","logo-mask.png","logo.svg","manifest.webmanifest","outfit.woff2"];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(l => Promise.all(l.filter(n => n.startsWith('domatrix-app-') && n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(NAME).then(c => c.match(e.request.mode === 'navigate' ? 'index.html' : e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
