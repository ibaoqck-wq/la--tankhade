const SafeBrowsingClient = (() => {
  const source = 'google-safe-browsing-v5';
  const maxPrefixes = 30;
  const hex = /^[a-f0-9]{64}$/;
  const threatTypes = new Set(['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION']);
  const MAX_BODY = 512 * 1024;

  // Google canonicalizes the UTF-8 byte stream, repeatedly decoding percent escapes.
  function decodeBytes(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    let previous;
    do {
      previous = binary;
      binary = binary.replace(/%([a-f\d]{2})/gi, (_, digits) => String.fromCharCode(parseInt(digits, 16)));
    } while (binary !== previous);
    return binary;
  }

  function escapeBytes(value) {
    return value.replace(/[\x00-\x20\x7f-\xff#%]/g, (byte) => '%' + byte.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  }

  function normalizePath(raw) {
    const replaced = raw.replace(/\/{2,}/g, '/');
    const trailing = /(?:\/|\/\.{1,2})$/.test(replaced);
    const parts = [];
    for (const segment of replaced.split('/').slice(1)) {
      if (segment === '..') parts.pop();
      else if (segment && segment !== '.') parts.push(segment);
    }
    return '/' + parts.join('/') + (trailing && parts.length ? '/' : '');
  }

  function expressions(raw) {
    if (typeof raw !== 'string' || raw.length > 8192 || /[\u0000-\u001f\u007f\\]/u.test(raw)) return [];
    let url;
    try {
      url = new URL(raw.trim());
    } catch {
      return [];
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(raw.trim())) return [];
    let host;
    try {
      const decoded = new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(
        decodeBytes(url.hostname), (byte) => byte.charCodeAt(0)));
      host = new URL('https://' + decoded.replace(/^\.+|\.+$/g, '').replace(/\.{2,}/g, '.')).hostname;
    } catch {
      return [];
    }
    const metadata = globalThis.tldts?.parse(host, { allowPrivateDomains: false });
    // Limit cloud lookups to recognizable public DNS and avoid URL credentials and internal names.
    if (!metadata?.isIcann || !metadata.domain || metadata.isIp) return [];
    const decodedPathAndQuery = decodeBytes(url.pathname + url.search);
    const queryStart = decodedPathAndQuery.indexOf('?');
    const path = escapeBytes(normalizePath(queryStart < 0 ? decodedPathAndQuery : decodedPathAndQuery.slice(0, queryStart)));
    const optionalQuery = queryStart < 0 ? '' : escapeBytes(decodedPathAndQuery.slice(queryStart));
    const prefixes = ['/'];
    for (let i = 1; i < path.length && prefixes.length < 4; i++) {
      if (path.charAt(i) === '/') prefixes.push(path.slice(0, i + 1));
    }
    const paths = [...new Set([path + optionalQuery, path, ...prefixes])];
    const hosts = [host];
    const parts = host.split('.');
    const minimumComponents = metadata.domain.split('.').length;
    for (let i = Math.max(1, parts.length - minimumComponents - 3); i <= parts.length - minimumComponents; i++) {
      hosts.push(parts.slice(i).join('.'));
    }
    return hosts.flatMap((name) => paths.map((part) => name + part));
  }

  function paddedPrefixes(real) {
    const padded = new Set(real);
    while (padded.size < maxPrefixes) {
      const bytes = crypto.getRandomValues(new Uint8Array(4));
      padded.add(Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''));
    }
    return [...padded].sort();
  }

  async function readResponse(response) {
    if (!response.ok || !response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      return null;
    }
    if (Number(response.headers.get('content-length')) > MAX_BODY) return null;
    const body = response.body.getReader();
    const decoder = new TextDecoder('utf-8', {fatal: true});
    let result = '';
    let length = 0;
    for (;;) {
      const {value, done} = await body.read();
      if (done) return JSON.parse(result + decoder.decode());
      length += value.byteLength;
      if (length > MAX_BODY) {
        await body.cancel();
        return null;
      }
      result += decoder.decode(value, {stream: true});
    }
  }

  async function check(raw, { approved = false, signal } = {}) {
    const status = (value, fields = {}) => Object.freeze({ source, status: value, ...fields });
    if (approved !== true) return status('not-checked');
    if (!globalThis.crypto?.subtle || typeof location === 'undefined') return status('unavailable');
    const keys = expressions(raw);
    if (!keys.length) return status('unassessable');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, {once: true});
    let timer;
    try {
      if (signal?.aborted) return status('unavailable');
      const full = await Promise.all(keys.map(async (key) => {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
        return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
      }));
      const prefixes = paddedPrefixes(full.map((digest) => digest.slice(0, 8)));
      const endpoint = new URL('api/link-reputation', location.href);
      timer = setTimeout(cancel, 4500);
      const reply = await readResponse(await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type': 'application/json', 'X-Reputation-Consent': '1'},
        mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer', signal: controller.signal, body: JSON.stringify({ prefixes })
      }));
      if (reply?.status !== 'match-data' || typeof reply.expiresAt !== 'string' || typeof reply.checkedAt !== 'string' ||
          !Array.isArray(reply.hashes) || reply.hashes.length > 4096) return status('unavailable');
      const hashes = new Map();
      for (const item of reply.hashes) {
        if (typeof item?.hash !== 'string' || !hex.test(item.hash) || !prefixes.includes(item.hash.slice(0, 8)) ||
            !Array.isArray(item.types) || !item.types.length || item.types.length > threatTypes.size ||
            !item.types.every((type) => threatTypes.has(type))) return status('unavailable');
        hashes.set(item.hash, new Set([...(hashes.get(item.hash) ?? []), ...item.types]));
      }
      const match = full.findIndex((digest) => hashes.has(digest));
      const timing = { checkedAt: reply.checkedAt, expiresAt: reply.expiresAt };
      if (match < 0) return status('miss', timing);
      return status(match === 0 ? 'match' : 'alert', { ...timing, scope: match === 0 ? 'exact' : 'broader',
        threatTypes: Object.freeze([...hashes.get(full[match])]) });
    } catch (_) {
      return status('unavailable');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  return Object.freeze({ expressions, check });
})();

if (typeof module === 'object' && module.exports) module.exports = SafeBrowsingClient;
