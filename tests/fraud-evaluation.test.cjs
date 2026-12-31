const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { tally } = require('../scripts/evaluate-links.cjs');

const script = path.join(__dirname, '..', 'scripts', 'evaluate-fraud.cjs');

function fixture(t, items) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'lat-evaluation-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const corpus = path.join(folder, 'private-corpus.json');
  const bytes = JSON.stringify({ items });
  writeFileSync(corpus, bytes);
  const policy = path.join(folder, 'policy.json');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    writePolicy(constraints) {
      writeFileSync(policy, JSON.stringify({ version: 1, splits: { blind: { sha256, ...constraints } } }));
    },
    evaluate(...args) {
      return spawnSync(process.execPath, [script, `--blind=${corpus}`, ...args, 'blind', `--policy=${policy}`], { encoding: 'utf8' });
    }
  };
}

test('evaluation reports aggregate counts and rejects missed policy thresholds without disclosing inputs', (t) => {
  const input = fixture(t, [
    { text: 'صباح الخير. لدينا مقعد محجوز.', label: 'fraud', category: 'SENSITIVE_CATEGORY', id: 'SENSITIVE_ID' },
    { text: 'سنزور الحديقة يوم السبت.', label: 'ordinary' }
  ]);
  input.writePolicy({ minRecall: 1, maxFalsePositiveRate: 0.05 });
  const failed = input.evaluate();
  assert.equal(failed.status, 2, failed.stderr);
  assert.doesNotMatch(failed.stdout + failed.stderr, /SENSITIVE_|مقعد محجوز|الحديقة|private-corpus/);
  const result = JSON.parse(failed.stdout);
  const { falseNegatives, trueNegatives, confidence95 } = result.report[0];
  assert.equal(falseNegatives, 1);
  assert.equal(trueNegatives, 1);
  assert.ok(Array.isArray(confidence95.wilsonByMessage.recall));
  assert.deepEqual(result.policy, { passed: false, failures: [{ split: 'blind', metric: 'minRecall', observed: 0, required: 1 }] });
  input.writePolicy({ maxFalsePositiveRate: 0 });
  const passed = input.evaluate();
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(JSON.parse(passed.stdout).policy.passed, true);
});

test('policy fails closed on an incorrect corpus hash or undefined required metric', (t) => {
  const input = fixture(t, [{ text: 'نلتقي في ساحة اللعب عند الشجرة.', label: 'legitimate' }]);
  input.writePolicy({ minRecall: 0, sha256: '0'.repeat(64) });
  const mismatched = input.evaluate();
  assert.equal(mismatched.status, 1);
  assert.match(mismatched.stderr, /matching corpus SHA-256/);
  assert.equal(mismatched.stdout, '');
  input.writePolicy({ minRecall: 0 });
  const undefinedRecall = input.evaluate();
  assert.equal(undefinedRecall.status, 2);
  assert.equal(JSON.parse(undefinedRecall.stdout).policy.failures[0].observed, null);
});

test('evaluation rejects duplicate normalized examples', (t) => {
  const input = fixture(t, [
    { text: 'حصتان من القراءة بجوار النافذة.', label: 'fraud' },
    { text: 'حصتان  من القراءة بجوار النافذة.', label: 'ordinary' }
  ]);
  input.writePolicy({ minRecall: 0.9 });
  const result = input.evaluate();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /normalized message occurs more than once/);
  assert.doesNotMatch(result.stderr, /النافذة/);
});

test('unresolved links are counted separately and do not silently become threat alerts', () => {
  const scanner = { inspectUrl: () => ({ valid: true, riskLevel: 'cannot-verify' }) };
  const result = tally(scanner, [{ url: 'https://short.example/x', label: 'fraud' }], { confidence: false });
  assert.equal(result.cannotVerify, 1);
  assert.equal(result.unknown, 0);
  assert.equal(result.fn, 1);
});
