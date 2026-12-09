const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

function confusion({ tp, fp, tn, fn }) {
  return [tp, fp, tn, fn];
}

test('layer replay credits only earlier list entries and reports new addresses separately', () => {
  const script = path.join(__dirname, '..', 'scripts', 'benchmark-link-layers.cjs');
  const output = execFileSync(process.execPath, [script], { encoding: 'utf8' });
  const report = JSON.parse(output);
  const { all, recurringExactListed, newUrlSeenDomain, newDomain } = report.cohorts;
  assert.equal(report.snapshot.entries, 3);
  assert.deepEqual(report.snapshot.statuses, { match: 2, miss: 4, stale: 1, unavailable: 1 });
  assert.deepEqual(confusion(all.structural), [1, 0, 4, 3]);
  assert.deepEqual(confusion(all.snapshot), [1, 1, 3, 3]);
  assert.deepEqual(confusion(all.combined), [2, 1, 3, 2]);
  assert.equal(recurringExactListed.examples, 3);
  assert.equal(recurringExactListed.combined.fp, 1);
  assert.equal(newUrlSeenDomain.snapshot.tp, 0);
  assert.equal(newDomain.snapshot.tp, 0);
  assert.equal(newDomain.structural.tp, 1);
  assert.doesNotMatch(output, /\.example\/|[a-f0-9]{64}/);
});
