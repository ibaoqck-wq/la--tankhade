// The worker uses the same local link and message rules as the page fallback.
importScripts('assets/vendor/tldts-7.6.5.umd.min.js', 'domain-boundaries.js?v=34',
  'authority-registry.js?v=34', 'authority-identity.js?v=34', 'link-scanner.js?v=34',
  'fraud-analyzer.js?v=34');

self.addEventListener('message', ({ data }) => {
  self.postMessage(FraudAnalyzer.analyzeMessage(data));
});
