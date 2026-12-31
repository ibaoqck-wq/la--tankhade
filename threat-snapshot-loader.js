// The optional list is a public, signed asset. Scanned addresses never become requests.
const LinkThreatSnapshot = (() => {
  const commonJS = typeof module === 'object' && module.exports;
  const intelligence = commonJS ? require('./link-intelligence.js') : LinkIntelligence;
  const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
  const SIGNATURE_BYTES = 64;
  const REFRESH_MS = 5 * 60 * 1000;
  const TIMEOUT_MS = 3000;
  const IDENTIFIER = /^[a-z\d][a-z\d.\-+]{0,79}$/i;
  const unavailable = Object.freeze({kind: 'snapshot', status: 'unavailable'});

  async function download(transport, url, limit, signal) {
    const response = await transport(url, {
      method: 'GET', mode: 'same-origin', credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer', signal
    });
    const length = response.headers.get('content-length');
    if (response.status !== 200 || response.redirected || (response.url && response.url !== url) ||
        !response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) {
      throw new Error('Snapshot response is unavailable or too large');
    }

    const reader = response.body.getReader();
    let size = 0;
    const chunks = [];
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          void reader.cancel().catch(() => {});
          throw new Error('Snapshot exceeds its byte limit');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  function create({scriptUrl, pageUrl, policy, transport = globalThis.fetch?.bind(globalThis), storage} = {}) {
    const key = policy?.key;
    const source = policy?.source;
    const license = policy?.license;
    const minimumSequence = Number(policy?.minimumSequence);
    if (!key && !source && !license && !policy?.minimumSequence) {
      return Object.freeze({enabled: false, async lookup() { return undefined; }});
    }
    if (typeof key !== 'string' || key.length > 256 || key.length % 4 !== 0 || !/^[A-Za-z\d+/]+={0,2}$/.test(key) ||
        typeof source !== 'string' || !IDENTIFIER.test(source) || typeof license !== 'string' || !IDENTIFIER.test(license) ||
        !Number.isSafeInteger(minimumSequence) || minimumSequence < 1 ||
        typeof transport !== 'function' || !globalThis.crypto?.subtle) {
      return Object.freeze({enabled: true, async lookup() { return unavailable; }});
    }

    let assets;
    try {
      if (typeof scriptUrl !== 'string' || typeof pageUrl !== 'string') throw new Error('Invalid snapshot origin');
      const page = new URL(pageUrl);
      const script = new URL(scriptUrl, page);
      if (page.origin !== script.origin || !['http:', 'https:'].includes(page.protocol) || script.username || script.password) {
        throw new Error('Invalid snapshot origin');
      }
      assets = new URL('assets/threat-snapshot/', script);
    } catch {
      return Object.freeze({enabled: true, async lookup() { return unavailable; }});
    }

    const storageKey = `latankhade:threat-sequence:${assets.pathname}:${source}:${key}`;
    let highWater = minimumSequence;
    let current;
    let inFlight;
    let checkedAt;

    function sequenceFloor() {
      try {
        const stored = storage?.getItem(storageKey);
        const sequence = Number(stored);
        if (Number.isSafeInteger(sequence) && sequence > highWater) highWater = sequence;
      } catch {
        // A blocked storage API leaves the deployment floor and per-page protection in effect.
      }
      return highWater;
    }

    function remember(sequence) {
      highWater = sequence;
      try { storage?.setItem(storageKey, String(sequence)); } catch { /* Optional persistence. */ }
    }

    async function load(signal) {
      const bytes = Uint8Array.from(atob(key), (character) => character.charCodeAt(0));
      const publicKey = await crypto.subtle.importKey('spki', bytes, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']);
      if (signal.aborted) throw signal.reason;
      const [manifest, signature] = await Promise.all([
        download(transport, new URL('snapshot.json', assets).href, MAX_MANIFEST_BYTES, signal),
        download(transport, new URL('snapshot.sig', assets).href, SIGNATURE_BYTES, signal)
      ]);
      return intelligence.openSignedSnapshot(manifest, {
        signature, publicKey, expectedSource: source, allowedLicense: license, minimumSequence: sequenceFloor()
      });
    }

    async function refresh() {
      const controller = new AbortController();
      let timer;
      try {
        const incoming = await Promise.race([
          load(controller.signal),
          new Promise((resolve) => { timer = setTimeout(resolve, TIMEOUT_MS); })
        ]);
        if (!incoming || incoming.status === 'unavailable') return;
        if (incoming.status !== 'ready') {
          if (!current) current = incoming;
          return;
        }
        if (incoming.sequence < sequenceFloor()) return;
        remember(incoming.sequence);
        current = incoming;
      } catch {
        // A previously verified list remains usable until its signed expiry.
      } finally {
        controller.abort();
        clearTimeout(timer);
      }
    }

    return Object.freeze({
      enabled: true,
      async lookup(url) {
        if (!intelligence.canonicalLinkKey(url)) return unavailable;
        const now = Date.now();
        if (current?.status === 'ready' && current.sequence < sequenceFloor()) current = undefined;
        if (!inFlight && (checkedAt === undefined || (now >= checkedAt && now - checkedAt >= REFRESH_MS))) {
          checkedAt = now;
          inFlight = refresh().finally(() => { inFlight = undefined; });
        }
        await inFlight;
        if (current?.status === 'ready' && current.sequence < sequenceFloor()) return unavailable;
        return current ? current.lookup(url) : unavailable;
      }
    });
  }

  if (commonJS) return Object.freeze({create});
  const script = document.currentScript;
  let storage;
  try { storage = globalThis.localStorage; } catch { /* Optional persistence. */ }
  return create({
    scriptUrl: script?.src, pageUrl: globalThis.location?.href, storage,
    policy: {key: script?.dataset.snapshotKey, source: script?.dataset.snapshotSource,
      license: script?.dataset.snapshotLicense, minimumSequence: script?.dataset.snapshotMinimumSequence}
  });
})();

if (typeof module === 'object' && module.exports) module.exports = LinkThreatSnapshot;
