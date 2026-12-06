const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { analyzeMessage, redactForReview, MAX_MESSAGE_LENGTH } = require('../fraud-analyzer.js');
const { items } = require('../data/fraud-benchmark.json');
const { items: blindItems } = require('../data/fraud-final-holdout.json');
const { items: independentItems } = require('../data/fraud-independent-v2.json');

test('Arabic and Saudi wording is evaluated in context', () => {
  const diagnosis = analyzeMessage('الحساب المجهول يقول يبغى كود التحقق الحين في الخاص.');
  assert.equal(diagnosis.level, 'high');
  assert.ok(diagnosis.indicators.some(({ id }) => id === 'credentials'));
  assert.ok(diagnosis.indicators.some(({ id }) => id === 'external'));

  const notification = analyzeMessage('رمز التحقق يظهر عند فتح التطبيق الرسمي. لا تشارك كلمة المرور أو رمز التفعيل.');
  assert.equal(notification.level, 'low');
  assert.ok(notification.indicators.every(({ id }) => id !== 'credentials'));
  assert.equal(analyzeMessage('الدفعة مسجلة في فاتورة التوصيل داخل التطبيق.').score, 0);
});

test('explains valid fraud combinations without treating generic topics as evidence', () => {
  const job = analyzeMessage('عرض وظيفة بدون مقابلة يشترط دفعة مقدمة لمحفظة خاصة.');
  assert.ok(job.indicators.some(({ id }) => id === 'job'));
  assert.ok(job.indicators.some(({ id }) => id === 'payment'));
  assert.equal(analyzeMessage('وصل عرض وظيفة بعد المقابلة.').level, 'low');

  const support = analyzeMessage('طرف مجهول يطلب صلاحية التحكم بالجهاز.');
  assert.ok(support.indicators.some(({ id }) => id === 'remoteAccess'));
  assert.equal(analyzeMessage('شرح الدعم إعدادات الجهاز من التطبيق الرسمي.').level, 'low');
});

test('provides ordered UTF-16 highlights grounded in the original text', () => {
  const raw = '🛡️  شخص مجهول يطلب كُود التَّحَقُّق في الخاص؛ المعاملة عاجلة.  ';
  const result = analyzeMessage(raw);
  assert.ok(result.matches.length > 0);
  assert.ok(result.matches.some((match) => raw.slice(match.start, match.end) === 'كُود التَّحَقُّق'));
  for (const [index, match] of result.matches.entries()) {
    assert.ok(match.start >= 0 && match.end > match.start && match.end <= raw.length);
    if (index) assert.ok(result.matches[index - 1].end <= match.start);
    assert.ok(result.indicators.some(({ id }) => id === match.indicatorId));
  }
  assert.doesNotMatch(JSON.stringify(result), /شخص مجهول/);
});

test('requires usable bounded text without truncating it', () => {
  assert.equal(analyzeMessage(' ').level, 'insufficient');
  assert.equal(analyzeMessage('🛡️').valid, false);
  assert.equal(analyzeMessage('س'.repeat(MAX_MESSAGE_LENGTH)).valid, true);
  const large = analyzeMessage('س'.repeat(MAX_MESSAGE_LENGTH + 1));
  assert.equal(large.valid, false);
  assert.equal(large.truncated, true);
  assert.equal(large.score, null);
  assert.deepEqual(large.matches, []);
});

test('bounds highlight output and scores repeated keywords only once', () => {
  const cue = 'يطلب رمز التحقق في الخاص.';
  const single = analyzeMessage(cue);
  const multiple = analyzeMessage(`${cue} `.repeat(120));
  assert.equal(multiple.score, single.score);
  assert.equal(multiple.indicators.length, single.indicators.length);
  assert.equal(multiple.matches.length, 80);
});

test('redacts common contact and secret values locally with conservative placeholders', () => {
  const raw = [
    'رابط https://portal.example/?session=fixture', 'نطاق portal.example/path', 'بريد inbox@portal.example',
    'رمز التحقق: ١٢٣٤٥٦', 'كلمة المرور: fictitious-secret', 'رقم ٠٠٠٠ ١٢٣ ٠٠٠٠',
    'حساب ZZ00 0000 0000 0000', 'كود التحقق ٠٠٠٠', 'بقية النص'
  ].join('؛ ');
  const result = redactForReview(raw);
  assert.equal(result.valid, true);
  assert.equal(result.replacements, 8);
  assert.doesNotMatch(result.text, /portal|fixture|inbox|١٢٣٤٥٦|fictitious|٠٠٠٠|ZZ00/);
  assert.match(result.text, /بقية النص/);
  assert.equal(redactForReview('س'.repeat(MAX_MESSAGE_LENGTH + 1)).text, '');
});

test('analyzes a browser script locally even with a URL in the message', () => {
  const calls = [];
  const unexpected = (...args) => { calls.push(args); throw new Error('unexpected network access'); };
  const browser = vm.createContext({ fetch: unexpected, navigator: { sendBeacon: unexpected }, open: unexpected });
  vm.runInContext(fs.readFileSync(require.resolve('../fraud-analyzer.js'), 'utf8'), browser);
  const result = vm.runInContext("FraudAnalyzer.analyzeMessage('التنبيه يذكر https://portal.example/?session=fixture')", browser);
  assert.deepEqual(calls, []);
  assert.equal(result.valid, true);
  assert.equal(result.indicators[0].id, 'link');
  assert.doesNotMatch(JSON.stringify(result), /portal\.example|fixture/);
});

test('ships a bounded, balanced synthetic corpus with unique independent annotations', () => {
  const allItems = items.concat(blindItems);
  assert.ok(allItems.length >= 100 && allItems.length <= 200);
  assert.equal(new Set(allItems.map(({ id }) => id)).size, allItems.length);
  assert.equal(new Set(allItems.map(({ text }) => text)).size, allItems.length);
  for (const item of allItems) {
    assert.ok(['development', 'heldout'].includes(item.split));
    assert.ok(['suspicious', 'benign'].includes(item.label));
    assert.match(item.text, /\p{Script=Arabic}/u);
    assert.match(item.rationale, /\p{Script=Arabic}/u);
    assert.doesNotMatch(item.text, /https?:|www\.|@|\p{Nd}/iu);
  }
  for (const samples of [items.filter((item) => item.split === 'development'), items.filter((item) => item.split === 'heldout'), blindItems]) {
    assert.ok(samples.length >= 40);
    assert.equal(samples.filter(({ label }) => label === 'suspicious').length, samples.length / 2);
  }
});

test('recognizes an indirect change to a financial beneficiary without an imperative', () => {
  const result = analyzeMessage('في الفاتورة صار المستفيد طرف ثالث غير مسجل.');
  assert.ok(result.indicators.some(({ id }) => id === 'beneficiary'));
  assert.ok(result.score >= 30);
  const ordinary = analyzeMessage('راجع تغيير المستفيد داخل التطبيق المعتاد.');
  assert.ok(ordinary.score < 30);
});

test('recognizes masked links and redacts them without turning them into navigation', () => {
  const input = 'نص تدريبي: hxxps://portal.example/a ثم portal [.] example.';
  const result = analyzeMessage(input);
  assert.ok(result.indicators.some(({ id }) => id === 'maskedLink'));
  assert.ok(result.matches.some(({ start, end }) => input.slice(start, end).includes('[.]')));
  const redacted = redactForReview(input);
  assert.doesNotMatch(redacted.text, /hxxps|portal/);
});


test('keeps the latest independent holdout separate and balanced', () => {
  const activeItems = items.concat(independentItems);
  const previouslySeen = new Set(items.concat(blindItems).map(({ text }) => text.normalize('NFKC').trim()));
  assert.equal(activeItems.length, 192);
  assert.equal(independentItems.length, 48);
  assert.equal(new Set(activeItems.map(({ id }) => id)).size, activeItems.length);
  assert.equal(independentItems.filter(({ label }) => label === 'suspicious').length, 24);
  for (const item of independentItems) {
    assert.ok(['suspicious', 'benign', 'ordinary'].includes(item.label));
    const normalized = item.text.normalize('NFKC').trim();
    assert.match(normalized, /\p{Script=Arabic}/u);
    assert.ok(!previouslySeen.has(normalized));
    previouslySeen.add(normalized);
    for (const { 0: domain } of normalized.matchAll(/(?:https?:\/\/|hxxps?:\/\/|www\.)([^\s)]+)/giu)) {
      assert.match(domain, /(?:\.test|\.example|example\.(?:org|net|com))(?=[\s/.!?،؛،]|$)/iu);
    }
  }
});
