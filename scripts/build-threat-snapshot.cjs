const { createHash, randomUUID } = require('node:crypto');
const { existsSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { canonicalLinkKey, digestLinkKey } = require('../link-intelligence.js');

const sourcePath = resolve(__dirname, '../data/link-threat-fixtures.json');
const outputPath = resolve(__dirname, '../data/link-threat-snapshot.json');
const maxLifetime = 31 * 24 * 60 * 60 * 1000;
const maxIndicators = 100_000;
const dateFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function timestamp(value) {
  if (typeof value !== 'string' || !dateFormat.test(value)) return NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().replace('.000Z', 'Z') !== value) return NaN;
  return time;
}

function reservedHostname(hostname) {
  return /\.(?:example|test|invalid)$/i.test(hostname.replace(/\.$/, ''));
}

async function buildThreatSnapshot(source) {
  if (!source || typeof source !== 'object'
      || typeof source.revision !== 'string' || !/^synthetic-v[1-9]\d{0,5}$/.test(source.revision)) {
    throw new Error('Use an explicit synthetic-vN revision for a fixture snapshot.');
  }
  const { revision, generatedAt, expiresAt, urls } = source;
  const age = timestamp(expiresAt) - timestamp(generatedAt);
  if (!Number.isFinite(age) || age <= 0 || age > maxLifetime) {
    throw new Error('Use valid UTC seconds and an expiration within 31 days of generation.');
  }
  if (!Array.isArray(urls) || urls.length === 0 || urls.length > maxIndicators) {
    throw new Error('Supply a nonempty array of at most 100,000 synthetic URLs.');
  }

  const hashes = new Set();
  for (const [index, raw] of urls.entries()) {
    const key = typeof raw === 'string' ? canonicalLinkKey(raw) : null;
    if (!key) throw new Error(`Fixture ${index + 1} is not an assessable absolute HTTP(S) URL.`);
    const parsed = new URL(key);
    if (!reservedHostname(parsed.hostname)) {
      throw new Error(`Fixture ${index + 1} must use a reserved suffix: .example, .test, or .invalid.`);
    }
    for (const value of parsed.searchParams.values()) {
      if (/^(?:https?:)?\/\//i.test(value) && !reservedHostname(new URL(value, parsed).hostname)) {
        throw new Error(`Fixture ${index + 1} contains a non-reserved nested URL.`);
      }
    }
    const digest = await digestLinkKey(raw);
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error(`Fixture ${index + 1} did not produce a full SHA-256 digest.`);
    }
    hashes.add(digest);
  }

  return {
    schemaVersion: 1,
    revision,
    source: 'synthetic-reserved-fixtures',
    license: 'CC0-1.0',
    scope: 'test',
    generatedAt,
    expiresAt,
    hashes: [...hashes].sort()
  };
}

function writeSnapshot(output) {
  const pending = `${outputPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(pending, output, { flag: 'wx' });
    renameSync(pending, outputPath);
  } finally {
    rmSync(pending, { force: true });
  }
}

async function main(args) {
  const check = args.length === 1 && args[0] === '--check';
  if (args.length && !check) throw new Error('Usage: node scripts/build-threat-snapshot.cjs [--check]');
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
  const snapshot = await buildThreatSnapshot(source);
  const output = Buffer.from(JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

  if (check) {
    if (!existsSync(outputPath) || !readFileSync(outputPath).equals(output)) {
      throw new Error('Threat fixture snapshot differs from the deterministic build.');
    }
  } else {
    writeSnapshot(output);
  }
  const digest = createHash('sha256').update(output).digest('hex');
  process.stdout.write(`Synthetic snapshot ${snapshot.revision}: ${snapshot.hashes.length} SHA-256 keys. File SHA-256: ${digest}\n`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { buildThreatSnapshot };
