const CACHE_NAME = 'aset-ppm-bki-v13';
const STATIC_ASSETS = [
  '/manifest.webmanifest',
  '/app.css',
  '/ui-controls.css',
  '/ui-controls.js',
  '/app.js',
  '/ink-bleed.js',
  '/vendor/html2canvas.min.js',
  '/uploads/logo_ppm.png',
  '/uploads/logo_ppm.jpeg',
  '/uploads/ttd_pimpinan_default.png',
  '/uploads/depan_ppm_landscape.jpg',
  '/vendor/fontawesome/css/all.min.css',
  '/vendor/fonts/sticker-fonts.css',
  '/vendor/fonts/plus-jakarta-sans-400-800.woff2',
  '/vendor/fonts/jetbrains-mono-400-800.woff2',
  '/vendor/chart.umd.min.js',
  '/vendor/sweetalert2.all.min.js',
  '/vendor/html5-qrcode.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/' || url.pathname === '/app.css' || url.pathname === '/ui-controls.css' || url.pathname === '/ui-controls.js' || url.pathname === '/app.js' || url.pathname === '/ink-bleed.js' || req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok && (url.pathname === '/app.css' || url.pathname === '/ui-controls.css' || url.pathname === '/ui-controls.js' || url.pathname === '/app.js' || url.pathname === '/ink-bleed.js')) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }
  if (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/uploads/logo_') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      caches.match(req).then((cached) => {
        const net = fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        }).catch(() => cached);
        return cached || net;
      })
    );
  }
});
