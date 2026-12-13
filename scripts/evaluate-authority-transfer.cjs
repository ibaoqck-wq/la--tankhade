const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { inspectUrl } = require('../link-scanner.js');
const { compare, fromCommit } = require('./evaluate-links.cjs');

function main() {
  const { values } = parseArgs({ options: {
    cohort: { type: 'string' }, sha256: { type: 'string' }, baseline: { type: 'string' }
  } });
  if (!values.cohort || !values.baseline || !/^[\da-f]{64}$/.test(values.sha256 ?? '')) {
    throw new Error('Pinned offline cohort and baseline required');
  }
  const bytes = readFileSync(values.cohort);
  if (createHash('sha256').update(bytes).digest('hex') !== values.sha256) throw new Error('Cohort digest differs');
  const seen = new Set();
  const cases = bytes.toString('utf8').trimEnd().split('\n').map((line) => {
    const [url, phishing, campaign] = JSON.parse(line);
    if (typeof url !== 'string' || typeof phishing !== 'boolean' || !/^[\da-f]{64}$/.test(campaign) ||
        seen.has(url)) throw new Error('Unexpected cohort record');
    seen.add(url);
    return { url, label: phishing ? 'fraud' : 'legitimate', campaign };
  });
  globalThis.fetch = () => { throw new Error('URL evaluation is offline'); };
  const baseline = fromCommit(values.baseline);
  const candidate = { inspectUrl };
  console.log(JSON.stringify({
    dataset: 'legitphish-v2', cohortSha256: values.sha256, settings: { temporal: false, samples: 1500 },
    groups: new Set(cases.map(({ campaign }) => campaign)).size,
    ...compare({ baseline, candidate }, cases, { categories: false, samples: 1500 })
  }, null, 2));
}

try {
  main();
} catch {
  console.error('Offline transfer failed. Check the baseline and the private sealed cohort.');
  process.exitCode = 1;
}
