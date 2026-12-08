// Research policy only. The input is supplied over a private pipe and the output is aggregate.
const { inspectUrl } = require('../link-scanner.js');
const { walkInput, aggregate } = require('./evaluate-link-transfer.cjs');

const DESTINATION_EVIDENCE = Object.freeze([
  'encoded-host', 'shortened', 'redirect-encoded', 'redirect-nested', 'redirect-downgrade'
]);
const BASELINE = 'structural+snapshot+original-01';
const FUSION = 'structural+snapshot+fusion-01';

function isRescueInterval(structure, original01, np01) {
  return structure.valid === true && original01 === true && np01 === false &&
    !structure.suspiciousFormat && !['medium', 'high'].includes(structure.riskLevel);
}

function fusionModelAlert(structure, original01, np01) {
  if (np01 === true) return true;
  return isRescueInterval(structure, original01, np01) &&
    DESTINATION_EVIDENCE.some((cue) => structure.evidence.includes(cue));
}

function counter() {
  return { phishing: 0, legitimate: 0 };
}

async function measure(input) {
  if (!input.metadata.models.includes('original-01') || !input.metadata.models.includes('np-01')) {
    throw new Error('The frozen alert inputs are required');
  }

  const interval = counter();
  const rescued = counter();
  const evidence = Object.fromEntries(DESTINATION_EVIDENCE.map((key) => [key, counter()]));
  const cases = input.cases.map((row) => {
    const structure = inspectUrl(row.url);
    const original01 = row.modelAlerts['original-01'];
    const np01 = row.modelAlerts['np-01'];
    const fused01 = fusionModelAlert(structure, original01, np01);
    if (isRescueInterval(structure, original01, np01)) {
      const label = row.phishing ? 'phishing' : 'legitimate';
      interval[label] += 1;
      if (fused01) {
        rescued[label] += 1;
        for (const cue of DESTINATION_EVIDENCE) {
          if (structure.evidence.includes(cue)) evidence[cue][label] += 1;
        }
      }
    }

    return { ...row, modelAlerts: { 'original-01': np01, 'fusion-01': fused01 } };
  });

  // The transfer evaluator pairs each -01 candidate with its original-01 slot.
  // Here that reference slot deliberately holds the fixed NP-01 baseline.
  const layers = await aggregate({
    ...input, cases,
    metadata: { ...input.metadata, models: ['original-01', 'fusion-01'] }
  });
  const baseline = layers.layers[BASELINE];
  const fusion = layers.layers[FUSION];
  return {
    source: layers.source,
    examples: layers.examples,
    groups: layers.groups,
    snapshot: layers.snapshot,
    gate: { evidence: DESTINATION_EVIDENCE, interval, rescued, cueCounts: evidence },
    baseline: { rule: 'structural OR validated exact snapshot OR NP-01', ...baseline },
    fusion: { rule: 'baseline OR bounded original-01 destination evidence', ...fusion },
    pairedVsBaseline: layers.pairedVsOriginalModel[FUSION]
  };
}

async function main() {
  if (process.stdin.isTTY) throw new Error('Supply the protected local adapter pipe');
  globalThis.fetch = () => { throw new Error('Network access during research is disabled'); };
  console.log(JSON.stringify(await measure(await walkInput(process.stdin)), null, 2));
}

if (require.main === module) {
  main().catch(() => {
    // Parser and scanner errors can include an address; never include the exception text.
    console.error('Offline fusion evaluation failed. Check the trusted local adapter and pinned inputs.');
    process.exitCode = 1;
  });
}

module.exports = { fusionModelAlert, isRescueInterval, measure };
