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
