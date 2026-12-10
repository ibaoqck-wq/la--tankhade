const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const root = join(__dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const css = readFileSync(join(root, 'experience.css'), 'utf8');
const worker = readFileSync(join(root, 'sw.js'), 'utf8');

test('brand presents a single name and a decorative shield', () => {
  assert.match(html, /class="brand-badge" aria-hidden="true">🛡<\/div>/);
  assert.match(html, /class="brand-title">لا تنخدع<\/div>/);
});
test('scan actions have distinct purpose while retaining existing event handler IDs', () => {
  assert.match(html, /id="checkLinkBtn"[^>]+>🔎 افحص الرابط المكتوب/);
  assert.match(html, /id="primaryPasteBtn"[^>]+>📋 لصق من الحافظة وفحص/);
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
test('PWA cache version is advanced for the UI release', () => {
  assert.match(worker, /const shellVersion = 9;/);
});
