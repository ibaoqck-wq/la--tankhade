const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const vm = require('node:vm');
const { analyzeMessage } = require('../fraud-analyzer.js');
const { compare, fromCommit } = require('./evaluate-links.cjs');

const root = path.resolve(__dirname, '..');
const positives = new Set(['suspicious', 'fraud']);
const labels = new Set([...positives, 'ordinary', 'benign', 'legitimate']);
const levels = new Set(['high', 'medium', 'low', 'unknown', 'cannot-verify']);
const policyLimits = {
  minAccuracy: 'accuracy',
  minPrecision: 'precision',
  minRecall: 'recall',
  minF1: 'f1',
  maxFalsePositiveRate: 'falsePositiveRate',
  maxFalseNegativeRate: 'falseNegativeRate'
};

class EvaluationInputError extends Error {}

function fingerprint(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readCorpus(filename) {
  const bytes = readFileSync(filename);
  const corpus = JSON.parse(bytes);
  const items = corpus?.items ?? corpus?.cases;
  if (!Array.isArray(items) || !items.length || items.some((item) =>
    !item || typeof item.text !== 'string' || !labels.has(item.label)
  )) throw new EvaluationInputError('Corpus must contain labelled message records.');
  return { items, sha256: fingerprint(bytes) };
}

function corpusSets(blind) {
  const development = readCorpus(path.join(root, 'data', 'fraud-benchmark.json'));
  const splits = {
    development: { ...development, items: development.items.filter((item) => item.split === 'development') },
    validation: { ...development, items: development.items.filter((item) => item.split === 'heldout') },
    diagnostic: readCorpus(path.join(root, 'data', 'fraud-final-holdout.json')),
    independent: readCorpus(path.join(root, 'data', 'fraud-independent-v2.json'))
  };
  if (blind) splits.blind = readCorpus(blind);
  const unique = new Set();
  for (const { items } of Object.values(splits)) {
    if (!items.length) throw new EvaluationInputError('Evaluation splits must be nonempty.');
    for (const { text } of items) {
      const normalized = text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
      if (unique.has(normalized)) throw new EvaluationInputError('A normalized message occurs more than once across the evaluation material.');
      unique.add(normalized);
    }
  }
  return splits;
}

function loadBaseline(ref, file) {
  if (ref !== undefined && file !== undefined) throw new EvaluationInputError('Pass one baseline.');
  if (ref === undefined && file === undefined) return null;
  if (ref !== undefined && !/^[a-f\d]{7,40}$/i.test(ref)) throw new EvaluationInputError('Pass a hexadecimal baseline revision.');
  const scanner = ref === undefined ? null : fromCommit(ref);
  const source = scanner
    ? execFileSync('git', ['show', `${scanner.revision}:fraud-analyzer.js`], {
      cwd: root, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'pipe']
    })
    : readFileSync(file, 'utf8');
  const context = scanner ? { URL, LinkScanner: scanner } : { URL };
  const analyze = vm.runInNewContext(`${source}\nFraudAnalyzer.analyzeMessage`, context, { timeout: 1000 });
  if (typeof analyze !== 'function') throw new EvaluationInputError('Baseline must expose a message analyzer.');
  return { analyze, reference: scanner?.revision ?? fingerprint(source) };
}

function messageClassifier(analyze) {
  return {
    inspectUrl(text) {
      const result = analyze(text);
      return { valid: result.valid === true, riskLevel: levels.has(result.level) ? result.level : 'unknown', suspiciousFormat: false };
    }
  };
}

function aggregate(split, { items, sha256 }, baseline, candidate) {
  const cases = items.map((item, index) => ({
    url: item.text,
    label: positives.has(item.label) ? 'fraud' : 'legitimate',
    family: typeof item.group === 'string' ? `group:${item.group}` : `case:${index}`
  }));
  const result = compare({ baseline, candidate }, cases, { categories: false });
  function report(summary) {
    return {
      split, sha256, sampleCount: summary.examples, abstentions: summary.abstentions,
      cannotVerify: summary.cannotVerify,
      truePositives: summary.tp, trueNegatives: summary.tn, falsePositives: summary.fp, falseNegatives: summary.fn,
      precision: summary.precision, recall: summary.recall, f1: summary.f1,
      falsePositiveRate: summary.fpr, falseNegativeRate: summary.fnr, accuracy: summary.accuracy,
      confidence95: {
        wilsonByMessage: summary.confidence95.wilsonByUrl,
        groupedBootstrap: summary.confidence95.stratifiedCampaignBootstrap
      }
    };
  }
  return { current: report(result.candidate), baseline: baseline && report(result.baseline), comparison: result.comparison };
}

function policyFailures(filename, summaries) {
  const policy = JSON.parse(readFileSync(filename, 'utf8'));
  if (policy?.version !== 1 || Object.keys(policy).some((key) => !['version', 'splits'].includes(key)) ||
      !policy.splits || typeof policy.splits !== 'object' || Array.isArray(policy.splits) ||
      !Object.keys(policy.splits).length) throw new EvaluationInputError('Invalid evaluation policy.');
  const results = new Map(summaries.map((row) => [row.split, row]));
  const failures = [];
  for (const [split, constraints] of Object.entries(policy.splits)) {
    const result = results.get(split);
    if (!result || !constraints || typeof constraints !== 'object' || constraints.sha256 !== result.sha256) {
      throw new EvaluationInputError('Policy requires a selected split with the matching corpus SHA-256.');
    }
    const limits = Object.entries(constraints).filter(([key]) => key !== 'sha256');
    if (!limits.length || limits.some(([key, limit]) => !Object.hasOwn(policyLimits, key) ||
           typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0 || limit > 1)) {
      throw new EvaluationInputError('Invalid metric constraints. Use proportions between zero and one.');
    }
    for (const [key, required] of limits) {
      const observed = result[policyLimits[key]];
      if (observed === null || (key.startsWith('min') ? observed < required : observed > required)) {
        failures.push({ split, metric: key, observed, required });
      }
    }
  }
  return failures;
}

function main() {
  const { values, positionals } = parseArgs({
    options: {
      blind: { type: 'string' }, baseline: { type: 'string' }, 'baseline-file': { type: 'string' },
      policy: { type: 'string' }
    },
    allowPositionals: true
  });
  if (Object.values(values).some((value) => !value)) throw new EvaluationInputError('Option values must be nonempty.');
  const splits = corpusSets(values.blind);
  const selected = positionals.length ? positionals : Object.keys(splits);
  if (new Set(selected).size !== selected.length || selected.some((split) => !Object.hasOwn(splits, split))) {
    throw new EvaluationInputError('Select distinct evaluation splits.');
  }
  const baseline = loadBaseline(values.baseline, values['baseline-file']);
  const baselineClassifier = baseline && messageClassifier(baseline.analyze);
  const candidate = messageClassifier(analyzeMessage);
  const results = selected.map((split) => aggregate(split, splits[split], baselineClassifier, candidate));
  const current = results.map((result) => result.current);
  const report = baseline ? {
    baselineRef: baseline.reference, baseline: results.map((result) => result.baseline), current,
    comparison: results.map(({ current: { split }, comparison }) => ({ split, ...comparison }))
  } : current;
  if (values.policy) {
    const failures = policyFailures(values.policy, current);
    console.log(JSON.stringify({ report, policy: { passed: failures.length === 0, failures } }, null, 2));
    if (failures.length) process.exitCode = 2;
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof EvaluationInputError ? error.message : 'Evaluation failed. Check the local inputs, trusted baseline and command options.');
  process.exitCode = 1;
}
