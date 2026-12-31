const LinkIntelligence = (() => {
  const MAX_URL_LENGTH = 8192;
  const MAX_HASHES = 100_000;
  const MAX_BYTES = MAX_HASHES * 72 + 4096;
  const MAX_AGE_MS = 31 * 24 * 60 * 60 * 1000;
  const MAX_OBSERVATION_AGE_MS = 24 * 60 * 60 * 1000;
  const SHA256 = /^[a-f0-9]{64}$/;
  const IDENTIFIER = /^[a-z\d][a-z\d.\-+]{0,79}$/i;
  const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
  const RAW_UNSAFE = /[\\\u0000-\u001f\u007f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;
  const WHITESPACE = /\s/u;
  const TEST_OBSERVATION_STATUSES = new Map([
    ['external', new Set(['match', 'alert', 'miss', 'unavailable'])],
    ['destination', new Set(['reachable', 'unreachable', 'blocked', 'unavailable'])],
    ['content', new Set(['alert', 'no-alert', 'unassessable'])]
  ]);
  const DNS_STATUSES = new Set(['resolved', 'unresolved']);
  const TLS_STATUSES = new Set(['valid', 'invalid', 'not-applicable']);
  const CONTENT_SIGNALS = new Set(['password-form', 'verification-code-form', 'payment-form',
    'authority-mismatch-sensitive-form', 'cross-origin-form']);
  const SIGNED_SNAPSHOT_FIELDS = ['schemaVersion', 'source', 'revision', 'scope', 'license', 'generatedAt',
    'expiresAt', 'sequence', 'hashes'];
  const verifiedEvidence = new WeakMap();

  function canonicalLinkKey(raw) {
    if (typeof raw !== 'string' || raw.length > MAX_URL_LENGTH || RAW_UNSAFE.test(raw)) return null;
    const input = raw.trim();
    const authority = /^https?:\/\/([^/?#]+)/i.exec(input)?.[1];
    if (!authority || authority.includes('@') || WHITESPACE.test(input)) return null;
    try {
      const url = new URL(input);
      url.hash = '';
      return url.href;
    } catch {
      return null;
    }
  }

  async function sha256(bytes) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  async function digestKey(key) {
    return key && globalThis.crypto?.subtle ? sha256(new TextEncoder().encode(key)) : null;
  }

  async function digestLinkKey(raw) {
    return digestKey(canonicalLinkKey(raw));
  }

  function evidence(kind, status, source = null) {
    return Object.freeze({ kind, status, source });
  }

  function snapshotEvidence(status, manifest, attestation = {}) {
    const result = Object.freeze({
      ...evidence('snapshot', status, manifest?.source ?? null),
      revision: manifest?.revision ?? null,
      scope: manifest?.scope ?? null,
      license: manifest?.license ?? null,
      generatedAt: manifest?.generatedAt ?? null,
      expiresAt: manifest?.expiresAt ?? null,
      sequence: manifest?.sequence ?? null
    });
    verifiedEvidence.set(result, attestation);
    return result;
  }

  function utcMillis(value) {
    if (typeof value !== 'string' || !UTC_TIMESTAMP.test(value)) return NaN;
    const millis = Date.parse(value);
    return Number.isFinite(millis) && new Date(millis).toISOString().replace('.000Z', 'Z') === value ? millis : NaN;
  }

  function evidenceClock(now) {
    return now === undefined ? Date.now : () => Number(now);
  }

  function trackFreshness(clock, created, expires) {
    let observed = clock();
    return () => {
      const current = clock();
      if (!Number.isFinite(current) || current < created) return false;
      observed = Math.max(observed, current);
      return observed < expires;
    };
  }

  function includesHash(hashes, target) {
    let lower = 0;
    let upper = hashes.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (hashes[middle] < target) lower = middle + 1;
      else upper = middle;
    }
    return hashes[lower] === target;
  }

  function closedSnapshot(status, manifest) {
    return Object.freeze({ status, async lookup() { return snapshotEvidence(status, manifest); } });
  }

  function validateSnapshot(manifest, { now, allowTest, pinned, sequence }) {
    if (!manifest || manifest.schemaVersion !== 1 ||
        typeof manifest.source !== 'string' || !IDENTIFIER.test(manifest.source) ||
        typeof manifest.revision !== 'string' || !IDENTIFIER.test(manifest.revision) ||
        typeof manifest.license !== 'string' || !IDENTIFIER.test(manifest.license) ||
        !Array.isArray(manifest.hashes) || !manifest.hashes.length || manifest.hashes.length > MAX_HASHES ||
        !((allowTest && manifest.scope === 'test') || (pinned && manifest.scope === 'production'))) {
      return closedSnapshot('unavailable');
    }

    const created = utcMillis(manifest.generatedAt);
    const expires = utcMillis(manifest.expiresAt);
    const clock = evidenceClock(now);
    if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= created ||
        expires - created > MAX_AGE_MS || !Number.isFinite(clock()) || clock() < created) {
      return closedSnapshot('unavailable');
    }
    const { source, scope, revision, license, generatedAt, expiresAt } = manifest;
    const meta = { source, scope, revision, license, generatedAt, expiresAt, sequence };
    if (clock() >= expires) return closedSnapshot('stale', meta);

    const hashes = [...manifest.hashes];
    for (let i = 0; i < hashes.length; i += 1) {
      if (typeof hashes[i] !== 'string' || !SHA256.test(hashes[i]) || (i && hashes[i - 1] >= hashes[i])) {
        return closedSnapshot('unavailable');
      }
    }

    const isFresh = trackFreshness(clock, created, expires);

    return Object.freeze({
      status: 'ready',
      ...(sequence === undefined ? {} : { sequence }),
      async lookup(raw) {
        if (!isFresh()) return snapshotEvidence('stale', meta);
        const key = canonicalLinkKey(raw);
        let hash;
        try {
          hash = await digestKey(key);
        } catch {
          return snapshotEvidence('unavailable', meta);
        }
        if (!isFresh()) return snapshotEvidence('stale', meta);
        if (!hash) return snapshotEvidence('unavailable', meta);
        return snapshotEvidence(includesHash(hashes, hash) ? 'match' : 'miss', meta, { key, isFresh });
      }
    });
  }

  function openSnapshot(manifest, { now, allowTest = false } = {}) {
    return validateSnapshot(manifest, { now, allowTest: allowTest === true, pinned: false });
  }

  async function openPinnedSnapshot(bytes, { expectedSha256, now, allowTest = false } = {}) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES ||
        typeof expectedSha256 !== 'string' || !SHA256.test(expectedSha256) || !globalThis.crypto?.subtle) {
      return closedSnapshot('unavailable');
    }

    try {
      // Snapshot bytes and digest are checked before parsing the same immutable copy.
      const snapshot = new Uint8Array(bytes);
      if (await sha256(snapshot) !== expectedSha256) return closedSnapshot('unavailable');
      const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot));
      return validateSnapshot(manifest, { now, allowTest: allowTest === true, pinned: true });
    } catch {
      return closedSnapshot('unavailable');
    }
  }

  // The host application imports an authorized P-256 key and persists its minimum accepted sequence.
  async function openSignedSnapshot(bytes, { signature, publicKey, expectedSource, allowedLicense,
    minimumSequence, now } = {}) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES ||
        !(signature instanceof Uint8Array) || signature.byteLength !== 64 ||
        typeof expectedSource !== 'string' || !IDENTIFIER.test(expectedSource) ||
        typeof allowedLicense !== 'string' || !IDENTIFIER.test(allowedLicense) ||
        !Number.isSafeInteger(minimumSequence) || minimumSequence < 1) return closedSnapshot('unavailable');

    try {
      if (publicKey?.type !== 'public' || publicKey.algorithm?.name !== 'ECDSA' ||
          publicKey.algorithm.namedCurve !== 'P-256' || !publicKey.usages.includes('verify')) {
        return closedSnapshot('unavailable');
      }
      const snapshot = new Uint8Array(bytes);
      const signed = new Uint8Array(signature);
      if (!await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, signed, snapshot)) {
        return closedSnapshot('unavailable');
      }
      const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot));
      if (!manifest || Object.keys(manifest).length !== SIGNED_SNAPSHOT_FIELDS.length ||
          !SIGNED_SNAPSHOT_FIELDS.every((field) => Object.hasOwn(manifest, field)) ||
          manifest.scope !== 'production' || manifest.source !== expectedSource || manifest.license !== allowedLicense ||
          !Number.isSafeInteger(manifest.sequence) || manifest.sequence < minimumSequence) {
        return closedSnapshot('unavailable');
      }
      return validateSnapshot(manifest, { now, pinned: true, sequence: manifest.sequence });
    } catch {
      return closedSnapshot('unavailable');
    }
  }

  // Normalize simulated observations into scoped evidence. This function never performs a probe or lookup.
  function attestTestEvidence(raw, input, { now } = {}) {
    const kind = input?.kind;
    const statuses = TEST_OBSERVATION_STATUSES.get(kind);
    if (!statuses) return null;
    const unavailable = evidence(kind, 'unavailable');
    const key = canonicalLinkKey(raw);
    const { status, source, observedAt, expiresAt, dns, tls, signals } = input;
    const clock = evidenceClock(now);
    const created = utcMillis(observedAt);
    const expires = utcMillis(expiresAt);
    const startedAt = clock();
    if (!key || !statuses.has(status) || (input.scope !== undefined && input.scope !== 'test') ||
        typeof source !== 'string' || !IDENTIFIER.test(source) || !Number.isFinite(startedAt) ||
        !Number.isFinite(created) || !Number.isFinite(expires) || created > startedAt ||
        expires <= created || expires - created > MAX_OBSERVATION_AGE_MS) return unavailable;

    const details = {};
    if (kind === 'destination') {
      if ((dns !== undefined && !DNS_STATUSES.has(dns)) || (tls !== undefined && !TLS_STATUSES.has(tls))) {
        return unavailable;
      }
      details.dns = dns ?? 'not-checked';
      details.tls = tls ?? 'not-checked';
    } else if (kind === 'content') {
      if (signals !== undefined && (!Array.isArray(signals) || signals.length > CONTENT_SIGNALS.size ||
          signals.some((signal) => !CONTENT_SIGNALS.has(signal)))) return unavailable;
      details.signals = Object.freeze([...new Set(signals)]);
    }

    const isFresh = trackFreshness(clock, created, expires);
    const result = Object.freeze({ ...evidence(kind, isFresh() ? status : 'stale', source),
      scope: 'test', observedAt, expiresAt, ...details });
    verifiedEvidence.set(result, { key, isFresh });
    return result;
  }

  function acceptedEvidence(kind, input, key, allowTest) {
    if (!input || input.kind !== kind || (input.scope === 'test' && allowTest !== true)) return evidence(kind, 'not-checked');
    if (kind === 'model') {
      // The research model has no public attestation or deployment contract yet.
      if (allowTest !== true || input.scope !== 'test') return evidence(kind, 'not-checked');
      if (!['alert', 'below-threshold', 'abstain', 'unavailable'].includes(input.status)) {
        return evidence(kind, 'unavailable');
      }
      return evidence(kind, input.status, IDENTIFIER.test(input.source ?? '') ? input.source : null);
    }
    const attestation = verifiedEvidence.get(input);
    if (attestation) {
      if (attestation.key !== undefined && attestation.key !== key) return evidence(kind, 'unavailable');
      if (!attestation.isFresh || attestation.isFresh()) return input;
      const { source, scope, revision, license, generatedAt, observedAt, expiresAt, sequence } = input;
      return Object.freeze({ ...evidence(kind, 'stale', source), scope, revision, license,
        generatedAt, observedAt, expiresAt, sequence });
    }
    return evidence(kind, input.status === 'not-checked' ? 'not-checked' : 'unavailable');
  }

  function combineEvidence(structural, { url, snapshot, model, external, destination, content, allowTest = false } = {}) {
    const valid = structural?.valid === true;
    const key = snapshot || external || destination || content ? canonicalLinkKey(url) : null;
    const layers = Object.freeze({
      structural: evidence('structural', !valid ? 'unassessable' :
        structural.riskLevel === 'cannot-verify' ? 'cannot-verify' :
        ['medium', 'high'].includes(structural.riskLevel) ? 'alert' : 'no-alert'),
      snapshot: acceptedEvidence('snapshot', snapshot, key, allowTest),
      model: acceptedEvidence('model', model, null, allowTest),
      external: acceptedEvidence('external', external, key, allowTest),
      destination: acceptedEvidence('destination', destination, key, allowTest),
      content: acceptedEvidence('content', content, key, allowTest)
    });
    let verdict = 'unknown';
    if (!valid) verdict = 'unassessable';
    else if (layers.snapshot.status === 'match' || layers.external.status === 'match') verdict = 'known-threat';
    else if ([layers.structural, layers.model, layers.external, layers.content].some((layer) => layer.status === 'alert')) {
      verdict = 'suspicious';
    } else if (layers.structural.status === 'cannot-verify') verdict = 'cannot-verify';
    return Object.freeze({
      verdict, layers,
      alert: verdict === 'known-threat' || verdict === 'suspicious' || Boolean(structural?.suspiciousFormat)
    });
  }

  // Offline integration contract. The site creates no external client or network transport.
  function createMockReputationClient(transport, { timeoutMs = 1000, now, maxAgeMs = 300_000 } = {}) {
    if (typeof transport !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 5000 ||
        !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1000 || maxAgeMs > MAX_OBSERVATION_AGE_MS) {
      throw new TypeError('Expected a mock transport, a timeout up to five seconds, and a freshness window of one second to one day');
    }

    function externalEvidence(status, key) {
      const source = 'mock-prefix';
      if (!key) return Object.freeze({ ...evidence('external', status, source), scope: 'test' });
      const current = evidenceClock(now)();
      const observed = Math.floor(current / 1000) * 1000;
      const expires = observed + maxAgeMs;
      if (!Number.isFinite(new Date(observed).valueOf()) || !Number.isFinite(new Date(expires).valueOf())) {
        return Object.freeze({ ...evidence('external', 'unavailable', source), scope: 'test' });
      }
      const utc = (value) => new Date(value).toISOString().slice(0, 19) + 'Z';
      return attestTestEvidence(key, { kind: 'external', status, source, observedAt: utc(observed), expiresAt: utc(expires) },
        { now });
    }

    return Object.freeze({
      async check(raw, { approved = false } = {}) {
        if (approved !== true) return externalEvidence('not-checked');
        const key = canonicalLinkKey(raw);
        let hash;
        try {
          hash = await digestKey(key);
        } catch {
          return externalEvidence('unavailable');
        }
        if (!hash) return externalEvidence('unavailable');
        const controller = new AbortController();
        let timer;
        try {
          const response = await Promise.race([
            Promise.resolve().then(() => transport({ prefix: hash.slice(0, 8), signal: controller.signal })),
            new Promise((resolve) => {
              timer = setTimeout(() => {
                resolve(null);
                controller.abort();
              }, timeoutMs);
            })
          ]);
          if (!Array.isArray(response?.fullHashes) || response.fullHashes.length > 4096 ||
              response.fullHashes.some((item) => typeof item !== 'string' || !SHA256.test(item))) {
            return externalEvidence('unavailable');
          }
          return externalEvidence(response.fullHashes.includes(hash) ? 'match' : 'miss', key);
        } catch {
          return externalEvidence('unavailable');
        } finally {
          clearTimeout(timer);
        }
      }
    });
  }

  return Object.freeze({ canonicalLinkKey, digestLinkKey, openSnapshot, openPinnedSnapshot, openSignedSnapshot, combineEvidence,
    attestTestEvidence, createMockReputationClient });
})();

if (typeof module === 'object' && module.exports) {
  module.exports = LinkIntelligence;
}
