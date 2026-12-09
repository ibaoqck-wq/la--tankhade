(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./assets/vendor/tldts-7.6.5.umd.min.js'));
  } else {
    root.DomainBoundaries = factory(root.tldts);
  }
})(globalThis, (suffixes) => {
  'use strict';

  const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const URL_SYNTAX = /[\s\p{C}/\\:?#@%\[\]]/u;
  const RESERVED_EXAMPLES = new Set(['example.com', 'example.net', 'example.org']);
  const OPTIONS = {
    allowPrivateDomains: true,
    detectSpecialUse: true,
    extractHostname: false,
    validateHostname: true
  };

  function domainBoundary(hostname) {
    if (!suffixes || typeof hostname !== 'string' || !hostname || hostname.length > 254 || URL_SYNTAX.test(hostname)) {
      return null;
    }

    let ascii;
    try {
      ascii = new URL(`https://${hostname}`).hostname.replace(/\.$/, '');
    } catch (_) {
      return null;
    }
    if (ascii.length > 253 || !ascii.split('.').every((label) => DNS_LABEL.test(label))) return null;

    const result = suffixes.parse(ascii, OPTIONS);
    if (result.isIp || (!result.isIcann && !result.isPrivate)) return null;
    if (result.isSpecialUse && !RESERVED_EXAMPLES.has(result.domain)) return null;

    return {
      registrableDomain: result.domain,
      publicSuffix: result.publicSuffix,
      subdomain: result.subdomain,
      isIcann: result.isIcann,
      isPrivate: result.isPrivate
    };
  }

  return { domainBoundary };
});
