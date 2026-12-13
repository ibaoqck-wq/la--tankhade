const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { compare, fromCommit } = require('./evaluate-links.cjs');

const ROOT = path.join(__dirname, '..');
const BASELINE = 'ea19220';
const FILE = path.join(ROOT, 'data/link-authority-holdout-v1.json');
const SHA256 = '248c9a8c6ac3fc334efd9657bec319108061a6b1a5ad3c1937a4d1b44c1b1fec';
const RESERVED_HOST = /(?:\.(?:example|test)|(?:^|\.)example\.(?:com|net|org))$/;

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function loadHoldout() {
  const bytes = readFileSync(FILE);
  if (digest(bytes) !== SHA256) throw new Error('Independent authority holdout differs from its sealed version');
  const { name, cases } = JSON.parse(bytes);
  return { name, sha256: SHA256, cases: cases.map(({ hostname, url, ...item }) => {
    if (hostname) {
      if (url || item.category !== 'official-host' || item.label !== 'legitimate' ||
          !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(hostname)) {
        throw new Error('Official references must be inert hostnames');
      }
      return { ...item, url: hostname };
    }
    if (!RESERVED_HOST.test(new URL(url).hostname)) throw new Error('Synthetic input must have a reserved destination');
    return { ...item, url };
  }) };
}

function withCoverage(result) {
  return {
    ...result,
    coverage: {
      parsed: result.valid,
      unassessable: result.abstentions,
      alertOnUnassessable: result.abstentionsWithAlert,
      parsedButUnknown: result.unknown,
      parsedFraction: result.valid / result.examples
    }
  };
}

function main() {
  const { values } = parseArgs({ options: { baseline: { type: 'string', default: BASELINE } } });
  globalThis.fetch = () => { throw new Error('Network access is disabled in this text benchmark'); };
  const candidate = require('../link-scanner.js');
  const baseline = fromCommit(values.baseline);
  const { name, sha256, cases } = loadHoldout();
  const report = compare({ baseline, candidate }, cases);
  const groups = new Set(cases.map(({ campaign }) => campaign)).size;
  console.log(JSON.stringify({
    dataset: { name, sha256, examples: cases.length, groups },
    method: {
      condition: 'Synthetic authority-claim scenarios; no DNS, fetch, page visit, or reputation service',
      alert: 'Medium/high local verdict or unassessable verdict with an actionable concealment warning',
      uncertainty: 'Paired stratified bootstrap by claimed organization or neutral scenario; Wilson intervals by observation',
      interpretation: 'No measured coverage or false-alert prevalence on real-world Saudi traffic'
    },
    ...report,
    baseline: withCoverage(report.baseline),
    candidate: { scannerSha256: digest(readFileSync(path.join(ROOT, 'link-scanner.js'))), ...withCoverage(report.candidate) }
  }, null, 2));
}

if (require.main === module) main();

module.exports = { loadHoldout };
