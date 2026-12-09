const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { inspectUrl } = require('../link-scanner.js');
const intelligence = require('../link-intelligence.js');
const data = require('../data/link-threat-fixtures.json');
const list = require('../data/link-threat-snapshot.json');

const { canonicalLinkKey, digestLinkKey, openSnapshot, openPinnedSnapshot, combineEvidence,
  createMockReputationClient } = intelligence;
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
