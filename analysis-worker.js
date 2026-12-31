// The worker uses the same local link and message rules as the page fallback.
importScripts('assets/vendor/tldts-7.6.5.umd.min.js', 'domain-boundaries.js?v=35',
  'authority-registry.js?v=35', 'authority-identity.js?v=35', 'link-scanner.js?v=35',
  'fraud-analyzer.js?v=35');

self.addEventListener('message', ({ data }) => {
  self.postMessage(FraudAnalyzer.analyzeMessage(data));
});
