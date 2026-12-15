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
  const isolated = vm.createContext({
    URL,
    fetch: unexpectedNetwork,
    XMLHttpRequest: unexpectedNetwork,
    WebSocket: unexpectedNetwork,
    self: {
      addEventListener: (event, handle) => { listeners[event] = handle; },
      postMessage: (reply) => replies.push(reply)
    },
    importScripts(name) {
      assert.equal(name, 'fraud-analyzer.js?v=24');
      vm.runInContext(fs.readFileSync(path.join(root, 'fraud-analyzer.js'), 'utf8'), isolated);
    }
  });

  vm.runInContext(fs.readFileSync(path.join(root, 'analysis-worker.js'), 'utf8'), isolated);
  listeners.message({data: 'ملاحظة اختبارية تطلب رمز تحقق في قناة خاصة. قيمة-تجريبية.'});
  assert.equal(replies.length, 1);
  assert.equal(replies[0].valid, true);
  assert.doesNotMatch(JSON.stringify(replies), /قيمة-تجريبية/);
  assert.deepEqual(requests, []);
});
