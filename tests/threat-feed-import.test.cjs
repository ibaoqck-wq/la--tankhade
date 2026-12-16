const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { openPinnedSnapshot, openSignedSnapshot } = require('../link-intelligence.js');
const { buildImportedSnapshot, packageSnapshot } = require('../scripts/import-threat-feed.cjs');

const primary = 'https://sample.example/confirm?test=one';
const alternate = 'https://sample.example/confirm?test=two';
const generatedAt = '2026-12-16T10:00:00Z';
const expiresAt = '2026-12-16T11:00:00Z';
const defaultOptions = { source: 'openphish', revision: 'fixture-1', license: 'CC0-1.0', sequence: 1,
  generatedAt, expiresAt, now: Date.parse('2026-12-16T10:30:00Z') };
const keyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

function pin(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function make(text, options = {}) {
  const bytes = Buffer.from(text);
  return buildImportedSnapshot(bytes, { ...defaultOptions, expectedSha256: pin(bytes), ...options });
}

test('extracts active, verified records and hashes exact keys without serializing sample URLs', () => {
  const fromPhishTank = make(JSON.stringify([
    { url: primary, verified: 'yes', online: 'yes' },
    { url: alternate, verified: 'no', online: 'yes' },
    { url: alternate, verified: 'yes', online: 'no' }
  ]), { source: 'phishtank' });
  const fromUrlhaus = make(JSON.stringify([
    { url: primary, url_status: 'online' },
    { url: alternate, url_status: 'offline' }
  ]), { source: 'urlhaus-active' });
  const fromOpenPhish = make(`# synthetic\r\n${primary}\r\n${primary}#ignored\r\nhttps://fixture@sample.example/\r\n`);
  for (const result of [fromPhishTank, fromUrlhaus, fromOpenPhish]) {
    assert.deepEqual(result.manifest.hashes, [pin(primary)]);
    assert.doesNotMatch(JSON.stringify(result), /sample\.example/i);
  }
  assert.equal(fromOpenPhish.duplicates, 1);
  assert.equal(fromOpenPhish.skipped, 1);
});

test('rejects partial, stale, malformed and unauthorized-byte inputs', () => {
  assert.throws(() => make(primary, { expectedSha256: '0'.repeat(64) }), /SHA-256/);
  assert.throws(() => make(primary, { now: Date.parse(expiresAt) }), /expiration/);
  assert.throws(() => make(primary, { expiresAt: '2026-12-18T11:00:00Z' }), /expiration/);
  assert.throws(() => make(primary, { sequence: 0 }), /sequence/);
  assert.throws(() => make(`${primary}\n<html>not the feed</html>`), /format/);
  assert.throws(() => make(primary, { source: 'urlhaus-active' }), /format/);
  assert.throws(() => make(JSON.stringify([{ url: primary, url_status: 'offline' }]),
    { source: 'urlhaus-active' }), /No eligible indicators/);
  assert.throws(() => make(JSON.stringify([{ url: primary, verified: 'yes' }]), { source: 'phishtank' }), /format/);
});

test('accepts authentic importer output through both browser openers without relaxing freshness or anti-rollback', async () => {
  const privateKey = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKey = await crypto.subtle.importKey('spki', keyPair.publicKey.export({ type: 'spki', format: 'der' }),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const { manifest } = make(primary);
  const { bytes, sha256, signature } = packageSnapshot(manifest, privateKey);

  const signedOptions = { publicKey, signature, expectedSource: manifest.source, allowedLicense: manifest.license,
    minimumSequence: 1, now: defaultOptions.now };
  const snapshot = await openSignedSnapshot(bytes, signedOptions);
  assert.equal(snapshot.status, 'ready');
  assert.equal((await snapshot.lookup(primary)).status, 'match');
  assert.equal((await snapshot.lookup(alternate)).status, 'miss');
  assert.equal((await openSignedSnapshot(bytes, { ...signedOptions, minimumSequence: 2 })).status, 'unavailable');
  const pinned = await openPinnedSnapshot(bytes, { expectedSha256: sha256, now: defaultOptions.now });
  assert.equal((await pinned.lookup(primary)).status, 'match');
  const expired = await openPinnedSnapshot(bytes, { expectedSha256: sha256, now: Date.parse(expiresAt) });
  assert.equal(expired.status, 'stale');
});

test('CLI requires an authorized operator and creates a new private directory with a complete release', () => {
  const work = mkdtempSync(join(tmpdir(), 'latankhade-feed-test-'));
  try {
    const input = join(work, 'fixture.txt');
    const key = join(work, 'fixture-key.pem');
    const output = join(work, 'release');
    writeFileSync(input, primary);
    writeFileSync(key, keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    const now = Math.floor(Date.now() / 1000) * 1000;
    const utc = (millis) => new Date(millis).toISOString().replace('.000Z', 'Z');
    const args = [require.resolve('../scripts/import-threat-feed.cjs'), '--source', 'openphish',
      '--revision', 'fixture-1', '--license', 'CC0-1.0', '--sequence', '1', '--input', input,
      '--sha256', pin(primary), '--generated-at', utc(now - 1000), '--expires-at', utc(now + 60000),
      '--private-key', key, '--output', output];
    assert.equal(spawnSync(process.execPath, args).status, 1);
    const metadata = JSON.parse(execFileSync(process.execPath, [...args, '--authorized-use']).toString());
    const bytes = readFileSync(join(output, 'snapshot.json'));
    assert.equal(metadata.sha256, pin(bytes));
    assert.equal(readFileSync(join(output, 'snapshot.sig')).length, 64);
    assert.equal(statSync(join(output, 'snapshot.json')).mode & 0o777, 0o600);
    assert.doesNotMatch(bytes.toString(), /sample\.example/i);
    assert.equal(spawnSync(process.execPath, [...args, '--authorized-use']).status, 1);
    assert.equal(pin(readFileSync(join(output, 'snapshot.json'))), metadata.sha256);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
