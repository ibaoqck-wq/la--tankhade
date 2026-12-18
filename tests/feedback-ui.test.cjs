const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const root = join(__dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const css = readFileSync(join(root, 'experience.css'), 'utf8');
const worker = readFileSync(join(root, 'sw.js'), 'utf8');

test('brand presents the exact requested name with an enlarged initial and no separate badge', () => {
  assert.doesNotMatch(html, /class="brand-badge"/);
  assert.match(html, /class="brand-title">لاتنخدع<\/div>/);
  assert.match(css, /\.brand-title::after\s*\{[^}]*position:\s*absolute/);
});

test('scan actions have distinct purpose while retaining existing event handler IDs', () => {
  assert.match(html, /id="checkLinkBtn"[^>]+>🔎 افحص الرابط المكتوب/);
  assert.match(html, /id="primaryPasteBtn"[^>]+>📋 الصق من الحافظة وافحص/);
});
test('challenge uses a clear question and avoids assurances of safety', () => {
  assert.match(html, /هل في الرسالة علامة احتيال؟/);
  assert.match(html, /id="btnScam"[^>]+>⚠️ نعم، فيها علامة احتيال/);
  assert.match(html, /id="btnSafe"[^>]+>لا، لا تظهر علامة واضحة/);
  assert.match(html, /غياب العلامات في التدريب لا يثبت سلامة رسالة حقيقية/);
});
test('visual examples use reserved domains without clickable destination URLs', () => {
  assert.match(html, /id="visual-safety-title"/);
  assert.match(html, /service\.example\.org\.login\.example/);
  assert.doesNotMatch(html, /href="https?:\/\/(service\.)?example/);
  assert.match(css, /visual-safety-grid/);
  assert.match(css, /max-width: 49rem/);
});
test('places prize, fee, and verification guidance next to the scan result', () => {
  assert.match(html, /id="linkResult"[^>]*>[\s\S]*?<\/div>\s*<aside id="prize-warning"[^>]*aria-labelledby="prize-warning-title"/);
  const warning = html.match(/<aside id="prize-warning"[\s\S]*?<\/aside>/)[0];
  assert.match(warning, /انتبه لوعود المال والجوائز/);
  assert.match(warning, /رسوم لاستلام جائزة/);
  assert.match(warning, /بعض العروض حقيقية/);
  assert.match(warning, /الموقع الرسمي، ولا تشارك رمز التحقق أو كلمة المرور/);
  assert.doesNotMatch(warning, /href=|\bhttp/);
});
test('PWA cache version is advanced for the UI release', () => {
  assert.match(worker, /const shellVersion = 32;/);
  assert.match(html, /<meta name="latenkhade-shell-version" content="32"\s*\/?>/);
});

test('white background is consistent on every section and theme cannot turn dark', () => {
  const base = readFileSync(join(root, 'styles.css'), 'utf8');
  const community = readFileSync(join(root, 'community.css'), 'utf8');
  const behavior = readFileSync(join(root, 'experience.js'), 'utf8');
  assert.match(base, /--bg-page: #ffffff;/);
  assert.match(base, /--utility-bg: #ffffff;/);
  assert.match(css, /\.experience-hero\s*\{[^}]*background: #ffffff;/);
  assert.match(css, /\.message-section\s*\{[^}]*background: #ffffff;/);
  assert.match(css, /#training\s*\{[^}]*background: #ffffff;/);
  assert.match(community, /\.community-section,\s*\.response-section\s*\{\s*background: #ffffff;/);
  assert.doesNotMatch(html, /data-theme-toggle|id="themeToggle"|id="seniorThemeToggle"/);
  assert.match(behavior, /dataset\.theme = 'light'/);
  assert.doesNotMatch(css, /:root\[data-theme="dark"\]/);
});

test('refreshed white interface loads latest assets even under a legacy worker', () => {
  const paths = [...html.matchAll(/<script src="([^"]+)"|<link rel="stylesheet" href="([^"]+)"/g)]
    .map(([, script, style]) => script ?? style);
  assert(paths.length >= 20);
  assert(paths.every((url) => /^assets\/vendor\/tldts-[\d.]+\.umd\.min\.js$/.test(url) || url.endsWith('?v=32')));
  assert.match(html, /id="refreshSiteLink"[^>]*href="\.\/\?site-refresh=32"/);
});

test('voice command gives a dictated-text fallback and explains mic limitations', () => {
  const behavior = readFileSync(join(root, 'accessibility.js'), 'utf8');
  assert.match(html, /id="voiceCommandText"[^>]*maxlength="80"/);
  assert.match(html, /id="voiceCommandRunBtn"[^>]*>نفّذ الأمر المكتوب/);
  assert.match(html, /id="voiceCommandStatus"[^>]*aria-live="polite"/);
  assert.match(html, /src="accessibility\.js\?v=32" defer/);
  assert.match(html, /id="voiceBackupConsent"[^>]*hidden/);
  assert.match(behavior, /'audio-capture'/);
  assert.match(behavior, /'network'/);
  assert.match(behavior, /'no-speech'/);
});

test('in-app iOS browser voice UI shows Safari handoff and handles recognizer silence', () => {
  const behavior = readFileSync(join(root, 'accessibility.js'), 'utf8');
  assert.match(html, /id="voiceBrowserNotice"/);
  assert.match(html, /id="copyVoiceSafariLink"/);
  assert.match(behavior, /inAppIOS/);
  assert.match(behavior, /لم تبدأ خدمة التعرّف الصوتي/);
  assert.match(behavior, /function armDeadline/);
});

test('Saudi commands include recognition correction for ابحث الرابط', () => {
  const voice = readFileSync(join(root, 'accessibility.js'), 'utf8');
  const commands = readFileSync(join(root, 'voice-commands.js'), 'utf8');
  assert.match(commands, /ابحث\|ابحثي/);
  assert.match(voice, /maxAlternatives = 1/);
  assert.match(voice, /سمعت «/);
  assert.match(voice, /result\?\.isFinal !== true/);
});

test('voice intent parser is explicitly versioned to avoid stale cached recognition logic', () => {
  assert.ok(html.includes('src="voice-commands.js?v=32" defer'));
  const voice = readFileSync(join(root, 'voice-commands.js'), 'utf8');
  assert.match(voice, /repeatedIntentFor/);
});

test('simplified senior voice help avoids repeated troubleshooting text', () => {
  assert.doesNotMatch(html, /id="voiceCommandHelp"/);
  assert.match(html, /اكتب أمرك أو أمْلِه من لوحة المفاتيح/);
  assert.match(html, /id="voiceDiagnostics"/);
  assert.match(html, /id="voiceCommandPrivacy"/);
  assert.doesNotMatch(html, /على الآيفون: إذا لم يعمل المايك هنا/);
});
