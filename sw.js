const scope = new URL(self.registration.scope);
const shellPage = new URL('index.html', scope);
const sharePage = new URL('share-target', scope);
const cachePrefix = `la-tankhade-shell:${scope.href}:`;
const cacheName = `${cachePrefix}1`;
const shellFiles = [
  'index.html',
  'styles.css',
  'platform.css',
  'app.js',
  'link-scanner.js',
  'fraud-analyzer.js',
  'training.css',
  'training.js',
  'community.css',
  'community.js',
  'impact.css',
  'impact.js',
  'accessibility.css',
  'accessibility.js',
  'pwa.js',
  'manifest.webmanifest',
  'assets/vendor/chart.umd-4.6.2.min.js',
  'assets/fonts/fonts.css',
  'assets/fonts/cairo-arabic-wght-normal.woff2',
  'assets/fonts/cairo-latin-ext-wght-normal.woff2',
  'assets/fonts/cairo-latin-wght-normal.woff2',
  'assets/fonts/tajawal-arabic-400-normal.woff2',
  'assets/fonts/tajawal-arabic-500-normal.woff2',
  'assets/fonts/tajawal-arabic-700-normal.woff2',
  'assets/fonts/tajawal-latin-400-normal.woff2',
  'assets/fonts/tajawal-latin-500-normal.woff2',
  'assets/fonts/tajawal-latin-700-normal.woff2',
  'assets/pwa/icon-192.png',
  'assets/pwa/icon-512.png',
  'assets/pwa/icon-maskable-512.png',
  'assets/community/qr-stop.png',
  'assets/community/qr-code.png',
  'assets/community/qr-family.png',
  'assets/training/call.mp3'
].map((path) => new URL(path, scope).href);
const cacheableFiles = new Set(shellFiles);
const pendingShares = new Map();
const maxPendingShares = 8;
const maxShareBytes = 128 * 1024;
const maxLinkCharacters = 8192;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = shellFiles.map((url) => new Request(url, {
      cache: 'reload',
      credentials: 'omit',
      redirect: 'error'
    }));
    await cache.addAll(requests);
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const oldCaches = names.filter((name) => name.startsWith(cachePrefix) && name !== cacheName);
    await Promise.all(oldCaches.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function cachedFile(url) {
  const cache = await caches.open(cacheName);
  return cache.match(url);
}

async function fetchShell(request, key) {
  try {
    return await fetch(request);
  } catch (_) {
    return await cachedFile(key) || Response.error();
  }
}

async function readShareForm(request) {
  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/x-www-form-urlencoded' || !request.body) return '';
  if (Number(request.headers.get('content-length')) > maxShareBytes) return '';

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let form = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxShareBytes) {
        await reader.cancel();
        return '';
      }
      form += decoder.decode(value, {stream: true});
    }
    return form + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function singleSharedLink(form) {
  const details = new URLSearchParams(form);
  const direct = details.get('url')?.trim();
  const text = details.get('text')?.trim();
  const links = direct ? [direct] : text?.match(/https?:\/\/[^\s<>]+/gi) || [];
  if (links.length !== 1 || links[0].length > maxLinkCharacters) return '';
  return /^https?:\/\/[^\s<>]+$/i.test(links[0]) ? links[0] : '';
}

function shareUnavailable() {
  return new Response(`<!doctype html><html lang="ar" dir="rtl"><meta charset="UTF-8">
<title>شارك رابطاً مع لا تنخدع</title><h1>افتح لا تنخدع لفحص الرابط</h1>
<p>افتح الموقع ثم الصق الرابط في الفاحص. يتطلب استقبال المشاركة تثبيت التطبيق في متصفح يدعمها.</p>
<a href="./#accessibility-tools">فتح لا تنخدع</a></html>`, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    }
  });
}

async function handleShare(event) {
  const page = await cachedFile(shellPage.href);
  if (!page) return shareUnavailable();

  let link = '';
  if (event.resultingClientId) {
    try {
      link = singleSharedLink(await readShareForm(event.request));
    } catch (_) {
      // An unreadable share leaves the same manual-paste fallback in the page.
    }
  }
  if (link) {
    if (pendingShares.size >= maxPendingShares) {
      pendingShares.delete(pendingShares.keys().next().value);
    }
    const clientId = event.resultingClientId;
    pendingShares.set(clientId, link);
    setTimeout(() => pendingShares.delete(clientId), 20_000);
  }
  return page;
}

self.addEventListener('fetch', (event) => {
  const {request} = event;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || url.search) return;

  if (url.href === sharePage.href && request.mode === 'navigate') {
    if (request.method === 'POST') event.respondWith(handleShare(event));
    if (request.method === 'GET') event.respondWith(Response.redirect(`${scope.href}#accessibility-tools`, 303));
    return;
  }
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate' && url.href === scope.href) {
    event.respondWith(fetchShell(request, shellPage.href));
  } else if (cacheableFiles.has(url.href)) {
    event.respondWith(fetchShell(request, url.href));
  }
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'take-shared-link' || !event.source?.id || !event.ports[0]) return;
  const clientId = event.source.id;
  const link = pendingShares.get(clientId) || '';
  pendingShares.delete(clientId);
  event.ports[0].postMessage({link});
});
