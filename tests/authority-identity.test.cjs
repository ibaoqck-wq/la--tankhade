const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const DomainBoundaries = require('../domain-boundaries.js');
const { inspectHost, decodeDnsLabel, visualSkeleton } = require('../authority-identity.js');

const official = {
  host: 'atlas.example.com', scope: 'exact', source: 'https://atlas.example.com/reference', verifiedOn: '2026-12-09'
};
const registry = [{
  id: 'atlas', name: 'منصة السجلات التجريبية', aliases: ['portal', 'atlas', 'سجلات'],
  domains: [official, { host: 'records.example.net' }, { host: 'services.example.com', scope: 'subdomains' }]
}, {
  id: 'vault', name: 'بوابة الأرشيف التجريبية', aliases: [],
  domains: [{ host: 'vault.services.example.com', scope: 'exact' }]
}];

test('recognizes an explicitly registered canonical host and gives the PSL-derived boundary', () => {
  assert.deepEqual(inspectHost('Atlas.Example.COM.', registry), {
    status: 'exact', authorityId: 'atlas', authorityName: 'منصة السجلات التجريبية',
    referenceHost: 'atlas.example.com', registrableDomain: 'example.com', verifiedOn: '2026-12-09',
    source: 'https://atlas.example.com/reference', evidence: null
  });
  assert.equal(inspectHost('records.example.net', registry).status, 'exact');
  assert.equal(inspectHost('child.records.example.net', registry).status, 'unlisted-subdomain');
});

test('keeps unlisted descendants uncertain and respects the most specific explicit scope', () => {
  assert.equal(inspectHost('callback.atlas.example.com', registry).status, 'unlisted-subdomain');
  assert.equal(inspectHost('deep.callback.services.example.com', registry).status, 'scoped-subdomain');
  assert.equal(inspectHost('vault.services.example.com', registry).authorityId, 'vault');
  const child = inspectHost('preview.vault.services.example.com', registry);
  assert.equal(child.status, 'unlisted-subdomain');
  assert.equal(child.authorityId, 'vault');
  assert.equal(child.evidence, null);
});

test('finds the complete authority host embedded off-site using label boundaries', () => {
  const result = inspectHost('atlas.example.com.external.example.org', registry);
  assert.equal(result.status, 'embedded');
  assert.equal(result.evidence, 'embedded-reference');
  assert.equal(result.registrableDomain, 'example.org');
  assert.equal(inspectHost('notatlas.example.com.external.example.org', registry).status, 'none');
  assert.equal(inspectHost('atlas.example.com.outside.test', registry).status, 'embedded');
  assert.equal(inspectHost('atlas.example.com.outside.test', registry).registrableDomain, null);
});

test('finds a bounded IDNA confusable in the named host and supports canonical A-label input', () => {
  const unicode = 'at\u04cfas.example.net';
  const ascii = new URL(`https://${unicode}`).hostname;
  assert.equal(inspectHost(unicode, registry).status, 'homograph');
  assert.deepEqual(inspectHost(unicode, registry), inspectHost(ascii, registry));
  assert.equal(inspectHost(ascii, registry).evidence, 'reference-lookalike');
  assert.equal(inspectHost(ascii, registry).registrableDomain, 'example.net');
  assert.equal(visualSkeleton(decodeDnsLabel(ascii.split('.')[0])), 'atlas');
  assert.equal(inspectHost('بيان.example.net', registry).status, 'none');
});

test('confines a typo to an aligned label under the same verified suffix', () => {
  for (const name of ['atals.example.com', 'atlass.example.com', 'at1as.example.com']) {
    const result = inspectHost(name, registry);
    assert.equal(result.status, 'near-match', name);
    assert.equal(result.evidence, 'near-reference');
  }
  for (const name of ['atassx.example.com', 'atals.example.net', 'atals.unrelated.example.com']) {
    assert.equal(inspectHost(name, registry).status, 'none', name);
  }
});

test('ignores aliases, unrelated hostname tokens, punctuation alone, and non-host inputs', () => {
  for (const input of ['portal.example.com', 'at-las.example.com', 'atlas.external.example.org',
    'atlas.example.org', 'external.example.org/?identity=atlas.example.com',
    'https://atlas.example.com', 'atlas.example.com:443', 'atlas.example.com@outside.example.org']) {
    assert.equal(inspectHost(input, registry).status, 'none', input);
  }
  const unknown = [{ id: 'unknown', name: 'نطاق تجريبي', domains: [{ host: 'entry.other.test', scope: 'subdomains' }] }];
  assert.equal(inspectHost('entry.other.test', unknown).status, 'none');
});

test('declines attribution when two authorities claim the same exact hostname', () => {
  const conflicting = registry.concat({ id: 'conflicting', name: 'مرجع تجريبي آخر', domains: [official] });
  assert.equal(inspectHost('atlas.example.com', conflicting).status, 'none');
});

test('classic browser matcher uses PSL data and never attempts network access', () => {
  const unexpected = () => { throw new Error('The matcher tried to use the network'); };
  const browser = vm.createContext({ URL, DomainBoundaries, AuthorityRegistry: registry, fetch: unexpected,
    XMLHttpRequest: unexpected, open: unexpected });
  vm.runInContext(fs.readFileSync(require.resolve('../authority-identity.js'), 'utf8'), browser);
  const match = vm.runInContext("AuthorityIdentity.inspectHost('callback.atlas.example.com')", browser);
  assert.equal(match.status, 'unlisted-subdomain');
  assert.equal(match.registrableDomain, 'example.com');
});

test('a delegated registrable boundary does not inherit a broader scope', () => {
  const customBoundaries = {
    domainBoundary(host) {
      return host.endsWith('.delegation.example.com')
        ? { registrableDomain: host, publicSuffix: 'delegation.example.com' }
        : DomainBoundaries.domainBoundary(host);
    }
  };
  const browser = vm.createContext({ URL, DomainBoundaries: customBoundaries, AuthorityRegistry: [{
    id: 'atlas', name: 'نطاق تجريبي', domains: [{ host: 'example.com', scope: 'subdomains' }]
  }] });
  vm.runInContext(fs.readFileSync(require.resolve('../authority-identity.js'), 'utf8'), browser);
  const match = vm.runInContext("AuthorityIdentity.inspectHost('tenant.delegation.example.com')", browser);
  assert.equal(match.status, 'unlisted-subdomain');
  assert.equal(match.registrableDomain, 'tenant.delegation.example.com');
});
