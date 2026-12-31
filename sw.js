const scope = new URL(self.registration.scope);
const shellPage = new URL('index.html', scope);
const sharePage = new URL('share-target', scope);
const workerScript = new URL('sw.js', scope);
const trainingAssets = new URL('assets/training/', scope);
const cachePrefix = `la-tankhade-shell:${scope.href}:`;
// Increment the version when releasing any of the cached shell files.
const shellVersion = 35;
const cacheName = `${cachePrefix}${shellVersion}`;
const shellFiles = [
  'index.html',
  'styles.css',
  'platform.css',
  'experience.css',
  'experience.js',
  'app.js',
  'assets/vendor/tldts-7.6.5.umd.min.js',
  'domain-boundaries.js',
  'authority-registry.js',
  'authority-identity.js',
  'link-scanner.js',
  'link-intelligence.js',
  'threat-snapshot-loader.js',
  'fraud-analyzer.js',
  'analysis-worker.js',
  'message-ocr.js',
  'training.css',
  'training.js',
  'community.css',
  'community.js',
  'impact.css',
  'impact.js',
  'accessibility.css',
  'accessibility.js',
  'voice-commands.js',
  'voice-backup.js',
  'voice-pcm-processor.js',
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
  'assets/training/call.mp3',
  'assets/training/call-applied.mp3',
  'assets/training/call-expert.mp3',
  'assets/training/call-expert-followup.mp3'
].map((path) => new URL(path, scope).href);
const cacheableFiles = new Set(shellFiles);
const ocrPrefix = `la-tankhade-ocr:${scope.href}:`;
const ocrCache = `${ocrPrefix}7`;
const ocrAssetPaths = new Set([
  'tesseract.min.js', 'worker.min.js', 'tesseract-core-lstm.wasm.js', 'ara.traineddata.gz', 'eng.traineddata.gz'
].map((name) => new URL(`assets/ocr/v7/${name}`, scope).href));
const versionedShellFiles = new Set(shellFiles.filter((url) => /\.(?:css|js)$/.test(url)));
const requiredPageAssets = shellFiles.filter((url) => /\.(?:css|js|woff2)$/.test(url));
const shellVersionMarker = /<meta\s+name="latenkhade-shell-version"\s+content="(\d+)"\s*\/?>/i;
const pendingShares = new Map();
const maxPendingShares = 8;
const maxShareBytes = 128 * 1024;
const maxLinkCharacters = 8192;
const shellInstallTimeout = 30_000;
const shellRepairTimeout = 8_000;
let pendingRepair;

async function withShellDeadline(timeoutMs, operation) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await operation(controller.signal);
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

async function precacheShell(signal) {
  const responses = await Promise.all(shellFiles.map(async (url) => {
    const key = new URL(url);
    const html = key.href === shellPage.href;
    if (html || versionedShellFiles.has(url)) key.searchParams.set('v', shellVersion);
    const request = new Request(key, {cache: 'reload', credentials: 'omit', redirect: 'error', signal});
    const response = await fetch(request);
    const type = response.headers.get('content-type')?.split(';', 1)[0].toLowerCase();
    if (!response.ok || (html && type !== 'text/html') ||
        (key.pathname.endsWith('.css') && type !== 'text/css') ||
        (key.pathname.endsWith('.js') && !/^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(type))) {
      throw new Error('Shell asset unavailable');
    }
    if (html) {
      if (Number(shellVersionMarker.exec(await response.clone().text())?.[1]) !== shellVersion) {
        throw new Error('Shell page version does not match this worker');
      }
    } else {
      // Finish every download before writing this cache generation.
      await response.clone().blob();
    }
    return [url, response];
  }));
  const cache = await caches.open(cacheName);
  await Promise.all(responses.map(([url, response]) => cache.put(url, response)));
}

self.addEventListener('install', (event) => event.waitUntil(withShellDeadline(shellInstallTimeout, precacheShell)));

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const oldCaches = names.filter((name) => {
      const revision = name.slice(cachePrefix.length);
      return (name.startsWith(cachePrefix) && /^\d+$/.test(revision) && Number(revision) < shellVersion)
        || (name.startsWith(ocrPrefix) && name !== ocrCache);
    });
    await Promise.all(oldCaches.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

function repairShell() {
  if (!pendingRepair) {
    pendingRepair = withShellDeadline(shellRepairTimeout, async (signal) => {
      const deployedWorker = await fetch(new Request(workerScript, {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal
      }));
      if (!deployedWorker.ok) return false;
      const version = /^const shellVersion = (\d+);$/m.exec(await deployedWorker.text())?.[1];
      if (Number(version) !== shellVersion) return false;
      await precacheShell(signal);
      return true;
    }).catch(() => false).finally(() => { pendingRepair = undefined; });
  }
  return pendingRepair;
}

async function cachedFile(url) {
  const cache = await caches.open(cacheName);
  function match() {
    return url === shellPage.href ? completeCachedPage(cache) : cache.match(url);
  }
  const current = await match();
  if (current || !await repairShell()) return current;
  return match();
}

async function completeCachedPage(cache) {
  const [page, ...assets] = await Promise.all([shellPage.href, ...requiredPageAssets].map((url) => cache.match(url)));
  if (assets.every(Boolean)) return page;
  return undefined;
}

async function audioRange(response, range) {
  const file = await response.blob();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  headers.set('Accept-Ranges', 'bytes');
  let start;
  let end;
  if (match && (match[1] || match[2])) {
    start = match[1] ? Number(match[1]) : Math.max(0, file.size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(file.size - 1, Number(match[2])) : file.size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    headers.set('Content-Range', `bytes */${file.size}`);
    return new Response(null, {status: 416, headers});
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${file.size}`);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(file.slice(start, end + 1), {status: 206, headers});
}

async function serveShell(request, key) {
  try {
    const cached = await cachedFile(key);
    if (cached) {
      const range = key.startsWith(trainingAssets.href) && request.headers.get('range');
      return range ? await audioRange(cached, range) : cached;
    }
  } catch (_) {
    // Avoid combining a newer deployment with an older cached page.
  }
  return request.mode === 'navigate' ? offlineUnavailable() : Response.error();
}

function offlineUnavailable() {
  return new Response(`<!doctype html><html lang="ar" dir="rtl"><meta charset="UTF-8">
<title>لا يوجد اتصال | لاتنخدع</title><h1>لا يوجد اتصال</h1>
<p>اتصل بالإنترنت لإعادة تحميل الواجهة. إذا استمرت المشكلة، أغلق التطبيق وافتحه من جديد.</p>
<a href="./">إعادة المحاولة</a></html>`, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    }
  });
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
<title>شارك رابطاً مع لاتنخدع</title><h1>افتح لاتنخدع لفحص الرابط</h1>
<p>افتح الموقع ثم الصق الرابط في الفاحص. يتطلب استقبال المشاركة تثبيت التطبيق في متصفح يدعمها.</p>
<a href="./#accessibility-tools">فتح لاتنخدع</a></html>`, {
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
  let page;
  try {
    page = await cachedFile(shellPage.href);
  } catch (_) {
    return shareUnavailable();
  }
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

async function serveOcrAsset(request) {
  const cache = await caches.open(ocrCache).catch(() => null);
  const cached = cache && await cache.match(request).catch(() => null);
  if (cached) return cached;
  const response = await fetch(request, {credentials: 'omit', redirect: 'error'});
  const type = response.headers.get('content-type')?.split(';', 1)[0].toLowerCase();
  const expected = request.url.endsWith('.js') ? /^(?:text|application)\/(?:x-)?(?:java|ecma)script$/
    : /^application\/(?:x-gzip|gzip|octet-stream)$/;
  if (cache && response.ok && expected.test(type || '')) {
    await cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const {request} = event;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;

  // Old workers ignore query URLs; the new worker keeps versioned assets available offline.
  const original = `${url.origin}${url.pathname}`;
  const revision = url.searchParams.get('v');
  const validVersionedAsset = url.searchParams.size === 1
    && revision !== null
    && /^\d+$/.test(revision)
    && Number(revision) >= 17
    && Number(revision) <= shellVersion
    && versionedShellFiles.has(original);
  if (request.method === 'GET' && validVersionedAsset) {
    event.respondWith(serveShell(request, original));
    return;
  }
  if (url.search) return;

  if (url.href === sharePage.href && request.mode === 'navigate') {
    if (request.method === 'POST') event.respondWith(handleShare(event));
    if (request.method === 'GET') event.respondWith(Response.redirect(`${scope.href}#accessibility-tools`, 303));
    return;
  }
  if (request.method !== 'GET') return;
  if (request.mode !== 'navigate' && ocrAssetPaths.has(url.href)) {
    event.respondWith(serveOcrAsset(request));
    return;
  }
  if (request.mode === 'navigate' && url.href === scope.href) {
    event.respondWith(serveShell(request, shellPage.href));
  } else if (cacheableFiles.has(url.href)) {
    event.respondWith(serveShell(request, url.href));
  }
});

async function acceptUpdate(client, reply) {
  const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
  if (windows.some((other) => other.id !== client.id && other.url.startsWith(scope.href))) {
    reply.postMessage({update: 'other-tabs'});
    return;
  }
  await self.skipWaiting();
  reply.postMessage({update: 'accepted'});
}

self.addEventListener('message', (event) => {
  const client = event.source;
  const reply = event.ports[0];
  if (!client?.id || client.type !== 'window' || !client.url.startsWith(scope.href) || !reply) return;
  if (event.data?.type === 'activate-shell-update') {
    event.waitUntil(acceptUpdate(client, reply));
  } else if (event.data?.type === 'take-shared-link') {
    const link = pendingShares.get(client.id) || '';
    pendingShares.delete(client.id);
    reply.postMessage({link});
  }
});
