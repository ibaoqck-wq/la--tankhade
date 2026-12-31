const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const ALLOWED_LABELS = new Set(['fraud', 'legitimate', 'invalid']);
const ALERT_LEVELS = new Set(['high', 'medium']);
const RATE_KEYS = ['precision', 'recall', 'f1', 'fpr', 'fnr', 'accuracy'];
const BOOTSTRAP_SEED = 20261206;
const BOOTSTRAP_SAMPLES = 3000;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
}

function fromCommit(ref) {
  if (!/^[0-9a-f]{7,40}$/i.test(ref)) throw new Error('Pass a hexadecimal Git revision');
  const revision = git(['rev-parse', '--verify', `${ref}^{commit}`]).trim();
  const browser = vm.createContext({ URL });
  const files = git(['ls-tree', '-r', '--name-only', revision, '--',
    'domain-boundaries.js', 'authority-registry.js', 'authority-identity.js', 'assets/vendor']).split('\n');
  if (files.includes('domain-boundaries.js')) {
    const vendors = files.filter((file) => /^assets\/vendor\/tldts-[\d.]+\.umd\.min\.js$/.test(file));
    if (vendors.length !== 1) throw new Error('Cannot identify the archived Public Suffix List bundle');
    for (const filename of [...vendors, 'domain-boundaries.js']) {
      vm.runInContext(git(['show', `${revision}:${filename}`]), browser, { filename });
    }
  }
  for (const filename of ['authority-registry.js', 'authority-identity.js']) {
    if (files.includes(filename)) vm.runInContext(git(['show', `${revision}:${filename}`]), browser, { filename });
  }
  // Older snapshots can export via CommonJS or use the same classic browser global.
  browser.module = { exports: {} };
  vm.runInContext(git(['show', `${revision}:link-scanner.js`]), browser, { filename: 'link-scanner.js' });
  const scanner = browser.module.exports.inspectUrl ? browser.module.exports : vm.runInContext('LinkScanner', browser);
  return { revision, inspectUrl: scanner.inspectUrl };
}

function confusion() {
  return { tp: 0, fp: 0, tn: 0, fn: 0 };
}

function counts() {
  return {
    ...confusion(),
    examples: 0,
    binaryExamples: 0,
    valid: 0,
    unknown: 0,
    cannotVerify: 0,
    low: 0,
    medium: 0,
    high: 0,
    abstentions: 0,
    abstentionsWithAlert: 0,
    invalidFixtures: 0,
    invalidFixturesRejected: 0,
    invalidFixturesAccepted: 0,
    invalidFixturesWithAlert: 0
  };
}

function classify(scanner, item) {
  const result = scanner.inspectUrl(item.url);
  const level = result.riskLevel ?? (result.riskScore >= 60 ? 'high' : result.riskScore >= 30 ? 'medium' : 'low');
  const alert = result.valid
    ? ALERT_LEVELS.has(level)
    : (result.suspiciousFormat ?? result.findings.some((message) => message.includes('مموّهة')));
  const binary = item.label !== 'invalid';
  const trueLabel = item.label === 'fraud';
  const bucket = trueLabel ? (alert ? 'tp' : 'fn') : (alert ? 'fp' : 'tn');
  return { valid: result.valid, alert, level, binary, bucket };
}

function addOutcome(total, item) {
  total.examples += 1;
  if (item.valid) {
    total.valid += 1;
    total[item.level === 'cannot-verify' ? 'cannotVerify' : item.level] += 1;
  } else {
    total.abstentions += 1;
    total.abstentionsWithAlert += Number(item.alert);
  }

  if (item.binary) {
    total.binaryExamples += 1;
    total[item.bucket] += 1;
  } else {
    total.invalidFixtures += 1;
    total[item.valid ? 'invalidFixturesAccepted' : 'invalidFixturesRejected'] += 1;
    total.invalidFixturesWithAlert += Number(item.alert);
  }
}

function rate(numerator, denominator) {
  return denominator ? numerator / denominator : null;
}

function fractions({ tp, fp, tn, fn }) {
  return {
    precision: [tp, tp + fp],
    recall: [tp, tp + fn],
    f1: [2 * tp, 2 * tp + fp + fn],
    fpr: [fp, fp + tn],
    fnr: [fn, fn + tp],
    accuracy: [tp + tn, tp + fp + tn + fn]
  };
}

function rates(matrix) {
  return Object.fromEntries(Object.entries(fractions(matrix)).map(([key, pair]) => [key, rate(...pair)]));
}

function wilsonInterval(successes, trials) {
  if (!trials) return null;
  const z = 1.959963984540054;
  const estimate = rate(successes, trials);
  const denominator = 1 + z ** 2 / trials;
  const center = (estimate + z ** 2 / (2 * trials)) / denominator;
  const halfWidth = z / denominator * Math.sqrt(estimate * (1 - estimate) / trials + z ** 2 / (4 * trials ** 2));
  return [Math.max(0, center - halfWidth), Math.min(1, center + halfWidth)];
}

function proportions95(matrix) {
  return Object.fromEntries(Object.entries(fractions(matrix))
    .filter(([key]) => key !== 'f1')
    .map(([key, pair]) => [key, wilsonInterval(...pair)]));
}

function collect(scanner, cases, { categories = true } = {}) {
  const total = counts();
  const byCategory = new Map();
  const groups = new Map();
  cases.forEach((item, i) => {
    const outcome = classify(scanner, item);
    addOutcome(total, outcome);
    if (categories) {
      const category = item.category ?? 'unclassified';
      if (!byCategory.has(category)) byCategory.set(category, counts());
      addOutcome(byCategory.get(category), outcome);
    }
    if (outcome.binary) {
      const key = item.campaign ?? item.family ?? i;
      if (!groups.has(key)) groups.set(key, confusion());
      groups.get(key)[outcome.bucket] += 1;
    }
  });
  return { total, byCategory, groups: [...groups.values()] };
}

function strataFor(groups) {
  const strata = [[], [], []];
  groups.forEach(({ tp, fp, tn, fn }, i) => {
    const containsFraud = tp + fn > 0;
    const containsLegitimate = tn + fp > 0;
    const stratum = containsFraud && containsLegitimate ? 2 : Number(containsFraud);
    strata[stratum].push(i);
  });
  return strata;
}

function percentileInterval(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const last = values.length - 1;
  return [values[Math.floor(last * 0.025)], values[Math.ceil(last * 0.975)]];
}

function bootstrap95(samples, ...groupSets) {
  const strata = strataFor(groupSets[0]);
  const distributions = Object.fromEntries(RATE_KEYS.map((key) => [key, []]));
  let state = BOOTSTRAP_SEED;
  for (let sample = 0; sample < samples; sample += 1) {
    const totals = groupSets.map(confusion);
    for (const stratum of strata) {
      for (let i = 0; i < stratum.length; i += 1) {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        const groupIndex = stratum[Math.floor(state / 0x100000000 * stratum.length)];
        for (let set = 0; set < totals.length; set += 1) {
          const group = groupSets[set][groupIndex];
          const total = totals[set];
          total.tp += group.tp;
          total.fp += group.fp;
          total.tn += group.tn;
          total.fn += group.fn;
        }
      }
    }
    const [candidate, baseline] = totals.map(rates);
    for (const key of RATE_KEYS) {
      if (candidate[key] !== null && baseline?.[key] !== null) {
        distributions[key].push(baseline ? candidate[key] - baseline[key] : candidate[key]);
      }
    }
  }
  return {
    groups: groupSets[0].length,
    seed: BOOTSTRAP_SEED,
    resamples: samples,
    intervals: Object.fromEntries(RATE_KEYS.map((key) => [key, percentileInterval(distributions[key])]))
  };
}

function describe({ total, groups, byCategory }, { confidence = true, samples = BOOTSTRAP_SAMPLES } = {}) {
  const result = { ...total, ...rates(total) };
  if (confidence) {
    result.confidence95 = { wilsonByUrl: proportions95(total), stratifiedCampaignBootstrap: bootstrap95(samples, groups) };
  }
  if (byCategory.size) {
    result.byCategory = Object.fromEntries(byCategory);
  }
  return result;
}

function tally(scanner, cases, options = {}) {
  return describe(collect(scanner, cases, options), options);
}

function comparison(candidate, baseline, samples = BOOTSTRAP_SAMPLES) {
  const currentRates = rates(candidate.total);
  const oldRates = rates(baseline.total);
  return {
    changes: Object.fromEntries(RATE_KEYS.map((key) => [key,
      currentRates[key] === null || oldRates[key] === null ? null : currentRates[key] - oldRates[key]])),
    pairedConfidence95: bootstrap95(samples, candidate.groups, baseline.groups)
  };
}

function readDataset(filename) {
  const bytes = readFileSync(filename);
  const { cases, name } = JSON.parse(bytes);
  if (!Array.isArray(cases) || cases.length === 0) throw new Error('Evaluation set must contain cases');
  if (cases.some((item) => !ALLOWED_LABELS.has(item.label) || typeof item.url !== 'string')) {
    throw new Error('Each evaluation case requires a URL string and an allowed label');
  }
  return { cases, name, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function compare(scanners, cases, options = {}) {
  const candidate = collect(scanners.candidate, cases, options);
  const baseline = scanners.baseline ? collect(scanners.baseline, cases, options) : null;
  return {
    examples: cases.length,
    baseline: baseline ? { revision: scanners.baseline.revision, ...describe(baseline, options) } : undefined,
    candidate: describe(candidate, options),
    comparison: baseline ? comparison(candidate, baseline, options.samples) : undefined
  };
}

function main() {
  const { values, positionals } = parseArgs({
    options: { baseline: { type: 'string' }, dataset: { type: 'string' } },
    allowPositionals: true
  });
  if (positionals.length > 1 || (values.baseline && positionals.length)) {
    throw new Error('Pass at most one baseline revision');
  }
  const current = require('../link-scanner.js');
  const datasetPath = values.dataset ? path.resolve(values.dataset) : path.join(root, 'data/link-holdout-v2.json');
  const { cases, name, sha256 } = readDataset(datasetPath);
  const baselineRef = values.baseline ?? positionals[0];
  const baseline = baselineRef ? fromCommit(baselineRef) : null;
  console.log(JSON.stringify({
    dataset: { name, sha256 },
    ...compare({ baseline, candidate: current }, cases)
  }, null, 2));
}

if (require.main === module) main();

module.exports = { fromCommit, tally, compare };
