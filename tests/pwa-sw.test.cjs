const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');

const scope = 'https://app.example/la--tankhade/';
const source = readFileSync(resolve(__dirname, '../sw.js'), 'utf8');
const shellVersion = Number(/^const shellVersion = (\d+);$/m.exec(source)[1]);
const cachePrefix = `la-tankhade-shell:${scope}:`;
const shellURL = `${scope}index.html`;
const audioURL = `${scope}assets/training/call.mp3`;
const makeShell = (version) => `<!doctype html><title>Test shell</title><meta name="latenkhade-shell-version" content="${version}">`;
const shellContents = makeShell(shellVersion);
const assetPaths = /^const shellFiles = \[([\s\S]*?)\]\.map/m.exec(source)[1];
const shellAssets = Array.from(assetPaths.matchAll(/'([^']+)'/g), ([, relative]) => scope + relative);
const sharedLink = 'https://destination.example/private-path?test=local-value#test-fragment';

function worker({initialFiles = true, missingAssets = [], deployedVersion, wrongPageVersion,
  failedAsset, invalidMimeAsset, interceptFetch, windows = [], cacheNames = []} = {}) {
  const listeners = new Map();
  const files = new Set(initialFiles ? shellAssets.filter((url) => !missingAssets.includes(url)) : []);
  const cachedURLs = [];
  const networkURLs = [];
  const networkRequests = [];
  const timers = [];
  const deletedCaches = [];
  let acceptedUpdates = 0;
  const cache = {
    put: async (url) => {
      cachedURLs.push(url);
      files.add(url);
    },
    match: async (url) => {
      if (!files.has(url)) return undefined;
      if (url === audioURL) return new Response('audio-sample', {headers: {'Content-Type': 'audio/mpeg'}});
      return new Response(shellContents);
    }
  };
  runInNewContext(source, {
    self: {
      registration: {scope},
      addEventListener: (name, listener) => listeners.set(name, listener),
      clients: {matchAll: async () => windows, claim: async () => {}},
      skipWaiting: async () => { acceptedUpdates += 1; }
    },
    caches: {
      open: async () => cache,
      keys: async () => cacheNames,
      delete: async (name) => deletedCaches.push(name)
    },
    fetch: async (request) => {
      networkURLs.push(request.url);
      networkRequests.push(request);
      const intercepted = interceptFetch?.(request);
      if (intercepted) return intercepted;
      if (deployedVersion !== undefined && request.url === `${scope}sw.js`) {
        return new Response(`const shellVersion = ${deployedVersion};`);
      }
      const key = request.url.split('?')[0];
      if (shellAssets.includes(key)) {
        if (key === failedAsset) return new Response('unavailable', {status: 503});
        if (key === invalidMimeAsset) return new Response('<html>Incorrect response</html>', {headers: {'Content-Type': 'text/html'}});
        if (key === shellURL) return new Response(makeShell(wrongPageVersion ?? shellVersion), {headers: {'Content-Type': 'text/html'}});
        const mime = key.endsWith('.js') ? 'text/javascript' : key.endsWith('.css') ? 'text/css' : 'application/octet-stream';
        return new Response(shellContents, {headers: {'Content-Type': mime}});
      }
      throw new Error('Offline test');
    },
    URL,
    URLSearchParams,
    TextDecoder,
    Headers,
    Request,
    Response,
    AbortController,
    setTimeout: (handler) => timers.push(handler) - 1,
    clearTimeout: (index) => { timers[index] = undefined; }
  });
  return {
    cachedURLs,
    networkURLs,
    networkRequests,
    timers,
    deletedCaches,
    get acceptedUpdates() { return acceptedUpdates; },
    lifecycle(name) {
      let completion;
      listeners.get(name)({waitUntil: (promise) => { completion = promise; }});
      return completion;
    },
    request(request, resultingClientId = '') {
      let response;
      listeners.get('fetch')({request, resultingClientId, respondWith: (promise) => { response = promise; }});
      return response;
    },
    async message(type, id, url = scope) {
      let reply;
      let handling;
      listeners.get('message')({
        data: {type},
        source: {id, url, type: 'window'},
        ports: [{postMessage: (response) => { reply = response; }}],
        waitUntil: (promise) => { handling = promise; }
      });
      await handling;
      return reply;
    },
    async claim(id) {
      const result = await this.message('take-shared-link', id);
      return result.link;
    }
  };
}

function sharePost(values) {
  const url = `${scope}share-target`;
  const request = new Request(url, {method: 'POST', body: new URLSearchParams(values)});
  return {url, method: 'POST', mode: 'navigate', headers: request.headers, body: request.body};
}

const navigate = {url: scope, method: 'GET', mode: 'navigate'};

test('offline precache is limited to exact static same-origin shell resources', async () => {
  const app = worker();
  await app.lifecycle('install');
  assert(app.cachedURLs.includes(shellURL));
  assert(app.cachedURLs.includes(`${scope}manifest.webmanifest`));
  assert(app.networkRequests.every((request) => request.url.startsWith(scope) && request.credentials === 'omit'));
  assert(app.cachedURLs.every((url) => !/\/api\/|share-target|[?#]/.test(url)));
  assert(app.networkURLs.includes(`${shellURL}?v=${shellVersion}`));
  assert(app.networkURLs.includes(`${scope}styles.css?v=${shellVersion}`));
  assert(app.networkURLs.includes(`${scope}app.js?v=${shellVersion}`));
});

test('a failed, stale or incorrectly typed release cannot replace the active cache', async () => {
  for (const variant of [
    {failedAsset: `${scope}styles.css`},
    {invalidMimeAsset: `${scope}app.js`},
    {wrongPageVersion: shellVersion - 1}
  ]) {
    const app = worker(variant);
    await assert.rejects(app.lifecycle('install'), /shell/i);
    assert.deepEqual(app.cachedURLs, []);
    assert.deepEqual(app.deletedCaches, []);
    assert.equal(await (await app.request(navigate)).text(), shellContents);
  }
});

test('missing styles or scripts cannot expose an incomplete offline page', async () => {
  for (const path of ['styles.css', 'app.js']) {
    const app = worker({missingAssets: [scope + path]});
    const response = await app.request(navigate);
    assert.equal(response.status, 503);
    assert.match(await response.text(), /إعادة المحاولة/);
    assert.deepEqual(app.networkURLs, [`${scope}sw.js`]);
  }
});

test('shared links are consumed once by the receiving client, without network or cache writes', async () => {
  const app = worker();
  const response = await app.request(sharePost({url: sharedLink}), 'receiver');
  assert.equal(await response.text(), shellContents);
  assert.equal(await app.claim('another-window'), '');
  assert.equal(await app.message('take-shared-link', 'receiver', 'https://app.example/other-app/'), undefined);
  assert.equal(await app.claim('receiver'), sharedLink);
  assert.equal(await app.claim('receiver'), '');
  assert.deepEqual(app.cachedURLs, []);
  assert.deepEqual(app.networkURLs, []);
});

test('share requires a single bounded web URL and expires unread input', async () => {
  const app = worker();
  await app.request(sharePost({text: `Example ${sharedLink}`}), 'receiver');
  app.timers[0]();
  assert.equal(await app.claim('receiver'), '');
  await app.request(sharePost({text: `${sharedLink} https://second.example/`}), 'receiver');
  assert.equal(await app.claim('receiver'), '');
  await app.request(sharePost({text: 'a'.repeat(132 * 1024)}), 'receiver');
  assert.equal(await app.claim('receiver'), '');
});

test('active shell is served cache-first and API calls are left to the network', async () => {
  const app = worker();
  const response = await app.request(navigate);
  assert.equal(await response.text(), shellContents);
  assert.equal(app.request({url: `${scope}api/metrics`, method: 'GET', mode: 'cors'}), undefined);
  assert.equal(app.request({url: `${scope}api/assessments`, method: 'POST', mode: 'cors'}), undefined);
  assert.deepEqual(app.networkURLs, []);
});

test('missing cache recovers only when the deployed revision matches the active worker', async () => {
  const matching = worker({initialFiles: false, deployedVersion: shellVersion});
  assert.equal(await (await matching.request(navigate)).text(), shellContents);
  assert.equal(matching.networkURLs[0], `${scope}sw.js`);
  assert(matching.networkURLs.includes(`${scope}app.js?v=${shellVersion}`));
  assert(matching.cachedURLs.length > 20);

  for (const deployedVersion of [shellVersion + 1, undefined]) {
    const unavailable = worker({initialFiles: false, deployedVersion});
    const response = await unavailable.request(navigate);
    assert.equal(response.status, 503);
    assert.match(await response.text(), /لا يوجد اتصال/);
    assert.deepEqual(unavailable.cachedURLs, []);
  }
});

test('a stalled repair releases waiting navigations and can be retried', async () => {
  let startProbe;
  const reachedProbe = new Promise((resolve) => { startProbe = resolve; });
  let stall = true;
  const app = worker({initialFiles: false, deployedVersion: shellVersion, interceptFetch(request) {
    if (!stall || request.url !== `${scope}sw.js`) return undefined;
    startProbe();
    return new Promise((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), {once: true});
    });
  }});

  const requests = [app.request(navigate), app.request(navigate)];
  await reachedProbe;
  app.timers[0]();
  assert.deepEqual((await Promise.all(requests)).map((response) => response.status), [503, 503]);
  assert.deepEqual(app.networkURLs, [`${scope}sw.js`]);
  assert.deepEqual(app.cachedURLs, []);

  stall = false;
  assert.equal(await (await app.request(navigate)).text(), shellContents);
});

test('update waits for consent and refuses takeover while another app page is open', async () => {
  const windows = [{id: 'sender', url: scope}, {id: 'another-tab', url: `${scope}index.html`}];
  const app = worker({windows});
  assert.equal(app.acceptedUpdates, 0);
  assert.equal((await app.message('activate-shell-update', 'sender')).update, 'other-tabs');
  assert.equal(app.acceptedUpdates, 0);
  windows[1].url = 'https://app.example/unrelated-app/';
  assert.equal((await app.message('activate-shell-update', 'sender')).update, 'accepted');
  assert.equal(app.acceptedUpdates, 1);
});

test('activation discards only older versions of the same scope', async () => {
  const oldCache = `${cachePrefix}${shellVersion - 1}`;
  const app = worker({cacheNames: [oldCache, `${cachePrefix}${shellVersion}`, `${cachePrefix}${shellVersion + 1}`, 'unrelated']});
  await app.lifecycle('activate');
  assert.deepEqual(app.deletedCaches, [oldCache]);
});

test('offline training audio supports byte ranges', async () => {
  const app = worker();
  const request = new Request(audioURL, {headers: {Range: 'bytes=6-11'}});
  const response = await app.request(request);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 6-11/12');
  assert.equal(await response.text(), 'sample');
  assert.deepEqual(app.networkURLs, []);
});

test('versioned refresh assets retain offline support without intercepting other query URLs', async () => {
  const app = worker();
  await app.lifecycle('install');
  for (const path of ['styles.css', 'app.js', 'analysis-worker.js', 'fraud-analyzer.js', 'impact.js']) {
    const refreshed = await app.request({url: `${scope}${path}?v=${shellVersion}`, method: 'GET', mode: 'cors'});
    assert.equal(await refreshed.text(), shellContents);
  }
  assert.equal(app.request({url: `${scope}styles.css?v=999`, method: 'GET', mode: 'cors'}), undefined);
  assert.equal(app.request({url: `${scope}?site-refresh=${shellVersion}`, method: 'GET', mode: 'navigate'}), undefined);
});

test('the new speech-command JavaScript remains an offline cached asset', async () => {
  const app = worker();
  await app.lifecycle('install');
  const res = await app.request({url: `${scope}accessibility.js?v=${shellVersion}`, method:'GET', mode:'cors'});
  assert.equal(await res.text(), shellContents);
});
