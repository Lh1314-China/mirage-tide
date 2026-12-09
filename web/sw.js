/**
 * Service Worker —— 让 PWA 装到主屏幕后能离线用。
 *
 * 策略：install 时缓存全部资源，fetch 时 cache-first。
 * 版本号改了才会重新拉（配合 CACHE_NAME）。
 */

// 2026-12-09：v2 —— 这次 web/ 有改动（P1 修 + 图标），必须换版本号，
// 否则装过 PWA 的人会永远吃 v1 缓存。以后每次发版都要记得改这一行。
const CACHE_NAME = 'mirage-tide-v2';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './assets/icon-512.png',
  './lib/crypto.js',
  './lib/kdf.js',
  './lib/meta.js',
  './lib/png.js',
  './lib/mirage.js',
  './lib/core/prng.js',
  './lib/core/transforms.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  // 只处理同源 GET
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  e.respondWith(
    caches.match(e.request).then((hit) => {
      if (hit) return hit;
      return fetch(e.request).then((res) => {
        // 顺带缓存新拿到的资源
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, copy));
        }
        return res;
      }).catch(() => {
        // 离线且没缓存：给个兜底提示
        if (e.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return new Response('离线，且这个资源没有缓存', { status: 503 });
      });
    })
  );
});
