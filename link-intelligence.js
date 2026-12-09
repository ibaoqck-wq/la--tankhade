const LinkIntelligence = (() => {
  const MAX_URL_LENGTH = 8192;
  const MAX_HASHES = 100_000;
  const MAX_BYTES = MAX_HASHES * 72 + 4096;
  const MAX_AGE_MS = 31 * 24 * 60 * 60 * 1000;
  const SHA256 = /^[a-f0-9]{64}$/;
  const IDENTIFIER = /^[a-z\d][a-z\d.\-+]{0,79}$/i;
  const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
  const RAW_UNSAFE = /[\\\u0000-\u001f\u007f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;
  const WHITESPACE = /\s/u;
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

  function snapshotEvidence(status, manifest, attestation) {
    const result = Object.freeze({
      ...evidence('snapshot', status, manifest?.source ?? null),
      revision: manifest?.revision ?? null,
      scope: manifest?.scope ?? null
    });
    if (attestation) verifiedEvidence.set(result, attestation);
    return result;
  }

  function utcMillis(value) {
    if (typeof value !== 'string' || !UTC_TIMESTAMP.test(value)) return NaN;
    const millis = Date.parse(value);
    return Number.isFinite(millis) && new Date(millis).toISOString().replace('.000Z', 'Z') === value ? millis : NaN;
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

  function validateSnapshot(manifest, { now, allowTest, pinned }) {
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
    const clock = now === undefined ? Date.now : () => Number(now);
    if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= created ||
        expires - created > MAX_AGE_MS || !Number.isFinite(clock()) || clock() < created) {
      return closedSnapshot('unavailable');
    }
    const meta = { source: manifest.source, scope: manifest.scope, revision: manifest.revision };
    if (clock() >= expires) return closedSnapshot('stale', meta);

    const hashes = [...manifest.hashes];
    for (let i = 0; i < hashes.length; i += 1) {
      if (typeof hashes[i] !== 'string' || !SHA256.test(hashes[i]) || (i && hashes[i - 1] >= hashes[i])) {
        return closedSnapshot('unavailable');
      }
    }

    let observed = clock();
    function isFresh() {
      const current = clock();
      if (!Number.isFinite(current) || current < created) return false;
      observed = Math.max(observed, current);
      return observed < expires;
    }

    return Object.freeze({
      status: 'ready',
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

  function acceptedEvidence(kind, input, key, allowTest) {
    if (!input || input.kind !== kind || (input.scope === 'test' && !allowTest)) return evidence(kind, 'not-checked');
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
      if (attestation.key !== key) return evidence(kind, 'unavailable');
      return attestation.isFresh() ? input : evidence(kind, 'stale', input.source);
    }
    return evidence(kind, ['not-checked', 'unavailable', 'stale'].includes(input.status) ? input.status : 'unavailable');
  }

  function combineEvidence(structural, { url, snapshot, model, external, allowTest = false } = {}) {
    const key = snapshot || external ? canonicalLinkKey(url) : null;
    const layers = Object.freeze({
      structural: evidence('structural', !structural.valid ? 'unassessable' :
        ['medium', 'high'].includes(structural.riskLevel) ? 'alert' : 'no-alert'),
      snapshot: acceptedEvidence('snapshot', snapshot, key, allowTest),
      model: acceptedEvidence('model', model, null, allowTest),
      external: acceptedEvidence('external', external, key, allowTest)
    });
    let verdict = 'unknown';
    if (!structural.valid) verdict = 'unassessable';
    else if (layers.snapshot.status === 'match' || layers.external.status === 'match') verdict = 'known-threat';
    else if (layers.structural.status === 'alert' || layers.model.status === 'alert') verdict = 'suspicious';
    return Object.freeze({
      verdict, layers,
      alert: verdict === 'known-threat' || verdict === 'suspicious' || Boolean(structural.suspiciousFormat)
    });
  }

  // Offline integration contract. The site creates no external client or network transport.
  function createMockReputationClient(transport, { timeoutMs = 1000 } = {}) {
    if (typeof transport !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 5000) {
      throw new TypeError('A mock transport and a timeout up to five seconds are required');
    }

    function externalEvidence(status, key) {
      const result = Object.freeze({ ...evidence('external', status, 'mock-prefix'), scope: 'test' });
      if (key) verifiedEvidence.set(result, { key, isFresh: () => true });
      return result;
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

  return Object.freeze({ canonicalLinkKey, digestLinkKey, openSnapshot, openPinnedSnapshot, combineEvidence,
    createMockReputationClient });
})();

if (typeof module === 'object' && module.exports) {
  module.exports = LinkIntelligence;
}
