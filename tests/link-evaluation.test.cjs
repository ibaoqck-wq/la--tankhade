const assert = require('node:assert/strict');
const test = require('node:test');
const scanner = require('../link-scanner.js');
const { tally, compare } = require('../scripts/evaluate-links.cjs');
const { cases } = require('../data/link-development-v2.json');

test('URL detection keeps paired development and calibration controls separated', () => {
  const groups = new Set();
  for (const split of ['dev', 'cal']) {
    const selected = cases.filter((item) => item.split === split);
    const scores = tally(scanner, selected, { confidence: false });
    assert.deepEqual([scores.tp, scores.fp, scores.fn, scores.tn, scores.abstentions], [16, 0, 0, 16, 0]);
    const set = new Set(selected.map(({ family }) => family));
    for (const group of set) {
      assert.equal(groups.has(group), false);
      groups.add(group);
    }
  }
});

test('reports invalid inputs separately and counts a suspicious unassessable format as a warning', () => {
  const fixtures = [
    { url: 'hxxps://masked.example/path', label: 'fraud', campaign: 'one' },
    { url: 'https://site.example/', label: 'legitimate', campaign: 'one' },
    { url: 'not-a-web-url', label: 'invalid', campaign: 'two' },
    { url: 'https://quiet.example/', label: 'fraud', campaign: 'three' }
  ];
  const result = compare({ candidate: scanner, baseline: scanner }, fixtures, { samples: 200 });
  const { candidate } = result;
  assert.deepEqual([candidate.tp, candidate.fp, candidate.tn, candidate.fn], [1, 0, 1, 1]);
  assert.equal(candidate.abstentions, 2);
  assert.equal(candidate.abstentionsWithAlert, 1);
  assert.equal(candidate.invalidFixturesRejected, 1);
  assert.equal(candidate.unknown, 2);
  assert.equal(candidate.confidence95.stratifiedCampaignBootstrap.groups, 2);
  assert.deepEqual(result.comparison.pairedConfidence95.intervals.f1, [0, 0]);
  assert.doesNotMatch(JSON.stringify(result), /example\/|not-a-web-url/);
});
