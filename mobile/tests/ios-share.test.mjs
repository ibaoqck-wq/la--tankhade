import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {embedShareExtension} from '../scripts/prepare-ios-share.mjs';

const native = (file) => readFileSync(new URL(`../native/ios/${file}`, import.meta.url), 'utf8');

test('the iOS share target embeds into the app once and uses its bundle identity and version', () => {
  const project = `\tobjects = {\n` + [
    '504EC3041FED79650016851F /* App.app */,',
    '504EC3061FED79650016851F /* App */,',
    '504EC3021FED79650016851F /* Resources */,',
    '504EC3031FED79650016851F /* App */,'
  ].map((entry) => `\t\t\t\t${entry}\n`).join('') + '\t\t\tdependencies = (\n\t\t\t);\n' +
    'PRODUCT_BUNDLE_IDENTIFIER = sa.latenkhade.fixture;\nMARKETING_VERSION = 1.2.0;\nCURRENT_PROJECT_VERSION = 7;\n' +
    '\t};\n\trootObject = 504EC2FC1FED79650016851F;\n';
  const integrated = embedShareExtension(project);
  assert.equal(embedShareExtension(integrated), integrated);
  assert.match(integrated, /productType = "com.apple.product-type.app-extension"/);
  assert.match(integrated, /dstSubfolderSpec = 13/);
  assert.match(integrated, /target = A84911000000000000000001;/);
  assert.match(integrated, /PRODUCT_BUNDLE_IDENTIFIER = sa\.latenkhade\.fixture\.share/);
  assert.match(integrated, /CURRENT_PROJECT_VERSION = 7;/);
  assert.match(integrated, /MARKETING_VERSION = 1\.2\.0;/);
  assert.throws(() => embedShareExtension('unexpected template'), /Review/);
});

test('the share sheet allows one web URL and passes it only to the isolated scanner', () => {
  const plist = native('ShareInfo.plist');
  const view = native('ShareViewController.swift');
  const html = native('share.html');
  assert.match(plist, /NSExtensionActivationSupportsWebURLWithMaxCount<\/key><integer>1<\/integer>/);
  assert.match(view, /guard candidates\.count == 1/);
  assert.match(view, /shared\.utf16\.count <= self\.maxLength/);
  assert.match(view, /guard ready, let raw = pending else \{ return \}[\s\S]+pending = nil/);
  assert.match(view, /arguments: \["address": raw\]/);
  assert.match(view, /targetFrame\?\.isMainFrame == true \? \.allow : \.cancel/);
  assert.match(view, /\.nonPersistent\(\)/);
  assert.doesNotMatch(view, /URLSession|UIApplication\.shared|UIPasteboard|UserDefaults|NSLog\(/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /https?:\/\/|\b(?:href|action)=/);
});
