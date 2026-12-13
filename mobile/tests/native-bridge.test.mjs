import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('../native/web-bridge.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const approved = JSON.parse(readFileSync(new URL('../native/approved-external.json', import.meta.url)));

function harness(platform, received = []) {
  const nodes = new Map();
  const listeners = new Map();
  const opened = [];
  const calls = [];
  const nodesForId = (id) => {
    if (!nodes.has(id)) {
      const node = new EventTarget();
      node.click = () => {
        calls.push(id);
        node.dispatchEvent(new Event('click'));
      };
      node.focus = () => { calls.push(id + ':focus'); };
      node.after = (button) => { nodes.set('accept', button); };
      node.before = () => {};
      node.setAttribute = () => {};
      nodes.set(id, node);
    }
    return nodes.get(id);
  };
  const document = {
    createElement: nodesForId,
    getElementById: nodesForId,
    addEventListener: (event, handler) => listeners.set(event, handler)
  };
  const window = {
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => platform,
      Plugins: { LatenkhadeBridge: {
        takeSharedText: async () => received.shift() ?? {},
        openExternal: async ({url}) => { opened.push(url); }
      } }
    }
  };
  const timer = {};
  const activation = {isActive: true};
  const location = new URL(platform === 'ios' ? 'capacitor://localhost/' : 'https://localhost/');
  vm.runInNewContext(code, {
    window, document, navigator: {userActivation: activation}, location, URL, Event,
    clearTimeout: () => {}, setTimeout: (fn) => { timer.callback = fn; }
  });
  return {window, nodes, listeners, opened, calls, timer, activation};
}

test('Android consumes a share once and scans after review', async () => {
  const h = harness('android', [{text: 'Review https://example.test/'}]);
  await h.listeners.get('DOMContentLoaded')();
  assert.equal(h.nodes.get('accept').hidden, false);
  assert.equal(h.nodes.get('urlInput').value, undefined);
  h.nodes.get('accept').click();
  assert.equal(h.nodes.get('urlInput').value, 'https://example.test/');
  assert.equal(h.nodes.get('accept').hidden, true);
  await h.listeners.get('visibilitychange')();
  h.nodes.get('accept').click();
  assert.deepEqual(h.calls.filter((id) => id === 'checkLinkBtn'), ['checkLinkBtn']);
  assert.deepEqual(h.opened, []);
});

test('Android rejects ambiguous shares, handles warm shares and expires unconsumed text', async () => {
  const h = harness('android', [
    {text: 'https://one.example and https://two.example'},
    {text: 'https://warm.example'}
  ]);
  await h.listeners.get('DOMContentLoaded')();
  assert.equal(h.nodes.get('accept').hidden, true);
  await h.listeners.get('latenkhadeShareReady')();
  assert.equal(h.nodes.get('accept').hidden, false);
  h.timer.callback();
  h.nodes.get('accept').click();
  assert.equal(h.nodes.get('urlInput').value, undefined);
  assert.equal(h.nodes.get('accept').hidden, true);
});

test('iOS provides the paste fallback and the browser refuses automatic external launches', () => {
  const h = harness('ios');
  assert.match(h.nodes.get('pwaShareStatus').textContent, /الصقه/);
  assert.equal(h.listeners.has('latenkhadeShareReady'), false);
  h.activation.isActive = false;
  h.window.open('https://wa.me/966118136644');
  assert.deepEqual(h.opened, []);
  h.activation.isActive = true;
  h.window.open('http://example.test');
  assert.deepEqual(h.opened, []);
  h.window.open('https://wa.me/966118136644');
  assert.deepEqual(h.opened, ['https://wa.me/966118136644']);
});

test('external website links in the interface have exact paths in the native policy', () => {
  const links = [...html.matchAll(/<a\b[^>]*\bhref="(https:\/\/[^"]+)"/g)].map((match) => new URL(match[1]).href);
  assert.deepEqual([...new Set(links)].sort(), [...approved].sort());
});
