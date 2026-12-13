const assert = require('node:assert/strict');
const test = require('node:test');
const { loadFixture, measure } = require('../scripts/evaluate-link-evidence.cjs');

test('sealed link evidence includes aligned examples and unlabelled transport failures', () => {
  const { cases } = loadFixture();
  assert.equal(cases.filter(({ label }) => label === 'harmful').length, 14);
  assert.equal(cases.filter(({ label }) => label === 'benign').length, 14);
  assert.equal(cases.filter(({ label }) => label === 'unknown').length, 4);
  assert.equal(new Set(cases.map(({ group }) => group)).size, 16);
  for (const check of ['official-compromised', 'ordinary-sign-in', 'conflicting-reputation', 'unavailable-dns',
    'unavailable-tls', 'unavailable-http', 'off-domain-impostor']) {
    assert.ok(cases.some(({ category }) => category === check), check);
  }
});

test('sealed comparison reports aggregates and reachability remains a diagnostic', async () => {
  const report = await measure({ includeArchived: false });
  const diagnostic = report.layers['destination-fixture'];
  assert.equal(diagnostic.counts.tp + diagnostic.counts.fp, 0);
  assert.ok(diagnostic.destinationFailures > 0);
  assert.equal(diagnostic.unlabeled.count, 4);
  assert.equal(diagnostic.verdicts.unknown, report.dataset.examples);
  assert.doesNotMatch(JSON.stringify(report), /https?:\/\//u);
});
