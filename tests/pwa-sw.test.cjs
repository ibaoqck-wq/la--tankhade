const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');

const scope = 'https://app.example/la--tankhade/';
const source = readFileSync(resolve(__dirname, '../sw.js'), 'utf8');
const shellContents = '<!doctype html><title>Test shell</title>';
const sharedLink = 'https://destination.example/private-path?test=local-value#test-fragment';

function worker() {
  const listeners = new Map();
  const cachedURLs = [];
  const networkURLs = [];
  const timers = [];
  const cache = {
    addAll: async (requests) => cachedURLs.push(...requests),
    match: async (url) => url === `${scope}index.html` ? new Response(shellContents) : undefined
  };
  runInNewContext(source, {
    self: {
      registration: {scope},
      addEventListener: (name, listener) => listeners.set(name, listener)
    },
    caches: {open: async () => cache},
    fetch: async (request) => {
      networkURLs.push(request.url);
      throw new Error('Offline test');
    },
    URL,
    URLSearchParams,
    TextDecoder,
    Request,
    Response,
    setTimeout: (handler) => timers.push(handler)
  });
  return {
    cachedURLs,
    networkURLs,
    timers,
    install() {
      let completion;
      listeners.get('install')({waitUntil: (promise) => { completion = promise; }});
      return completion;
    },
    request(request, resultingClientId = '') {
      let response;
      listeners.get('fetch')({request, resultingClientId, respondWith: (promise) => { response = promise; }});
      return response;
    },
    claim(id) {
      let link;
      listeners.get('message')({
        data: {type: 'take-shared-link'},
        source: {id},
        ports: [{postMessage: (reply) => { link = reply.link; }}]
      });
      return link;
    }
  };
}

function sharePost(values) {
  const url = `${scope}share-target`;
  const request = new Request(url, {method: 'POST', body: new URLSearchParams(values)});
  return {url, method: 'POST', mode: 'navigate', headers: request.headers, body: request.body};
}

test('offline precache is limited to exact static same-origin shell resources', async () => {
  const app = worker();
  await app.install();
  assert(app.cachedURLs.some((request) => request.url === `${scope}index.html`));
  assert(app.cachedURLs.some((request) => request.url === `${scope}manifest.webmanifest`));
  assert(app.cachedURLs.every((request) => request.url.startsWith(scope) && request.credentials === 'omit'));
  assert(app.cachedURLs.every((request) => !/\/api\/|share-target|[?#]/.test(request.url)));
});

test('shared links are consumed once by the receiving client, without network or cache writes', async () => {
  const app = worker();
  const response = await app.request(sharePost({url: sharedLink}), 'receiver');
  assert.equal(await response.text(), shellContents);
  assert.equal(app.claim('another-window'), '');
  assert.equal(app.claim('receiver'), sharedLink);
  assert.equal(app.claim('receiver'), '');
  assert.deepEqual(app.cachedURLs, []);
  assert.deepEqual(app.networkURLs, []);
});

test('share requires a single bounded web URL and expires unread input', async () => {
  const app = worker();
  await app.request(sharePost({text: `Example ${sharedLink}`}), 'receiver');
  app.timers[0]();
  assert.equal(app.claim('receiver'), '');
  await app.request(sharePost({text: `${sharedLink} https://second.example/`}), 'receiver');
  assert.equal(app.claim('receiver'), '');
  await app.request(sharePost({text: 'a'.repeat(132 * 1024)}), 'receiver');
  assert.equal(app.claim('receiver'), '');
});

test('worker returns the shell when offline and leaves API calls to the network', async () => {
  const app = worker();
  const response = await app.request({url: scope, method: 'GET', mode: 'navigate'});
  assert.equal(await response.text(), shellContents);
  assert.equal(app.request({url: `${scope}api/metrics`, method: 'GET', mode: 'cors'}), undefined);
  assert.equal(app.request({url: `${scope}api/assessments`, method: 'POST', mode: 'cors'}), undefined);
  assert.deepEqual(app.networkURLs, [scope]);
});
