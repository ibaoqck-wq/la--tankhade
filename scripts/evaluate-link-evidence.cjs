const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const vm = require('node:vm');
const { fromCommit, tally } = require('./evaluate-links.cjs');
const { inspectUrl } = require('../link-scanner.js');
const { attestTestEvidence, combineEvidence, digestLinkKey, openSnapshot } = require('../link-intelligence.js');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, 'data/link-evidence-holdout-v1.json');
const SHA256 = 'b3d46169458c85e6046fd04130d8034ce194d24ef1237f2b49e5b5cd0947e651';
const BASELINE = 'cc58c276aab230ef5b056888dfa691f715b80109';
const HOUR = 60 * 60 * 1000;
const VALID_LABELS = new Set(['benign', 'harmful', 'unknown']);
const IMPERSONATION = new Set(['embedded', 'near-match', 'homograph']);
const NEUTRAL_STRUCTURE = Object.freeze({ valid: true, riskLevel: 'unknown' });
const RESERVED_HOST = /^(?:[a-z0-9-]+\.)+(?:test|example)$/u;

function loadFixture() {
  const bytes = readFileSync(FIXTURE);
  if (createHash('sha256').update(bytes).digest('hex') !== SHA256) throw new Error('The independent fixture digest differs');
  const fixture = JSON.parse(bytes);
  for (const item of fixture.cases) {
    const address = new URL(item.url);
    if (address.protocol !== 'https:' || !RESERVED_HOST.test(address.hostname) || !VALID_LABELS.has(item.label) ||
        (item.document !== 'none' && !Object.hasOwn(fixture.documents, item.document))) throw new Error('Unexpected fixture case');
  }
  if (new Set(fixture.cases.map(({ id }) => id)).size !== fixture.cases.length ||
      new Set(fixture.cases.map(({ url }) => url)).size !== fixture.cases.length ||
      fixture.identities.some(({ host }) => !RESERVED_HOST.test(host))) throw new Error('Unexpected fixture identities');
  return fixture;
}

// Reserved TLDs do not describe public registrable domains. Give the exact
// production identity algorithm a deterministic boundary for sealed examples.
function createFixtureIdentityMatcher(fixture) {
  const domainBoundary = (hostname) => RESERVED_HOST.test(hostname) ? {
    registrableDomain: hostname.split('.').slice(-2).join('.'), publicSuffix: hostname.split('.').at(-1)
  } : null;
  const sandbox = vm.createContext({ URL, DomainBoundaries: { domainBoundary } });
  vm.runInContext(readFileSync(path.join(ROOT, 'authority-identity.js'), 'utf8'), sandbox);
  const registry = fixture.identities.map(({ id, name, host }) => ({ id, name, domains: [{ host, scope: 'exact' }] }));
  return (hostname) => sandbox.AuthorityIdentity.inspectHost(hostname, registry);
}

function inspectDocuments(fixture, identity) {
  const python = `
import json, socket, sys, time
sys.path.insert(0, sys.argv[1])
def blocked(*args, **kwargs):
    raise RuntimeError('Network is forbidden during offline evaluation')
socket.socket = socket.getaddrinfo = socket.create_connection = blocked
from page_artifact import inspect_page_artifact
rows = []
for document, mismatch in json.load(sys.stdin):
    started = time.perf_counter_ns()
    observation = inspect_page_artifact(document.encode('utf-8'), identity_mismatch=mismatch)
    rows.append([observation, (time.perf_counter_ns() - started) / 1_000_000])
json.dump(rows, sys.stdout)
`;
  const inputs = fixture.cases.map((item, index) => [fixture.documents[item.document] ?? '', IMPERSONATION.has(identity[index].status)]);
  return JSON.parse(execFileSync('python3', ['-I', '-c', python, ROOT], {
    input: JSON.stringify(inputs), encoding: 'utf8', timeout: 5000, maxBuffer: 65536, stdio: ['pipe', 'pipe', 'ignore']
  }));
}

const toUtcSecond = (millis) => new Date(millis).toISOString().slice(0, 19) + 'Z';

function timedEvidence(item, now, evidence) {
  return attestTestEvidence(item.url, {
    observedAt: toUtcSecond(now - HOUR), expiresAt: toUtcSecond(now + HOUR), ...evidence
  }, { now });
}

function destinationObservation(item, now) {
  const [dns, tls, http] = item.network;
  if (dns === 'not-checked' && tls === 'not-checked' && http === 'not-checked') return undefined;
  return timedEvidence(item, now, {
    kind: 'destination', source: 'mock-network', status: http === 'reachable' ? 'reachable' : 'unreachable',
    dns: dns === 'unavailable' ? 'unresolved' : dns, tls: tls === 'not-checked' ? undefined : tls
  });
}

function contentObservation(item, now, observation) {
  if (item.document === 'none') return undefined;
  const status = observation.status === 'unassessable' ? 'unassessable' :
    observation.signals.includes('authority-mismatch-sensitive-form') ? 'alert' : 'no-alert';
  return timedEvidence(item, now, { kind: 'content', source: observation.source, status, signals: observation.signals });
}

async function reputationObservation(item, now) {
  const { state, ageHours } = item.reputation;
  if (state === 'none') return {};
  if (state === 'unavailable') return { external: { kind: 'external', status: 'unavailable', scope: 'test' } };

  const match = state === 'match' || state === 'conflict';
  const generated = now - ageHours * HOUR;
  const manifest = {
    schemaVersion: 1, source: 'sealed-fixture-feed', revision: 'test-v1', license: 'fixture-only', scope: 'test',
    generatedAt: toUtcSecond(generated), expiresAt: toUtcSecond(generated + 24 * HOUR),
    hashes: [match ? await digestLinkKey(item.url) : await digestLinkKey('https://empty-seal.test/exact-miss')]
  };
  const snapshot = await openSnapshot(manifest, { now, allowTest: true }).lookup(item.url);
  // A source conflict in this cohort is an exact simulated list hit and a
  // non-match in an independent advisory check. Absence is not a clean bill.
  const external = state === 'conflict' ? timedEvidence(item, now, {
    kind: 'external', source: 'mock-advisory', status: 'miss'
  }) : undefined;
  return { snapshot, external };
}

function summarize(fixture, results) {
  const labeled = fixture.cases.filter(({ label }) => label !== 'unknown').map(({ url, label, category, group }) => ({
    url, label: label === 'harmful' ? 'fraud' : 'legitimate', category, campaign: group
  }));
  const { tp, fp, tn, fn, precision, recall, f1, fpr, fnr, accuracy, confidence95 } = tally({
    inspectUrl(url) {
      const { alert, verdict } = results.get(url);
      return { valid: verdict !== 'unassessable', suspiciousFormat: alert, riskLevel: alert ? 'medium' : 'unknown' };
    }
  }, labeled);
  const unlabeled = fixture.cases.filter(({ label }) => label === 'unknown').map(({ url }) => results.get(url));
  const evaluations = [...results.values()];
  return {
    counts: { tp, fp, tn, fn }, precision, recall, f1, fpr, fnr, accuracy, confidence95,
    verdicts: Object.fromEntries(['known-threat', 'suspicious', 'unknown', 'unassessable'].map((verdict) =>
      [verdict, evaluations.filter((observation) => observation.verdict === verdict).length])),
    unlabeled: { count: unlabeled.length, alerts: unlabeled.filter(({ alert }) => alert).length },
    destinationFailures: evaluations.filter(({ layers }) => ['unreachable', 'blocked', 'unavailable']
      .includes(layers.destination.status)).length
  };
}

function timeSummary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { measurements: sorted.length, p50: sorted[Math.ceil(sorted.length * 0.5) - 1], p95: sorted[Math.ceil(sorted.length * 0.95) - 1] };
}

async function measure({ includeArchived = true } = {}) {
  const fixture = loadFixture();
  const now = Date.parse(fixture.evaluationTime);
  const baseline = includeArchived ? fromCommit(BASELINE) : null;
  const inspectIdentity = createFixtureIdentityMatcher(fixture);
  const identities = fixture.cases.map(({ url }) => inspectIdentity(new URL(url).hostname));
  const documents = inspectDocuments(fixture, identities);
  const perLayer = Object.fromEntries([
    ...(baseline ? ['archived-local'] : []), 'current-local', 'simulated-identity', 'reputation-fixture', 'destination-fixture',
    'static-artifact-with-fixture-identity', 'combined-rehearsal'
  ].map((name) => [name, new Map()]));
  const evaluationTimes = [];

  for (const [index, item] of fixture.cases.entries()) {
    const url = item.url;
    const settings = { url, allowTest: true };
    const reputation = await reputationObservation(item, now);
    const destination = destinationObservation(item, now);
    const [observation, parseTime] = documents[index];
    const content = contentObservation(item, now, observation);
    const started = performance.now();
    const local = inspectUrl(url);
    const identity = IMPERSONATION.has(identities[index].status) ? { ...NEUTRAL_STRUCTURE, riskLevel: 'medium' } : NEUTRAL_STRUCTURE;
    const combined = combineEvidence(local.valid && identity.riskLevel === 'medium' ? { ...local, riskLevel: 'medium' } : local,
      { ...settings, ...reputation, destination, content });
    evaluationTimes.push(performance.now() - started + parseTime);
    const outcomes = {
      ...(baseline ? { 'archived-local': combineEvidence(baseline.inspectUrl(url)) } : {}),
      'current-local': combineEvidence(local),
      'simulated-identity': combineEvidence(identity),
      'reputation-fixture': combineEvidence(NEUTRAL_STRUCTURE, { ...settings, ...reputation }),
      'destination-fixture': combineEvidence(NEUTRAL_STRUCTURE, { ...settings, destination }),
      'static-artifact-with-fixture-identity': combineEvidence(NEUTRAL_STRUCTURE, { ...settings, content }),
      'combined-rehearsal': combined
    };
    for (const [layer, result] of Object.entries(outcomes)) perLayer[layer].set(url, result);
  }

  return {
    dataset: { name: fixture.name, sha256: SHA256, examples: fixture.cases.length,
      groups: new Set(fixture.cases.map(({ group }) => group)).size, evaluationTime: fixture.evaluationTime },
    baseline: baseline?.revision ?? null,
    priorLegitPhish: { detected: 13, harmful: 8000, falsePositives: 0, benign: 106, reexecuted: false },
    units: 'Simulation only. Times in milliseconds include local scanner, parser, and evidence decision; fixture preparation and startup are excluded.',
    localTimes: timeSummary(evaluationTimes),
    exactIdentityMatches: identities.filter(({ status }) => status === 'exact').length,
    layers: Object.fromEntries(Object.entries(perLayer).map(([name, results]) => [name, summarize(fixture, results)]))
  };
}

if (require.main === module) {
  globalThis.fetch = () => { throw new Error('Network access during evaluation is forbidden'); };
  const { values } = parseArgs({ options: { 'current-only': { type: 'boolean' } } });
  measure({ includeArchived: !values['current-only'] }).then((result) => console.log(JSON.stringify(result, null, 2))).catch(() => {
    console.error('Offline evaluation failed. Check the sealed fixture, Python, and the archived Git revision.');
    process.exitCode = 1;
  });
}

module.exports = { loadFixture, measure };
