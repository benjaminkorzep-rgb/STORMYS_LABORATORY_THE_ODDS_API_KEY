// Goggle$ service worker __BUILD__: app shell offline; data always from the network, last copy if offline.
const SHELL = 'goggles-shell-__BUILD__';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/app.js', '/model.js', '/lines.js', '/board.js', '/styles.css', '/icon.svg']))); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== 'goggles-data').map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/')) { e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open('goggles-data').then((d) => d.put(e.request, c)); } return r; }).catch(() => caches.match(e.request))); return; }
  e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(SHELL).then((d) => d.put(e.request, c)); return r; }).catch(() => caches.match(e.request).then((r) => r || caches.match('/'))));
});
