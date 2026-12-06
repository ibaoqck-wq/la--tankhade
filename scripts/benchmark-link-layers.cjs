const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');
const { gzipSync } = require('node:zlib');
const { inspectUrl } = require('../link-scanner.js');
const { canonicalLinkKey, digestLinkKey, openPinnedSnapshot, combineEvidence } = require('../link-intelligence.js');
const { compare } = require('./evaluate-links.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;
const TTL_DAYS = 31;
const ROOT = path.resolve(__dirname, '..');
const SOURCES = {
  synthetic: { cutoff: '2025-10-15', license: 'reserved .example fixtures' },
  phreshphish: {
    cutoff: '2025-10-15',
    license: 'CC BY 4.0',
    homepage: 'https://huggingface.co/datasets/phreshphish/phreshphish/tree/eca603e0ecd4f698f8d4d226c088659e72681239/data',
    history: '3b155861d52ab6ec9d8209aa4b60ffb4436bc9a1f07f5b6db037e294fe70f3c0',
    holdout: '403f77ef1d2413381e11ad77c39e251d9030b8d29b760681234374a538f30fba'
  },
  phishvn: {
    cutoff: '2024-01-01',
    license: 'CC BY 4.0',
    homepage: 'https://doi.org/10.17632/b97hxbxtpd.5',
    history: '4c610431fd275d8348695653eeacdece861dc7dc65ab09a2068d519247988968'
  }
};
const COHORTS = ['all', 'recurringExactListed', 'newUrlSeenDomain', 'newDomain', 'previouslySeenExactUnlisted'];

const fingerprint = (bytes) => createHash('sha256').update(bytes).digest('hex');
const stamp = (date) => `${date}T00:00:00Z`;

function syntheticRows() {
  const early = '2025-10-10';
  const late = '2025-10-20';
  const stale = '2025-11-30';
  const address = (group, pathname) => `https://${group}.example/${pathname}`;
  return [
    ['history', address('granite', 'one'), true, early, 'granite'],
    ['history', address('quartz', 'two'), true, early, 'quartz'],
    ['history', address('basalt', 'guide'), false, early, 'basalt'],
    ['history', address('shale', 'four'), true, early, 'shale'],
    ['evaluation', address('granite', 'one'), true, late, 'granite'],
    ['evaluation', address('quartz', 'two'), false, late, 'quartz'],
    ['evaluation', address('basalt', 'guide'), false, late, 'basalt'],
    ['evaluation', address('granite', 'seven'), true, late, 'granite'],
    ['evaluation', address('basalt', 'eight'), false, late, 'basalt'],
    ['evaluation', address('slate', 'nine'), false, late, 'slate'],
    ['evaluation', 'https://guide.example@alder.example/ten', true, late, 'alder'],
    ['evaluation', address('shale', 'four'), true, stale, 'shale']
  ];
}

async function readExternal(source, filenames) {
  const child = spawn('python3', ['-B', path.join(__dirname, 'prepare_link_replay.py'), source, ...filenames], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const finished = new Promise((resolve) => {
    child.on('close', resolve);
    child.on('error', () => resolve(-1));
  });
  const rows = [];
  let preparation;
  for await (const line of readline.createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    const entry = JSON.parse(line);
    if (entry.preparation) preparation = entry.preparation;
    else rows.push(entry);
  }
  if (await finished || !preparation || !rows.length) throw new Error('Replay preparation failed');
  return { rows, preparation };
}

function retainEarliest(map, key, value) {
  if (!map.has(key)) {
    map.set(key, value);
    return false;
  }
  const previous = map.get(key);
  if (previous && previous.phishing !== value.phishing) map.set(key, null);
  else if (previous && previous.date > value.date) map.set(key, value);
  return true;
}

function partition(rows, config) {
  const history = new Map();
  const evaluation = new Map();
  const seenDomains = new Set();
  const alreadyEvaluated = new Set();
  const stats = { repeatedHistory: 0, repeatedEvaluation: 0, excludedAlreadyEvaluated: 0 };
  for (const [section, url, phishing, date, campaign] of rows) {
    const key = canonicalLinkKey(url) ?? `unmatched:${fingerprint(url)}`;
    const value = { url, phishing, date, campaign };
    if (section === 'excludeAlreadyEvaluated') {
      alreadyEvaluated.add(key);
    } else if (section === 'history' && date < config.cutoff) {
      seenDomains.add(campaign);
      stats.repeatedHistory += Number(retainEarliest(history, key, value));
    } else if (section === 'evaluation' && date >= config.cutoff) {
      stats.repeatedEvaluation += Number(retainEarliest(evaluation, key, value));
    }
  }
  const historyConflicts = [...history.values()].filter((row) => row === null).length;
  const evaluationConflicts = [...evaluation.values()].filter((row) => row === null).length;
  const listed = new Set([...history].filter(([key, row]) => !key.startsWith('unmatched:') && row?.phishing).map(([key]) => key));
  const cases = [];
  for (const [key, row] of evaluation) {
    if (!row) continue;
    if (alreadyEvaluated.has(key)) {
      stats.excludedAlreadyEvaluated += 1;
      continue;
    }
    let cohort = 'newDomain';
    if (listed.has(key)) cohort = 'recurringExactListed';
    else if (history.has(key)) cohort = 'previouslySeenExactUnlisted';
    else if (seenDomains.has(row.campaign)) cohort = 'newUrlSeenDomain';
    cases.push({ ...row, cohort, label: row.phishing ? 'fraud' : 'legitimate' });
  }
  return {
    listed, cases, stats: { ...stats, historyConflicts, evaluationConflicts, historyDomains: seenDomains.size,
      historyCanonicalUrls: history.size, evaluationCanonicalUrls: evaluation.size }
  };
}

async function snapshotFixture(source, config, listed) {
  const hashes = await Promise.all([...listed].map(digestLinkKey));
  const expiration = new Date(Date.parse(stamp(config.cutoff)) + TTL_DAYS * DAY_MS).toISOString().slice(0, 10);
  const manifest = {
    schemaVersion: 1, revision: 'replay-v1', source: `${source}-replay`, license: 'CC-BY-4.0', scope: 'test',
    generatedAt: stamp(config.cutoff), expiresAt: stamp(expiration), hashes: [...new Set(hashes)].sort()
  };
  const bytes = Buffer.from(JSON.stringify(manifest));
  return { bytes, expectedSha256: fingerprint(bytes), expiry: expiration, entries: manifest.hashes.length };
}

function latency(elapsed, key) {
  const times = elapsed.map((row) => row[key]).sort((a, b) => a - b);
  const percentile = (fraction) => times[Math.ceil(fraction * times.length) - 1] ?? null;
  return { count: times.length, p50: percentile(0.5), p95: percentile(0.95) };
}

function dateRange(cases, label) {
  const dates = cases.filter((row) => row.label === label).map((row) => row.date).sort();
  return dates.length ? { first: dates[0], last: dates.at(-1) } : null;
}

function assetSize(bytes) {
  return { bytes: bytes.length, gzipBytes: gzipSync(bytes).length };
}

async function benchmark(source, config, rows) {
  const { cases, listed, stats } = partition(rows, config);
  if (!listed.size || !cases.length) throw new Error('Both replay partitions require eligible observations');
  const { bytes, expiry, expectedSha256, entries } = await snapshotFixture(source, config, listed);
  const accepted = await openPinnedSnapshot(bytes, { expectedSha256, allowTest: true, now: Date.parse(stamp(config.cutoff)) });
  const expired = await openPinnedSnapshot(bytes, { expectedSha256, allowTest: true, now: Date.parse(stamp(expiry)) });
  if (accepted.status !== 'ready' || expired.status !== 'stale') throw new Error('Replay snapshot failed verification');
  const results = new Map();
  const elapsed = [];
  const snapshotStatuses = { match: 0, miss: 0, stale: 0, unavailable: 0 };

  async function evaluate(item) {
    const start = performance.now();
    const structural = inspectUrl(item.url);
    const finishedStructural = performance.now();
    const layer = await (item.date < expiry ? accepted : expired).lookup(item.url);
    const finishedSnapshot = performance.now();
    const { verdict } = combineEvidence(structural, { url: item.url, snapshot: layer, allowTest: true });
    const finishedCombined = performance.now();
    const match = structural.valid && layer.status === 'match';
    return {
      duration: { structural: finishedStructural - start, snapshot: finishedSnapshot - finishedStructural,
        combined: finishedCombined - start },
      status: layer.status,
      structural,
      snapshot: { valid: structural.valid, riskLevel: match ? 'high' : 'unknown', suspiciousFormat: false },
      combined: { ...structural, riskLevel: verdict === 'known-threat' ? 'high' : structural.riskLevel }
    };
  }

  const warmupCount = Math.min(250, cases.length);
  for (const item of cases.slice(0, warmupCount)) await evaluate(item);
  const rssBefore = process.memoryUsage().rss;
  for (const item of cases) {
    const result = await evaluate(item);
    snapshotStatuses[result.status] += 1;
    elapsed.push(result.duration);
    results.set(item.url, result);
  }
  const rssAfter = process.memoryUsage().rss;
  const maxRssBeforeStatistics = process.resourceUsage().maxRSS * 1024;
  const layers = ['structural', 'snapshot', 'combined'];
  const engines = Object.fromEntries(layers.map((layer) => [layer, { inspectUrl: (url) => results.get(url)[layer] }]));
  const cohorts = {};
  for (const cohort of COHORTS) {
    const selection = cohort === 'all' ? cases : cases.filter((item) => item.cohort === cohort);
    if (!selection.length) {
      cohorts[cohort] = { examples: 0 };
      continue;
    }
    const options = { samples: 1500, categories: false };
    const combined = compare({ baseline: engines.structural, candidate: engines.combined }, selection, options);
    const snapshot = compare({ candidate: engines.snapshot }, selection, options);
    cohorts[cohort] = { examples: selection.length, structural: combined.baseline, snapshot: snapshot.candidate,
      combined: combined.candidate, combinedVsStructural: combined.comparison };
  }
  return {
    methods: { unknownIsAlert: false, freshness: 'observed date, fixed 31-day expiry after cutoff',
      reference: 'only pre-cutoff positive labels; same-key conflicts in each period removed',
      hostGrouping: 'system libpsl registrable domain; IPv4 /24 and IPv6 /48 for public corpora' },
    preparation: { ...stats, evaluationDates: { fraud: dateRange(cases, 'fraud'), legitimate: dateRange(cases, 'legitimate') },
      evaluatedDuringSnapshotValidity: cases.filter((row) => row.date < expiry).length },
    snapshot: { entries, expiry, statuses: snapshotStatuses },
    cohorts,
    performance: {
      node: process.version, architecture: process.arch, platform: process.platform, warmupCount,
      rssBeforeBytes: rssBefore, rssAfterBytes: rssAfter, maxRssBeforeStatisticsBytes: maxRssBeforeStatistics,
      milliseconds: Object.fromEntries(layers.map((layer) => [layer, latency(elapsed, layer)])),
      assets: Object.fromEntries([
        ['snapshot', assetSize(bytes)],
        ...['link-scanner.js', 'link-intelligence.js', 'domain-boundaries.js', 'assets/vendor/tldts-7.6.5.umd.min.js']
          .map((file) => [file, assetSize(readFileSync(path.join(ROOT, file)))])
      ])
    }
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string', default: 'synthetic' }, history: { type: 'string' }, holdout: { type: 'string' }
  } });
  if (!Object.hasOwn(SOURCES, values.source)) throw new Error('Unknown replay source');
  const config = SOURCES[values.source];
  const filenames = [];
  for (const section of ['history', 'holdout']) {
    if (!config[section] && !values[section]) continue;
    if (!config[section] || !values[section] || fingerprint(readFileSync(values[section])) !== config[section]) {
      throw new Error('Replay archive differs from the pinned release');
    }
    filenames.push(values[section]);
  }
  // The benchmark uses fixed local bytes and in-memory crypto only.
  globalThis.fetch = () => { throw new Error('Network disabled during replay'); };
  const { rows, preparation } = config.history ? await readExternal(values.source, filenames) : { rows: syntheticRows() };
  console.log(JSON.stringify({ source: { id: values.source, ...config }, inputPreparation: preparation,
    ...await benchmark(values.source, config, rows) }, null, 2));
}

if (require.main === module) {
  main().catch(() => {
    // Parser failures must not log an address, domain, or digest from a sample.
    console.error('Layer replay failed. Provide the pinned local archives with Node.js 24, Python 3 and system libpsl.');
    process.exitCode = 1;
  });
}
