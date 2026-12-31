const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('message worker imports only local rules and returns findings without storing or sending input', () => {
  const requests = [];
  const replies = [];
  const listeners = {};
  function unexpectedNetwork(...args) {
    requests.push(args);
    throw new Error('unexpected network work');
  }
  const root = path.resolve(__dirname, '..');
  const expectedImports = [
    'assets/vendor/tldts-7.6.5.umd.min.js', 'domain-boundaries.js?v=35', 'authority-registry.js?v=35',
    'authority-identity.js?v=35', 'link-scanner.js?v=35', 'fraud-analyzer.js?v=35'
  ];
  const isolated = vm.createContext({
    URL,
    fetch: unexpectedNetwork,
    XMLHttpRequest: unexpectedNetwork,
    WebSocket: unexpectedNetwork,
    self: {
      addEventListener: (event, handle) => { listeners[event] = handle; },
      postMessage: (reply) => replies.push(reply)
    },
    importScripts(...names) {
      assert.deepEqual(names, expectedImports);
      for (const name of names) {
        vm.runInContext(fs.readFileSync(path.join(root, name.split('?')[0]), 'utf8'), isolated);
      }
    }
  });

  vm.runInContext(fs.readFileSync(path.join(root, 'analysis-worker.js'), 'utf8'), isolated);
  listeners.message({data: 'ملاحظة اختبارية تطلب رمز تحقق في قناة خاصة. قيمة-تجريبية.'});
  assert.equal(replies.length, 1);
  assert.equal(replies[0].valid, true);
  assert.doesNotMatch(JSON.stringify(replies), /قيمة-تجريبية/);
  listeners.message({data: 'ملاحظة https://id.example@portal.example/?code=private-value.'});
  assert.equal(replies[1].level, 'high');
  assert.ok(replies[1].indicators.some(({id}) => id === 'embeddedLinkHigh'));
  assert.doesNotMatch(JSON.stringify(replies[1]), /portal\.example|private-value/);
  assert.deepEqual(requests, []);
});
