import {cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, lstatSync} from 'node:fs';
import {resolve, join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const mobileRoot = resolve(projectRoot, 'mobile');
const dest = join(mobileRoot, 'www');
const entries = [
  'index.html','styles.css','platform.css','experience.css','experience.js',
  'app.js','accessibility.css','accessibility.js','training.css','training.js',
  'impact.css','impact.js','community.css','community.js','domain-boundaries.js',
  'link-scanner.js','link-intelligence.js','fraud-analyzer.js','analysis-worker.js',
  'assets'
];
function ensureNoSymlinks(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) throw new Error('Refusing symlink: ' + path);
  if (info.isDirectory()) for (const child of readdirSync(path)) ensureNoSymlinks(join(path, child));
}
export function buildBundle(source = projectRoot, output = dest) {
  if (resolve(output) === resolve(source) || resolve(source).startsWith(resolve(output) + '/')) throw new Error('Unsafe build location');
  for (const name of entries) {
    const path = join(source, name);
    if (!lstatSync(path, {throwIfNoEntry: false})) throw new Error('Missing required web asset: ' + name);
    ensureNoSymlinks(path);
  }
  rmSync(output, {recursive:true, force:true});
  mkdirSync(output, {recursive:true});
  for (const name of entries) cpSync(join(source, name), join(output, name), {recursive:true, dereference:false});
  const htmlPath = join(output, 'index.html');
  let html = readFileSync(htmlPath,'utf8');
  const pwaScript = /\s*<script src="pwa\.js" defer><\/script>/;
  if (!pwaScript.test(html)) throw new Error('PWA script missing; review native adaptation before build');
  // Service-worker PWA install/share/update UI is not supported in native WKWebView.
  html = html.replace(pwaScript,'');
  html = html.replace(/<link rel="manifest" href="manifest\.webmanifest"\s*\/>/,'');
  const install = /<div class="accessibility-install">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*<\/section>/;
  // Keep existing accessibility sections; only hide the unsupported browser-install buttons.
  html = html.replace(/<button id="pwaInstallBtn"([^>]*)>[^<]*<\/button>/,'');
  html = html.replace(/<button id="pwaUpdateBtn"([^>]*)>[^<]*<\/button>/,'');
  html = html.replace(/<p id="pwaInstallStatus"[^>]*>[\s\S]*?<\/p>/,
    '<p id="pwaInstallStatus" role="status">هذه نسخة التطبيق المثبّتة. تأتي التحديثات من متجر التطبيقات بعد نشرها.</p>');
  html = html.replace(/<details id="mobile-install-guide"[\s\S]*?<\/details>/, '');
  writeFileSync(htmlPath,html);
  const manifest = {
    source: 'la--tankhade',
    version: 'mobile-preparation-1',
    note: 'Web assets are bundled locally. Store binaries require native SDKs, app signing and real-device tests.'
  };
  writeFileSync(join(output,'build-info.json'), JSON.stringify(manifest,null,2)+'\n');
  return {output, files: entries.length};
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const info = buildBundle();
  console.log('Web bundle prepared:', info.output, 'entries:', info.files);
}
