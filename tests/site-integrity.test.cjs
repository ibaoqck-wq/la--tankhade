const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync, existsSync} = require('node:fs');
const {join} = require('node:path');
const root = join(__dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
const idSet = new Set(ids);

test('page IDs are unique and in-page navigation resolves', () => {
  assert.equal(ids.length, idSet.size, 'duplicate ID found in page');
  for (const [, fragment] of html.matchAll(/\bhref="#([^"]+)"/g)) {
    assert.ok(idSet.has(fragment), 'missing in-page anchor: ' + fragment);
  }
});

test('ARIA labelled and described references point to elements', () => {
  for (const [, refs] of html.matchAll(/\baria-(?:labelledby|describedby)="([^"]+)"/g)) {
    for (const id of refs.split(/\s+/).filter(Boolean)) {
      assert.ok(idSet.has(id), 'missing ARIA target: ' + id);
    }
  }
});

test('all first-party scripts and styles referenced by the site exist', () => {
  for (const [, url] of html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)) {
    if (/^(?:https?:|data:|#|\/\/)/i.test(url)) continue;
    const asset = url.split(/[?#]/)[0];
    assert.ok(existsSync(join(root, asset)), 'missing local static asset: ' + asset);
  }
});

test('senior scanner and voice actions remain accessible without duplicate helper paragraphs', () => {
  const senior = html.match(/<section id="accessibility-tools"[\s\S]*?<\/section>/)?.[0];
  assert.ok(senior, 'missing senior experience section');
  for (const id of [
    'simpleScanInput', 'simpleScanBtn', 'simpleScanResult',
    'voiceCommandBtn', 'voiceCommandStatus', 'voiceHeardText',
    'voiceCommandText', 'voiceCommandRunBtn', 'voiceDiagnostics'
  ]) assert.ok(senior.includes('id="' + id + '"'), 'missing essential control: ' + id);
  assert.ok(senior.includes('aria-live="polite"'), 'voice status must be announced');
  assert.ok(!senior.includes('id="voiceCommandHelp"'), 'redundant iPhone voice instructions remain');
});
