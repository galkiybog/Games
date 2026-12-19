// Офлайн-кэш Sketchback: после первого открытия игра запускается без интернета.
const C = 'sketchback-v22';
const KEEP = 'sketchback-voice'; // скачанные голоса: не удаляем при обновлении
const CORE = ['./', './index.html', './manifest.webmanifest', './favicon.svg', './apple-touch-icon.png', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C && k !== KEEP).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.pathname.startsWith('/api/') || u.pathname.endsWith('/version.json') || /\/voice\/[^/]+\/p\//.test(u.pathname)) return;
  const put = res => { if (res && (res.ok || res.type === 'opaque')) { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); } return res; };
  if (r.mode === 'navigate') {
    // страница: сначала сеть (чтобы получать обновления), без сети — из кэша
    // без HTTP-кэша браузера, чтобы новая версия приходила сразу
    e.respondWith(fetch(new Request(r.url, { cache: 'no-store', credentials: 'same-origin' })).then(put).catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match('./'))));
    return;
  }
  // иконки и шрифты: сначала кэш
  e.respondWith(caches.match(r).then(m => m || fetch(r).then(put)));
});
