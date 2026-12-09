const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { domainBoundary } = require('../domain-boundaries.js');

function expectBoundary(host, registrableDomain, publicSuffix, subdomain, isPrivate = false) {
  assert.deepEqual(domainBoundary(host), { registrableDomain, publicSuffix, subdomain, isIcann: !isPrivate, isPrivate });
}

test('uses exact Saudi compound suffixes and co.uk', () => {
  for (const suffix of ['sa', 'edu.sa', 'gov.sa', 'com.sa', 'co.uk']) {
    expectBoundary(`A.Department.Fixture.${suffix.toUpperCase()}.`, `fixture.${suffix}`, suffix, 'a.department');
  }
  expectBoundary('edu.sa', null, 'edu.sa', null);
  expectBoundary('gov.sa', null, 'gov.sa', null);
});

test('keeps private-host tenants separate from their platform and each other', () => {
  for (const suffix of ['github.io', 'pages.dev', 'blogspot.com', 'appspot.com']) {
    expectBoundary(`a.demo-tenant.${suffix}`, `demo-tenant.${suffix}`, suffix, 'a', true);
    expectBoundary(`other-tenant.${suffix}`, `other-tenant.${suffix}`, suffix, '', true);
    expectBoundary(suffix, null, suffix, null, true);
  }
});

test('applies Public Suffix List wildcard rules and exceptions', () => {
  expectBoundary('b.ck', null, 'b.ck', null);
  expectBoundary('a.b.ck', 'a.b.ck', 'b.ck', '');
  expectBoundary('a.www.ck', 'www.ck', 'ck', 'a');
  expectBoundary('a.branch.kawasaki.jp', 'a.branch.kawasaki.jp', 'branch.kawasaki.jp', '');
  expectBoundary('a.city.kawasaki.jp', 'city.kawasaki.jp', 'kawasaki.jp', 'a');
});

test('normalizes IDNs in Unicode and ASCII to one registrable boundary', () => {
  const unicode = 'www.مثال.السعودية';
  const ascii = new URL(`https://${unicode}`).hostname;
  const suffix = new URL('https://السعودية').hostname;
  expectBoundary(unicode, ascii.slice(4), suffix, 'www');
  assert.deepEqual(domainBoundary(unicode), domainBoundary(ascii));
});

test('does not infer a public domain from unregistered or malformed inputs', () => {
  for (const host of [
    null, {}, '', 'https://example.org', 'user@example.org', 'example.org:443', 'example.org?',
    'example.org/example', 'a.example.org\\x', 'example..org', '.example.org', 'example.org..',
    '127.0.0.1', '[2001:db8::1]', 'localhost', 'printer.local', 'fixture.test', 'fixture.invalid',
    'fixture.home.arpa', 'fixture.onion', 'fixture.no-such-top-level-domain'
  ]) assert.equal(domainBoundary(host), null, String(host));
  expectBoundary('www.example.org', 'example.org', 'org', 'www');
});

test('the isolated browser global and CommonJS resolve the same fixture without network', () => {
  const script = (filename) => readFileSync(require.resolve(filename), 'utf8');
  const browser = { URL };
  runInNewContext(script('../assets/vendor/tldts-7.6.5.umd.min.js'), browser);
  runInNewContext(script('../domain-boundaries.js'), browser);
  assert.deepEqual(
    JSON.parse(JSON.stringify(browser.DomainBoundaries.domainBoundary('demo-tenant.github.io'))),
    domainBoundary('demo-tenant.github.io')
  );
});
