const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');
const { walkInput } = require('../scripts/evaluate-link-transfer.cjs');
const { fusionModelAlert, isRescueInterval, measure } = require('../scripts/evaluate-link-fusion.cjs');

const unflagged = { valid: true, riskLevel: 'unknown', suspiciousFormat: false, evidence: [] };

test('research fusion keeps the tighter alert and requires a bounded interval for corroboration', () => {
  const clue = { ...unflagged, evidence: ['encoded-host'] };
  assert.equal(fusionModelAlert(unflagged, false, true), true);
  assert.equal(fusionModelAlert(clue, true, false), true);
  assert.equal(fusionModelAlert(clue, false, false), false);
  assert.equal(isRescueInterval(clue, true, true), false);
  assert.equal(isRescueInterval({ ...clue, valid: false }, true, false), false);
  assert.equal(isRescueInterval({ ...clue, suspiciousFormat: true }, true, false), false);
  for (const riskLevel of ['medium', 'high']) {
    assert.equal(isRescueInterval({ ...clue, riskLevel }, true, false), false);
  }
});

test('ordinary navigation cues and missing evidence do not rescue alerts', () => {
  for (const evidence of [[], ['redirect'], ['unexpected-port'], ['http']]) {
    assert.equal(fusionModelAlert({ ...unflagged, evidence }, true, false), false);
  }
  for (const evidence of ['shortened', 'redirect-encoded', 'redirect-nested', 'redirect-downgrade']) {
    assert.equal(fusionModelAlert({ ...unflagged, evidence: [evidence] }, true, false), true);
  }
});

test('end-to-end fusion retains a pinned historical hit and does not print source addresses', async () => {
  const records = [
    { metadata: { source: 'reserved-fusion', cutoff: '2025-11-01', models: ['original-01', 'np-01'] } },
    { history: { url: 'https://historical.example/private-path', date: '2025-10-10', phishing: true } },
    { case: { url: 'https://historical.example/private-path', date: '2025-11-02', campaign: 'one', phishing: true,
      modelAlerts: { 'original-01': false, 'np-01': false } } },
    { case: { url: 'https://ordinary.example/private-query?entry=fixture', date: '2025-11-02',
      campaign: 'two', phishing: false, modelAlerts: { 'original-01': true, 'np-01': false } } }
  ];
  const wire = Readable.from(records.map((record) => JSON.stringify(record) + '\n'));
  const report = await measure(await walkInput(wire));
  assert.equal(report.baseline.tp, 1);
  assert.equal(report.fusion.tp, 1);
  assert.equal(report.fusion.fp, 0);
  assert.equal(report.gate.interval.legitimate, 1);
  assert.equal(report.gate.rescued.legitimate, 0);
  assert.doesNotMatch(JSON.stringify(report), /\.example|private-path|private-query|entry=fixture/);
});
