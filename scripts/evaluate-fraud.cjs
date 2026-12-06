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
const validSplits = Object.keys(samplesBySplit);
const requestedSplits = process.argv.slice(2);
if (requestedSplits.some((split) => !validSplits.includes(split))) {
  console.error('Usage: node scripts/evaluate-fraud.cjs [development] [validation] [diagnostic] [independent]');
  process.exitCode = 1;
  return;
}

function divide(numerator, denominator) {
  return denominator ? numerator / denominator : 0;
}

function evaluate(split) {
  const samples = samplesBySplit[split];
  let truePositives = 0;
  let trueNegatives = 0;
  const falsePositives = [];
  const falseNegatives = [];

  for (const item of samples) {
    const result = analyzeMessage(item.text);
    const expectedPositive = item.label === 'suspicious';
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
    accuracy,
    f1: divide(2 * precision * recall, precision + recall),
    errors: { falsePositives, falseNegatives }
  };
}

const splits = requestedSplits.length ? requestedSplits : validSplits;
console.log(JSON.stringify(splits.map(evaluate), null, 2));
