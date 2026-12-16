const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('new message and link evaluation samples stay sealed, balanced and distinct', () => {
  const files = [
    ['fraud-blind-v4.json', 80, 'text', 'b78b46b075901a2c3d6a52b90d45fed6a3cd883a37f312f905589478ce46e7fd'],
    ['link-blind-v1.json', 56, 'url', '3c4a2c993d43d1a45153617237a49dca268598cb268fee9ca6254f17317cf11e']
  ];
  for (const [filename, size, field, digest] of files) {
    const bytes = fs.readFileSync(path.join(__dirname, '..', 'data', filename));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest);
    const { cases } = JSON.parse(bytes);
    assert.equal(cases.length, size);
    assert.equal(new Set(cases.map(({ id }) => id)).size, size);
    assert.equal(new Set(cases.map((item) => item[field].normalize('NFKC').trim())).size, size);
    assert.equal(cases.filter(({ label }) => label === 'fraud').length, size / 2);
    assert.equal(cases.filter(({ label }) => label === 'legitimate').length, size / 2);
  }
});


test('the independent URL benchmark is sealed and disjoint from the known development strings', () => {
  const root = path.join(__dirname, '..', 'data');
  const holdoutBytes = fs.readFileSync(path.join(root, 'link-holdout-v2.json'));
  assert.equal(createHash('sha256').update(holdoutBytes).digest('hex'),
    '64994e09e7871c84b979f9afd9261ee9d872f8f8935e2a8477a36b676e8d2b0b');
  const { cases } = JSON.parse(holdoutBytes);
  assert.equal(cases.length, 134);
  assert.equal(new Set(cases.map(({ id }) => id)).size, 134);
  assert.equal(new Set(cases.map(({ url }) => url.normalize('NFKC').trim())).size, 134);
  assert.equal(cases.filter(({ label }) => label === 'fraud').length, 60);
  assert.equal(cases.filter(({ label }) => label === 'legitimate').length, 60);
  assert.equal(cases.filter(({ label }) => label === 'invalid').length, 14);
  assert.ok(cases.every(({ category, campaign }) => typeof category === 'string' && typeof campaign === 'string'));
  assert.equal(new Set(cases.filter(({ label }) => label !== 'invalid').map(({ campaign }) => campaign)).size, 89);
  const known = ['link-blind-v1.json', 'link-development-v2.json'].flatMap((filename) =>
    JSON.parse(fs.readFileSync(path.join(root, filename))).cases);
  const knownStrings = new Set(known.map(({ url }) => url.normalize('NFKC').trim()));
  assert.equal(cases.filter(({ url }) => knownStrings.has(url.normalize('NFKC').trim())).length, 0);
});

test('V6 message evaluation preserves the pre-evaluation digest and paired scenarios', () => {
  const root = path.join(__dirname, '..', 'data');
  const bytes = fs.readFileSync(path.join(root, 'fraud-scenario-holdout-v6.json'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'eecfdc0d1e10423ff63573317ab5da22cac58c8a5a9008db734ed22bb2a314d1');
  const { items } = JSON.parse(bytes);
  const normalize = (text) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  assert.equal(items.length, 56);
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length);
  assert.equal(new Set(items.map(({ text }) => normalize(text))).size, items.length);
  assert.equal(items.filter(({ language }) => language === 'ar').length, 32);
  assert.equal(items.filter(({ language }) => language === 'hinglish').length, 24);
  const groups = new Map();
  for (const { group, label, language, text } of items) {
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ label, language });
    for (const [url] of text.matchAll(/https?:\/\/[^\s"'<>»]+/giu)) {
      assert.match(new URL(url).hostname, /(?:\.(?:example|invalid|test)|^example\.(?:org|com|net))$/u);
    }
  }
  assert.equal(groups.size, 28);
  for (const rows of groups.values()) {
    assert.deepEqual(rows.map(({ label }) => label).sort(), ['fraud', 'legitimate']);
    assert.equal(new Set(rows.map(({ language }) => language)).size, 1);
  }
  const earlierFiles = [
    'fraud-benchmark.json', 'fraud-final-holdout.json', 'fraud-independent-v2.json',
    'fraud-blind-v3.json', 'fraud-blind-v4.json', 'fraud-scenario-holdout-v5.json'
  ];
  const earlier = new Set(earlierFiles.flatMap((filename) => {
    const { items, cases } = JSON.parse(fs.readFileSync(path.join(root, filename)));
    return (items || cases).map(({ text }) => normalize(text));
  }));
  assert.ok(items.every(({ text }) => !earlier.has(normalize(text))));
});
