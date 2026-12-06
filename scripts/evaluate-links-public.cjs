const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');
const { fromCommit, compare } = require('./evaluate-links.cjs');

const datasets = {
  uci: {
    name: 'PhiUSIIL Phishing URL (Website), Arvind Prasad and Shalini Chandra',
    doi: 'https://doi.org/10.24432/C5VQ6X',
    archive: 'https://archive.ics.uci.edu/static/public/967/phiusiil+phishing+url+dataset.zip',
    archiveSha256: '0a639fd03aea6308c5b1c10c92aa23c2ce1505447a9137271865cd0badc9a59a',
    release: '2024-03-03',
    perObservationDates: false,
    partition: 'registrable-domain hash split, seed la-tankhade-uci-967-v1, first 64 bits modulo 5 equal to 0'
  },
  phishvn: {
    name: 'PhishVN v3.1.1 open dataset, Vietnamese URL phishing',
    doi: 'https://doi.org/10.17632/b97hxbxtpd.5',
    archive: 'https://data.mendeley.com/public-files/datasets/b97hxbxtpd/files/141143a0-ba1b-4745-bc88-3b136434506f/file_downloaded',
    archiveSha256: '4c610431fd275d8348695653eeacdece861dc7dc65ab09a2068d519247988968',
    release: '2026-11-16',
    perObservationDates: true,
    partition: 'official temporal test, gold and silver only, published duplicates and earlier sites excluded'
  },
  phreshphish: {
    name: 'PhreshPhish v1.0.1, published labelled HTML–URL dataset (URL fields only)',
    doi: 'https://arxiv.org/abs/2507.10854',
    archive: 'https://huggingface.co/datasets/phreshphish/phreshphish/tree/eca603e0ecd4f698f8d4d226c088659e72681239/data',
    archiveSha256: '3b155861d52ab6ec9d8209aa4b60ffb4436bc9a1f07f5b6db037e294fe70f3c0',
    release: '2026-02-07',
    perObservationDates: true,
    partition: 'every fourth official test shard, dates on or after 2025-10-01; canonical duplicates excluded'
  }
};

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, archive: { type: 'string' }, baseline: { type: 'string' }, candidate: { type: 'string' }
  } });
  if (!Object.hasOwn(datasets, values.source) || !values.archive || !values.baseline || !values.candidate) {
    throw new Error('Usage: node scripts/evaluate-links-public.cjs --source=uci|phishvn|phreshphish --archive=<local.zip-or-jsonl> --baseline=<sha> --candidate=<sha>');
  }
  const dataset = datasets[values.source];
  const fingerprint = createHash('sha256').update(fs.readFileSync(values.archive)).digest('hex');
  if (fingerprint !== dataset.archiveSha256) throw new Error('Benchmark archive differs from the pinned release');
  const baseline = fromCommit(values.baseline);
  const candidate = fromCommit(values.candidate);
  const child = spawn('python3', [path.join(__dirname, 'prepare_link_evaluation.py'), values.source, values.archive], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const completed = new Promise((resolve) => {
    child.on('close', resolve);
    child.on('error', () => resolve(-1));
  });
  const input = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const cases = [];
  let preparation;
  for await (const line of input) {
    const entry = JSON.parse(line);
    if (entry.preparation) {
      preparation = entry.preparation;
      continue;
    }
    const [url, phishing, campaign, category] = entry;
    cases.push({ url, label: phishing ? 'fraud' : 'legitimate', campaign, category });
  }
  if (await completed || !preparation || !cases.length) throw new Error('Benchmark archive could not be read');
  const evaluation = compare({ baseline, candidate }, cases, { samples: 2000 });
  console.log(JSON.stringify({
    dataset: { ...dataset, license: 'CC BY 4.0' },
    grouping: 'system libpsl registrable domain, IPv4 /24 and IPv6 /48',
    revisions: { baseline: baseline.revision, candidate: candidate.revision },
    preparation,
    ...evaluation
  }, null, 2));
}

main().catch(() => {
  // Errors can contain the URL. Never print their payload.
  console.error('Passive evaluation failed. Supply the pinned local ZIP, source name, and trusted Git revisions. Python 3 and system libpsl are required.');
  process.exitCode = 1;
});
