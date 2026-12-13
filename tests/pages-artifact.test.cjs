const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const site = new URL('https://site.example/project/');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const rules = [...read('_config.yml').matchAll(/^  - ['"]?([^'"\r\n]+)['"]?$/gm)].map((match) => match[1]);

function excluded(file) {
  return rules.some((rule) => file.startsWith(`${rule}/`) || path.matchesGlob(file, rule));
}

function localReference(reference, from = site) {
  const url = new URL(reference, from);
  if (url.origin === site.origin && url.pathname.startsWith(site.pathname)) {
    return decodeURIComponent(url.pathname.slice(site.pathname.length));
  }
}

test('keeps backend, native sources and evaluation data out of the static Pages build', () => {
  for (const file of [
    'app.py', 'impact.py', 'page_artifact.py', 'whatsapp_bot.py', 'requirements.txt',
    'data/link-threat-snapshot.json', 'docs/whatsapp-ar.md', 'mobile/package.json',
    'scripts/reputation-rehearsal.cjs', 'tests/browser_platform.py', '.github/workflows/security-checks.yml',
    '_whatsapp_audio/high.ogg', 'README.md'
  ]) {
    assert.ok(excluded(file), file);
  }
});

test('preserves all local page, manifest and offline cache dependencies and bundled notices', () => {
  const html = [...read('index.html').matchAll(/\b(?:src|href)="([^"]+)"/g)];
  const manifest = JSON.parse(read('manifest.webmanifest'));
  const shellArray = read('sw.js').match(/const shellFiles = \[([\s\S]*?)\]/)[1];
  const shell = [...shellArray.matchAll(/'([^']+)'/g)];
  const files = new Set([
    'index.html', 'sw.js',
    ...html.map((match) => localReference(match[1])),
    ...manifest.icons.map(({ src }) => localReference(src)),
    ...shell.map((match) => localReference(match[1]))
  ].filter(Boolean));

  for (const directory of ['assets/fonts', 'assets/vendor']) {
    for (const file of fs.readdirSync(path.join(root, directory))) {
      if (/LICENSE|NOTICE/.test(file)) files.add(`${directory}/${file}`);
    }
  }

  for (const file of files) {
    assert.ok(!excluded(file), `Runtime asset excluded: ${file}`);
    assert.ok(fs.statSync(path.join(root, file)).isFile(), `Runtime file missing: ${file}`);
    if (file.endsWith('.css')) {
      const cssUrls = read(file).matchAll(/url\(\s*["']?([^\s)"']+)["']?\s*\)/g);
      for (const match of cssUrls) {
        const dependency = localReference(match[1], new URL(file, site));
        if (dependency) files.add(dependency);
      }
    }
  }
});
