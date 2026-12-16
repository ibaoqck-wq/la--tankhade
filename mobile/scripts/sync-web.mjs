import {copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = dirname(mobileRoot);

export const webFiles = Object.freeze([
  'index.html', 'styles.css', 'platform.css', 'experience.css', 'experience.js',
  'app.js', 'accessibility.css', 'accessibility.js', 'training.css', 'training.js',
  'voice-commands.js', 'voice-backup.js', 'voice-pcm-processor.js',
  'impact.css', 'impact.js', 'community.css', 'community.js',
  'domain-boundaries.js', 'authority-registry.js', 'authority-identity.js',
  'link-scanner.js', 'link-intelligence.js', 'safe-browsing-client.js', 'fraud-analyzer.js', 'analysis-worker.js',
  'assets/community/qr-code.png', 'assets/community/qr-family.png',
  'assets/community/qr-stop.png', 'assets/community/share.png',
  'assets/fonts/fonts.css', 'assets/fonts/cairo-LICENSE.txt',
  'assets/fonts/cairo-arabic-wght-normal.woff2', 'assets/fonts/cairo-latin-ext-wght-normal.woff2',
  'assets/fonts/cairo-latin-wght-normal.woff2', 'assets/fonts/tajawal-LICENSE.txt',
  'assets/fonts/tajawal-arabic-400-normal.woff2', 'assets/fonts/tajawal-arabic-500-normal.woff2',
  'assets/fonts/tajawal-arabic-700-normal.woff2', 'assets/fonts/tajawal-latin-400-normal.woff2',
  'assets/fonts/tajawal-latin-500-normal.woff2', 'assets/fonts/tajawal-latin-700-normal.woff2',
  'assets/pwa/icon-192.png', 'assets/pwa/icon-512.png', 'assets/pwa/icon-maskable-512.png',
  'assets/training/call.mp3', 'assets/training/call-applied.mp3',
  'assets/training/call-expert.mp3', 'assets/training/call-expert-followup.mp3',
  'assets/vendor/chart.umd-4.6.2.min.js', 'assets/vendor/chartjs-LICENSE.md',
  'assets/vendor/kurkle-color-LICENSE.txt', 'assets/vendor/public-suffix-list-LICENSE.txt',
  'assets/vendor/tldts-7.6.5.umd.min.js', 'assets/vendor/tldts-LICENSE.txt', 'assets/vendor/tldts-NOTICE.txt'
]);

function checkSource(source, name) {
  let current = source;
  for (const part of name.split('/')) {
    current = join(current, part);
    const info = lstatSync(current, {throwIfNoEntry: false});
    if (!info) throw new Error('Missing required web asset: ' + name);
    if (info.isSymbolicLink()) throw new Error('Refusing symlink: ' + current);
  }
  if (!lstatSync(current).isFile()) throw new Error('Expected file: ' + current);
}

function adaptHtml(html) {
  const webPwa = /<script src="pwa\.js(?:\?v=\d+)?" defer><\/script>/;
  const firstScript = /<script src="assets\/vendor\/tldts-[^"]+\.js"/;
  if (!webPwa.test(html) || !firstScript.test(html)) throw new Error('Review native HTML adaptation');
  return html.replace(webPwa, '')
    .replace(/\?v=\d+(?=")/g, '')
    .replace(/<a id="refreshSiteLink"[^>]*>[^<]*<\/a>/g, '')
    .replace(firstScript, '<script src="native-bridge.js" defer></script>\n  $&')
    .replace(/<link rel="manifest" href="manifest\.webmanifest"\s*\/>/, '')
    .replace(/<button id="pwa(?:Install|Update)Btn"[^>]*>[^<]*<\/button>/g, '')
    .replace(/<p id="pwaInstallStatus"[^>]*>[\s\S]*?<\/p>/,
      '<p id="pwaInstallStatus" role="status">الفحص والتدريب متاحان دون اتصال. تُثبّت التحديثات من متجر التطبيقات عند نشرها.</p>')
    .replace(/<details id="mobile-install-guide"[\s\S]*?<\/details>/, '');
}

export function buildBundle(source = projectRoot, output = join(mobileRoot, 'www')) {
  const input = realpathSync(source);
  const destination = join(realpathSync(dirname(resolve(output))), resolve(output).split(sep).at(-1));
  if (input === destination || input.startsWith(destination + sep) || destination === join(input, 'assets')) {
    throw new Error('Unsafe build location');
  }
  if (lstatSync(destination, {throwIfNoEntry: false})?.isSymbolicLink()) throw new Error('Refusing symlink: ' + destination);
  for (const name of webFiles) checkSource(input, name);
  const html = adaptHtml(readFileSync(join(input, 'index.html'), 'utf8'));

  rmSync(destination, {recursive: true, force: true});
  mkdirSync(destination, {recursive: true});
  for (const name of webFiles) {
    mkdirSync(dirname(join(destination, name)), {recursive: true});
    copyFileSync(join(input, name), join(destination, name));
  }
  writeFileSync(join(destination, 'index.html'), html);
  copyFileSync(join(mobileRoot, 'native', 'web-bridge.js'), join(destination, 'native-bridge.js'));
  return {output: destination, files: webFiles.length + 1};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {files} = buildBundle();
  console.log('Bundled native web files:', files);
}
