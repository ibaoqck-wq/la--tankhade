const assert = require('node:assert/strict');
const {createHash, generateKeyPairSync, sign} = require('node:crypto');
const test = require('node:test');
const {create} = require('../threat-snapshot-loader.js');
const {combineEvidence} = require('../link-intelligence.js');

const pageUrl = 'https://preview.example/site/';
const scriptUrl = `${pageUrl}threat-snapshot-loader.js?v=35`;
const assetPrefix = `${pageUrl}assets/threat-snapshot/`;
const target = 'https://sample.example/test?marker=not-for-transport';
const probe = 'https://safe.example/help';
const source = 'operator-reserved-test';
const license = 'CC0-1.0';
const clockStart = Date.parse('2027-01-09T00:00:00Z');
const structural = {valid: true, riskLevel: 'unknown'};
const keys = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const key = keys.publicKey.export({type: 'spki', format: 'der'}).toString('base64');
const policy = {key, source, license, minimumSequence: 2};

function fixture(changes = {}) {
  const manifest = Buffer.from(JSON.stringify({
    schemaVersion: 1, source, revision: 'fixture-v2', scope: 'production', license,
    generatedAt: '2027-01-08T00:00:00Z', expiresAt: '2027-01-10T00:00:00Z', sequence: 2,
    hashes: [createHash('sha256').update(target).digest('hex')], ...changes
  }));
  return {manifest, signature: sign('sha256', manifest, {key: keys.privateKey, dsaEncoding: 'ieee-p1363'})};
}

function setup(t, firstFixture = fixture(), {storage, options = {}} = {}) {
  let signedRelease = firstFixture;
  let now = clockStart;
  t.mock.method(Date, 'now', () => now);
  const received = [];
  const transport = async (url, init) => {
    received.push({url, init});
    if (!signedRelease) throw new Error('No connection');
    const item = url === `${assetPrefix}snapshot.json` ? signedRelease.manifest : signedRelease.signature;
    return item instanceof Response ? item : new Response(item);
  };
  const loader = create({scriptUrl, pageUrl, policy, transport, storage, ...options});
  return {loader, received, transport, advance: (ms) => { now += ms; }, publish: (item) => { signedRelease = item; }};
}

test('disabled or invalid policy never fetches an asset, including a foreign script origin', async () => {
  const unexpected = () => assert.fail('No transport expected');
  const off = create({scriptUrl, pageUrl, transport: unexpected});
  assert.equal(off.enabled, false);
  assert.equal(await off.lookup(target), undefined);
  for (const config of [{policy: {source}}, {policy, scriptUrl: 'https://foreign.example/list.js'},
    {policy, scriptUrl: undefined}]) {
    const loader = create({scriptUrl, pageUrl, transport: unexpected, ...config});
    assert.equal(loader.enabled, true);
    assert.equal((await loader.lookup(target)).status, 'unavailable');
  }
});

test('coalesces a real signed download into two fixed GETs and binds the result to the exact input', async (t) => {
  const {loader, received} = setup(t);
  assert.equal((await loader.lookup('not a URL')).status, 'unavailable');
  assert.equal(received.length, 0);
  const [match, miss] = await Promise.all([loader.lookup(target + '#section'), loader.lookup(probe)]);
  assert.deepEqual(received.map(({url}) => url).sort(), [`${assetPrefix}snapshot.json`, `${assetPrefix}snapshot.sig`]);
  for (const {init} of received) {
    assert.deepEqual({ ...init, signal: undefined }, {
      method: 'GET', mode: 'same-origin', credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer', signal: undefined
    });
  }
  assert.doesNotMatch(JSON.stringify(received), /not-for-transport|sample\.example|safe\.example/);
  assert.equal(match.status, 'match');
  assert.equal(match.generatedAt, '2027-01-08T00:00:00Z');
  assert.equal(match.expiresAt, '2027-01-10T00:00:00Z');
  assert.equal(combineEvidence(structural, {url: target, snapshot: match}).verdict, 'known-threat');
  assert.equal(combineEvidence(structural, {url: probe, snapshot: match}).verdict, 'unknown');
  assert.equal(miss.status, 'miss');
  assert.equal(combineEvidence(structural, {url: probe, snapshot: miss}).verdict, 'unknown');
  assert.equal((await loader.lookup(target)).status, 'match');
  assert.equal(received.length, 2);
});

test('rejects modified bytes, wrong source, license, test scope, signing key, or deployed sequence', async (t) => {
  const wrongKey = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}).publicKey
    .export({type: 'spki', format: 'der'}).toString('base64');
  const modified = fixture();
  modified.manifest = Buffer.from(modified.manifest.toString().replace('fixture-v2', 'fixture-v3'));
  t.mock.method(Date, 'now', () => clockStart);
  for (const [signed, candidate] of [[modified, policy], [fixture({source: 'different-source'}), policy],
    [fixture({license: 'CC-BY-4.0'}), policy], [fixture({scope: 'test'}), policy],
    [fixture(), {...policy, key: wrongKey}], [fixture({sequence: 1}), policy]]) {
    const loader = create({scriptUrl, pageUrl, policy: candidate,
      transport: async (url) => new Response(url.endsWith('.sig') ? signed.signature : signed.manifest)});
    const result = await loader.lookup(target);
    assert.equal(result.status, 'unavailable');
    assert.equal(combineEvidence(structural, {url: target, snapshot: result}).verdict, 'unknown');
  }
});

test('retains a verified list during an outage, subject to expiry, and throttles retry', async (t) => {
  const {loader, received, advance, publish} = setup(t, fixture({expiresAt: '2027-01-09T00:07:00Z'}));
  const first = await loader.lookup(target);
  assert.equal(first.status, 'match');
  publish(null);
  advance(300_000);
  assert.equal((await loader.lookup(target)).status, 'match');
  assert.equal((await loader.lookup(target)).status, 'match');
  assert.equal(received.length, 4);
  advance(120_000);
  assert.equal((await loader.lookup(target)).status, 'stale');
  assert.equal(combineEvidence(structural, {url: target, snapshot: first}).verdict, 'unknown');
  assert.equal(received.length, 4);
});

test('remembers only the signed sequence and rejects rollback on a new page', async (t) => {
  const records = new Map();
  const storage = {getItem: (name) => records.get(name), setItem: (name, value) => records.set(name, value)};
  const {loader, transport, publish} = setup(t, fixture({sequence: 3}), {storage});
  assert.equal((await loader.lookup(target)).status, 'match');
  assert.deepEqual([...records.values()], ['3']);
  assert.doesNotMatch(JSON.stringify([...records]), /not-for-transport|sample\.example|[a-f0-9]{64}/);
  publish(fixture({sequence: 2}));
  const restored = create({scriptUrl, pageUrl, policy, transport, storage});
  assert.equal((await restored.lookup(target)).status, 'unavailable');
  assert.deepEqual([...records.values()], ['3']);
});

test('rejects non-successful, redirected, and oversized responses without producing an alert', async (t) => {
  t.mock.method(Date, 'now', () => clockStart);
  const httpRedirect = new Response('{}');
  Object.defineProperty(httpRedirect, 'redirected', {value: true});
  const wrongFinalUrl = new Response('{}');
  Object.defineProperty(wrongFinalUrl, 'url', {value: 'https://foreign.example/list.json'});
  const oversizedHeader = new Response('{}', {headers: {'content-length': '2097153'}});
  const oversizedStream = new Response(new ReadableStream({start(controller) {
    controller.enqueue(new Uint8Array(2 * 1024 * 1024));
    controller.enqueue(new Uint8Array(1));
    controller.close();
  }}));
  const {signature} = fixture();
  for (const manifest of [new Response('missing', {status: 404}), httpRedirect, wrongFinalUrl, oversizedHeader, oversizedStream]) {
    const loader = create({scriptUrl, pageUrl, policy,
      transport: async (url) => url.endsWith('.sig') ? new Response(signature) : manifest});
    const result = await loader.lookup(target);
    assert.equal(result.status, 'unavailable');
    assert.equal(combineEvidence(structural, {url: target, snapshot: result}).alert, false);
  }
});

test('aborts a stalled pair with a three-second deadline and reports unavailable', async (t) => {
  t.mock.method(Date, 'now', () => clockStart);
  const inputs = [];
  const loader = create({scriptUrl, pageUrl, policy, transport: (url, init) => new Promise((resolve) => {
    inputs.push({url, init});
    // A late reply received during cancellation cannot produce an accepted result.
    init.signal.addEventListener('abort', () => resolve(new Response('late reply')), {once: true});
  })});
  const result = await loader.lookup(target);
  assert.equal(inputs.length, 2);
  assert.ok(inputs.every(({init}) => init.signal.aborted));
  assert.equal(result.status, 'unavailable');
  assert.equal((await loader.lookup(target)).status, 'unavailable');
  assert.equal(inputs.length, 2);
});
