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
