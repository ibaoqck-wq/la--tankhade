const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const vm = require('node:vm');
const { analyzeMessage } = require('../fraud-analyzer.js');
const { items: developmentCorpus } = require('../data/fraud-benchmark.json');
const { items: diagnosticCorpus } = require('../data/fraud-final-holdout.json');
const { items: independentCorpus } = require('../data/fraud-independent-v2.json');

const samplesBySplit = {
  development: developmentCorpus.filter((item) => item.split === 'development'),
  validation: developmentCorpus.filter((item) => item.split === 'heldout'),
  diagnostic: diagnosticCorpus,
  independent: independentCorpus
};
const args = process.argv.slice(2);
const blindOptions = args.filter((argument) => argument.startsWith('--blind='));
const baselineOptions = args.filter((argument) => argument.startsWith('--baseline=') || argument.startsWith('--baseline-file='));
const withLinkInspection = args.includes('--with-link-inspection');
const requestedSplits = args.filter((argument) => !blindOptions.includes(argument) &&
  !baselineOptions.includes(argument) && argument !== '--with-link-inspection');
if (blindOptions.length > 1 || (blindOptions.length && !blindOptions[0].slice('--blind='.length))) {
  console.error('Specify one dataset with --blind=path/to/corpus.json');
  process.exitCode = 1;
  return;
}
if (blindOptions.length) {
  const corpusPath = blindOptions[0].slice('--blind='.length);
  try {
    const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));
    const items = corpus.items ?? corpus.cases;
    if (!Array.isArray(items) || !items.length || items.some((item) =>
      !item || typeof item.id !== 'string' || typeof item.category !== 'string' || typeof item.text !== 'string' ||
      !['suspicious', 'ordinary', 'benign', 'fraud', 'legitimate'].includes(item.label)
    )) throw new Error('Invalid blind corpus');
    samplesBySplit.blind = items;
  } catch (error) {
    console.error(`Could not load blind corpus: ${error.message}`);
    process.exitCode = 1;
    return;
  }
}

let baseline;
const baselineOption = baselineOptions[0] ?? '';
const baselineFromFile = baselineOption.startsWith('--baseline-file=');
const baselineRef = baselineOption.slice(baselineOption.indexOf('=') + 1);
if (baselineOptions.length) {
  if (baselineOptions.length !== 1 || !baselineRef || (!baselineFromFile && !/^[\da-f]{7,40}$/i.test(baselineRef))) {
    console.error('Specify one trusted local Git commit or analyzer file');
    process.exitCode = 1;
    return;
  }
  try {
    const source = baselineFromFile
      ? fs.readFileSync(baselineRef, 'utf8')
      : execFileSync('git', ['show', `${baselineRef}:fraud-analyzer.js`], {
        cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 3000
      });
    baseline = vm.runInNewContext(`${source}\nFraudAnalyzer.analyzeMessage`, {}, { timeout: 1000 });
    if (typeof baseline !== 'function') throw new Error('No baseline analyzer found');
  } catch (error) {
    console.error(`Could not load baseline: ${error.message}`);
    process.exitCode = 1;
    return;
  }
}

const validSplits = Object.keys(samplesBySplit);
if (requestedSplits.some((split) => !validSplits.includes(split))) {
  console.error('Usage: node scripts/evaluate-fraud.cjs [development] [validation] [diagnostic] [independent] [--blind=path blind] [--baseline=commit | --baseline-file=path] [--with-link-inspection]');
  process.exitCode = 1;
  return;
}

function divide(numerator, denominator) {
  return denominator ? numerator / denominator : 0;
}

function evaluate(split, analyzer) {
  const samples = samplesBySplit[split];
  let truePositives = 0;
  let trueNegatives = 0;
  const falsePositives = [];
  const falseNegatives = [];

  for (const item of samples) {
    const result = analyzer(item.text);
    const expectedPositive = item.label === 'suspicious' || item.label === 'fraud';
    const predictedPositive = result.level === 'medium' || result.level === 'high';
    const error = { id: item.id, category: item.category, score: result.score };

    if (predictedPositive === expectedPositive) {
      if (predictedPositive) truePositives += 1;
      else trueNegatives += 1;
    } else if (predictedPositive) falsePositives.push(error);
    else falseNegatives.push(error);
  }

  const precision = divide(truePositives, truePositives + falsePositives.length);
  const recall = divide(truePositives, truePositives + falseNegatives.length);
  const falsePositiveRate = divide(falsePositives.length, falsePositives.length + trueNegatives);
  const falseNegativeRate = divide(falseNegatives.length, falseNegatives.length + truePositives);
  const accuracy = divide(truePositives + trueNegatives, samples.length);
  return {
    split,
    sampleCount: samples.length,
    truePositives,
    trueNegatives,
    falsePositives: falsePositives.length,
    falseNegatives: falseNegatives.length,
    precision,
    recall,
    falsePositiveRate,
    falseNegativeRate,
    accuracy,
    f1: divide(2 * precision * recall, precision + recall),
    errors: { falsePositives, falseNegatives }
  };
}

const splits = requestedSplits.length ? requestedSplits : validSplits;
const candidate = withLinkInspection
  ? (text) => analyzeMessage(text, { inspectLink: require('../link-scanner.js').inspectUrl })
  : analyzeMessage;
const current = splits.map((split) => evaluate(split, candidate));
const results = baseline ? { baselineRef, baseline: splits.map((split) => evaluate(split, baseline)), current } : current;
console.log(JSON.stringify(results, null, 2));
