// Service Worker para Mis Dots Studio (GitHub Pages / PWA Offline)
const CACHE_NAME = 'mis-dots-studio-v41';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/tailwind.min.css',
  './css/studio.css',
  './css/spider-ui.css',
  './catalog/manifest.json',
  './catalog/core-connectors.json',
  './catalog/core-skills.json',
  './js/config.js',
  './js/safe-calc.js',
  './js/dot-avatar.js',
  './js/tool-schemas.js',
  './js/state.js',
  './js/spaces.js',
  './js/approvals.js',
  './js/missions.js',
  './js/js-sandbox.js',
  './js/providers.js',
  './js/agent-tools.js',
  './js/computer.js',
  './js/voice-call.js',
  './js/studio-ui.js',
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
      .then(() => self.skipWaiting())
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
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return new Response('Sin conexión y recurso no disponible en caché.', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
  );
});
