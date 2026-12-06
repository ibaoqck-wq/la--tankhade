const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { gzipSync } = require('node:zlib');
const { openPinnedSnapshot } = require('../link-intelligence.js');

const clock = new Date('2026-12-12T00:00:00Z');
const sampleCount = 1000;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const fixture = (index) => `https://offline-snapshot.example/release/${index}`;

function percentile(sorted, fraction) {
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(4));
}

async function measure(entries) {
  global.gc();
  const baseline = process.memoryUsage();
  const bytes = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    revision: 'size-study-v1',
    source: 'synthetic-reserved-fixtures',
    license: 'CC0-1.0',
    generatedAt: '2026-12-06T00:00:00Z',
    expiresAt: '2027-01-06T00:00:00Z',
    scope: 'test',
    hashes: Array.from({length: entries}, (_, index) => hash(fixture(index))).sort()
  }));
  const expectedSha256 = hash(bytes);
  const beforeOpen = performance.now();
  const snapshot = await openPinnedSnapshot(bytes, { expectedSha256, now: clock, allowTest: true });
  const verifyMilliseconds = performance.now() - beforeOpen;
  if (snapshot.status !== 'ready') throw new Error('Synthetic snapshot failed validation');
  global.gc();
  const installed = process.memoryUsage();
  const rawBytes = bytes.length;
  const gzipBytes = gzipSync(bytes, {level: 9}).length;
  for (let i = 0; i < 32; i += 1) await snapshot.lookup(fixture(i));

  const durations = [];
  let matches = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const candidate = fixture(i % 2 === 0 ? i : entries + i);
    const started = performance.now();
    const result = await snapshot.lookup(candidate);
    durations.push(performance.now() - started);
    if (result.status === 'match') matches += 1;
  }
  if (matches !== sampleCount / 2) throw new Error('Unexpected exact-match count');
  durations.sort((left, right) => left - right);
  return {
    entries, rawBytes, gzipBytes,
    verifyMilliseconds: Number(verifyMilliseconds.toFixed(3)),
    medianMilliseconds: percentile(durations, 0.50),
    p95Milliseconds: percentile(durations, 0.95),
    heapDeltaBytes: installed.heapUsed - baseline.heapUsed,
    rssDeltaBytes: installed.rss - baseline.rss,
    arrayBufferDeltaBytes: installed.arrayBuffers - baseline.arrayBuffers,
    sampleCount, matches
  };
}

async function main() {
  if (typeof global.gc !== 'function') throw new Error('Run Node with --expose-gc for repeatable memory samples');
  const measurements = [];
  for (const entries of [1000, 10000, 100000]) measurements.push(await measure(entries));
  console.log(JSON.stringify({ node: process.version, arch: process.arch, measurements }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
