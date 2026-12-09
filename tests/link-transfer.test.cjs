const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');
const { aggregate, walkInput } = require('../scripts/evaluate-link-transfer.cjs');

function input(records) {
  return Readable.from(records.map((record) => JSON.stringify(record) + '\n'));
}

const models = ['original-01', 'np-01'];
const metadata = { source: 'reserved-transfer', cutoff: '2025-11-01', models };
const scope = (url, phishing, date = '2025-10-25') => ({ history: { url, date, phishing } });
const caseOf = (url, phishing, campaign, original, calibrated, date = '2025-11-06') => ({
  case: { url, phishing, campaign, date, modelAlerts: { 'original-01': original, 'np-01': calibrated } }
});

test('combines independent dated snapshot, structure and frozen model alerts without returning samples', async () => {
  const exact = 'https://listed.example/private-reference';
  const conflict = 'https://conflict.example/reservation';
  const stale = 'https://stale.example/private-path';
  const layered = await walkInput(input([
    { metadata },
    scope(exact, true), scope(stale, true), scope(conflict, true), scope(conflict, false),
    caseOf(exact, true, 'first', false, false),
    caseOf('https://appears.example@elsewhere.example', true, 'second', false, false),
    caseOf('https://classifier.example/workflow', true, 'third', true, true),
    caseOf(conflict, false, 'fourth', true, false),
    caseOf(stale, true, 'fifth', false, false, '2025-12-02')
  ]));
  const report = await aggregate(layered, 25);
  assert.equal(report.examples, 5);
  assert.equal(report.snapshot.entries, 2);
  assert.equal(report.snapshot.conflicts, 1);
  assert.equal(report.snapshot.phishingMatches, 1);
  assert.equal(report.snapshot.statuses.stale, 1);
  assert.equal(report.layers.structural.tp, 1);
  assert.equal(report.layers.snapshot.tp, 1);
  assert.equal(report.layers['np-01'].tp, 1);
  assert.equal(report.layers['structural+snapshot+np-01'].tp, 3);
  assert.equal(report.layers['structural+snapshot+np-01'].fp, 0);
  assert.equal(report.layers['structural+snapshot+original-01'].fp, 1);
  assert.ok(report.pairedVsOriginalModel['structural+snapshot+np-01'].changes.fpr < 0);
  assert.doesNotMatch(JSON.stringify(report), /\.example|private-reference|private-path|reservation/);
});

test('undated independent transfer keeps reputation unassessed', async () => {
  const job = await walkInput(input([{ metadata: {...metadata, cutoff: null} },
    caseOf('https://opaque.example/start', false, 'one', false, false, null)]));
  const result = await aggregate(job, 10);
  assert.equal(result.snapshot.statuses['not-checked'], 1);
  assert.equal(result.snapshot.statuses.miss, 0);
  assert.equal(result.layers['structural+snapshot+np-01'].unknown, 1);
});

test('rejects future or equal-day history and invalid model results', async () => {
  const cases = [
    [{ metadata }, scope('https://example.org/', true, '2025-11-01')],
    [{ metadata }, caseOf('https://example.org/', true, 'one', true, 0)]
  ];
  for (const records of cases) await assert.rejects(walkInput(input(records)), /Invalid transfer protocol/);
});


test('canonical aliases cannot duplicate metrics or contribute conflicting labels', async () => {
  const job = await walkInput(input([
    { metadata },
    caseOf('https://example.org/z/', false, 'one', false, false, '2025-11-17'),
    caseOf('https://EXAMPLE.org/z/#another', false, 'one', true, true, '2025-11-09'),
    caseOf('https://example.org/c/', false, 'two', true, true),
    caseOf('https://example.org/a/../c/', true, 'two', false, false),
    caseOf('https://example.org/c/#third', false, 'two', false, false)
  ]));
  const result = await aggregate(job, 10);
  assert.equal(result.examples, 1);
  assert.deepEqual(result.preparation, { inputCases: 5, canonicalRepeatRows: 3, canonicalConflicts: 1 });
  assert.equal(result.layers['np-01'].fp, 1);
});
