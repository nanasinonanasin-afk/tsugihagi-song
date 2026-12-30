// ホーム画面追加（PWA）用の最小サービスワーカー。
// 常にネットワークを優先し、オフライン時だけトップページのキャッシュを返す。
const CACHE = 'tsugihagi-v1';
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.add('/')).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || e.request.url.includes('/api/')) return;
  e.respondWith(fetch(e.request).catch(() => caches.match('/')));
});
