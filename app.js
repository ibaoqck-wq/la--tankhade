const OFFICIAL_HOTLINE = '+966118136644';
const OFFICIAL_WA_BASE = 'https://wa.me/966118136644';
const LEGACY_STORAGE_KEY = 'la_tankhade_anon_records_v1';
const LOCAL_STORAGE_KEY = 'la_tankhade_anon_records_v2';
const MAX_LOCAL_RECORDS = 250;
const MAX_STORED_RECORDS_LENGTH = 250_000;
const MAX_MESSAGE_LENGTH = document.getElementById('messageInput').maxLength;
const SCORE_FIELDS = ['pre_score', 'post_score', 'retention_score', 'challenge_score'];

let impactChart = null;
let latestMetrics = null;
let chartLoading = false;
let metricsGeneration = 0;
let linkGeneration = 0;
let messageGeneration = 0;
let localAnalyzerScript;
let cancelMessageWorker;
let cancelResultReading;
let roundIdx = 0;
let score = 0;
let activeScenarios = [];
let challengeGeneration = 0;
let challengeResetTimer;
let challengeSaving = false;

const scenarioPool = {
  mixed: [
    {
      sender: 'المرسل: إشعار شحن',
      text: 'تعذّر تسليم شحنتك لأن العنوان غير مكتمل. سدّد رسومًا عبر الرابط الخارجي خلال 30 دقيقة لتجنّب إرجاعها.',
      isScam: true,
      explanation: 'يستغل المرسل انتظار الشحنة ويطلب دفع رسوم عبر رابط خارجي خلال مهلة قصيرة.'
    },
    {
      sender: 'المرسل: إشعار توعوي',
      text: 'تذكير بحضور جلسة توعوية حول حماية الحسابات الرقمية والانتباه للروابط المجهولة.',
      isScam: false,
      explanation: 'إشعار توعوي مباشر لا يطلب بيانات سرية أو روابط مشبوهة.'
    },
    {
      sender: 'المرسل: تحديث بيانات',
      text: 'تنبيه عاجل: سيتوقف حسابك البنكي خلال ساعة ما لم تحدّث بياناتك وتُدخل رمز التحقق.',
      isScam: true,
      explanation: 'ينتحل المرسل صفة البنك ويستعجلك لتحديث بياناتك وإرسال رمز التحقق.'
    },
    {
      sender: 'المرسل: عروض واستثمار',
      text: 'عرض استثماري ووظيفة فورية بعائد مرتفع. أرسل بياناتك ورمز التحقق سريعًا لتأكيد القبول.',
      isScam: true,
      explanation: 'الوعود المبالغ فيها بعائد مرتفع، مع طلب بياناتك ورمز التحقق، مؤشرات احتيال.'
    },
    {
      sender: 'المرسل: متابعة إدارية',
      text: 'اعتُمد طلبك. يمكنك متابعة تفاصيله من حسابك دون استخدام أي رمز إضافي.',
      isScam: false,
      explanation: 'إشعار متابعة واضح دون ضغط زمني أو طلب بيانات حساسة.'
    }
  ],
  'scam-focus': [
    {
      sender: 'المرسل: توصيل طرد',
      text: 'سدّد رسوم التوصيل فورًا عبر الرابط كي لا نعيد الشحنة إلى المرسل.',
      isScam: true,
      explanation: 'انتبه عندما تطلب منك رسالة شحن دفع رسوم على عجل عبر رابط.'
    },
    {
      sender: 'المرسل: تنبيه حساب',
      text: 'رصدنا تسجيل دخول غير معتاد. حدّث بياناتك وأرسل رمز التحقق الآن.',
      isScam: true,
      explanation: 'لا تشارك رمز التحقق أو بيانات الحساب. تفقّد حسابك عبر التطبيق الرسمي أو اتصل بالبنك.'
    },
    {
      sender: 'المرسل: جوائز وعروض',
      text: 'مبروك! اخترناك لعرض خاص وجائزة مالية. أدخل بياناتك خلال 15 دقيقة لاستلامها.',
      isScam: true,
      explanation: 'يستغل المرسل وعد الجائزة والمهلة القصيرة لدفعك إلى مشاركة معلوماتك.'
    }
  ],
  'official-focus': [
    {
      sender: 'المرسل: مبادرة توعوية',
      text: 'دعوة لحضور لقاء توعوي حول الوقاية من الاحتيال الإلكتروني والروابط الزائفة.',
      isScam: false,
      explanation: 'تدعو الرسالة إلى لقاء توعوي دون طلب بيانات أو إرفاق رابط.'
    },
    {
      sender: 'المرسل: مركز التدريب',
      text: 'سُجّلت مشاركتك في البرنامج التوعوي. يمكنك متابعة الأنشطة مع المنسّق.',
      isScam: false,
      explanation: 'إشعار متابعة عادي لا يستدعي أي إجراء مالي أو أمني عاجل.'
    }
  ]
};

function textElement(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function resultMessage(box, label, message) {
  box.replaceChildren(textElement('strong', label), ` ${message}`);
}

const RISK_STATES = {
  high: {
    label: 'اشتباه مرتفع',
    symbol: '!',
    advice: 'رصد الفحص مؤشرات تستدعي الحذر. لا تفتح الرابط ولا تشارك بياناتك.'
  },
  medium: {
    label: 'يحتاج إلى تحقق',
    symbol: '؟',
    advice: 'تحقّق من الرسالة أو الرابط عبر القناة الرسمية للجهة.'
  },
  low: {
    label: 'لم نجد مؤشرات كافية',
    symbol: '◌',
    advice: 'لم نجد مؤشرات كافية على الاحتيال، لكن هذه النتيجة لا تعني أن الرسالة آمنة. تحقّق من المصدر قبل المتابعة.'
  },
  'cannot-verify': {
    label: 'تعذّر التحقق',
    symbol: '؟',
    advice: 'لم يتمكن الفحص من معرفة وجهة أحد الروابط. اطلب من المرسل العنوان الكامل، أو افتح الخدمة من التطبيق أو الموقع المعتاد.'
  }
};

const riskClasses = { high: 'risk-high', medium: 'risk-med', low: 'risk-low', 'cannot-verify': 'risk-unverified' };

function makeRiskBadge(state, band, tag = 'span') {
  const badge = textElement(tag, '', riskClasses[band] ? `badge-risk ${riskClasses[band]}` : 'badge-risk');
  badge.dataset.spokenLabel = state.label;
  const icon = textElement('span', state.symbol, 'risk-symbol');
  icon.setAttribute('aria-hidden', 'true');
  badge.append(icon, state.label);
  return badge;
}

function renderRisk(box, score, band) {
  const state = RISK_STATES[band];
  const badge = makeRiskBadge(state, band);
  const level = riskClasses[band];
  if (band === 'low' || band === 'cannot-verify' || !Number.isFinite(score)) {
    box.replaceChildren(badge, textElement('p', state.advice, 'risk-advice'));
    return `${state.label}. ${state.advice}`;
  }

  const summary = `درجة الاشتباه الإرشادية ${score} من 100. يبقى احتمال الاحتيال غير معلوم.`;
  const meter = document.createElement('progress');
  meter.className = `meter-bar ${level}`;
  meter.max = 100;
  meter.value = score;
  meter.setAttribute('aria-label', summary);
  const advice = band === 'high'
    ? 'توقّف وتحقّق من الطلب عبر قناة تعرفها. لا تشارك كلمة المرور أو رمز التحقق.'
    : state.advice;
  box.replaceChildren(badge, textElement('p', advice, 'risk-advice'),
    textElement('div', summary, 'risk-summary'), meter);
  return `${state.label}. ${advice}`;
}

function resultActions(box, summary, resetId, inputId) {
  const actions = textElement('div', '', 'result-actions');
  const listen = textElement('button', 'اسمع النتيجة', 'btn btn-outline btn-sm');
  const stop = textElement('button', 'أوقف القراءة', 'btn btn-outline btn-sm');
  const reset = textElement('button', 'افحص من جديد', 'btn btn-outline btn-sm');
  const help = textElement('a', 'خطوات التحقق', 'btn btn-outline btn-sm');
  const status = textElement('p', '', 'scan-status');
  const voice = window.speechSynthesis;
  status.setAttribute('role', 'status');
  help.href = '#what-to-do';
  const official = textElement('a', 'خدمة «تحقق» الرسمية', 'btn btn-outline btn-sm');
  official.href = 'https://nca.gov.sa/ar/cyber-awareness/awareness-campaigns/tahqaq/';
  official.target = '_blank';
  official.rel = 'noopener noreferrer';
  for (const control of [listen, stop, reset]) control.type = 'button';
  stop.hidden = true;
  let reading;

  function finishReading(message) {
    clearTimeout(reading?.timer);
    reading = undefined;
    if (cancelResultReading === cancelReading) cancelResultReading = undefined;
    stop.hidden = true;
    status.textContent = message;
  }

  function cancelReading() {
    finishReading('توقفت القراءة.');
    voice?.cancel();
  }

  listen.addEventListener('click', () => {
    cancelResultReading?.();
    const attempt = {};
    reading = attempt;
    cancelResultReading = cancelReading;
    status.textContent = 'بانتظار بدء القراءة…';
    stop.hidden = false;
    attempt.timer = setTimeout(() => {
      if (reading !== attempt) return;
      finishReading('لم تبدأ القراءة. يمكنك قراءة النتيجة المكتوبة.');
      voice?.cancel();
    }, 4000);
    const queued = speakArabicText(summary, true, {
      onstart: () => {
        if (reading !== attempt) return;
        clearTimeout(attempt.timer);
        status.textContent = 'تُقرأ النتيجة بصوت محلي.';
      },
      onend: () => {
        if (reading === attempt) finishReading('انتهت قراءة النتيجة.');
      },
      onerror: () => {
        if (reading === attempt) finishReading('تعذّرت قراءة النتيجة. يمكنك قراءة النص.');
      }
    });
    if (!queued) finishReading('تعذّرت القراءة. تحتاج هذه الميزة إلى صوت عربي محلي.');
  });
  stop.addEventListener('click', () => {
    cancelReading();
    listen.focus();
  });
  reset.addEventListener('click', () => {
    cancelResultReading?.();
    document.getElementById(resetId)?.click();
    document.getElementById(inputId)?.focus();
  });
  actions.append(listen, stop, reset, help, official);
  box.append(actions, status);
}

function renderReasons(points) {
  const list = document.createElement('ul');
  list.className = 'reasons-list';
  list.append(...points.map((point) => textElement('li', point)));
  return list;
}

function verificationNote() {
  const note = textElement('p', 'تحقّق من الجهة الرسمية أو البنك أو خدمة «تحقق» عبر واتساب على الرقم ', 'result-note');
  const number = textElement('strong', OFFICIAL_HOTLINE);
  number.dir = 'ltr';
  note.append(number, '. النتيجة إرشادية.');
  return note;
}

function isSeniorActive() {
  return document.body.classList.contains('senior-mode') ||
    document.documentElement.classList.contains('senior-experience');
}

function toggleSeniorMode() {
  document.body.classList.toggle('senior-mode');
  const active = isSeniorActive();
  const btn = document.getElementById('seniorToggle');
  if (btn) {
    btn.textContent = active ? '✅ وضع كبار السن مفعّل' : '👴 وضع كبار السن';
    btn.setAttribute('aria-pressed', String(active));
  }
}

function copyHotlineNumber() {
  const statusEl = document.getElementById('copyStatus');
  if (!statusEl) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(OFFICIAL_HOTLINE)
      .then(() => {
        statusEl.textContent = `نُسخ رقم خدمة «تحقق»: ${OFFICIAL_HOTLINE}`;
      })
      .catch(() => {
        statusEl.textContent = `رقم خدمة «تحقق»: ${OFFICIAL_HOTLINE}`;
      });
  } else {
    statusEl.textContent = `رقم خدمة «تحقق»: ${OFFICIAL_HOTLINE}`;
  }
}

function buildWhatsAppUrl(origin) {
  const message = `تحقّق من الموقع الآتي: ${origin}`;
  return `${OFFICIAL_WA_BASE}?text=${encodeURIComponent(message)}`;
}

function linkScope(assessment) {
  const list = assessment.layers.snapshot;
  const snapshot = {
    'not-checked': 'لم تُفعّل قائمة مؤشرات التهديد.',
    unavailable: 'تعذّر فحص قائمة مؤشرات التهديد.',
    stale: 'انتهت صلاحية قائمة مؤشرات التهديد.',
    miss: 'لم يظهر تطابق في قائمة المؤشرات المتاحة.',
    match: 'ظهر تطابق دقيق في قائمة مؤشرات التهديد.'
  }[list.status];
  const source = list.generatedAt && list.source
    ? `مصدر القائمة ${list.source}. تاريخ إعدادها ${list.generatedAt.slice(0, 10)}.` : '';
  const external = {
    'not-checked': 'لم تُفحص السمعة الخارجية.',
    unavailable: 'تعذّر فحص السمعة الخارجية.',
    stale: 'انتهت صلاحية نتيجة السمعة الخارجية.',
    miss: 'لم يظهر تطابق في فحص السمعة الخارجية.',
    match: 'أكد مصدر السمعة تطابقاً مع مؤشر تهديد.',
    alert: 'سجّل مصدر السمعة قرينة تحتاج إلى تحقق.'
  }[assessment.layers.external.status];
  const destination = {
    reachable: 'تتوفر معلومات عن إمكانية الوصول إلى الموقع.',
    unreachable: 'تعذّر الوصول إلى الموقع.',
    blocked: 'تعذّر التحقق من الوجهة ضمن حدود الفحص.',
    unavailable: 'لا تتوفر نتيجة عن الوصول إلى الموقع.',
    stale: 'انتهت صلاحية نتيجة الوصول إلى الموقع.'
  }[assessment.layers.destination?.status] || 'لم يُتحقق من الوصول إلى الموقع.';
  const content = {
    alert: 'رُصد مؤشر في محتوى الصفحة.',
    'no-alert': 'لم يظهر مؤشر في الجزء الذي فُحص من الصفحة.',
    unassessable: 'تعذّر فحص محتوى الصفحة.',
    unavailable: 'لا تتوفر نتيجة عن محتوى الصفحة.',
    stale: 'انتهت صلاحية نتيجة فحص المحتوى.'
  }[assessment.layers.content?.status] || 'لم يُفحص محتوى الصفحة.';
  return ['تحليل بنية الرابط على جهازك.', snapshot, source, external, destination, content].filter(Boolean).join(' ');
}
const linkPrecaution = 'لا تُدخل كلمة المرور أو رمز التحقق عبر رابط جاءك في رسالة. افتح الموقع أو التطبيق من قناتك المعتادة.';

const linkIdentityStatus = {
  exact: 'يطابق اسم نطاق الموقع اسم نطاق رسميًا مدرجًا في السجل.',
  'scoped-subdomain': 'يقع هذا النطاق الفرعي ضمن نطاق رسمي موثّق في السجل.',
  'unlisted-subdomain': 'هذا نطاق فرعي غير موثّق في السجل.',
  embedded: 'يظهر اسم الجهة في الرابط، لكن النطاق الفعلي مختلف.',
  homograph: 'يستخدم اسم النطاق حروفًا تشبه اسم الجهة، لكنه يختلف عن نطاقها الرسمي.',
  'near-match': 'يشبه اسم النطاق اسم الجهة، لكنه يختلف عن نطاقها الرسمي.'
};

function linkDomainLine(label, value) {
  const line = textElement('div', label, 'link-host');
  const isolated = textElement('bdi', value);
  isolated.dir = 'ltr';
  line.append(isolated);
  return line;
}

function renderLinkIdentity(result) {
  const details = textElement('div', '', 'link-identity');
  details.append(linkDomainLine('النطاق القابل للتسجيل ', result.registrableDomain || 'غير متاح'));
  const identity = result.identity;
  const status = identity && Object.hasOwn(linkIdentityStatus, identity.status)
    ? linkIdentityStatus[identity.status] : '';
  if (!status || !identity.authorityName || !identity.referenceHost) return details;

  details.append(textElement('div', `الجهة التي يوحي بها الرابط: ${identity.authorityName}`, 'link-host'),
    linkDomainLine('اسم النطاق الرسمي المدرج ', identity.referenceHost), textElement('p', status, 'link-host'));
  if (identity.verifiedOn) {
    const reviewLine = textElement('div', 'آخر مراجعة للمرجع ', 'link-host');
    const date = textElement('time', identity.verifiedOn);
    date.dateTime = identity.verifiedOn;
    date.dir = 'ltr';
    reviewLine.append(date);
    details.append(reviewLine);
  }
  return details;
}

function renderLinkVerdict(box, result, assessment) {
  const { verdict } = assessment;
  const band = verdict === 'known-threat' || result.riskLevel === 'high' ? 'high'
    : verdict === 'suspicious' ? 'medium' : result.riskLevel;
  const state = verdict === 'known-threat' ? {
    ...RISK_STATES.high,
    label: 'تهديد معروف',
    advice: 'وجد الفاحص تطابقاً دقيقاً مع مؤشر تهديد. لا تفتح الرابط ولا تشارك بياناتك.'
  } : verdict === 'unknown' ? {
    label: 'لا تظهر مؤشرات واضحة',
    symbol: '؟',
    advice: 'لم نجد مؤشرات كافية على الاحتيال، لكن هذه النتيجة لا تعني أن الرابط آمن. لا تتوفر أدلة كافية للحكم، وقد يفوّت الفحص حالات احتيال. تحقّق من المرسل والوجهة عبر قناة تعرفها.'
  } : verdict === 'cannot-verify' ? RISK_STATES['cannot-verify'] : RISK_STATES[band];
  const identity = renderLinkIdentity(result);
  const identitySpeech = [...identity.children].map((line) => line.textContent.trim().replace(/\.$/, '')).join('. ');
  const scope = linkScope(assessment);
  const summary = textElement('div', scope, 'risk-summary');
  summary.dataset.spokenLabel = `${identitySpeech}. ${scope}`.replace(/\.$/, '');
  const displayBand = verdict === 'cannot-verify' ? 'cannot-verify' : band;
  box.replaceChildren(makeRiskBadge(state, displayBand, 'h3'), textElement('p', state.advice, 'risk-advice'),
    identity, summary, textElement('p', linkPrecaution, 'result-note'));
  return `${state.label}. ${state.advice} ${identitySpeech}. ${scope} ${linkPrecaution}`;
}

function handleUrlAnalysis(share = false) {
  cancelResultReading?.();
  const input = document.getElementById('urlInput');
  const box = document.getElementById('linkResult');
  const url = input.value;
  const generation = ++linkGeneration;
  const result = LinkScanner.inspectUrl(url);
  box.setAttribute('data-checked', '');

  document.getElementById('metaProto').textContent = result.valid ? result.protocol : '—';
  document.getElementById('metaHost').textContent = result.valid ? result.hostname : '—';
  document.getElementById('metaParams').textContent = result.valid ? String(result.paramCount) : '—';
  renderUrlResult(box, result, LinkIntelligence.combineEvidence(result), share);

  const localSnapshot = typeof LinkThreatSnapshot === 'undefined' ? null : LinkThreatSnapshot;
  if (!result.valid || share || !localSnapshot?.enabled) return;
  const summary = box.querySelector('.risk-summary');
  const pending = textElement('p', 'يجري التحقق من قائمة المؤشرات المحلية…', 'result-note');
  summary?.after(pending);
  const settle = (snapshot) => {
    if (generation !== linkGeneration || input.value !== url) return;
    const detailsOpen = Boolean(box.querySelector('details[open]'));
    const focused = box.contains(document.activeElement);
    cancelResultReading?.();
    renderUrlResult(box, result, LinkIntelligence.combineEvidence(result, {url, snapshot}), false);
    const details = box.querySelector('details');
    if (details && detailsOpen) details.open = true;
    if (focused) {
      const heading = box.querySelector('h3');
      heading.tabIndex = -1;
      heading.focus({preventScroll: true});
    }
  };
  void localSnapshot.lookup(url).then(settle, () => settle({kind: 'snapshot', status: 'unavailable'}));
}

function renderUrlResult(box, result, assessment, share) {
  if (assessment.verdict === 'unassessable') {
    const label = textElement('h3', 'تعذّر التقييم', 'badge-risk');
    label.dataset.spokenLabel = label.textContent;
    box.replaceChildren(label, textElement('p', result.findings[0], 'risk-advice'),
      textElement('p', linkScope(assessment), 'risk-summary'), textElement('p', linkPrecaution, 'result-note'));
    resultActions(box, `تعذّر تقييم الرابط. ${result.findings[0]} ${linkPrecaution}`, 'clearLinkBtn', 'urlInput');
    return;
  }

  const spokenResult = renderLinkVerdict(box, result, assessment);

  const hostLine = linkDomainLine('اسم نطاق الموقع ', result.hostname);
  const details = document.createElement('details');
  details.className = 'risk-disclosure';
  details.append(textElement('summary', 'عرض أسباب النتيجة واسم نطاق الموقع'), hostLine);
  if (result.identity?.source) details.append(linkDomainLine('مصدر التوثيق ', result.identity.source));
  details.append(renderReasons([...result.findings, ...result.notes]), verificationNote());
  if (result.findings[0]) {
    box.append(textElement('p', result.findings[0], 'result-note'));
  }
  box.append(details);
  const spokenReason = result.findings[0] || '';
  resultActions(box, `${spokenResult} ${spokenReason}`, 'clearLinkBtn', 'urlInput');

  if (!result.shareableUrl) {
    if (share) box.append(textElement('p', 'المشاركة متاحة لنطاقات المواقع العامة.', 'result-note'));
    return;
  }

  const waUrl = buildWhatsAppUrl(result.shareableUrl);
  const controls = document.createElement('div');
  controls.className = 'controls-row controls-flush result-controls';
  const chat = textElement('a', '💬 مشاركة النطاق مع خدمة «تحقق»', 'btn btn-primary btn-sm');
  chat.href = waUrl;
  chat.target = '_blank';
  chat.rel = 'noopener noreferrer';
  controls.append(chat);
  details.append(controls);
  if (share) window.open(waUrl, '_blank', 'noopener,noreferrer');
}

function renderHighlightedText(text, matches) {
  const preview = textElement('div', '', 'highlighted-preview');
  let cursor = 0;

  for (const { start, end } of matches) {
    preview.append(text.slice(cursor, start), textElement('mark', text.slice(start, end), 'flag-hit'));
    cursor = end;
  }
  preview.append(text.slice(cursor));
  return preview;
}

function analyzeInWorker(text) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('analysis-worker.js?v=35');
    const finish = (callback, value) => {
      clearTimeout(timer);
      if (cancelMessageWorker === cancel) cancelMessageWorker = undefined;
      worker.terminate();
      callback(value);
    };
    const cancel = () => finish(reject, new Error('Local analysis cancelled'));
    const timer = setTimeout(() => finish(reject, new Error('Local analysis timed out')), 5_000);
    worker.addEventListener('message', (event) => finish(resolve, event.data), {once: true});
    worker.addEventListener('error', (event) => {
      event.preventDefault();
      finish(reject, new Error('Local worker unavailable'));
    }, {once: true});
    cancelMessageWorker = cancel;
    worker.postMessage(text);
  });
}

function loadLocalAnalyzer() {
  if (typeof FraudAnalyzer !== 'undefined') return Promise.resolve();
  if (!localAnalyzerScript) {
    localAnalyzerScript = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'fraud-analyzer.js?v=35';
      let settled = false;
      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          script.remove();
          localAnalyzerScript = undefined;
          reject(error);
        } else {
          resolve();
        }
      }
      const timer = setTimeout(() => finish(new Error('Local analyzer timed out')), 5_000);
      script.addEventListener('load', () => finish(), {once: true});
      script.addEventListener('error', () => finish(new Error('Local analyzer unavailable')), {once: true});
      document.head.append(script);
    });
  }
  return localAnalyzerScript;
}

async function analyzeMessageDynamically() {
  cancelResultReading?.();
  const text = document.getElementById('messageInput').value;
  const box = document.getElementById('msgResult');
  const button = document.getElementById('analyzeMsgBtn');
  const generation = ++messageGeneration;
  box.removeAttribute('data-checked');
  resultMessage(box, 'جارٍ التحليل', 'يجري فحص الرسالة على جهازك.');
  button.disabled = true;

  let result;
  try {
    try {
      result = await analyzeInWorker(text);
    } catch (_) {
      if (generation !== messageGeneration) return;
      await loadLocalAnalyzer();
      if (generation !== messageGeneration) return;
      result = FraudAnalyzer.analyzeMessage(text);
    }
  } catch (_) {
    result = {valid: false, error: 'تعذّر تحميل فاحص الرسائل. تحقّق من اتصالك ثم أعد المحاولة.'};
  } finally {
    if (generation === messageGeneration) button.disabled = false;
  }
  if (generation !== messageGeneration) return;

  box.setAttribute('data-checked', '');
  if (!result.valid) {
    resultMessage(box, 'تعذّر التقييم', result.error);
    resultActions(box, `تعذّر تقييم الرسالة. ${result.error}`, 'clearMsgBtn', 'messageInput');
    return;
  }

  const reasons = result.indicators.map(({ label, explanation }) => `${label}. ${explanation}`);
  if (!reasons.length) reasons.push('لم يرصد الفحص مؤشرات واضحة في الرسالة. تحقّق من مصدرها قبل التصرّف.');
  const spokenResult = renderRisk(box, result.score, result.level);

  const details = textElement('details', '', 'risk-disclosure');
  details.append(textElement('summary', 'عرض أسباب النتيجة'), renderReasons(reasons), verificationNote());
  if (result.indicators.length) {
    box.append(textElement('p', result.indicators[0].label, 'result-note'));
  }
  box.append(renderHighlightedText(text.slice(0, MAX_MESSAGE_LENGTH), result.matches), details);
  resultActions(box, spokenResult, 'clearMsgBtn', 'messageInput');
}

function speakArabicText(text, localOnly = false, events = {}) {
  const clean = text.trim();
  if (!clean || clean.length > MAX_MESSAGE_LENGTH || !('speechSynthesis' in window)) return false;

  const voice = localOnly
    ? window.speechSynthesis.getVoices().find((item) => item.localService && /^ar(?:-|_|$)/i.test(item.lang))
    : undefined;
  if (localOnly && !voice) return false;

  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    if (voice) utter.voice = voice;
    utter.lang = voice ? voice.lang : 'ar-SA';
    utter.rate = 0.95;
    Object.assign(utter, events);
    window.speechSynthesis.speak(utter);
    return true;
  } catch (_) {
    return false;
  }
}

function loadScenarioSet(mode) {
  challengeGeneration += 1;
  clearTimeout(challengeResetTimer);
  setChallengeSaving(false);
  activeScenarios = Object.hasOwn(scenarioPool, mode) ? scenarioPool[mode] : scenarioPool.mixed;
  roundIdx = 0;
  score = 0;
  renderScenario();
  document.getElementById('gameFeedback').textContent = 'هل تظهر علامة اشتباه في هذا الموقف؟ اختر إجابتك.';
}

function renderScenario() {
  const s = activeScenarios[roundIdx];
  document.getElementById('roundLabel').textContent = `الجولة ${roundIdx + 1} من ${activeScenarios.length}`;
  document.getElementById('scoreLabel').textContent = `النقاط: ${score}`;
  document.getElementById('scenarioSender').textContent = s.sender;
  document.getElementById('scenarioText').textContent = s.text;
}

function normalizeAssessment(record) {
  if (!record || typeof record !== 'object') return null;
  const normalized = {};
  for (const field of SCORE_FIELDS) {
    const value = record[field];
    if (!Number.isInteger(value) || value < 0 || value > 100) return null;
    normalized[field] = value;
  }
  if (![0, 1, false, true].includes(record.senior_mode)) return null;
  normalized.senior_mode = Number(record.senior_mode);
  return normalized;
}

function getLocalRecords(key) {
  const raw = localStorage.getItem(key);
  if (raw === null) return [];
  if (raw.length > MAX_STORED_RECORDS_LENGTH) throw new Error('تعذّرت قراءة المحاولات المحفوظة.');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('تعذّرت قراءة المحاولات المحفوظة.');
  return parsed.slice(-MAX_LOCAL_RECORDS).map(normalizeAssessment).filter(Boolean);
}

function computeMetricsFromRecords(records) {
  const total = records.length;
  if (!total) {
    return { total_participants: 0, avg_pre: 0, avg_post: 0, avg_retention: 0, avg_challenge: 0, relative_gain: 0 };
  }
  const avg = (key) => Math.round((records.reduce((acc, r) => acc + r[key], 0) / total) * 10) / 10;
  const avg_pre = avg('pre_score');
  const avg_post = avg('post_score');
  const relative_gain = avg_pre > 0 ? Math.round(((avg_post - avg_pre) / avg_pre) * 1000) / 10 : 0;
  return {
    total_participants: total,
    avg_pre,
    avg_post,
    avg_retention: avg('retention_score'),
    avg_challenge: avg('challenge_score'),
    relative_gain
  };
}

function applyMetricsToUI(m) {
  latestMetrics = m;
  document.getElementById('statParticipants').textContent = m.total_participants;
  document.getElementById('statPreScore').textContent = `${m.avg_pre}%`;
  document.getElementById('statPostScore').textContent = `${m.avg_post}%`;
  document.getElementById('statRetentionScore').textContent = `${m.avg_retention}%`;

  if (impactChart) {
    impactChart.data.datasets[0].data = [m.avg_pre, m.avg_post, m.avg_retention, m.avg_challenge];
    impactChart.update();
  }
}

function hasAssessmentApi() {
  return Boolean(document.querySelector('meta[name="assessment-api"][content="enabled"]'));
}

function showTrainingMetricsArchive(metrics) {
  const archive = document.getElementById('trainingMetricsArchive');
  const values = document.getElementById('trainingMetricsArchiveValues');
  if (!archive || !values) return;
  archive.hidden = !metrics?.total_participants;
  const labels = {
    avg_pre: 'المتوسط القبلي',
    avg_post: 'المتوسط البعدي',
    avg_retention: 'متوسط المراجعة',
    avg_challenge: 'متوسط التحدي'
  };
  const measured = Object.entries(labels)
    .filter(([key]) => Number.isFinite(metrics?.[key]))
    .map(([key, label]) => `${label} ${metrics[key]}%`);
  values.textContent = archive.hidden ? '' :
    [`عدد السجلات القديمة ${metrics.total_participants}.`, measured.length ? measured.join('، ') + '.' : '',
      'قد تشمل هذه السجلات أمثلة توضيحية. تُعرض منفصلة عن المحاولات المسجّلة في اللوحة.'].filter(Boolean).join(' ');
}

function showTrainingMetrics(metrics, source) {
  applyMetricsToUI(metrics);
  showTrainingMetricsArchive(metrics.legacy_metrics);
  const status = document.getElementById('trainingMetricsStatus');
  if (!status) return;
  status.textContent = metrics.total_participants
    ? `تعرض اللوحة محاولات التدريب المسجّلة في ${source}.`
    : `تظهر الأصفار لعدم وجود محاولات مسجّلة في ${source}.`;
}

async function refreshMetrics() {
  const generation = ++metricsGeneration;
  const status = document.getElementById('trainingMetricsStatus');
  if (!hasAssessmentApi()) {
    try {
      const metrics = computeMetricsFromRecords(getLocalRecords(LOCAL_STORAGE_KEY));
      try {
        metrics.legacy_metrics = computeMetricsFromRecords(getLocalRecords(LEGACY_STORAGE_KEY));
      } catch (_) {
        // An unreadable archive does not prevent display or saving in the current store.
      }
      showTrainingMetrics(metrics, 'هذا المتصفح');
    } catch (_) {
      if (status) status.textContent = 'تعذّرت قراءة سجل التدريب في هذا المتصفح.';
    }
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch('api/metrics', { cache: 'no-store', redirect: 'error', signal: controller.signal });
    if (!response.ok) throw new Error('Assessment metrics unavailable');
    const metrics = await response.json();
    if (!Number.isSafeInteger(metrics.total_participants) || metrics.total_participants < 0 ||
        !['avg_pre', 'avg_post', 'avg_retention', 'avg_challenge'].every((field) => Number.isFinite(metrics[field]))) {
      throw new Error('Assessment metrics unavailable');
    }
    if (generation === metricsGeneration) showTrainingMetrics(metrics, 'خادم التقييم');
  } catch (_) {
    if (generation === metricsGeneration && status) {
      status.textContent = latestMetrics
        ? 'تعذّر تحديث لوحة التدريب. تظهر آخر نتائج وصلت خلال هذه الزيارة.'
        : 'تعذّر الوصول إلى خادم التقييم. تظهر الأصفار إلى أن تُحمّل المحاولات.';
    }
  } finally {
    clearTimeout(timeout);
  }
}

async function saveAnonymousAssessment(payload) {
  const record = normalizeAssessment(payload);
  if (!record) throw new Error('أدخل أعدادًا صحيحة من 0 إلى 100.');

  if (hasAssessmentApi()) {
    let response;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      response = await fetch('api/assessments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
        body: JSON.stringify(record)
      });
    } catch (_) {
      throw new Error('تعذّر تأكيد حفظ التقييم. تحقّق من الاتصال قبل إعادة المحاولة.');
    } finally {
      clearTimeout(timeout);
    }
    if (response.status === 429) throw new Error('تكررت محاولات الحفظ. انتظر قليلاً ثم أعد المحاولة.');
    if (response.status !== 201) throw new Error('تعذّر حفظ النتيجة في خادم التقييم.');
    void refreshMetrics();
    return 'server';
  }

  try {
    const records = [...getLocalRecords(LOCAL_STORAGE_KEY), record].slice(-MAX_LOCAL_RECORDS);
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(records));
  } catch (_) {
    throw new Error('تعذّر حفظ النتيجة في هذا المتصفح.');
  }
  await refreshMetrics();
  return 'local';
}

function setChallengeSaving(saving) {
  challengeSaving = saving;
  document.getElementById('btnScam').disabled = saving;
  document.getElementById('btnSafe').disabled = saving;
}

async function answerScenario(userSaidScam) {
  if (challengeSaving) return;

  const scenario = activeScenarios[roundIdx];
  const feedback = document.getElementById('gameFeedback');
  const correct = userSaidScam === scenario.isScam;
  if (correct) score = Math.min(100, score + Math.round(100 / activeScenarios.length));

  const answer = correct ? 'إجابة صحيحة' : 'إجابة تحتاج إلى مراجعة';
  const colorClass = correct ? 'feedback-success' : 'feedback-error';
  feedback.replaceChildren(textElement('strong', answer, colorClass), ` ${scenario.explanation}`);

  if (roundIdx + 1 < activeScenarios.length) {
    roundIdx += 1;
    renderScenario();
    return;
  }

  setChallengeSaving(true);
  const generation = challengeGeneration;
  document.getElementById('scoreLabel').textContent = `النقاط: ${score}`;
  feedback.append(document.createElement('br'), textElement('strong', `أنهيت المجموعة (${score}/100). جارٍ حفظ النتيجة دون اسم…`));

  let note;
  let noteClass = 'feedback-success';
  try {
    const modeUsed = await saveAnonymousAssessment({
      pre_score: 60,
      post_score: Math.max(60, score),
      retention_score: Math.max(55, score - 2),
      challenge_score: score,
      senior_mode: isSeniorActive()
    });
    note = modeUsed === 'server'
      ? 'حُفظت النتيجة في خادم التقييم دون اسم.'
      : 'حُفظت النتيجة في هذا المتصفح دون اسم.';
  } catch (error) {
    note = error.message;
    noteClass = 'feedback-error';
  }

  if (generation !== challengeGeneration) return;
  feedback.append(document.createElement('br'), textElement('strong', note, noteClass));
  challengeResetTimer = setTimeout(() => {
    roundIdx = 0;
    score = 0;
    setChallengeSaving(false);
    renderScenario();
  }, 2000);
}

function loadImpactChartWhenNear() {
  const canvas = document.getElementById('impactChart');
  if (!canvas) return;
  document.getElementById('retryImpactChart').addEventListener('click', requestImpactChart);
  if (!('IntersectionObserver' in window)) {
    requestImpactChart();
    return;
  }
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    requestImpactChart();
  }, {rootMargin: '240px'});
  observer.observe(canvas);
}

function requestImpactChart() {
  if (impactChart || chartLoading) return;
  chartLoading = true;
  const retry = document.getElementById('retryImpactChart');
  retry.hidden = true;
  const script = document.createElement('script');
  script.src = 'assets/vendor/chart.umd-4.6.2.min.js';
  script.integrity = 'sha384-wFIO1nJgUOP2XDesMi2Xqyej8+jLnzOfBrJbdvz7Pp+UI88xOiL08fKFupi2KqR0';
  script.addEventListener('load', initChart, {once: true});
  script.addEventListener('error', () => {
    chartLoading = false;
    script.remove();
    retry.hidden = false;
    const status = document.getElementById('chartLoadStatus');
    status.textContent = 'تعذّر تحميل الرسم. تبقى الأرقام متاحة في البطاقات أعلاه.';
    status.hidden = false;
  }, {once: true});
  document.head.append(script);
}

function updateChartTheme() {
  if (!impactChart) return;
  const style = getComputedStyle(document.documentElement);
  impactChart.options.color = style.getPropertyValue('--text-muted').trim();
  impactChart.options.borderColor = style.getPropertyValue('--border').trim();
  impactChart.data.datasets[0].backgroundColor = document.documentElement.dataset.theme === 'dark'
    ? ['#c9b0f4', '#aa87df', '#9dc7f4', '#efba8a']
    : ['#8b6ab3', '#644394', '#3c77a7', '#a06539'];
  impactChart.update('none');
}

function initChart() {
  const canvas = document.getElementById('impactChart');
  if (impactChart || !canvas || typeof Chart === 'undefined') return;
  const status = document.getElementById('chartLoadStatus');
  if (status) status.hidden = true;
  const ctx = canvas.getContext('2d');
  impactChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: ['الاختبار القبلي', 'الاختبار البعدي', 'المتابعة بعد 3 إلى 4 أسابيع', 'التحدي التفاعلي'],
      datasets: [
        {
          label: 'متوسط الدرجات (%)',
          data: latestMetrics
            ? [latestMetrics.avg_pre, latestMetrics.avg_post, latestMetrics.avg_retention, latestMetrics.avg_challenge]
            : [],
          backgroundColor: ['#94a3b8', '#0f5c4c', '#0284c7', '#b48a3c'],
          borderRadius: 8
        }
      ]
    },
    options: {
      responsive: true,
      animation: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? false : undefined,
      scales: {
        y: {
          beginAtZero: true,
          max: 100
        },
        x: {
          ticks: { font: { family: 'Cairo' } }
        }
      },
      plugins: {
        legend: {
          labels: { font: { family: 'Cairo' } }
        }
      }
    }
  });
  updateChartTheme();
  canvas.dataset.ready = 'true';
}

document.addEventListener('themechange', updateChartTheme);

document.addEventListener('DOMContentLoaded', () => {
  const seniorBtn = document.getElementById('seniorToggle');
  if (seniorBtn) {
    seniorBtn.addEventListener('click', toggleSeniorMode);
  }

  const urlInput = document.getElementById('urlInput');
  const linkResult = document.getElementById('linkResult');
  const clearLink = document.getElementById('clearLinkBtn');
  const paste = document.getElementById('primaryPasteBtn');
  const pasteStatus = document.getElementById('primaryPasteStatus');

  let pasteGeneration = 0;
  function clearLinkDetails() {
    linkGeneration += 1;
    cancelResultReading?.();
    window.speechSynthesis?.cancel();
    linkResult.removeAttribute('data-checked');
    for (const id of ['metaProto', 'metaHost', 'metaParams']) {
      document.getElementById(id).textContent = '—';
    }
    resultMessage(linkResult, 'النتيجة', 'تظهر هنا بعد الفحص.');
  }

  urlInput.addEventListener('input', () => {
    clearLink.disabled = !urlInput.value;
    clearLink.hidden = !urlInput.value;
    pasteStatus.textContent = '';
    if (linkResult.hasAttribute('data-checked')) clearLinkDetails();
  });
  urlInput.addEventListener('paste', () => setTimeout(handleUrlAnalysis, 0));
  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) handleUrlAnalysis();
  });

  clearLink.addEventListener('click', () => {
    urlInput.value = '';
    urlInput.dispatchEvent(new Event('input', {bubbles: true}));
    clearLinkDetails();
    pasteStatus.textContent = 'مُسح الرابط والنتيجة.';
    urlInput.focus();
  });
  paste.addEventListener('click', async () => {
    const generation = ++pasteGeneration;
    paste.disabled = true;
    pasteStatus.textContent = 'جارٍ جلب الرابط من الحافظة…';
    try {
      const value = await navigator.clipboard.readText();
      if (generation !== pasteGeneration) return;
      if (!value.trim()) {
        pasteStatus.textContent = 'الحافظة فارغة. انسخ الرابط أولاً.';
        return;
      }
      if (value.length > LinkScanner.MAX_URL_LENGTH) {
        pasteStatus.textContent = 'الرابط المنسوخ أطول من الحد المسموح للفحص.';
        return;
      }
      urlInput.value = value;
      urlInput.dispatchEvent(new Event('input', {bubbles: true}));
      handleUrlAnalysis();
    } catch (_) {
      if (generation === pasteGeneration) {
        pasteStatus.textContent = 'الصق الرابط يدوياً في الحقل، ثم اضغط «افحص الرابط».';
        urlInput.focus();
      }
    } finally {
      if (generation === pasteGeneration) paste.disabled = false;
    }
  });

  document.getElementById('checkLinkBtn').addEventListener('click', () => handleUrlAnalysis());
  document.getElementById('sendToWaBtn').addEventListener('click', () => handleUrlAnalysis(true));
  document.getElementById('copyHotlineBtn')?.addEventListener('click', copyHotlineNumber);

  const analyzeMessageButton = document.getElementById('analyzeMsgBtn');
  analyzeMessageButton.addEventListener('click', analyzeMessageDynamically);
  const messageInput = document.getElementById('messageInput');
  const speechStatus = document.getElementById('messageSpeakStatus');
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
  document.getElementById('speakMsgBtn').addEventListener('click', () => {
    cancelResultReading?.();
    const spoken = speakArabicText(messageInput.value, true);
    speechStatus.textContent = messageInput.value.trim()
      ? 'تحتاج قراءة الرسالة إلى صوت عربي مثبّت على جهازك.'
      : 'اكتب رسالة أولاً.';
    speechStatus.hidden = spoken;
  });
  const messageResult = document.getElementById('msgResult');
  messageInput.addEventListener('input', () => {
    const wasBusy = analyzeMessageButton.disabled;
    cancelResultReading?.();
    window.speechSynthesis?.cancel();
    messageGeneration += 1;
    cancelMessageWorker?.();
    analyzeMessageButton.disabled = false;
    if (!messageResult.hasAttribute('data-checked') && !wasBusy) return;
    messageResult.removeAttribute('data-checked');
    resultMessage(messageResult, 'بانتظار التحليل', 'اضغط «حلّل الرسالة» لفحص النص الجديد.');
  });
  function clearMessage() {
    cancelResultReading?.();
    messageInput.value = '';
    messageGeneration += 1;
    cancelMessageWorker?.();
    analyzeMessageButton.disabled = false;
    speechStatus.hidden = true;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    messageResult.removeAttribute('data-checked');
    resultMessage(messageResult, 'جاهز', 'اكتب رسالة لعرض مؤشرات الاشتباه وخطوات التحقق.');
  }

  document.getElementById('clearMsgBtn').addEventListener('click', clearMessage);
  function clearScanInputs() {
    pasteGeneration += 1;
    paste.disabled = false;
    urlInput.value = '';
    urlInput.dispatchEvent(new Event('input', {bubbles: true}));
    clearLinkDetails();
    const simpleInput = document.getElementById('simpleScanInput');
    simpleInput.value = '';
    simpleInput.dispatchEvent(new Event('input', {bubbles: true}));
    clearMessage();
  }
  window.addEventListener('pagehide', clearScanInputs);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) clearScanInputs();
  });

  document.getElementById('speakScenarioBtn')?.addEventListener('click', () => {
    const current = activeScenarios[roundIdx];
    if (current) {
      speakArabicText(`${current.sender}. ${current.text}`);
    }
  });

  document.getElementById('difficultySelect')?.addEventListener('change', (e) => {
    loadScenarioSet(e.target.value);
  });

  document.getElementById('restartChallengeBtn')?.addEventListener('click', () => {
    loadScenarioSet(document.getElementById('difficultySelect')?.value || 'mixed');
  });

  document.getElementById('btnScam')?.addEventListener('click', () => answerScenario(true));
  document.getElementById('btnSafe')?.addEventListener('click', () => answerScenario(false));

  document.getElementById('assessmentForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const statusEl = document.getElementById('saveStatus');
    const submitButton = e.currentTarget.querySelector('button[type="submit"]');
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    statusEl.textContent = 'جارٍ حفظ التقييم…';

    const preVal = document.getElementById('preScoreInput').valueAsNumber;
    const postVal = document.getElementById('postScoreInput').valueAsNumber;
    const retVal = document.getElementById('retentionScoreInput').valueAsNumber;

    try {
      const modeUsed = await saveAnonymousAssessment({
        pre_score: preVal,
        post_score: postVal,
        retention_score: retVal,
        challenge_score: postVal,
        senior_mode: isSeniorActive()
      });
      statusEl.textContent = modeUsed === 'server'
        ? 'حُفظت درجات التقييم القبلي والبعدي والمتابعة في خادم التقييم دون اسم.'
        : 'حُفظت درجات التقييم القبلي والبعدي والمتابعة في هذا المتصفح دون اسم.';
    } catch (error) {
      statusEl.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  loadScenarioSet('mixed');
  loadImpactChartWhenNear();
  refreshMetrics();
});
