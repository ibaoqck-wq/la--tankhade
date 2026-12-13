const { attestTestEvidence, canonicalLinkKey } = require('../link-intelligence.js');

const WEB_RISK_TYPES = new Set(['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE']);
const RESERVED_HOST = /(?:\.(?:example|test)|(?:^|\.)example\.(?:com|net|org))$/;

function timeValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
}

function webRisk(response) {
  if (!response.threat && Object.keys(response).length === 0) return { status: 'miss' };
  const { threatTypes, expireTime } = response.threat ?? {};
  const expires = timeValue(expireTime);
  if (!Number.isFinite(expires) || !Array.isArray(threatTypes) || !threatTypes.length ||
      threatTypes.length > WEB_RISK_TYPES.size || !threatTypes.every((type) => WEB_RISK_TYPES.has(type))) return null;
  return { status: 'match', expires };
}

function phishTank(response) {
  const { in_database: found, verified, valid } = response.results ?? {};
  if (found === false) return { status: 'miss' };
  if (found === true && verified === true && valid === true) return { status: 'match' };
  if (found === true && verified === true && valid === false) return { status: 'miss' };
  return null;
}

function openPhish(response) {
  // This is an exact membership result from a prepared local fixture, not a remote OpenPhish API response.
  return typeof response.listed === 'boolean' ? { status: response.listed ? 'match' : 'miss' } : null;
}

function virusTotal(response) {
  const attributes = response.data?.attributes;
  const stats = attributes?.last_analysis_stats;
  const seconds = attributes?.last_analysis_date;
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || !Number.isFinite(new Date(seconds * 1000).valueOf()) ||
      !stats || !['malicious', 'suspicious', 'harmless', 'undetected'].every((key) =>
        Number.isSafeInteger(stats[key]) && stats[key] >= 0)) return null;
  const status = stats.malicious || stats.suspicious ? 'alert' : stats.harmless || stats.undetected ? 'miss' : 'unavailable';
  return { status, observed: seconds * 1000 };
}

function urlscan(response) {
  // Parse only a pre-existing result fixture. A submission would visit the destination.
  const malicious = response.verdicts?.overall?.malicious;
  const observed = timeValue(response.task?.time);
  if (typeof malicious !== 'boolean' || !Number.isFinite(observed)) return null;
  return { status: malicious ? 'alert' : 'miss', observed };
}

const adapters = Object.freeze({
  'google-web-risk': webRisk, phishtank: phishTank, openphish: openPhish, virustotal: virusTotal, urlscan
});
const providerFlags = Object.freeze(Object.fromEntries(Object.keys(adapters).map((source) => [source, false])));

function isoSecond(time) {
  return new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function rehearseReputation(source, url, { flags = providerFlags, approved = false, fixture, now } = {}) {
  const result = (status) => Object.freeze({ kind: 'external', status, source, scope: 'test' });
  if (typeof source !== 'string' || !Object.hasOwn(adapters, source)) {
    return Object.freeze({ kind: 'external', status: 'unavailable', source: null, scope: 'test' });
  }
  if (!flags || !Object.hasOwn(flags, source) || flags[source] !== true || approved !== true) return result('not-checked');

  const key = canonicalLinkKey(url);
  if (!key || !RESERVED_HOST.test(new URL(key).hostname) || canonicalLinkKey(fixture?.address) !== key ||
      !fixture.body || ![Object.prototype, null].includes(Object.getPrototypeOf(fixture.body))) return result('unavailable');

  const parsed = adapters[source](fixture.body);
  if (!parsed) return result('unavailable');
  const collected = timeValue(fixture.observedAt);
  const current = now === undefined ? Date.now() : Number(now);
  const observed = parsed.observed ?? collected;
  const expires = Math.min(timeValue(fixture.expiresAt), parsed.expires ?? Infinity, observed + 86_400_000);
  if (!Number.isFinite(collected) || !Number.isFinite(current) || collected > current || observed > collected ||
      !Number.isFinite(expires) || expires <= observed) {
    return result('unavailable');
  }

  return attestTestEvidence(key, {
    kind: 'external', status: parsed.status, source, observedAt: isoSecond(observed), expiresAt: isoSecond(expires)
  }, { now });
}

module.exports = { providerFlags, rehearseReputation };
