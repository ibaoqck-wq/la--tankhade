const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { inspectUrl } = require('../link-scanner.js');
const intelligence = require('../link-intelligence.js');
const data = require('../data/link-threat-fixtures.json');
const list = require('../data/link-threat-snapshot.json');

const { canonicalLinkKey, digestLinkKey, openSnapshot, openPinnedSnapshot, openSignedSnapshot, combineEvidence,
  attestTestEvidence, createMockReputationClient } = intelligence;
const current = new Date('2026-12-12T00:00:00Z');
const exact = data.urls[0];
const altered = exact.replace(/#.*$/, '') + (exact.includes('?') ? '&' : '?') + 'fixture=other';
const clean = inspectUrl('https://reference.example/policy');
const suspicious = inspectUrl('https://alias@reference.example/');
const invalid = inspectUrl('hxxps://reference.example/policy');

function pin(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('exact HTTP keys share standard URL parsing and preserve scope', async () => {
  const raw = 'HTTPS://EXAMPLE.org:443/a/../folder?q=one&token=fixture#tab';
  const key = 'https://example.org/folder?q=one&token=fixture';
  assert.equal(canonicalLinkKey(raw), key);
  assert.equal(await digestLinkKey(raw), pin(Buffer.from(key)));
  assert.notEqual(canonicalLinkKey(raw.replace('q=one&token=fixture', 'token=fixture&q=one')), key);
  assert.notEqual(canonicalLinkKey(raw.replace('HTTPS://', 'http://')), key);
  assert.notEqual(canonicalLinkKey(raw.replace('EXAMPLE.org:', 'EXAMPLE.org.:')), key);
  for (const input of ['example.org', '//example.org', 'hxxps://example.org',
    'https:///example.org', 'https://user:fixture@example.org', 'https://@example.org',
    'https://example.org/path\u202e', '\nhttps://example.org/path', 'https://example.org/\\path',
    'https://example.org/' + 'a'.repeat(8192)]) {
    assert.equal(canonicalLinkKey(input), null, input);
  }
});

test('a fresh test snapshot matches full digests locally with an explicit research opt-in', async () => {
  const snapshot = openSnapshot(list, { now: current, allowTest: true });
  assert.equal(snapshot.status, 'ready');
  const match = await snapshot.lookup(exact);
  const miss = await snapshot.lookup(altered);
  assert.equal(match.status, 'match');
  assert.equal(match.scope, 'test');
  for (const key of ['source', 'revision', 'license', 'generatedAt', 'expiresAt']) assert.equal(match[key], list[key]);
  assert.equal(combineEvidence(clean, { url: altered, snapshot: match, allowTest: true }).verdict, 'unknown');
  assert.equal(combineEvidence(clean, { snapshot: match, allowTest: true }).verdict, 'unknown');
  assert.equal(miss.status, 'miss');
  assert.equal(combineEvidence(clean, { url: exact, snapshot: match }).verdict, 'unknown');
  assert.equal(combineEvidence(clean, { url: exact, snapshot: match, allowTest: true }).verdict, 'known-threat');
  assert.equal(combineEvidence(clean, { url: altered, snapshot: miss, allowTest: true }).verdict, 'unknown');
  assert.equal(combineEvidence(suspicious, { url: altered, snapshot: miss, allowTest: true }).verdict, 'suspicious');
  assert.equal(combineEvidence(invalid, { url: exact, snapshot: match, allowTest: true }).verdict, 'unassessable');
  assert.equal(combineEvidence(invalid).alert, true);
  assert.equal(openSnapshot(list, { now: current }).status, 'unavailable');
  assert.equal(combineEvidence(clean, { url: exact, snapshot: {...match}, allowTest: true }).verdict, 'unknown');
  assert.doesNotMatch(JSON.stringify(match), /https?:|fixture=/i);
});

test('pins complete bytes and never accepts production manifests through the test opener', async () => {
  const bytes = Buffer.from(JSON.stringify({...list, scope: 'production'}));
  const expectedSha256 = pin(bytes);
  assert.equal(openSnapshot({...list, scope: 'production'}, { now: current, allowTest: true }).status,
    'unavailable');
  const snapshot = await openPinnedSnapshot(bytes, { expectedSha256, now: current });
  assert.equal(snapshot.status, 'ready');
  assert.equal(combineEvidence(clean, { url: exact, snapshot: await snapshot.lookup(exact) }).verdict, 'known-threat');
  bytes[bytes.length - 1] ^= 1;
  assert.equal((await openPinnedSnapshot(bytes, { expectedSha256, now: current })).status, 'unavailable');
  const testBytes = fs.readFileSync(require.resolve('../data/link-threat-snapshot.json'));
  assert.equal((await openPinnedSnapshot(testBytes, { expectedSha256: pin(testBytes), now: current })).status,
    'unavailable');
  assert.equal((await openPinnedSnapshot(testBytes,
    { expectedSha256: pin(testBytes), now: current, allowTest: true })).status, 'ready');
});

test('requires exact signed data, an authorized source and license, and a sequence checkpoint', async () => {
  const subtle = globalThis.crypto.subtle;
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const { publicKey, privateKey } = await subtle.generateKey(algorithm, false, ['sign', 'verify']);
  const wrong = await subtle.generateKey(algorithm, false, ['sign', 'verify']);
  const manifest = { ...list, scope: 'production', sequence: 12 };
  const now = new Date(current);
  const options = { publicKey, expectedSource: manifest.source, allowedLicense: manifest.license,
    minimumSequence: 12, now };
  async function seal(fields = {}) {
    const bytes = new TextEncoder().encode(JSON.stringify({ ...manifest, ...fields }));
    const signature = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, bytes));
    return { bytes, signature };
  }

  const payload = await seal();
  const ready = await openSignedSnapshot(payload.bytes, { ...options, signature: payload.signature });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.sequence, 12);
  const match = await ready.lookup(exact);
  assert.equal(match.sequence, 12);
  assert.equal(combineEvidence(clean, { url: exact, snapshot: match }).verdict, 'known-threat');

  for (const changed of [
    { publicKey: wrong.publicKey }, { publicKey: privateKey }, { minimumSequence: 13 }, { minimumSequence: 0 },
    { expectedSource: 'other-source' }, { allowedLicense: 'MIT' }, { signature: payload.signature.subarray(1) }
  ]) {
    assert.equal((await openSignedSnapshot(payload.bytes, { ...options, signature: payload.signature, ...changed })).status,
      'unavailable');
  }
  const changedBytes = new Uint8Array(payload.bytes);
  changedBytes[changedBytes.length - 1] ^= 1;
  assert.equal((await openSignedSnapshot(changedBytes, { ...options, signature: payload.signature })).status, 'unavailable');
  for (const changed of [
    { schemaVersion: 2 }, { sequence: 11 }, { sequence: '12' }, { scope: 'test' }, { featureFlags: {} }
  ]) {
    const invalid = await seal(changed);
    assert.equal((await openSignedSnapshot(invalid.bytes, { ...options, signature: invalid.signature })).status, 'unavailable');
  }

  now.setTime(Date.parse(manifest.expiresAt));
  assert.equal((await openSignedSnapshot(payload.bytes, { ...options, signature: payload.signature })).status, 'stale');
  assert.equal((await ready.lookup(exact)).status, 'stale');
  assert.equal(combineEvidence(clean, { url: exact, snapshot: match }).verdict, 'unknown');
});

test('rejects invalid manifests and never revives expired evidence within a snapshot', async () => {
  for (const addition of [{generatedAt: '2026-02-30T00:00:00Z'}, {generatedAt: '2027-01-05T00:00:00Z'},
    {expiresAt: '2030-01-01T00:00:00Z'}, {hashes: [...list.hashes].reverse()},
    {hashes: [...list.hashes, list.hashes.at(-1)]}, {hashes: []}, {hashes: ['bad-hash']},
    {source: 'https://example.org'}, {revision: null}, {schemaVersion: 2}]) {
    assert.equal(openSnapshot({...list, ...addition}, { now: current, allowTest: true }).status, 'unavailable');
  }
  const now = new Date(current);
  const snapshot = openSnapshot(list, { now, allowTest: true });
  const oldMatch = await snapshot.lookup(exact);
  now.setTime(Date.parse(list.expiresAt));
  assert.equal((await snapshot.lookup(exact)).status, 'stale');
  assert.equal(combineEvidence(clean, { url: exact, snapshot: oldMatch, allowTest: true }).verdict, 'unknown');
  assert.equal(openSnapshot(list, { now, allowTest: true }).status, 'stale');
  now.setTime(current.getTime());
  assert.equal((await snapshot.lookup(exact)).status, 'stale');
});

test('one local model signal can add suspicion, and abstentions never reduce suspicion', () => {
  const model = {kind: 'model', status: 'alert', source: 'study-v1', scope: 'test'};
  assert.equal(combineEvidence(clean, {model}).verdict, 'unknown');
  assert.equal(combineEvidence(clean, {model: {...model, scope: 'production'}}).verdict, 'unknown');
  assert.equal(combineEvidence(clean, {model: {...model, scope: 'production'}, allowTest: true}).verdict, 'unknown');
  assert.equal(combineEvidence(clean, {model: {...model, scope: undefined}, allowTest: true}).verdict, 'unknown');
  assert.equal(combineEvidence(clean, {model, allowTest: true}).verdict, 'suspicious');
  assert.equal(combineEvidence(suspicious, {model: {...model, status: 'abstain'}, allowTest: true}).verdict,
    'suspicious');
  assert.equal(combineEvidence(clean, {model: {...model, status: 'below-threshold'}, allowTest: true}).verdict,
    'unknown');
});

test('mock reputation requires affirmative approval and match confirmation beyond a prefix', async () => {
  const hash = await digestLinkKey(exact);
  const other = hash.slice(0, 8) + (hash[8] === 'a' ? 'b' : 'a') + hash.slice(9);
  let count = 0;
  const client = createMockReputationClient(({ prefix, signal, ...rest }) => {
    count += 1;
    assert.equal(prefix, hash.slice(0, 8));
    assert.equal(signal.aborted, false);
    assert.deepEqual(rest, {});
    return { fullHashes: count === 1 ? [other] : [other, hash] };
  });
  assert.equal((await client.check(exact)).status, 'not-checked');
  assert.equal(count, 0);
  assert.equal((await client.check('https://fixture:secret@example.org', {approved: true})).status, 'unavailable');
  assert.equal(count, 0);
  assert.equal((await client.check(exact, {approved: true})).status, 'miss');
  const match = await client.check(exact, {approved: true});
  assert.equal(match.status, 'match');
  assert.equal(combineEvidence(clean, {url: exact, external: match}).verdict, 'unknown');
  assert.equal(combineEvidence(clean, {url: exact, external: match, allowTest: true}).verdict, 'known-threat');
});

test('timeouts, malformed provider responses, and transport errors are treated as unavailable', async () => {
  let received;
  const timeout = createMockReputationClient(({signal}) => {
    received = signal;
    return new Promise(() => {});
  }, {timeoutMs: 10});
  assert.equal((await timeout.check(exact, {approved: true})).status, 'unavailable');
  assert.equal(received.aborted, true);
  const invalidResponse = createMockReputationClient(() => ({fullHashes: ['1234']}));
  const exception = createMockReputationClient(() => Promise.reject(new Error('fixture')));
  for (const mock of [invalidResponse, exception]) {
    assert.equal((await mock.check(exact, {approved: true})).status, 'unavailable');
  }
});

test('adds only affirmative attested observations, with reachability always separate', () => {
  const now = new Date(current);
  const observation = {
    observedAt: '2026-12-12T00:00:00Z', expiresAt: '2026-12-12T01:00:00Z', source: 'test-fixture'
  };
  const attest = (fields, url = exact) => attestTestEvidence(url, { ...observation, ...fields }, { now });
  const combine = (options, result = clean) => combineEvidence(result, { url: exact, allowTest: true, ...options });
  const reachable = attest({ kind: 'destination', status: 'reachable', dns: 'resolved', tls: 'valid' });
  const unavailable = attest({ kind: 'destination', status: 'unreachable', dns: 'unresolved' });
  const unknownContent = attest({ kind: 'content', status: 'unassessable' });
  const benignContent = attest({ kind: 'content', status: 'no-alert', signals: ['password-form'] });
  const alarmingContent = attest({ kind: 'content', status: 'alert',
    signals: ['password-form', 'authority-mismatch-sensitive-form'] });
  const external = attest({ kind: 'external', status: 'alert' });

  assert.equal(combine({ destination: reachable, content: benignContent }).verdict, 'unknown');
  assert.equal(combine({ destination: unavailable, content: unknownContent }).verdict, 'unknown');
  assert.equal(combine({ destination: unavailable }).layers.destination.status, 'unreachable');
  assert.equal(combine({ content: unknownContent }).layers.content.status, 'unassessable');
  assert.equal(combine({ destination: reachable, content: benignContent }, suspicious).verdict, 'suspicious');
  assert.equal(combine({ content: alarmingContent }).verdict, 'suspicious');
  assert.equal(combine({ external }).verdict, 'suspicious');
  assert.equal(combine({ content: alarmingContent, allowTest: false }).verdict, 'unknown');
  assert.equal(combine({ content: alarmingContent, allowTest: 'true' }).verdict, 'unknown');
  assert.equal(combine({ content: alarmingContent, url: altered }).verdict, 'unknown');
  assert.equal(combine({ content: { ...alarmingContent } }).verdict, 'unknown');
  assert.equal(combine({ content: { ...alarmingContent, status: 'stale' } }).layers.content.status, 'unavailable');
  assert.equal(combine({ content: alarmingContent }, invalid).verdict, 'unassessable');
  assert.ok(Object.isFrozen(alarmingContent.signals));
  assert.doesNotMatch(JSON.stringify(combine({ destination: reachable, content: alarmingContent })), /https?:|fixture=/);

  for (const fields of [
    { scope: 'production' }, { source: 'https://provided.example' }, { expiresAt: '2026-12-14T00:00:00Z' },
    { observedAt: '2026-12-12T00:15:00Z' }, { signals: [exact] }, { signals: 'password-form' }
  ]) {
    assert.equal(attest({ kind: 'content', status: 'alert', ...fields }).status, 'unavailable');
  }
  assert.equal(attest({ kind: 'destination', status: 'reachable', tls: 'verified-safe' }).status, 'unavailable');
  assert.equal(attest({ kind: 'external', status: 'match' }, 'https://tester:fixture@reserved.example').status,
    'unavailable');

  now.setTime(Date.parse(observation.expiresAt));
  const stale = combine({ content: alarmingContent, external });
  assert.equal(stale.verdict, 'unknown');
  assert.equal(stale.layers.content.status, 'stale');
  assert.equal(stale.layers.content.expiresAt, observation.expiresAt);
  assert.equal(stale.layers.content.signals, undefined);
  now.setTime(current.getTime());
  assert.equal(combine({ content: alarmingContent, external }).verdict, 'unknown');
});

test('mock prefix confirmation expires and retains its collection timestamp', async () => {
  const now = new Date(current);
  const fullHash = await digestLinkKey(exact);
  const client = createMockReputationClient(() => ({fullHashes: [fullHash]}), { now, maxAgeMs: 1000 });
  const match = await client.check(exact, { approved: true });
  assert.equal(match.observedAt, '2026-12-12T00:00:00Z');
  assert.equal(match.expiresAt, '2026-12-12T00:00:01Z');
  assert.equal(combineEvidence(clean, { url: exact, external: match, allowTest: true }).verdict, 'known-threat');
  now.setTime(Date.parse(match.expiresAt));
  const stale = combineEvidence(clean, { url: exact, external: match, allowTest: true });
  assert.equal(stale.verdict, 'unknown');
  assert.equal(stale.layers.external.status, 'stale');
});

test('browser-global layer remains passive offline, with graceful hashing fallback', async () => {
  const calls = [];
  function blocked(...args) {
    calls.push(args);
    throw new Error('Unexpected egress');
  }
  const browser = vm.createContext({
    URL, TextEncoder, TextDecoder, fetch: blocked, XMLHttpRequest: blocked,
    WebSocket: blocked, open: blocked, navigator: {sendBeacon: blocked}
  });
  vm.runInContext(fs.readFileSync(require.resolve('../link-intelligence.js'), 'utf8'), browser);
  assert.equal(vm.runInContext("LinkIntelligence.combineEvidence({valid:true,riskLevel:'low'}).verdict", browser),
    'unknown');
  assert.equal(await vm.runInContext("LinkIntelligence.digestLinkKey('https://reserved.example/path')", browser), null);
  assert.deepEqual(calls, []);
});

test('combines independent sources and keeps misses and outages visible', () => {
  const options = { now: new Date('2026-12-12T00:10:00Z') };
  const observe = (kind, status, source, observedAt = '2026-12-12T00:00:00Z') =>
    attestTestEvidence(exact, {kind, status, source, observedAt, expiresAt: '2026-12-12T01:00:00Z'}, options);
  const match = observe('external', 'match', 'fixture-a');
  const miss = observe('external', 'miss', 'fixture-b');
  const unavailable = observe('external', 'unavailable', 'fixture-c');
  const dns = observe('destination', 'reachable', 'fixture-d');
  const observations = [match, miss, unavailable, dns, {...match, source: 'unverified'}];
  const testOptions = { url: exact, observations, allowTest: true };
  const combined = combineEvidence(clean, testOptions);
  assert.equal(combined.severity, 'confirmed');
  assert.equal(combined.layers.external.status, 'match');
  assert.ok(combined.observations.includes(miss));
  assert.ok(combined.observations.includes(unavailable));
  assert.ok(combined.observations.includes(dns));
  assert.equal(combineEvidence(clean, {...testOptions, allowTest: false}).severity, 'insufficient');
  assert.equal(combineEvidence(clean, {...testOptions, url: altered}).severity, 'insufficient');
  assert.equal(combineEvidence(invalid, testOptions).severity, 'unassessable');
  assert.equal(combineEvidence(suspicious, {url: exact}).severity, 'high');
  assert.equal(combineEvidence(clean, {...testOptions, observations: Array(17).fill(match)}).verdict, 'unknown');
  const revised = observe('external', 'miss', 'fixture-a', '2026-12-12T00:01:00Z');
  assert.equal(combineEvidence(clean, {...testOptions, observations: [revised, match]}).verdict, 'unknown');
});

test('fetches just the pinned deployment file and computes lookups without egress', async () => {
  const bytes = Buffer.from(JSON.stringify({...list, scope: 'production'}));
  const endpoint = 'https://reference.example/project/index.html';
  const calls = [];
  let reply = () => new Response(bytes, {headers: {'Content-Type': 'application/json'}});
  const browser = vm.createContext({URL, TextEncoder, TextDecoder, Uint8Array, AbortController,
    setTimeout, clearTimeout, crypto: globalThis.crypto, fetch(url, options) {
      calls.push({url: url.href, method: options.method, redirect: options.redirect, credentials: options.credentials,
        referrerPolicy: options.referrerPolicy, body: options.body});
      return reply();
    }});
  vm.runInContext(fs.readFileSync(require.resolve('../link-intelligence.js'), 'utf8'), browser);
  const load = (expectedSha256) => vm.runInContext('LinkIntelligence.loadDeploymentSnapshot', browser)({
    baseUrl: endpoint, expectedSha256, now: current
  });
  assert.equal((await load('disabled')).status, 'unavailable');
  assert.equal(calls.length, 0);
  const snapshot = await load(pin(bytes));
  assert.equal(snapshot.status, 'ready');
  assert.equal((await snapshot.lookup(exact)).status, 'match');
  assert.equal((await snapshot.lookup(altered)).status, 'miss');
  assert.deepEqual(calls, [{url: 'https://reference.example/project/assets/threat-snapshot.json', method: undefined,
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', body: undefined}]);
  assert.equal((await load('a'.repeat(64))).status, 'unavailable');
  reply = () => new Response('mock redirect', {status: 302});
  assert.equal((await load(pin(bytes))).status, 'unavailable');
  reply = () => new Response(bytes, {headers: {'Content-Type': 'application/json', 'Content-Length': '10000000'}});
  assert.equal((await load(pin(bytes))).status, 'unavailable');
});

test('qualifies provider warnings by source, hash scope and freshness', () => {
  const { attestBrokerEvidence } = intelligence;
  const now = new Date('2026-12-12T00:10:00Z');
  const provider = { source: 'google-safe-browsing-v5', status: 'match', scope: 'exact',
    checkedAt: '2026-12-12T00:09:00Z', expiresAt: '2026-12-12T00:19:00Z',
    threatTypes: ['SOCIAL_ENGINEERING'] };
  const evaluate = (...observations) => combineEvidence(clean, { url: exact, observations });
  const exactMatch = attestBrokerEvidence(exact, provider, { now });
  const broadMatch = attestBrokerEvidence(exact, {...provider, status: 'alert', scope: 'broader'}, { now });
  const absent = attestBrokerEvidence(exact, {...provider, source: 'phishtank', status: 'miss'}, {now});
  const privateMatch = attestBrokerEvidence(exact, {...provider, source: 'urlhaus-active'}, {now});
  assert.deepEqual([evaluate(exactMatch, absent).verdict, evaluate(exactMatch, absent).severity], ['suspicious', 'high']);
  assert.equal(evaluate(broadMatch).severity, 'review');
  assert.equal(evaluate(privateMatch, absent).severity, 'confirmed');
  assert.equal(evaluate({...exactMatch}).severity, 'insufficient');
  assert.equal(evaluate(attestBrokerEvidence(altered, provider, { now })).severity, 'insufficient');
  assert.equal(evaluate(attestBrokerEvidence(exact, {...provider, threatTypes: ['unknown']}, {now})).severity, 'insufficient');
  assert.equal(evaluate(attestBrokerEvidence(exact, {...provider, expiresAt: '2026-12-13T00:00:00Z'}, {now})).severity,
    'insufficient');
  now.setUTCMinutes(20);
  assert.equal(evaluate(exactMatch).layers.external.status, 'stale');
  assert.equal(evaluate(exactMatch).severity, 'insufficient');
});
