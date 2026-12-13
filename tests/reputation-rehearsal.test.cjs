const assert = require('node:assert/strict');
const { test } = require('node:test');
const { combineEvidence } = require('../link-intelligence.js');
const { inspectUrl } = require('../link-scanner.js');
const { providerFlags, rehearseReputation } = require('../scripts/reputation-rehearsal.cjs');

const address = 'https://entry.example/check?case=demo';
const observedAt = '2026-12-13T10:00:00Z';
const expiresAt = '2026-12-13T14:00:00Z';
const now = Date.parse('2026-12-13T11:00:00Z');
const google = { threat: { threatTypes: ['SOCIAL_ENGINEERING'], expireTime: '2026-12-13T12:00:00.25Z' } };

function rehearse(source, body, input = address, metadata = {}, options = {}) {
  return rehearseReputation(source, input, {
    approved: true, flags: { [source]: true }, now,
    fixture: { address, observedAt, expiresAt, body, ...metadata }, ...options
  });
}

test('provider rehearsals are all disabled and require a separate explicit approval to run', (t) => {
  assert.equal(Object.keys(providerFlags).length, 5);
  assert.ok(Object.values(providerFlags).every((enabled) => enabled === false));
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('fixture must never call fetch'));
  assert.equal(rehearse('google-web-risk', google, address, {}, { flags: providerFlags }).status, 'not-checked');
  assert.equal(rehearse('google-web-risk', google, address, {}, { approved: 'yes' }).status, 'not-checked');
  for (const input of ['https://project.org/', 'http://127.0.0.1/', 'https://entry.example/other', 'https://entry.example/private?token=demo']) {
    assert.equal(rehearse('google-web-risk', google, input).status, 'unavailable');
  }
  assert.equal(rehearse('google-web-risk', google).status, 'match');
  assert.equal(network.mock.callCount(), 0);
});

test('Google Lookup rehearses exact match, empty response, expiry, and invalid payload without exposing address', () => {
  const external = rehearse('google-web-risk', google);
  assert.equal(external.scope, 'test');
  assert.equal(external.source, 'google-web-risk');
  assert.equal(external.observedAt, observedAt);
  assert.equal(external.expiresAt, '2026-12-13T12:00:00Z');
  assert.doesNotMatch(JSON.stringify(external), /entry\.example|case=demo/);
  assert.equal(combineEvidence(inspectUrl(address), { url: address, external }).verdict, 'unknown');
  assert.equal(combineEvidence(inspectUrl(address), { url: address, external, allowTest: true }).verdict, 'known-threat');
  assert.equal(rehearse('google-web-risk', {}).status, 'miss');
  assert.equal(rehearse('google-web-risk', { error: { code: 429 } }).status, 'unavailable');
  assert.equal(rehearse('google-web-risk', { threat: { ...google.threat, threatTypes: ['UNKNOWN'] } }).status, 'unavailable');
  assert.equal(rehearse('google-web-risk', google, address, {}, { now: Date.parse(external.expiresAt) }).status, 'stale');
  assert.equal(rehearse('google-web-risk', google, address, { observedAt: '2026-12-13T11:00:01Z' }).status, 'unavailable');
});

test('PhishTank and OpenPhish rehearsals distinguish an exact indicator from unverified or missing data', () => {
  assert.equal(rehearse('phishtank', { results: { in_database: true, verified: true, valid: true } }).status, 'match');
  assert.equal(rehearse('phishtank', { results: { in_database: true, verified: false, valid: true } }).status, 'unavailable');
  assert.equal(rehearse('phishtank', { results: { in_database: false } }).status, 'miss');
  assert.equal(rehearse('openphish', { listed: true }).status, 'match');
  assert.equal(rehearse('openphish', { listed: false }).status, 'miss');
  assert.equal(rehearse('openphish', { listed: 'true' }).status, 'unavailable');
});

test('report-based vendor detections are review signals and preserve the source timestamp', () => {
  const prior = '2026-12-13T09:30:00Z';
  const totals = { malicious: 1, suspicious: 0, harmless: 70, undetected: 20 };
  const body = { data: { attributes: { last_analysis_date: Date.parse(prior) / 1000, last_analysis_stats: totals } } };
  for (const external of [
    rehearse('virustotal', body),
    rehearse('urlscan', { task: { time: prior }, verdicts: { overall: { malicious: true } } })
  ]) {
    assert.equal(external.status, 'alert');
    assert.equal(external.observedAt, prior);
    assert.equal(combineEvidence(inspectUrl(address), { url: address, external, allowTest: true }).verdict, 'suspicious');
  }
  assert.equal(rehearse('urlscan', { verdicts: { overall: { malicious: false } } }).status, 'unavailable');
  assert.equal(rehearse('urlscan', { task: { time: prior }, verdicts: { overall: { malicious: false } } }).status, 'miss');
  assert.equal(rehearse('virustotal', { data: { attributes: { ...body.data.attributes,
    last_analysis_date: Date.parse('2026-12-10T09:30:00Z') / 1000 } } }).status, 'stale');
});
