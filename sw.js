// Service Worker para Mis Dots Studio (GitHub Pages / PWA Offline)
const CACHE_NAME = 'mis-dots-studio-v38';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/spider-ui.css',
  './catalog/manifest.json',
  './catalog/core-connectors.json',
  './catalog/bulk-connectors.json',
  './catalog/skills-pack.json',
  './js/config.js',
  './js/spider-context-engine.js',
  './js/token-budget-tracker.js',
  './js/vault-db.js',
  './js/vault-search.js',
  './js/vault-executor.js',
  './js/agent-loop.js',
  './js/vault-ui.js',
  './js/dot-world.js',
  './js/vendor/three.module.min.js',
  './assets/puppy-mascot.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/dots/orange.png',
  './assets/dots/blue.png',
  './assets/dots/mint.png',
  './assets/dots/purple.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => {
        // Activar también las actualizaciones inmediatamente. Antes las nuevas
        // versiones quedaban esperando indefinidamente en móviles sin botón
        // visible para solicitar SKIP_WAITING.
        return self.skipWaiting();
      })
  );
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then(cached => cached || caches.match('./index.html')))
  );
});
