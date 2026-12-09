// The worker has no data store or network integration. It imports a fixed local rule file.
importScripts('fraud-analyzer.js');

self.addEventListener('message', ({ data }) => {
  self.postMessage(FraudAnalyzer.analyzeMessage(data));
});
