// The worker has no data store or network integration. Imports are fixed first-party assets.
importScripts('assets/vendor/tldts-7.6.5.umd.min.js', 'domain-boundaries.js', 'authority-registry.js',
  'authority-identity.js', 'link-scanner.js?v=25', 'fraud-analyzer.js?v=25');

self.addEventListener('message', ({ data }) => {
  self.postMessage(FraudAnalyzer.analyzeMessage(data, { inspectLink: LinkScanner.inspectUrl }));
});
