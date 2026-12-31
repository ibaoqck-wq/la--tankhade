const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { inspectUrl, MAX_URL_LENGTH } = require('../link-scanner.js');

const fixtureRegistry = [{
  id: 'atlas', name: 'منصة السجلات التجريبية', aliases: ['atlas', 'أطلس', 'records', 'North Archive'],
  domains: [
    { host: 'atlas.example.com', scope: 'exact' },
    { host: 'services.example.com', scope: 'subdomains' }
  ]
}];

function loadClassicScanner(registry, globals = {}) {
  const browser = vm.createContext({ URL, ...globals });
  for (const filename of ['assets/vendor/tldts-7.6.5.umd.min.js', 'domain-boundaries.js',
    'authority-registry.js', 'authority-identity.js', 'link-scanner.js']) {
    if (filename === 'authority-registry.js' && registry) browser.AuthorityRegistry = registry;
    else vm.runInContext(fs.readFileSync(require.resolve('../' + filename), 'utf8'), browser, { filename });
  }
  return vm.runInContext('LinkScanner.inspectUrl', browser);
}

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
    assert.equal(result.identity, null);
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
  const government = check('https://forms.nca.gov.sa/services', 'unknown');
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

test('reports authority evidence without suppressing structural alerts on matching hosts', () => {
  const inspect = loadClassicScanner(fixtureRegistry);
  const exact = inspect('https://atlas.example.com/');
  assert.equal(exact.identity.status, 'exact');
  assert.equal(exact.riskLevel, 'unknown');
  const exactWithSignals = inspect('https://atlas.example.com/confirm/update/account/identity');
  assert.equal(exactWithSignals.identity.status, 'exact');
  assert.equal(exactWithSignals.riskLevel, 'medium');
  assert.ok(exactWithSignals.evidence.includes('paired-actions'));
  const scoped = inspect('http://client.services.example.com/confirm/identity');
  assert.equal(scoped.identity.status, 'scoped-subdomain');
  assert.equal(scoped.riskLevel, 'medium');
  assert.ok(scoped.evidence.includes('http'));
  assert.equal(inspect('https://preview.atlas.example.com/').identity.status, 'unlisted-subdomain');
  const embedded = inspect('https://atlas.example.com.placeholder.example/services');
  assert.equal(embedded.identity.status, 'embedded');
  assert.equal(embedded.riskLevel, 'high');
  assert.ok(embedded.evidence.includes('embedded-reference'));
  const query = inspect('https://other.example.org/guide?label=atlas.example.com');
  assert.equal(query.identity.status, 'none');
  assert.equal(query.riskLevel, 'unknown');
  assert.ok(!query.evidence.includes('embedded-reference'));
});

test('keeps generic country-suffix and action patterns separate from authority identity', () => {
  check('https://registry.gov.sa.placeholder.example/reference/suffix', 'unknown', 'embedded-suffix');
  check('https://registry.gov.sa.placeholder.example/verify/identity', 'medium', 'embedded-suffix');
  const alias = check('https://business-account.fixture.example/verify', 'unknown', 'sensitive-action');
  assert.equal(alias.identity.status, 'none');
  check('https://payout-support.com.sa.placeholder.example/action/confirm', 'medium', 'embedded-suffix');
  check('https://public.example/guide/about-haseen', 'unknown');
});

test('requires an independent sensitive request before raising an off-site authority alias', () => {
  const inspect = loadClassicScanner(fixtureRegistry);
  for (const input of [
    'https://atlas-notice.example.net/en/login',
    'https://atlas-account.example.net/verify.php',
    'https://atlas-notice.example.net/session/update/account',
    'https://northarchive-panel.example.net/pay',
    'https://north-archive-panel.example.net/sign-in',
    'https://أطلس-حساب.example.net/التحقق'
  ]) {
    const result = inspect(input);
    assert.equal(result.identity.status, 'none', input);
    assert.equal(result.riskLevel, 'medium', input);
    assert.ok(result.evidence.includes('off-domain-brand'), input);
  }
});

test('keeps navigation, documentation, query values, and partial names out of the alias cue', () => {
  const inspect = loadClassicScanner(fixtureRegistry);
  for (const input of [
    'https://atlas-notice.example.net/appointment',
    'https://atlas-notice.example.net/status',
    'https://atlas-notice.example.net/verify',
    'https://atlas-details.example.net/verify/details',
    'https://atlas-account.example.net/en-US/help/login',
    'https://atlas-account.example.net/ar/news/verify',
    'https://atlas-notice.example.net/signup?view=login#pay',
    'https://atrium.example.org/atlas/login',
    'https://myatlas-panel.example.net/pay',
    'https://north-community-archive.example.net/sign-in'
  ]) {
    const result = inspect(input);
    assert.equal(result.riskLevel, 'unknown', input);
    assert.ok(!result.evidence.includes('off-domain-brand'), input);
  }
});

test('keeps official scope and a shared registrable boundary separate from an alias request', () => {
  const inspect = loadClassicScanner(fixtureRegistry);
  for (const [input, status] of [
    ['https://atlas.example.com/login', 'exact'],
    ['https://atlas.services.example.com/login', 'scoped-subdomain'],
    ['https://atlas.preview.atlas.example.com/login', 'unlisted-subdomain'],
    ['https://atlas-panel.example.com/login', 'none']
  ]) {
    const result = inspect(input);
    assert.equal(result.identity.status, status, input);
    assert.ok(!result.evidence.includes('off-domain-brand'), input);
    assert.ok(!result.evidence.includes('near-reference'), input);
  }
});

test('detects homographs consistently for Unicode and ASCII representations', () => {
  const inspect = loadClassicScanner(fixtureRegistry);
  const original = 'https://at\u04cfas.example.com/verify';
  const unicode = inspect(original);
  const punycode = inspect(new URL(original).href);
  assert.equal(unicode.identity.status, 'homograph');
  assert.equal(unicode.riskLevel, 'high');
  assert.ok(unicode.evidence.includes('reference-lookalike'));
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

test('distinguishes an unresolved shortener from a neutral result and avoids substring matches', () => {
  check('https://bit.ly/fixture', 'cannot-verify', 'shortened');
  check('https://www.tinyurl.com/fixture', 'cannot-verify', 'shortened');
  check('https://fixture.example@bit.ly/fixture', 'high', 'userinfo', 'shortened');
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
  check(base + '?next=https://bit.ly/fixture', 'cannot-verify', 'redirect-nested', 'redirect-shortened');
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
  const inspect = loadClassicScanner(undefined, {
    fetch: forbidden, XMLHttpRequest: forbidden, WebSocket: forbidden, open: forbidden,
    navigator: { sendBeacon: forbidden }, localStorage: {setItem: forbidden}, indexedDB: {open: forbidden}
  });
  const result = inspect('https://tenant.github.io/track?return=https://other.example/confirm/identity');
  assert.equal(result.riskLevel, 'medium');
  assert.equal(result.registrableDomain, 'tenant.github.io');
  assert.deepEqual(outside, []);
});

test('recognizes a sensitive hash route only with off-domain registered authority cues', () => {
  for (const url of [
    'https://absher.example/#/login',
    'https://alrajhibank.example/#!/account/confirm',
    'https://nafath.example/#/%D8%B3%D8%AF%D8%A7%D8%AF',
  ]) {
    const result = inspectUrl(url);
    assert.equal(result.riskLevel, 'medium', url);
    assert.ok(result.evidence.includes('fragment-brand-request'), url);
  }
  for (const url of [
    'https://absher.example/#login',
    'https://absher.example/#/docs/login',
    'https://absher.example/#/help/account/confirm',
    'https://absher.example/#//other.example/login',
    'https://absher.example/#/%2Fother.example/login',
    'https://other.example/#/login',
    'https://other.example/#/path?factor=absher',
    'https://absher.sa/#/login',
  ]) {
    assert.ok(!inspectUrl(url).evidence.includes('fragment-brand-request'), url);
  }
});
