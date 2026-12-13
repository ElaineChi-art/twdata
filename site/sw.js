// 離線快取：網站外殼先用快取；API 資料「先網路、失敗才用快取」，確保看到的是最新資料
const V = 'twdata-__V__';
const SHELL = ['./', 'index.html', 'style.css?v=__V__', 'app.js?v=__V__', 'vendor/lightweight-charts.js?v=4.2.3', 'manifest.webmanifest', 'icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.includes('/api/')) {
    e.respondWith(fetch(e.request).then(r => { if (r.ok) { const cp = r.clone(); caches.open(V + '-api').then(c => c.put(e.request, cp)); } return r; })
      .catch(() => caches.open(V + '-api').then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || Response.error())));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => { if (res.ok && u.pathname.match(/\.(js|css|png|html)$|\/$/)) { const cp = res.clone(); caches.open(V).then(c => c.put(e.request, cp)); } return res; }).catch(() => caches.match('index.html'))));
});
