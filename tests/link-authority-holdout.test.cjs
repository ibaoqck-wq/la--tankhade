const assert = require('node:assert/strict');
const test = require('node:test');
const { loadHoldout } = require('../scripts/evaluate-link-authority.cjs');

function canonical(input) {
  return new URL(input.includes('://') ? input : `https://${input}`).href;
}

test('authority holdout stays sealed, unique and balanced across registered categories', () => {
  const { cases } = loadHoldout();
  assert.equal(cases.length, 96);
  assert.equal(new Set(cases.map(({ id }) => id)).size, 96);
  assert.equal(new Set(cases.map(({ url }) => canonical(url))).size, 96);
  assert.equal(new Set(cases.map(({ campaign }) => campaign)).size, 25);
  assert.equal(cases.filter(({ label }) => label === 'fraud').length, 48);
  assert.equal(cases.filter(({ label }) => label === 'legitimate').length, 48);

  const sizes = {};
  for (const { category } of cases) sizes[category] = (sizes[category] || 0) + 1;
  assert.deepEqual(sizes, {
    'embedded-reference': 12,
    'off-domain-claim': 12,
    'hostname-lookalike': 12,
    'authority-confusion': 12,
    'official-host': 12,
    'documentary-mention': 12,
    'off-brand-collision': 12,
    'neutral-host': 12
  });
});
