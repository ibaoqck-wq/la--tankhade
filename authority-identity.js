(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./domain-boundaries.js'));
  } else {
    root.AuthorityIdentity = factory(root.DomainBoundaries);
  }
})(globalThis, (boundaries) => {
  'use strict';

  const DNS_LABEL = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
  const NON_HOST = /[\s\p{C}/\\:?#@%\[\]]/u;
  // A bounded visual comparison covers common glyph substitutions, not all of Unicode.
  const CONFUSABLES = {
    'а': 'a', 'α': 'a', 'в': 'b', 'с': 'c', 'ϲ': 'c', 'ԁ': 'd', 'е': 'e', 'ε': 'e',
    'ɡ': 'g', 'һ': 'h', 'і': 'i', 'ι': 'i', 'ј': 'j', 'κ': 'k', 'ӏ': 'l', 'ⅼ': 'l',
    'м': 'm', 'ո': 'n', 'о': 'o', 'ο': 'o', 'р': 'p', 'ρ': 'p', 'ѕ': 's', 'т': 't',
    'τ': 't', 'υ': 'u', 'ν': 'v', 'х': 'x', 'χ': 'x', 'у': 'y', 'γ': 'y', 'ԝ': 'w',
    '0': 'o', '1': 'l', '3': 'e', '5': 's', '7': 't'
  };
  const EVIDENCE = {
    embedded: 'embedded-reference',
    homograph: 'reference-lookalike',
    'near-match': 'near-reference'
  };

  function canonicalHost(input) {
    if (typeof input !== 'string' || !input.length || input.length > 254 || NON_HOST.test(input)) return null;
    try {
      const hostname = new URL(`https://${input}`).hostname.replace(/\.$/, '').toLowerCase();
      return hostname.length <= 253 && hostname.split('.').every((label) => DNS_LABEL.test(label)) ? hostname : null;
    } catch {
      return null;
    }
  }

  // Decode one DNS A-label for visual comparison. The WHATWG URL parser supplies the actual host.
  function decodeDnsLabel(label) {
    if (!DNS_LABEL.test(label) || !label.startsWith('xn--')) return label;

    const encoded = label.slice(4);
    const delimiter = encoded.lastIndexOf('-');
    const codePoints = Array.from(encoded.slice(0, Math.max(0, delimiter)), (char) => char.codePointAt(0));
    let position = delimiter + 1;
    let index = 0;
    let point = 128;
    let bias = 72;

    while (position < encoded.length) {
      const initial = index;
      let weight = 1;
      for (let step = 36; ; step += 36) {
        if (position === encoded.length) return label;
        const character = encoded.charCodeAt(position++);
        const digit = character >= 97 && character <= 122 ? character - 97 :
          character >= 48 && character <= 57 ? character - 22 : 36;
        if (digit >= 36) return label;
        index += digit * weight;
        if (!Number.isSafeInteger(index)) return label;
        const limit = Math.min(26, Math.max(1, step - bias));
        if (digit < limit) break;
        weight *= 36 - limit;
        if (!Number.isSafeInteger(weight)) return label;
      }

      const count = codePoints.length + 1;
      let delta = Math.floor((index - initial) / (initial === 0 ? 700 : 2));
      delta += Math.floor(delta / count);
      bias = 0;
      while (delta > 455) {
        delta = Math.floor(delta / 35);
        bias += 36;
      }
      bias += Math.floor(36 * delta / (delta + 38));
      point += Math.floor(index / count);
      index %= count;
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return label;
      codePoints.splice(index++, 0, point);
    }
    return String.fromCodePoint(...codePoints);
  }

  function visualSkeleton(label) {
    return Array.from(label.normalize('NFKD').toLowerCase().replace(/\p{Mark}/gu, ''),
      (letter) => CONFUSABLES[letter] || letter).join('');
  }

  function singleEdit(candidate, reference) {
    if (candidate === reference || Math.abs(candidate.length - reference.length) > 1 ||
        candidate.replaceAll('-', '') === reference.replaceAll('-', '')) return false;
    if (candidate.length === reference.length) {
      const differences = Array.from(candidate).flatMap((letter, index) => letter === reference[index] ? [] : [index]);
      const [first, second] = differences;
      return differences.length === 1 || (differences.length === 2 && second === first + 1 &&
        candidate[first] === reference[second] && candidate[second] === reference[first]);
    }
    const [longer, shorter] = candidate.length > reference.length ? [candidate, reference] : [reference, candidate];
    return Array.from(longer).some((_, index) => longer.slice(0, index) + longer.slice(index + 1) === shorter);
  }

  function boundaryOf(hostname) {
    return hostname && boundaries ? boundaries.domainBoundary(hostname) : null;
  }

  function referenceDomains(registry) {
    if (!Array.isArray(registry)) return [];
    const references = [];
    for (const authority of registry) {
      if (!authority || typeof authority.id !== 'string' || typeof authority.name !== 'string' ||
          !Array.isArray(authority.domains)) continue;
      for (const definition of authority.domains) {
        if (!definition || !['exact', 'subdomains'].includes(definition.scope ?? 'exact')) continue;
        const host = canonicalHost(definition.host);
        const site = boundaryOf(host);
        if (site?.registrableDomain && site.publicSuffix) references.push({ authority, definition, host, site });
      }
    }
    return references.sort((left, right) => right.host.length - left.host.length);
  }

  function outcome(status, site, reference) {
    return {
      status,
      authorityId: reference?.authority.id ?? null,
      authorityName: reference?.authority.name ?? '',
      referenceHost: reference?.host ?? '',
      registrableDomain: site?.registrableDomain ?? null,
      verifiedOn: reference?.definition.verifiedOn ?? null,
      source: reference?.definition.source ?? null,
      evidence: EVIDENCE[status] ?? null
    };
  }

  function select(matches) {
    if (!matches.length) return null;
    const preferred = matches[0];
    return matches.some((entry) => entry.host.length === preferred.host.length &&
      entry.authority.id !== preferred.authority.id) ? null : preferred;
  }

  function similarity(hostLabels, site, reference) {
    const referenceCore = reference.host.split('.').slice(0, -reference.site.publicSuffix.split('.').length);
    const hostCore = hostLabels.slice(0, -site.publicSuffix.split('.').length);
    if (hostCore.length < referenceCore.length) return null;

    // Align the comparison with the registrable label and any explicitly named labels to its left.
    const aligned = hostCore.slice(-referenceCore.length);
    const different = aligned.flatMap((label, index) => label === referenceCore[index] ? [] : [index]);
    if (different.length !== 1) return null;
    const index = different[0];
    const candidate = aligned[index];
    const expected = referenceCore[index];
    const sameSuffix = site.publicSuffix === reference.site.publicSuffix;

    if (candidate.startsWith('xn--') || expected.startsWith('xn--')) {
      const referenceLabel = decodeDnsLabel(expected);
      if ([...referenceLabel].length >= (sameSuffix ? 3 : 5) &&
          visualSkeleton(decodeDnsLabel(candidate)) === visualSkeleton(referenceLabel)) return 'homograph';
    } else if (sameSuffix && expected.length >= 5 && singleEdit(candidate, expected)) {
      return 'near-match';
    }
    return null;
  }

  function inspectHost(input, registry = globalThis.AuthorityRegistry) {
    const hostname = canonicalHost(input);
    const site = boundaryOf(hostname);
    const none = () => outcome('none', site);
    if (!hostname) return none();

    const references = referenceDomains(registry);
    const exact = references.filter(({ host }) => hostname === host);
    if (exact.length) {
      const reference = select(exact);
      return reference ? outcome('exact', site, reference) : none();
    }

    const ancestors = references.filter(({ host }) => hostname.endsWith(`.${host}`));
    if (ancestors.length) {
      const reference = select(ancestors);
      if (!reference) return none();
      const scoped = reference.definition.scope === 'subdomains' &&
        site?.registrableDomain === reference.site.registrableDomain;
      return outcome(scoped ? 'scoped-subdomain' : 'unlisted-subdomain', site, reference);
    }

    // The full official host must appear between label boundaries at an out-of-scope position.
    const embedded = references.filter(({ host }) => `.${hostname}.`.includes(`.${host}.`));
    if (embedded.length) {
      const reference = select(embedded);
      return reference ? outcome('embedded', site, reference) : none();
    }

    if (!site?.registrableDomain || !site.publicSuffix) return none();
    const hosts = hostname.split('.');
    const matches = references.map((reference) => ({ reference, status: similarity(hosts, site, reference) }));
    for (const status of ['homograph', 'near-match']) {
      const group = matches.filter((match) => match.status === status).map(({ reference }) => reference);
      if (group.length) {
        const reference = group.every((entry) => entry.authority.id === group[0].authority.id) ? group[0] : null;
        return reference ? outcome(status, site, reference) : none();
      }
    }
    return none();
  }

  return Object.freeze({ inspectHost, decodeDnsLabel, visualSkeleton });
});
