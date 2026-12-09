// Laboratory input is piped from an offline data adapter. Output is aggregate only.
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const { inspectUrl } = require('../link-scanner.js');
const { canonicalLinkKey, digestLinkKey, openPinnedSnapshot, combineEvidence } = require('../link-intelligence.js');
const { compare, tally } = require('./evaluate-links.cjs');

const DAY = 86_400_000;
const TTL_DAYS = 31;
const IDENTIFIER = /^[a-z][a-z\d-]{0,47}$/;
const GROUP = /^[a-z\d-]{1,80}$/;
const SHA256 = /^[a-f\d]{64}$/;
const NO_SNAPSHOT = Object.freeze({ status: 'not-checked', lookup: async () => undefined });
const BASELINE = 'structural';
const SNAPSHOT = 'snapshot';
const BASELINE_WITH_SNAPSHOT = 'structural+snapshot';

function assert(condition) {
  if (!condition) throw new Error('Invalid transfer protocol');
}

function day(value) {
  assert(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));
  const milliseconds = Date.parse(`${value}T00:00:00Z`);
  assert(Number.isFinite(milliseconds) && new Date(milliseconds).toISOString().slice(0, 10) === value);
  return milliseconds;
}

function parseMetadata(value) {
  assert(value && typeof value.source === 'string' && IDENTIFIER.test(value.source));
  const models = value.models;
  assert(Array.isArray(models) && models.length > 0 && models.length <= 12);
  assert(models.every((model) => typeof model === 'string' && IDENTIFIER.test(model)));
  assert(new Set(models).size === models.length);
  assert(!models.includes(BASELINE) && !models.includes(SNAPSHOT));
  if (value.cutoff !== null) day(value.cutoff);
  return { source: value.source, cutoff: value.cutoff, models };
}

async function walkInput(input) {
  let metadata;
  const history = new Map();
  const unique = new Map();
  const preparation = { inputCases: 0, canonicalRepeatRows: 0, canonicalConflicts: 0 };
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    assert(line.length <= 75_000);
    const record = JSON.parse(line);
    assert(record && typeof record === 'object');
    assert(Object.keys(record).length === 1);
    if (Object.hasOwn(record, 'metadata')) {
      assert(!metadata && unique.size === 0 && history.size === 0);
      metadata = parseMetadata(record.metadata);
    } else if (Object.hasOwn(record, 'history')) {
      assert(metadata?.cutoff && !unique.size);
      const { url, date, phishing } = record.history;
      assert(typeof phishing === 'boolean' && typeof url === 'string');
      assert(day(date) < day(metadata.cutoff));
      const key = canonicalLinkKey(url);
      if (!key) continue;
      const earlier = history.get(key);
      // Conflicting historical labels cannot establish a known-threat indicator.
      history.set(key, earlier === undefined || earlier === phishing ? phishing : null);
    } else if (Object.hasOwn(record, 'case')) {
      assert(metadata);
      const { url, phishing, campaign, date, modelAlerts } = record.case;
      assert(typeof url === 'string' && url.length <= 8192 && typeof phishing === 'boolean');
      assert(typeof campaign === 'string' && GROUP.test(campaign));
      if (metadata.cutoff) assert(day(date) >= day(metadata.cutoff));
      else if (date !== null) day(date);
      assert(modelAlerts && Object.keys(modelAlerts).length === metadata.models.length &&
        metadata.models.every((model) => Object.hasOwn(modelAlerts, model) && typeof modelAlerts[model] === 'boolean'));
      preparation.inputCases += 1;
      const identity = canonicalLinkKey(url) || url;
      const previous = unique.get(identity);
      const row = { url, phishing, campaign, date, modelAlerts };
      if (previous === undefined) unique.set(identity, row);
      else {
        preparation.canonicalRepeatRows += 1;
        if (previous && previous.phishing !== phishing) {
          preparation.canonicalConflicts += 1;
          unique.set(identity, null);
        } else if (previous && date && previous.date && date < previous.date) {
          unique.set(identity, row);
        }
      }
    } else {
      assert(false);
    }
  }
  const cases = [...unique.values()].filter(Boolean);
  assert(metadata && cases.length > 0);
  return { metadata, history, cases, preparation };
}

async function openHistory(metadata, history) {
  if (metadata.cutoff === null) {
    return { accepted: NO_SNAPSHOT, expired: NO_SNAPSHOT, conflicts: 0, count: 0, bytes: 0, expiry: null };
  }
  const indicators = [];
  let conflicts = 0;
  for (const [key, label] of history) {
    if (label === true) indicators.push(await digestLinkKey(key));
    else if (label === null) conflicts += 1;
  }
  assert(indicators.every((key) => typeof key === 'string' && SHA256.test(key)));
  const hashes = [...new Set(indicators)].sort();
  const generated = day(metadata.cutoff);
  const expiration = generated + TTL_DAYS * DAY;
  const expiry = new Date(expiration).toISOString().slice(0, 10);
  if (!hashes.length) return { accepted: NO_SNAPSHOT, expired: NO_SNAPSHOT, conflicts, count: 0, bytes: 0, expiry };
  const bytes = Buffer.from(JSON.stringify({
    schemaVersion: 1, source: 'transfer-replay', revision: 'phase-3', license: 'CC-BY-4.0', scope: 'test',
    generatedAt: `${metadata.cutoff}T00:00:00Z`, expiresAt: `${expiry}T00:00:00Z`, hashes
  }));
  const expectedSha256 = createHash('sha256').update(bytes).digest('hex');
  const trusted = (now) => openPinnedSnapshot(bytes, { expectedSha256, now, allowTest: true });
  const accepted = await trusted(generated);
  const expired = await trusted(expiration);
  assert(accepted.status === 'ready' && expired.status === 'stale');
  return { accepted, expired, conflicts, count: hashes.length, bytes: bytes.length, expiry };
}

function evaluate(row, models, structure, snapshot) {
  const url = row.url;
  const noStructure = { valid: structure.valid, riskLevel: 'unknown', suspiciousFormat: false };
  const snapshotCheck = { url, snapshot, allowTest: true };
  const scores = {
    [BASELINE]: combineEvidence(structure),
    [SNAPSHOT]: combineEvidence(noStructure, snapshotCheck),
    [BASELINE_WITH_SNAPSHOT]: combineEvidence(structure, snapshotCheck)
  };
  for (const name of models) {
    const model = { kind: 'model', scope: 'test', source: name,
      status: row.modelAlerts[name] ? 'alert' : 'below-threshold' };
    scores[name] = combineEvidence(noStructure, { model, allowTest: true });
    scores[`structural+snapshot+${name}`] = combineEvidence(structure, { ...snapshotCheck, model });
  }
  return Object.fromEntries(Object.entries(scores).map(([name, result]) => [
    name, {
      valid: structure.valid,
      riskLevel: result.verdict === 'known-threat' ? 'high' : result.verdict === 'suspicious' ? 'medium' : 'unknown',
      suspiciousFormat: !structure.valid && result.alert
    }
  ]));
}

function urlShape(raw) {
  try {
    const parsed = new URL(raw);
    return `${parsed.pathname === '/' ? 'root' : 'path'}-${parsed.search ? 'query' : 'no-query'}`;
  } catch {
    return 'unparseable';
  }
}

function shapeStatistics(labels, classifiers) {
  const strata = new Map();
  for (const item of labels) {
    const cases = strata.get(item.shape) ?? [];
    cases.push(item);
    strata.set(item.shape, cases);
  }
  return Object.fromEntries([...strata].map(([name, cases]) => [name, {
    examples: cases.length,
    phishing: cases.filter(({ label }) => label === 'fraud').length,
    layers: Object.fromEntries(Object.entries(classifiers).map(([layer, classifier]) =>
      [layer, tally(classifier, cases, { confidence: false, categories: false })]))
  }]));
}

async function aggregate({ metadata, history, cases, preparation }, resamples = 1500) {
  const local = await openHistory(metadata, history);
  const results = [];
  const snapshotStatuses = { 'not-checked': 0, unavailable: 0, stale: 0, miss: 0, match: 0 };
  const snapshotClassCounts = { phishingMatches: 0, legitimateMatches: 0 };
  const labels = [];
  for (const row of cases) {
    const structure = inspectUrl(row.url);
    const list = local.expiry && row.date >= local.expiry ? local.expired : local.accepted;
    const snapshot = await list.lookup(row.url);
    snapshotStatuses[snapshot?.status ?? 'not-checked'] += 1;
    if (structure.valid && snapshot?.status === 'match') {
      snapshotClassCounts[row.phishing ? 'phishingMatches' : 'legitimateMatches'] += 1;
    }
    labels.push({
      url: results.length, campaign: row.campaign, shape: urlShape(row.url),
      label: row.phishing ? 'fraud' : 'legitimate'
    });
    results.push(evaluate(row, metadata.models, structure, snapshot));
  }
  const layers = Object.keys(results[0]);
  const classifiers = Object.fromEntries(layers.map((layer) => [layer, { inspectUrl: (index) => results[index][layer] }]));
  const options = { categories: false, samples: resamples };
  const baseline = compare({ candidate: classifiers[BASELINE] }, labels, options).candidate;
  const layerMetrics = { [BASELINE]: baseline };
  const versusStructural = {};
  for (const layer of layers.filter((name) => name !== BASELINE)) {
    const result = compare({ baseline: classifiers[BASELINE], candidate: classifiers[layer] }, labels, options);
    layerMetrics[layer] = result.candidate;
    versusStructural[layer] = result.comparison;
  }
  const versusOriginalModel = {};
  for (const budget of ['01', '05']) {
    const original = classifiers[`structural+snapshot+original-${budget}`];
    if (!original) continue;
    for (const name of metadata.models.filter((item) => item.endsWith(`-${budget}`) && item !== `original-${budget}`)) {
      const joint = `structural+snapshot+${name}`;
      versusOriginalModel[joint] = compare({ baseline: original, candidate: classifiers[joint] }, labels, options).comparison;
    }
  }
  return {
    source: metadata.source,
    examples: labels.length,
    preparation,
    groups: new Set(labels.map((item) => item.campaign)).size,
    snapshot: { entries: local.count, expiry: local.expiry, bytes: local.bytes, conflicts: local.conflicts,
      statuses: snapshotStatuses, ...snapshotClassCounts },
    layers: layerMetrics,
    shapeStrata: shapeStatistics(labels, classifiers),
    pairedVsStructural: versusStructural,
    pairedVsOriginalModel: versusOriginalModel
  };
}

async function main() {
  if (process.stdin.isTTY) throw new Error('Use a trusted local dataset adapter pipe');
  globalThis.fetch = () => { throw new Error('No network during link evaluation'); };
  console.log(JSON.stringify(await aggregate(await walkInput(process.stdin)), null, 2));
}

if (require.main === module) {
  main().catch(() => {
    // Parser errors can include sensitive source text. Keep the CLI aggregate-only.
    console.error('Offline link transfer evaluation failed. Check the private data adapter and frozen input manifest.');
    process.exitCode = 1;
  });
}

module.exports = { walkInput, aggregate };
