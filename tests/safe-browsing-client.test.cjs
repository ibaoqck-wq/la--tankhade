const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const tldts = require('../assets/vendor/tldts-7.6.5.umd.min.js');
const source = fs.readFileSync(require.resolve('../safe-browsing-client.js'), 'utf8');

function createClient(fetch = () => { throw new Error('Unexpected network'); }) {
  const context = vm.createContext({fetch, crypto: globalThis.crypto, tldts, URL, TextEncoder, TextDecoder,
    Uint8Array, AbortController, setTimeout, clearTimeout, location: new URL('https://pilot.example.org/project/')});
  vm.runInContext(source, context);
  return vm.runInContext('SafeBrowsingClient', context);
}

test('generates Google host and path expressions, removes fragments and rejects internal hosts', () => {
  const client = createClient();
  const expressions = new Set(client.expressions('https://a.b.example.org/a//xx/../b/%252e/c?text=%2523#ignored'));
  assert.equal([...expressions][0], 'a.b.example.org/a/b/c?text=%23');
  assert.ok(expressions.has('b.example.org/a/b/c'));
  assert.ok(expressions.has('example.org/a/b/'));
  assert.ok(expressions.has('example.org/'));
  assert.equal(expressions.size, 15);
  assert.deepEqual(Array.from(client.expressions('https://a.b.c.d.e.example.com.sa/')), [
    'a.b.c.d.e.example.com.sa/', 'c.d.e.example.com.sa/', 'd.e.example.com.sa/', 'e.example.com.sa/', 'example.com.sa/'
  ]);
  assert.deepEqual(Array.from(client.expressions('https://example.org/a%3Fb//c')), [
    'example.org/a?b//c', 'example.org/a', 'example.org/'
  ]);
  for (const input of ['http://127.0.0.1/', 'http://[::1]/', 'https://internal.test/', 'https://name@a.example.org/',
    'file:///etc/hosts', 'https://a.example.org/unknown\npath']) {
    assert.equal(client.expressions(input).length, 0);
  }
});

test('sends only padded prefixes once approved and verifies full hashes locally', async () => {
  const raw = 'https://example.org/access?q=local-only-marker';
  const digest = createHash('sha256').update(raw.slice(8)).digest('hex');
  const requests = [];
  let hash = digest;
  const client = createClient((url, options) => {
    requests.push({url, options});
    return new Response(JSON.stringify({status: 'match-data', hashes: [{hash, types: ['SOCIAL_ENGINEERING']}],
      checkedAt: '2026-12-16T10:00:00Z', expiresAt: '2026-12-16T10:05:00Z'}),
    {headers: {'content-type': 'application/json'}});
  });
  assert.equal((await client.check(raw)).status, 'not-checked');
  assert.equal((await client.check('http://127.0.0.1/', {approved: true})).status, 'unassessable');
  assert.equal(requests.length, 0);
  const result = await client.check(raw, {approved: true});
  assert.equal(result.status, 'match');
  assert.equal(result.scope, 'exact');
  assert.equal(requests[0].url.href, 'https://pilot.example.org/project/api/link-reputation');
  const options = requests[0].options;
  const {prefixes} = JSON.parse(options.body);
  assert.equal(prefixes.length, 30);
  assert.equal(new Set(prefixes).size, 30);
  assert.ok(prefixes.includes(digest.slice(0, 8)));
  assert.equal(options.headers['X-Reputation-Consent'], '1');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.doesNotMatch(options.body, /https?:|example\.org|local-only-marker/);
  hash = digest.slice(0, 8) + 'a'.repeat(56);
  assert.equal((await client.check(raw, {approved: true})).status, 'miss');
});
