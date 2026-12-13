import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {buildBundle, webFiles} from '../scripts/sync-web.mjs';

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'la-mobile-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const source = join(base, 'src');
  const output = join(base, 'out');
  for (const file of webFiles) {
    const path = join(source, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, 'test');
  }
  writeFileSync(join(source, 'index.html'), `<!doctype html>
<link rel="manifest" href="manifest.webmanifest" />
<button id="pwaInstallBtn" hidden>ثبّت التطبيق</button>
<button id="pwaUpdateBtn" hidden>حدّث التطبيق</button>
<p id="pwaInstallStatus" role="status">تثبيت</p>
<p id="pwaShareStatus" role="status"></p>
<script src="assets/vendor/tldts-7.6.5.umd.min.js" defer></script>
<script src="pwa.js" defer></script><script src="app.js" defer></script>`);
  return {base, source, output};
}

test('bundles rule, identity, training and accessibility files and substitutes the native bridge', (t) => {
  const {source, output} = fixture(t);
  buildBundle(source, output);
  const html = readFileSync(join(output, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /pwa\.js|pwaInstallBtn|pwaUpdateBtn|rel="manifest"/);
  assert.match(html, /native-bridge\.js[\s\S]*?tldts-[\s\S]*?app\.js/);
  assert.match(html, /pwaShareStatus/);
  for (const file of [...webFiles, 'native-bridge.js']) assert.ok(existsSync(join(output, file)), file);
});

test('excludes unknown files even inside public asset folders', (t) => {
  const {source, output} = fixture(t);
  writeFileSync(join(source, 'assets', 'vendor', 'private-key.p8'), 'test sentinel');
  writeFileSync(join(source, '.env'), 'test sentinel');
  writeFileSync(join(source, 'sw.js'), 'test sentinel');
  buildBundle(source, output);
  for (const file of ['assets/vendor/private-key.p8', '.env', 'sw.js']) assert.ok(!existsSync(join(output, file)), file);
});

test('fails before replacing a good bundle if a required source file is missing', (t) => {
  const {source, output} = fixture(t);
  mkdirSync(output);
  writeFileSync(join(output, 'previous-build'), 'sentinel');
  rmSync(join(source, 'app.js'));
  assert.throws(() => buildBundle(source, output), /Missing required web asset/);
  assert.equal(readFileSync(join(output, 'previous-build'), 'utf8'), 'sentinel');
});

test('rejects symlinked input directories and destinations', (t) => {
  const {base, source, output} = fixture(t);
  mkdirSync(join(base, 'outside'));
  symlinkSync(join(base, 'outside'), output);
  assert.throws(() => buildBundle(source, output), /Refusing symlink/);
  rmSync(output);
  rmSync(join(source, 'assets'), {recursive: true});
  symlinkSync(join(base, 'outside'), join(source, 'assets'));
  assert.throws(() => buildBundle(source, output), /Refusing symlink/);
});
