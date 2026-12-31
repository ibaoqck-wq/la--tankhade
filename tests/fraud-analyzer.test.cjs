const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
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

test('dialect cues and indirect references to codes require sensitive context', () => {
  for (const message of [
    'دزّ لي كُود التحقق في الخاص هالحزّة.',
    'أديني الرقم اللي طلع لك عند الدخول في نموذجنا دحين.',
    'طرّش لي الأرقام اللي وصلتك لجهاز جديد هسّع.'
  ]) {
    const result = analyzeMessage(message);
    assert.ok(result.indicators.some(({ id }) => id === 'disclosureRequest'));
    assert.notEqual(result.level, 'low');
  }
  assert.equal(analyzeMessage('دزي لي صورة الحقيبة إذا صار عندك وقت.').level, 'low');
  assert.equal(analyzeMessage('لا تدز رمز التحقق. افتح التطبيق المعتاد بنفسك.').level, 'low');
});

test('explicit awareness quotes do not suppress link evidence or requests outside the quote', () => {
  const safe = 'مثال توعوي: «دز لي كود التحقق في الخاص». تواصل مع الجهة من قناتك المعتادة.';
  assert.equal(analyzeMessage(safe).score, 0);
  const mixed = 'مثال تدريبي: «لا تشارك أي رمز». بس ورنا كود التحقق في الخاص.';
  const result = analyzeMessage(mixed);
  assert.ok(result.indicators.some(({ id }) => id === 'credentials'));
  assert.ok(result.matches.some(({ start, end }) => mixed.slice(start, end) === 'كود التحقق'));
  const quoteWithLink = analyzeMessage('نموذج للتوعية: «اضغط على https://link.example».');
  assert.ok(quoteWithLink.indicators.some(({ id }) => id === 'link'));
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

test('keeps the strongest embedded link signal without returning or opening the address', () => {
  const input = 'راجع (https://handbook.example/docs). ثم الجزء الآخر https://id.example@portal.example/form?token=fixture-secret.';
  const result = analyzeMessage(input);
  assert.equal(result.level, 'high');
  assert.ok(result.score >= 60);
  assert.equal(result.indicators.filter(({ id }) => id === 'embeddedLinkHigh').length, 1);
  assert.ok(result.matches.some(({ start, end }) => input.slice(start, end).includes('@portal.example')));
  assert.doesNotMatch(JSON.stringify(result), /portal\.example|fixture-secret/);

  const mixed = analyzeMessage('هذا الشرح يذكر بوابة.example، ثم https://bіlling.example/confirm/profile.');
  assert.equal(mixed.level, 'medium');
  assert.ok(mixed.indicators.some(({ id }) => id === 'embeddedLinkCaution'));

  const ordinary = analyzeMessage('المادة التعليمية متاحة في https://[2001:db8::8].');
  assert.equal(ordinary.level, 'low');
  assert.equal(ordinary.indicators.some(({ id }) => id === 'embeddedLinkUnverified'), false);
});

test('abstains from judging a short address even when the surrounding text looks ordinary', () => {
  const input = 'هذه ملاحظة من مجموعة الدراسة؛ الرابط https://bit.ly/text-only-fixture.';
  const result = analyzeMessage(input);
  assert.equal(result.level, 'cannot-verify');
  assert.equal(result.score, null);
  assert.ok(result.indicators.some(({ id }) => id === 'embeddedLinkUnverified'));
  assert.doesNotMatch(JSON.stringify(result), /bit\.ly|text-only-fixture/);

  const withAlert = analyzeMessage(input + ' راجع https://school.example@portal.example.');
  assert.equal(withAlert.level, 'high');
  assert.ok(withAlert.indicators.some(({ id }) => id === 'embeddedLinkUnverified'));
  assert.ok(withAlert.indicators.some(({ id }) => id === 'embeddedLinkHigh'));
});

test('recognizes a family claim paired with a changed number and a nearby direct money request', () => {
  for (const message of [
    'يمّه معك ولدك، أكلمك من رقم جديد. حوّلي لي مبلغ.',
    'أنا أختك. هذا رقمي الجديد. أرسلي لي ٢٠٠ ريال.',
    'معك بنتك. غيّرت رقمي. سلفني.',
    'ملاحظة اختبارية. This is your daughter. This is my new number. Send me money.'
  ]) {
    const result = analyzeMessage(message);
    assert.ok(result.indicators.some(({ id }) => id === 'familyImpersonation'), message);
    assert.ok(['medium', 'high'].includes(result.level), message);
  }
});

test('the family rule does not flag 24 near-miss family, phone and financial contexts', () => {
  const benignControls = [
    'أنا ولدك. هذا رقمي الجديد، احفظه عندك لو سمحت.',
    'معك بنتك من شريحة ثانية، هذا موعد رجوعي للبيت.',
    'أنا أختك. رقمي تغير. وصلت فاتورة المدرسة أمس.',
    'معك أخوك. غيّرت رقمي. مبلغ الفاتورة يظهر في كشف الحساب.',
    'أنا أخوك. هذا رقمي الجديد. وصلني التحويل اللي سويناه أمس.',
    'معك ولدك من رقمي الجديد. الحوالة القديمة ظهرت في السجل.',
    'معك أبوك من شريحة ثانية. الدفعة انخصمت من حسابي أمس.',
    'أنا بنتك. بدلت رقمي. إيصال السداد موجود في تطبيق البنك المعتاد.',
    'أنا خالتك. من رقمي الجديد. هذا المبلغ من حساب مشوار الأسبوع الماضي.',
    'معك خالك. غيّرت رقمي. لا تحول لي أي مبلغ.',
    'أنا أخوك. هذا رقمي الجديد. مو لازم تحول لي مبلغ.',
    'أنا أختك. رقمي تغيّر. لا ترسلي فلوس.',
    'معك أمك. هذا رقمي الجديد. بدون أي حوالة أو رسوم.',
    'معك أبوك. هذا رقمي الجديد. لا داعي أن ترسل لي مبلغ.',
    'أنا بنتك. هذا رقمي الجديد. ما يحتاج تحولين لي مبلغ.',
    'أنا ولدك. هذا رقمي الجديد. التحويل اللي قبل وصل وما يحتاج تحولين.',
    'أنا أختك. التحويل السابق في التطبيق الرسمي ورقمي مثل ما هو.',
    'أنا أبوك. حول لي مبلغ من بطاقة العيد بعد ما ترجع. بتلقاني في البيت.',
    'هذا رقمي الجديد. ما سبق تعاملنا، ولا يلزم أي دفع.',
    'رقم الطلب الجديد ظاهر في التطبيق. التحويل السابق مكتمل.',
    'ولد عمي غيّر رقمه. سجلنا المبلغ القديم في كشف حسابه.',
    'شرح توعوي عن رسالة من رقم جديد تطلب تحويل المال. تحقّق من الرقم المحفوظ.',
    'مثال توعوي: «معك بنتك من رقم جديد، حوّل لي مبلغ». اتصل بالرقم المحفوظ.',
    'ملاحظة من الأسرة. This is your sister. This is my new number. Do not send me money.'
  ];
  assert.equal(benignControls.length, 24);
  assert.equal(new Set(benignControls).size, 24);
  let alerts = 0;
  for (const message of benignControls) {
    const result = analyzeMessage(message);
    assert.ok(!result.indicators.some(({ id }) => id === 'familyImpersonation'), message);
    if (['medium', 'high'].includes(result.level)) alerts += 1;
  }
  // The published engine flags two controls through its existing payment rules.
  assert.ok(alerts <= 2, 'The candidate increased false warnings on these development controls');
});

test('interprets indirect requests across adjacent clauses and preserves grounding in the original', () => {
  const text = 'أرفق النموذج https://review.example/assessment. تعبئة معلومات الدخول في الصفحة قبل اعتماد المعاملة.';
  const result = analyzeMessage(text);
  assert.ok(result.indicators.some(({ id }) => id === 'sensitiveRoute'));
  assert.ok(result.matches.some(({ start, end }) => text.slice(start, end) === 'معلومات الدخول'));
  const normal = analyzeMessage('افتح التطبيق الذي فتحته بنفسك. أدخل رمز الدخول من شاشة حسابك.');
  assert.equal(normal.level, 'low');
});

test('pairs a non-standard transfer with a request and an alternative channel', () => {
  const result = analyzeMessage('خيار التسوية متاح في سجل الطلب. يبغون تحوّلون عربون لحساب شخصي بعيد عن المنصة.');
  assert.ok(result.indicators.some(({ id }) => ['beneficiary', 'payment'].includes(id)));
  assert.ok(result.score >= 25);
  assert.equal(analyzeMessage('الاستلام من فرع المركز. ما عليكم رسوم إضافية.').level, 'low');
});

test('requires stronger evidence near a QR reference and redacts written separators', () => {
  assert.equal(analyzeMessage('رمز الاستجابة السريعة يفتح دليل المركز التعليمي.').level, 'low');
  const result = analyzeMessage('مسح رمز المربع شرط، وفي النموذج مطالبة بمعلومات البطاقة.');
  assert.ok(result.indicators.some(({ id }) => id === 'qrDestination'));
  const masked = redactForReview('يوضح الدليل المثال portal [نقـطة] example فقط.');
  assert.doesNotMatch(masked.text, /portal|example/);
});

test('finds stated requests and causes across sentence boundaries at inert bare web addresses', () => {
  const input = 'مضمون البلاغ التعليمي يشير إلى نموذج review.example.test. المنسق يطلب تمرير نسخة من هوية المسافر قبل التأكيد.';
  const result = analyzeMessage(input);
  assert.ok(result.indicators.some(({ id }) => id === 'disclosureRequest'));
  assert.ok(result.matches.some(({ start, end }) => input.slice(start, end) === 'review.example.test'));
  assert.doesNotMatch(redactForReview(input).text, /review\.example\.test/);
  assert.equal(analyzeMessage('review.example.test مذكور في دليل الورشة لتوضيح اسم المضيف.').level, 'low');
});

test('distinguishes instructions to authorize an unknown device from protective advice', () => {
  const unknown = analyzeMessage('وصف الحالة يبين أنه يلزم الموافقة على الجهاز الجديد قبل فتح تفاصيل بلاغ الدخول.');
  assert.ok(unknown.indicators.some(({ id }) => id === 'approvalRequest'));
  const protective = analyzeMessage('وصل تنبيه الدخول الذي بدأته بنفسك. لا توافق إذا لم تبدأ الطلب.');
  assert.equal(protective.level, 'low');
  assert.equal(analyzeMessage('تقرير تدريبي يوضح أن مشاركة الشاشة يمكن أن تكون خطرة في حال الاتصال برقم مجهول.').level, 'low');
});

test('distinguishes a return requested before confirmation from waiting for the payment record', () => {
  const earlyReturn = analyzeMessage('صورة التحويل غير المتاحة في السجل رافقها طلب ترجيع الجزء الزائد قبل قيد العملية في الحساب.');
  assert.ok(earlyReturn.indicators.some(({ id }) => id === 'receiptConflict'));
  assert.equal(analyzeMessage('تُراجع الفروقات بعد ظهور القيد في كشف الحساب الرسمي.').level, 'low');
});

test('keeps the previous independent holdout separate and balanced', () => {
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

test('keeps the sealed blind evaluation fixture balanced and reproducible', () => {
  const sealed = fs.readFileSync(require.resolve('../data/fraud-blind-v3.json'));
  assert.equal(createHash('sha256').update(sealed).digest('hex'), '2ccf8c7a849fb397f386d06231752267b5b25bd8945e36d4b50e4b6a6c2e3a98');
  const { cases } = JSON.parse(sealed);
  assert.equal(cases.length, 80);
  assert.equal(new Set(cases.map(({ id }) => id)).size, 80);
  assert.equal(cases.filter(({ label }) => label === 'fraud').length, 40);
  assert.equal(cases.filter(({ label }) => label === 'legitimate').length, 40);
});
