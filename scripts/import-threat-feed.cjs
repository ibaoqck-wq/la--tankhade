const { createHash, createPrivateKey, sign } = require('node:crypto');
const { closeSync, constants, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readSync,
  renameSync, rmSync, writeFileSync } = require('node:fs');
const { basename, dirname, join, resolve } = require('node:path');
const { parseArgs } = require('node:util');
const { canonicalLinkKey } = require('../link-intelligence.js');

const maxInputBytes = 32 * 1024 * 1024;
const maxHashes = 100_000;
const maxAgeMs = 24 * 60 * 60 * 1_000;
const identifier = /^[a-z\d][a-z\d.+-]{0,79}$/i;
const utcSeconds = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const sha256Hex = /^[a-f\d]{64}$/;

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function timestamp(text) {
  if (typeof text !== 'string' || !utcSeconds.test(text)) return NaN;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().replace('.000Z', 'Z') === text ? parsed : NaN;
}

function parsePhishTank(input) {
  const records = JSON.parse(input);
  if (!Array.isArray(records)) throw new Error('Expected the PhishTank verified-online JSON array.');
  return records.flatMap((row) => {
    if (!row || typeof row.url !== 'string' || !['yes', 'no'].includes(row.verified) ||
        !['yes', 'no'].includes(row.online)) {
      throw new Error('Unexpected records in the PhishTank verified-online JSON.');
    }
    return row.verified === 'yes' && row.online === 'yes' ? [row.url] : [];
  });
}

function parseUrlList(input) {
  const rows = input.split(/\r?\n/).filter((row) => row.trim() && !row.trimStart().startsWith('#'));
  if (rows.some((row) => !/^https?:\/\//i.test(row.trimStart()))) {
    throw new Error('Expected a plain-text URL list, one HTTP(S) address per line.');
  }
  return rows;
}

function parseUrlhaus(input) {
  const records = JSON.parse(input);
  if (!Array.isArray(records)) throw new Error('Expected an array of URLhaus URL and status records.');
  return records.flatMap((row) => {
    if (!row || typeof row.url !== 'string' || !['online', 'offline', 'unknown'].includes(row.url_status)) {
      throw new Error('Unexpected fields in the URLhaus URL and status records.');
    }
    return row.url_status === 'online' ? [row.url] : [];
  });
}

const parsers = new Map([
  ['phishtank', parsePhishTank],
  ['openphish', parseUrlList],
  ['urlhaus-active', parseUrlhaus]
]);

function buildImportedSnapshot(bytes, { source, revision, license, sequence, expectedSha256, generatedAt, expiresAt,
  now = Date.now() }) {
  const parse = parsers.get(source);
  if (!parse || !identifier.test(revision ?? '') || !identifier.test(license ?? '') ||
      !Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error('Provide a supported source, revision, license identifier and positive sequence.');
  }
  const start = timestamp(generatedAt);
  const end = timestamp(expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(start) || !Number.isFinite(end) ||
      start > now || end <= now || end - start > maxAgeMs) {
    throw new Error('Provide a fresh, non-future feed timestamp and an expiration within 24 hours of it.');
  }
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > maxInputBytes ||
      !sha256Hex.test(expectedSha256 ?? '') || hash(bytes) !== expectedSha256) {
    throw new Error('Feed bytes must match the expected SHA-256 and fit within 32 MiB.');
  }

  let urls;
  try {
    urls = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('Feed does not match the selected UTF-8 export format.');
  }
  const hashes = new Set();
  let skipped = 0;
  for (const url of urls) {
    const key = canonicalLinkKey(url);
    if (!key) {
      skipped += 1;
      continue;
    }
    hashes.add(hash(key));
    if (hashes.size > maxHashes) throw new Error('Feed exceeds 100,000 unique indicators.');
  }
  if (!hashes.size) throw new Error('No eligible indicators remain in the feed.');

  const manifest = {
    schemaVersion: 1, source, revision, scope: 'production', license, generatedAt, expiresAt, sequence,
    hashes: [...hashes].sort()
  };
  return { manifest, skipped, duplicates: urls.length - skipped - hashes.size };
}

function readBoundedFile(path, limit) {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size <= 0 || info.size > limit) throw new Error('Unexpected input file size or type.');
    const buffer = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const read = readSync(descriptor, buffer, count, buffer.length - count);
      if (!read) break;
      count += read;
    }
    if (count !== info.size) throw new Error('Input file changed during import.');
    return buffer.subarray(0, count);
  } finally {
    closeSync(descriptor);
  }
}

function packageSnapshot(snapshot, privateKeyBytes) {
  const key = createPrivateKey(privateKeyBytes);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('A PEM ECDSA P-256 private key is required.');
  }
  const bytes = Buffer.from(JSON.stringify(snapshot) + '\n', 'utf8');
  return { bytes, sha256: hash(bytes), signature: sign('sha256', bytes, { key, dsaEncoding: 'ieee-p1363' }) };
}

function writeBundle(output, { bytes, signature }) {
  if (existsSync(output)) throw new Error('Select a new output directory for each revision.');
  const temporary = mkdtempSync(join(dirname(output), `.${basename(output)}-`));
  try {
    writeFileSync(join(temporary, 'snapshot.json'), bytes, { mode: 0o600, flag: 'wx' });
    writeFileSync(join(temporary, 'snapshot.sig'), signature, { mode: 0o600, flag: 'wx' });
    // A completed revision is published to the local destination as one directory.
    renameSync(temporary, output);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function main(args) {
  const { values } = parseArgs({ args, options: {
    source: { type: 'string' }, revision: { type: 'string' }, license: { type: 'string' },
    sequence: { type: 'string' }, input: { type: 'string' }, sha256: { type: 'string' },
    'generated-at': { type: 'string' }, 'expires-at': { type: 'string' }, output: { type: 'string' },
    'private-key': { type: 'string' }, 'authorized-use': { type: 'boolean' }
  } });
  if (!values['authorized-use'] || !values.input || !values.output || !values['private-key']) {
    throw new Error('Provide input, output, a private signing key and --authorized-use for the documented license.');
  }
  const { manifest, skipped, duplicates } = buildImportedSnapshot(readBoundedFile(values.input, maxInputBytes), {
    source: values.source, revision: values.revision, license: values.license,
    sequence: /^\d{1,16}$/.test(values.sequence ?? '') ? Number(values.sequence) : NaN,
    expectedSha256: values.sha256, generatedAt: values['generated-at'], expiresAt: values['expires-at']
  });
  const bundle = packageSnapshot(manifest, readBoundedFile(values['private-key'], 16_384));
  const output = resolve(values.output);
  mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
  writeBundle(output, bundle);
  process.stdout.write(JSON.stringify({ source: manifest.source, revision: manifest.revision,
    accepted: manifest.hashes.length, skipped, duplicates, sha256: bundle.sha256 }) + '\n');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    // OS errors can include secret-bearing paths and parse errors can include argument values.
    const message = error.code ? 'Unable to read or write the specified files or options.' : error.message;
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  }
}

module.exports = { buildImportedSnapshot, packageSnapshot };
