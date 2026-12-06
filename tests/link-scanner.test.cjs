const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { inspectUrl, MAX_URL_LENGTH } = require('../link-scanner.js');

test('accepts HTTPS, protocol-relative, and bare host URLs including web ports', () => {
  for (const url of [
    'https://portal.example/path',
    '//portal.example/path',
    'portal.example/path',
    'portal.example:443/path'
  ]) {
    const result = inspectUrl(url);
    assert.equal(result.valid, true);
    assert.equal(result.hostname, 'portal.example');
    assert.equal(result.protocol, 'HTTPS');
    assert.equal(result.riskScore, 0);
    assert.equal(result.shareableUrl, 'https://portal.example');
  }
  const nonDefaultPort = inspectUrl('portal.example:8443/path');
  assert.equal(nonDefaultPort.valid, true);
  assert.equal(nonDefaultPort.shareableUrl, 'https://portal.example:8443');
  assert.ok(nonDefaultPort.riskScore > 0);
  const unencrypted = inspectUrl('http://portal.example/path');
  assert.equal(unencrypted.protocol, 'HTTP');
  assert.ok(unencrypted.riskScore > 0);
});

test('rejects missing, incomplete, unsupported, and ambiguous input without a score', () => {
  for (const input of [
    '', '   ', 'incomplete', '/relative/path', 'https:portal.example', 'https:/portal.example',
    'https:///portal.example', 'https://portal..example', 'https://-portal.example',
    'https://portal.example:70000', 'file:///sample', 'mailto:hello@portal.example',
    'custom:portal.example', 'https://unrelated text.example',
    'https://portal.example/a\\b', 'https://portal.example/a\nb', 'https://portal.example/a\u202Eb'
  ]) {
    const result = inspectUrl(input);
    assert.equal(result.valid, false, input);
    assert.equal(result.riskScore, null, input);
    assert.equal(result.hostname, '', input);
    assert.equal(result.shareableUrl, '', input);
    assert.equal(result.findings.length, 1, input);
  }
});

test('handles the documented maximum without truncating an overlong URL', () => {
  const prefix = 'https://portal.example/';
  const maxLengthUrl = prefix + 'a'.repeat(MAX_URL_LENGTH - prefix.length);
  assert.equal(inspectUrl(maxLengthUrl).valid, true);
  assert.equal(inspectUrl(`${maxLengthUrl}a`).valid, false);
});

test('recognizes masked web syntax without recovering a navigable URL', () => {
  for (const input of ['hxxps://portal.example/path', 'https:/ /portal.example', 'portal [dot] example']) {
    const result = inspectUrl(input);
    assert.equal(result.valid, false);
    assert.equal(result.hostname, '');
    assert.equal(result.shareableUrl, '');
    assert.match(result.findings[0], /مموّهة/);
  }
});

test('distinguishes account info in the authority from an at sign in a path or query', () => {
  const address = inspectUrl('https://42:sample@portal.example/path');
  assert.equal(address.hostname, 'portal.example');
  assert.ok(address.riskScore >= 60);
  assert.equal(inspectUrl('https://portal.example/@account?email=user@example.test').riskScore, 0);
});

test('recognizes direct IPv4 and IPv6 literals and withholds private destinations from sharing', () => {
  const ipv4 = inspectUrl('https://192.0.2.8/');
  const ipv6 = inspectUrl('https://[2001:db8::8]/');
  assert.ok(ipv4.riskScore >= 30);
  assert.ok(ipv6.riskScore >= 30);
  for (const url of ['https://127.0.0.1/', 'https://[::1]:8443/', 'localhost:8000', 'https://portal.local/']) {
    const local = inspectUrl(url);
    assert.equal(local.valid, true);
    assert.equal(local.shareableUrl, '');
    assert.ok(local.riskScore > 0);
  }
});

test('keeps single-script internationalized domains valid and flags mixed-script labels', () => {
  const arabicDomain = inspectUrl('https://بوابة.example/');
  assert.equal(arabicDomain.valid, true);
  assert.match(arabicDomain.hostname, /^xn--.+\.example$/);
  assert.equal(arabicDomain.riskScore, 0);
  const mixedScriptDomain = inspectUrl('https://p\u043Ertal.example/');
  assert.equal(mixedScriptDomain.valid, true);
  assert.ok(mixedScriptDomain.riskScore >= 30);
  const encodedDomain = inspectUrl(`https://p${encodeURIComponent('\u043E')}rtal.example/`);
  assert.equal(encodedDomain.hostname, mixedScriptDomain.hostname);
  assert.ok(encodedDomain.riskScore >= mixedScriptDomain.riskScore);
});

test('checks the actual domain suffix and matches shortener hosts exactly', () => {
  assert.ok(inspectUrl('https://public.gov.sa.portal.example/').riskScore >= 30);
  assert.equal(inspectUrl('https://portal.example/gov.sa').riskScore, 0);
  assert.equal(inspectUrl('https://bit.ly.portal.example/').riskScore, 0);
});

test('detects different hosts only in potential redirect parameters without following them', () => {
  const base = 'https://portal.example/';
  assert.equal(inspectUrl(`${base}?next=%2Fother`).riskScore, 0);
  assert.equal(inspectUrl(`${base}?next=https%3A%2F%2Fportal.example%2Fother`).riskScore, 0);
  assert.equal(inspectUrl(`${base}?note=https%3A%2F%2Fother.example`).riskScore, 0);
  const redirect = inspectUrl(`${base}?next=https%3A%2F%2Fother.example&tag=a&tag=b`);
  assert.ok(redirect.riskScore > 0);
  assert.equal(redirect.paramCount, 3);
  assert.equal(inspectUrl(`${base}?redirectTo=https%3A%2F%2Fother.example`).riskScore, redirect.riskScore);
});

test('does not overrate common login terms or confuse substrings for words', () => {
  const login = inspectUrl('https://portal.example/%6Cogin');
  assert.ok(login.riskScore > 0 && login.riskScore < 30);
  assert.equal(inspectUrl('https://portal.example/trackside').riskScore, 0);
  const arabic = inspectUrl(`https://portal.example/${encodeURIComponent('تحقّق')}`);
  assert.ok(arabic.riskScore > 0 && arabic.riskScore < 30);
});

test('only returns the origin for sharing without leaking credentials, path, query or fragment', () => {
  const url = 'https://hidden-user:hidden-secret@portal.example:8443/path-secret?key=query-secret#fragment-secret';
  const result = inspectUrl(url);
  assert.equal(result.shareableUrl, 'https://portal.example:8443');
  assert.doesNotMatch(JSON.stringify(result), /hidden-user|hidden-secret|path-secret|query-secret|fragment-secret/);
  const concern = inspectUrl('https://portal.example/?access_token=synthetic-session');
  assert.equal(concern.riskScore, 0);
  assert.ok(concern.notes.some((note) => note.includes('جلسة')));
  assert.doesNotMatch(JSON.stringify(concern), /synthetic-session/);
});

test('loads as a classic browser script and analyzes links without network access', () => {
  const networkCalls = [];
  function unexpectedRequest(...args) {
    networkCalls.push(args);
    throw new Error('Unexpected network access by link scanner');
  }

  const browser = vm.createContext({
    URL,
    fetch: unexpectedRequest,
    XMLHttpRequest: unexpectedRequest,
    WebSocket: unexpectedRequest,
    navigator: { sendBeacon: unexpectedRequest },
    open: unexpectedRequest
  });
  const scanner = fs.readFileSync(require.resolve('../link-scanner.js'), 'utf8');
  vm.runInContext(scanner, browser);
  const result = vm.runInContext(
    "LinkScanner.inspectUrl('https://portal.example/track?return=https://other.example/')",
    browser
  );
  assert.equal(result.valid, true);
  assert.ok(result.riskScore > 0);
  assert.deepEqual(networkCalls, []);
});

test('punycode transport preserves mixed-script and reference-lookalike findings', () => {
  const original = 'https://s\u0430ma.portal.example/verify';
  const ascii = new URL(original).href;
  const first = inspectUrl(original);
  const second = inspectUrl(ascii);
  assert.equal(first.hostname, second.hostname);
  assert.equal(first.riskLevel, 'high');
  assert.equal(first.riskScore, second.riskScore);
  assert.ok(first.findings.some((statement) => statement.includes('مرجعية')));
  assert.equal(inspectUrl('https://portal.example/services/sama').riskLevel, 'low');
});

test('flags an off-host authority claim and does not bless the reference domain', () => {
  assert.notEqual(inspectUrl('https://haseen-account.portal.example/').riskLevel, 'low');
  assert.notEqual(inspectUrl('https://dept.gov-sa.portal.example/').riskLevel, 'low');
  assert.equal(inspectUrl('https://portal.example/sdaia.gov.sa').riskLevel, 'low');
  const canonical = inspectUrl('https://service.sdaia.gov.sa/');
  assert.equal(canonical.riskLevel, 'low');
  assert.ok(canonical.notes.some((statement) => statement.includes('تحقق')));
  assert.equal(inspectUrl('https://known-service.example/?next=/normal').riskLevel, 'low');
});

test('detects bounded encoded redirects but keeps common OAuth parameters contextual', () => {
  const destination = encodeURIComponent(encodeURIComponent('https://landing.example/step'));
  const obscured = inspectUrl(`https://portal.example/verify?redirect=${destination}`);
  assert.equal(obscured.riskLevel, 'medium');
  assert.match(obscured.findings.join(' '), /فك ترميز إضافي/);
  const oauth = inspectUrl('https://portal.example/auth?redirect_uri=https%3A%2F%2Fclient.example%2Fcallback&client_id=test');
  assert.equal(oauth.riskLevel, 'low');
  assert.ok(oauth.findings.some((statement) => statement.includes('أصل آخر')));
});

test('abstains on ambiguous syntax and distinguishes actionable concealment from empty input', () => {
  for (const [value, warning] of [
    ['https://portal [.] example', true],
    ['https://portal.example/\u202e', true],
    ['empty', false],
    ['', false]
  ]) {
    const result = inspectUrl(value);
    assert.equal(result.riskLevel, 'unassessable');
    assert.equal(result.riskScore, null);
    assert.equal(result.suspiciousFormat, warning);
    assert.equal(result.shareableUrl, '');
  }
});
