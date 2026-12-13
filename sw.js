/*
 * Life Rhythm 365 — 서비스 워커
 * 인터넷이 없어도 앱을 열 수 있게 앱 파일(index.html · 아이콘 · 매니페스트)과 글꼴을 이 기기에 보관합니다.
 * - 화면(index.html): 인터넷이 되면 항상 새 파일을 받고(받을 때마다 보관본 갱신), 안 되면 보관본으로 엽니다.
 * - 아이콘·매니페스트: 보관본 먼저.  - 글꼴(jsDelivr Pretendard): 한 번 받으면 보관본 먼저.
 * 기록 데이터는 여기서 다루지 않습니다 (IndexedDB에 따로 저장).
 * 이 파일의 동작이나 아래 목록을 바꿨다면 VERSION을 올리세요.
 */
const VERSION = '2.0.0';
const APP_CACHE = `lr365-app-${VERSION}`;
const FONT_CACHE = 'lr365-fonts-v1';
const CORE = ['./index.html'];
const OPTIONAL = ['./manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/apple-touch-icon.png'];
const INDEX_URL = new URL('./index.html', self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.addAll(CORE.map(u => new Request(u, { cache: 'reload' })));
    // 아이콘 등은 없어도 설치는 계속 (파일 하나 빠졌다고 오프라인 기능 전체가 꺼지지 않게)
    await Promise.all(OPTIONAL.map(u => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('lr365-') && k !== APP_CACHE && k !== FONT_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

function isAppPage(url) {
  return url.origin === self.location.origin && (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html'));
}

async function pageNetworkFirst(event) {
  const req = event.request;
  try {
    const res = await fetch(req);
    if (res.ok && isAppPage(new URL(req.url)) && (res.headers.get('content-type') || '').includes('text/html')) {
      const copy = res.clone();
      event.waitUntil(caches.open(APP_CACHE).then(c => c.put(INDEX_URL, copy)).catch(() => {}));
    }
    return res;
  } catch (err) {
    const cache = await caches.open(APP_CACHE);
    const cached = (await cache.match(INDEX_URL)) || (await caches.match(req, { ignoreSearch: true }));
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(event, cacheName) {
  const req = event.request;
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const copy = res.clone();
    event.waitUntil(cache.put(req, copy).catch(() => {}));
  }
  return res;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate') {
    if (url.origin === self.location.origin) event.respondWith(pageNetworkFirst(event));
    return;
  }
  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith('/sw.js')) return;
    event.respondWith(cacheFirst(event, APP_CACHE));
    return;
  }
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/pretendard')) {
    event.respondWith(cacheFirst(event, FONT_CACHE));
  }
});
