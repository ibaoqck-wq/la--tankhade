const { execFileSync } = require('node:child_process');
const path = require('node:path');
const vm = require('node:vm');
const current = require('../link-scanner.js');
const { cases } = require('../data/link-blind-v1.json');

function fromCommit(ref) {
  if (!/^[0-9a-f]{7,40}$/i.test(ref)) throw new Error('Pass a hexadecimal Git revision');
  const source = execFileSync('git', ['show', `${ref}:link-scanner.js`], {
    encoding: 'utf8', cwd: path.resolve(__dirname, '..')
  });
  const sandbox = { URL, module: { exports: {} } };
  vm.runInNewContext(source, sandbox);
  return sandbox.module.exports;
}

function tally(scanner) {
  const count = {tp: 0, fp: 0, tn: 0, fn: 0, abstentions: 0, abstentionsWithAlert: 0};
  for (const { label, url } of cases) {
    const result = scanner.inspectUrl(url);
    const caution = !result.valid && (result.suspiciousFormat ?? result.findings.some((text) => text.includes('مموّهة')));
    const alert = result.valid ? result.riskScore >= 30 : caution;
    const expected = label === 'fraud';
    if (!result.valid) count.abstentions += 1;
    if (caution) count.abstentionsWithAlert += 1;
    count[expected ? (alert ? 'tp' : 'fn') : (alert ? 'fp' : 'tn')] += 1;
  }
  const {tp, fp, tn, fn} = count;
  const rate = (numerator, denominator) => denominator ? numerator / denominator : 0;
  return {
    ...count, precision: rate(tp, tp + fp), recall: rate(tp, tp + fn),
    f1: rate(2 * tp, 2 * tp + fp + fn), fpr: rate(fp, fp + tn),
    fnr: rate(fn, fn + tp), accuracy: rate(tp + tn, cases.length)
  };
}

const baseline = process.argv[2];
console.log(JSON.stringify({
  examples: cases.length,
  baseline: baseline ? { revision: baseline, ...tally(fromCommit(baseline)) } : undefined,
  candidate: tally(current)
}, null, 2));
