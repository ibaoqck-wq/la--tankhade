const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { inspectUrl, MAX_URL_LENGTH } = require('../link-scanner.js');

function check(url, level, ...evidence) {
  const result = inspectUrl(url);
  assert.equal(result.riskLevel, level, url);
  for (const code of evidence) assert.ok(result.evidence.includes(code), code);
  assert.equal(result.reputation.status, 'not-checked');
  assert.equal(Object.hasOwn(result, 'riskScore'), false);
  return result;
}

test('canonicalizes HTTPS, protocol-relative, and bare hosts with ports', () => {
  for (const url of ['https://PORTAL.example./p', '//portal.example/p', 'portal.example/p', 'portal.example:443/p']) {
    const result = check(url, 'unknown');
    assert.equal(result.hostname, 'portal.example');
    assert.equal(result.protocol, 'HTTPS');
    assert.equal(new URL(result.shareableUrl).hostname.replace(/\.$/, ''), 'portal.example');
  }
  const port = check('portal.example:8443/path', 'unknown', 'unexpected-port');
  assert.equal(port.shareableUrl, 'https://portal.example:8443');
  assert.equal(check('http://portal.example/path', 'unknown', 'http').protocol, 'HTTP');
  assert.equal(inspectUrl('https://portal.example/trackside').evidence.length, 0);
});

test('abstains on incomplete, unsupported, oversized, and ambiguous syntax', () => {
  for (const input of [
    '', '   ', 'incomplete', '/relative/path', 'https:portal.example', 'https:/portal.example',
    'https:///portal.example', 'https://portal..example', 'https://-portal.example',
    'https://portal.example:70000', 'file:///sample', 'mailto:hello@portal.example',
    'custom:portal.example', 'https://unrelated text.example',
    'https://portal.example/a\\b', 'https://portal.example/a\nb', 'https://portal.example/a\u202Eb'
  ]) {
    const result = check(input, 'unassessable');
    assert.equal(result.valid, false);
    assert.equal(result.hostname, '');
    assert.equal(result.shareableUrl, '');
    assert.equal(result.findings.length, 1);
  }
  const prefix = 'https://portal.example/';
  const atLimit = prefix + 'a'.repeat(MAX_URL_LENGTH - prefix.length);
  assert.equal(inspectUrl(atLimit).valid, true);
  assert.equal(inspectUrl(atLimit + 'a').valid, false);
});

test('flags masked syntax without recovering a navigable URL', () => {
  for (const input of [
    'hxxps://portal.example/path', 'https:/ /portal.example', 'portal [dot] example',
    'https://portal [.] example', 'https://portal.example/\u202e'
  ]) {
    const result = check(input, 'unassessable');
    assert.equal(result.suspiciousFormat, true);
    assert.equal(result.shareableUrl, '');
  }
  assert.equal(inspectUrl('').suspiciousFormat, false);
});

test('uses Public Suffix List boundaries and distinguishes shared hosting tenants', () => {
  const government = check('https://forms.nca.gov.sa/services', 'low');
  assert.equal(government.registrableDomain, 'nca.gov.sa');
  assert.equal(government.publicSuffix, 'gov.sa');
  assert.equal(government.subdomain, 'forms');
  const tenant = check('https://forms.team.github.io/help', 'unknown');
  assert.equal(tenant.registrableDomain, 'team.github.io');
  assert.equal(tenant.publicSuffix, 'github.io');
  assert.equal(check('https://portal.example/help', 'unknown').registrableDomain, null);
  assert.equal(check('https://gov.sa/', 'unknown').registrableDomain, null);
  assert.equal(check('https://portal.example/nca.gov.sa', 'unknown').evidence.length, 0);
});

test('compares references in the authority without equating a reference with safety', () => {
  check('https://nca.gov.sa.placeholder.example/services', 'high', 'embedded-reference');
  check('https://registry.gov.sa.placeholder.example/reference/suffix', 'unknown', 'embedded-suffix');
  check('https://registry.gov.sa.placeholder.example/verify/identity', 'medium', 'embedded-suffix');
  check('https://absher-account.placeholder.example/verify', 'medium', 'off-domain-brand');
  check('https://payout-support.com.sa.placeholder.example/action/confirm', 'medium', 'embedded-suffix');
  check('https://public.example/guide/about-haseen', 'unknown');
});

test('detects homographs consistently for Unicode and ASCII representations', () => {
  const original = 'https://s\u0430ma.placeholder.example/verify';
  const unicode = check(original, 'high', 'reference-lookalike', 'mixed-script');
  const punycode = check(new URL(original).href, 'high', 'reference-lookalike', 'mixed-script');
  assert.equal(unicode.hostname, punycode.hostname);
  assert.deepEqual(unicode.evidence, punycode.evidence);
  const arabic = check('https://بوابة.example/', 'unknown');
  assert.match(arabic.hostname, /^xn--.+\.example$/);
  check('https://b\u0456lling.placeholder.example/confirm/profile', 'medium', 'mixed-script');
  check('https://example.org/articles/a%C3%A7%C3%A3o', 'unknown');
});

test('keeps direct infrastructure and documentation IPs contextual', () => {
  const doc = check('https://192.0.2.8/handbook/network-lab', 'unknown', 'ip-literal', 'private-host');
  assert.equal(doc.shareableUrl, '');
  check('https://[2001:db8::8]/technical/packet', 'unknown', 'ip-literal');
  check('https://198.51.100.4/confirm/account', 'medium', 'ip-literal', 'sensitive-action');
  check('https://0xC0000208/', 'high', 'obscured-ip');
  for (const url of ['http://127.0.0.1/', 'https://[::1]:8443/', 'localhost:8000', 'https://portal.local/']) {
    assert.equal(check(url, 'unknown', 'private-host').shareableUrl, '');
  }
});

test('keeps an opaque shortener unknown and avoids substring matches', () => {
  check('https://bit.ly/fixture', 'unknown', 'shortened');
  check('https://www.tinyurl.com/fixture', 'unknown', 'shortened');
  assert.equal(check('https://bit.ly.portal.example/', 'unknown').evidence.length, 0);
});

test('interprets redirect keys, aliases, encodings, URLs and path structure without navigating', () => {
  const base = 'https://portal.example/';
  for (const query of ['next=%2Fother', 'next=https%3A%2F%2Fportal.example%2Fother', 'note=https://other.example/confirm/account']) {
    assert.ok(!check(base + '?' + query, 'unknown').evidence.includes('redirect'));
  }
  const redirect = check(base + '?next=https://other.example/confirm/identity&tag=a&tag=b', 'medium',
    'redirect', 'redirect-action');
  assert.equal(redirect.paramCount, 3);
  const alternate = encodeURIComponent(encodeURIComponent('https://landing.example/step'));
  check(base + 'verify?redirect=' + alternate, 'medium', 'redirect', 'redirect-encoded');
  check(base + 'out/' + encodeURIComponent('https://landing.example/confirm/account'), 'medium', 'redirect-action');
  check(base + '?next=https://bit.ly/fixture', 'unknown', 'redirect-nested');
  check(base + '?next=https://reference.example@alternate.example/', 'high', 'redirect-unsafe-form');
  check(base + '?next=' + encodeURIComponent('file:///fixture'), 'high', 'redirect-unsafe-form');
});

test('uses same-site boundaries and leaves plausible OAuth handoffs uncertain', () => {
  check('https://id.team.github.io/auth?client_id=demo&state=fixture&redirect_uri=https://client.example/callback',
    'unknown', 'redirect');
  const sameTenant = check('https://id.team.github.io/path?next=https://app.team.github.io/confirm/account', 'unknown');
  assert.ok(!sameTenant.evidence.includes('redirect'));
  check('https://team.github.io/path?next=https://other.github.io/confirm/account', 'medium', 'redirect-action');
  check('https://portal.example/auth?client_id=test&state=fixture&redirect_uri=https://alternate.example/confirm/identity',
    'medium', 'redirect-action');
});

test('distinguishes documented files and policies from corroborated sensitive workflows', () => {
  check('https://device.example/releases/adapter.apk', 'unknown', 'download-file');
  check('https://local.example/refund/confirm-payment.apk', 'medium', 'download-file');
  check('https://local.example/guide/archive.pdf.exe', 'high', 'disguised-file');
  check('http://local.example/confirm/identity', 'medium', 'http', 'sensitive-action');
  check('https://local.example/%E2%80%8Fsession/%76erify', 'medium', 'hidden-text');
  check('https://local.example/payment/%E2%80%8Bconfirm%zz', 'medium', 'hidden-text');
  check('https://local.example/docs/encoding/%E2%80%8F', 'unknown', 'hidden-text');
  check('https://local.example/تحديث-الحساب/تأكيد-الهوية', 'medium', 'paired-actions');
  check('https://local.example/ارشادات/الدفع-الآمن', 'unknown');
});

test('shares only the origin and keeps credentials and values out of results', () => {
  const url = 'https://hidden-user:hidden-secret@portal.example:8443/path-secret?key=query-secret#fragment-secret';
  const result = check(url, 'high', 'userinfo');
  assert.equal(result.shareableUrl, 'https://portal.example:8443');
  assert.doesNotMatch(JSON.stringify(result), /hidden-user|hidden-secret|path-secret|query-secret|fragment-secret/);
  const atSign = check('https://portal.example/@account?email=user@example.test', 'unknown');
  assert.ok(!atSign.evidence.includes('userinfo'));
  const concern = check('https://portal.example/?access_token=synthetic-session', 'unknown');
  assert.ok(concern.notes.some((note) => note.includes('جلسة')));
  assert.doesNotMatch(JSON.stringify(concern), /synthetic-session/);
});

test('runs classic browser scripts without a network, navigation or persistent storage call', () => {
  const outside = [];
  function forbidden(...args) {
    outside.push(args);
    throw new Error('Unexpected external access by link scanner');
  }
  const browser = vm.createContext({
    URL, fetch: forbidden, XMLHttpRequest: forbidden, WebSocket: forbidden, open: forbidden,
    navigator: { sendBeacon: forbidden }, localStorage: {setItem: forbidden}, indexedDB: {open: forbidden}
  });
  for (const filename of ['assets/vendor/tldts-7.6.5.umd.min.js', 'domain-boundaries.js', 'link-scanner.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../' + filename), 'utf8'), browser, {filename});
  }
  const result = vm.runInContext(
    "LinkScanner.inspectUrl('https://tenant.github.io/track?return=https://other.example/confirm/identity')", browser
  );
  assert.equal(result.riskLevel, 'medium');
  assert.equal(result.registrableDomain, 'tenant.github.io');
  assert.deepEqual(outside, []);
});
