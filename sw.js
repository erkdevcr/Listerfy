// sw.js — Listerfy Service Worker
// Estrategia: "stale-while-revalidate" — responde al instante desde caché
// y actualiza en segundo plano. (Antes era network-first: cada navegación
// esperaba a la red aunque todo estuviera guardado.)
// Para publicar una actualización: cambia VERSION (cualquier valor nuevo).
// Al detectar el cambio, el SW nuevo descarga todo fresco, toma el control
// y la app se recarga sola una vez con la versión nueva.
const VERSION = '2026-12-08.1';
const CACHE = 'listerfy-' + VERSION;
const CDN_CACHE = 'listerfy-cdn-v1';
const OFFLINE = [
  './app.html',
  './list.html',
  './profile.html',
  './trash.html',
  './style.css',
  './i18n.js',
  './supabase.js',
  './app.js',
  './list.js',
  './trash.js',
  './logo.svg',
  './manifest.json',
  './themes/fern.webp',
  './themes/agua-thumb.webp',
  './themes/arena-thumb.webp',
  './themes/atardecer-thumb.webp',
  './themes/aurora-thumb.webp',
  './themes/crepusculo-thumb.webp',
  './themes/dawn-thumb.webp',
  './themes/duna-thumb.webp',
  './themes/estrellas-thumb.webp',
  './themes/fern-thumb.webp',
  './themes/follaje-thumb.webp',
  './themes/helechos-thumb.webp',
  './themes/hojas-thumb.webp',
  './themes/humo-azul-thumb.webp',
  './themes/humo-thumb.webp',
  './themes/lago-thumb.webp',
  './themes/luna-thumb.webp',
  './themes/musgo-thumb.webp',
  './themes/ocre-thumb.webp',
  './themes/peaks-thumb.webp',
  './themes/planta-thumb.webp',
  './themes/remolinos-thumb.webp',
  './themes/sahara-thumb.webp',
  './themes/seaclouds-thumb.webp',
  './themes/via-lactea-thumb.webp',
];
const CDN_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', function(e) {
  e.waitUntil(
    caches.open(CACHE).then(function(cache) {
      // Uno por uno: si un archivo falla no se pierde el resto
      return Promise.all(OFFLINE.map(function(u) {
        return cache.add(new Request(u, { cache: 'reload' })).catch(function() {});
      }));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.filter(function(k) { return k !== CACHE && k !== CDN_CACHE; })
            .map(function(k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

function staleWhileRevalidate(e, cacheName, key) {
  e.respondWith(
    caches.open(cacheName).then(function(cache) {
      return cache.match(key).then(function(cached) {
        var req = e.request.url.indexOf(self.location.origin) === 0
          ? new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
          : e.request;
        var network = fetch(req).then(function(res) {
          if (res && (res.status === 200 || res.type === 'opaque')) cache.put(key, res.clone());
          return res;
        });
        if (cached) { e.waitUntil(network.catch(function() {})); return cached; }
        return network.catch(function() {
          if (e.request.mode === 'navigate') return cache.match(new URL('./app.html', self.location).href);
          return Response.error();
        });
      });
    })
  );
}

self.addEventListener('fetch', function(e) {
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);
  if (url.hostname.endsWith('supabase.co')) return;            // datos: siempre red
  if (CDN_HOSTS.indexOf(url.hostname) !== -1) {                // librería Supabase + fuentes
    staleWhileRevalidate(e, CDN_CACHE, e.request.url);
    return;
  }
  if (url.origin !== self.location.origin) return;
  // Archivos propios: se ignora el ?query (list.html?id=…, app.js?v=…)
  // para que cualquier lista abra desde el mismo list.html en caché.
  staleWhileRevalidate(e, CACHE, url.origin + url.pathname);
});
