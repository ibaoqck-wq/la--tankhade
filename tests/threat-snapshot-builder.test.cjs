const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const test = require('node:test');
const fixture = require('../data/link-threat-fixtures.json');
const { canonicalLinkKey } = require('../link-intelligence.js');
const { buildThreatSnapshot } = require('../scripts/build-threat-snapshot.cjs');

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

test('fixture snapshot hashes the shared canonical keys and sorts and deduplicates the full digests', async () => {
  const snapshot = await buildThreatSnapshot(fixture);
  const expected = [...new Set(fixture.urls.map((raw) => sha256(canonicalLinkKey(raw))))].sort();
  assert.deepEqual(snapshot.hashes, expected);
  assert.ok(fixture.urls.length > snapshot.hashes.length);
  assert.ok(snapshot.hashes.every((hash) => /^[a-f0-9]{64}$/.test(hash)));
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.scope, 'test');
  assert.equal(snapshot.license, 'CC0-1.0');
  assert.equal(snapshot.generatedAt, fixture.generatedAt);
  assert.equal(snapshot.expiresAt, fixture.expiresAt);
  assert.equal(snapshot.revision, fixture.revision);
  assert.equal(Object.hasOwn(snapshot, 'urls'), false);
  assert.deepEqual(await buildThreatSnapshot({ ...fixture, urls: [...fixture.urls].reverse() }), snapshot);
});

test('fixture snapshot uses an exact query and path key without directory or host matches', async () => {
  const { hashes } = await buildThreatSnapshot(fixture);
  const query = 'https://fixture-query.synthetic-intel.example/scenario/marked?case=sample&stage=one';
  assert.ok(hashes.includes(sha256(canonicalLinkKey(query))));
  for (const other of [
    'https://fixture-query.synthetic-intel.example/scenario/marked?stage=one&case=sample',
    'https://fixture-query.synthetic-intel.example/scenario/marked?case=sample&stage=two',
    'https://fixture-query.synthetic-intel.example/scenario/other?case=sample&stage=one',
    'https://fixture-query.synthetic-intel.example/'
  ]) {
    assert.equal(hashes.includes(sha256(canonicalLinkKey(other))), false);
  }
});

test('builder rejects non-fixture origins, malformed input, and misleading timing', async () => {
  const withUrls = (...urls) => ({ ...fixture, urls });
  await assert.rejects(buildThreatSnapshot(withUrls('https://example.org/illustration')), /reserved suffix/);
  await assert.rejects(buildThreatSnapshot(withUrls(
    'https://fixture-origin.example/reference?target=https%3A%2F%2Fexample.org%2Fillustration'
  )), /non-reserved nested URL/);
  await assert.rejects(buildThreatSnapshot(withUrls('mailto:reader@fixture-origin.example')), /HTTP\(S\)/);
  await assert.rejects(buildThreatSnapshot(withUrls()), /nonempty array/);
  await assert.rejects(buildThreatSnapshot({ ...fixture, revision: 'external-v2' }), /synthetic-vN/);
  await assert.rejects(buildThreatSnapshot({ ...fixture, expiresAt: '2027-02-31T00:00:00Z' }), /valid UTC/);
  await assert.rejects(buildThreatSnapshot({ ...fixture, expiresAt: '2027-01-07T00:00:00Z' }), /within 31 days/);
  await assert.rejects(buildThreatSnapshot({ ...fixture, expiresAt: fixture.generatedAt }), /valid UTC/);
});

test('checked-in fixture matches the deterministic command byte for byte', () => {
  const script = resolve(__dirname, '../scripts/build-threat-snapshot.cjs');
  const output = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  assert.match(output, /Synthetic snapshot synthetic-v1: \d+ SHA-256 keys\. File SHA-256: [a-f0-9]{64}/);
});
