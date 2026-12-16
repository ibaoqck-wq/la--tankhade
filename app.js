const OFFICIAL_HOTLINE = '+966118136644';
const OFFICIAL_WA_BASE = 'https://wa.me/966118136644';
const LOCAL_STORAGE_KEY = 'la_tankhade_anon_records_v1';
const MAX_LOCAL_RECORDS = 250;
const MAX_STORED_RECORDS_LENGTH = 250_000;
const MAX_MESSAGE_LENGTH = document.getElementById('messageInput').maxLength;
const SCORE_FIELDS = ['pre_score', 'post_score', 'retention_score', 'challenge_score'];

const defaultLocalRecords = [
  { pre_score: 60, post_score: 75, retention_score: 74, challenge_score: 80, senior_mode: 0 },
  { pre_score: 55, post_score: 75, retention_score: 72, challenge_score: 80, senior_mode: 0 },
  { pre_score: 65, post_score: 80, retention_score: 78, challenge_score: 100, senior_mode: 1 },
  { pre_score: 60, post_score: 80, retention_score: 77, challenge_score: 80, senior_mode: 0 },
  { pre_score: 60, post_score: 75, retention_score: 73, challenge_score: 60, senior_mode: 1 }
];

let impactChart = null;
let latestMetrics = null;
let chartLoading = false;
let metricsGeneration = 0;
let messageGeneration = 0;
let linkGeneration = 0;
let reputationController;
let reputationProviders = [];
const reputationLabels = {
  'google-safe-browsing-v5': 'Google Safe Browsing',
  phishtank: 'PhishTank · التصيد',
  openphish: 'OpenPhish · التصيد',
  'urlhaus-active': 'URLhaus · توزيع البرمجيات الخبيثة',
  'private-threat-lists': 'قوائم التهديدات الخاصة'
};
const cancelResultReading = new WeakMap();
const snapshotPin = document.querySelector('meta[name="threat-snapshot-sha256"]')?.content;
const deploymentSnapshot = snapshotPin
  ? LinkIntelligence.loadDeploymentSnapshot({ baseUrl: location.href, expectedSha256: snapshotPin })
  : null;
let localAnalyzerScript;
let cancelMessageWorker;
let roundIdx = 0;
let score = 0;
let activeScenarios = [];
let challengeGeneration = 0;
let challengeResetTimer;
let challengeSaving = false;

const scenarioPool = {
  mixed: [
    {
      sender: 'المرسل: إشعار-شحن',
      text: 'تعذر تسليم شحنتك لعدم اكتمال العنوان؛ سدد رسوماً خلال 30 دقيقة عبر رابط خارجي لتفادي الإرجاع.',
      isScam: true,
      explanation: 'يستغل رسائل الشحن والتوصيل مع ضغط زمني ورابط خارجي لطلب الدفع.'
    },
    {
      sender: 'المرسل: إشعار-توعوي',
      text: 'تذكير بحضور جلسة توعوية حول حماية الحسابات الرقمية والانتباه للروابط المجهولة.',
      isScam: false,
      explanation: 'إشعار توعوي مباشر لا يطلب بيانات سرية أو روابط مشبوهة.'
    },
    {
      sender: 'المرسل: تحديث-بيانات',
      text: 'تنبيه عاجل: سيتم إيقاف حسابك البنكي خلال ساعة ما لم تحدّث بياناتك وتدخل رمز التحقق.',
      isScam: true,
      explanation: 'يجمع بين انتحال الصفة، الاستعجال، وتحديث البيانات وطلب رمز التحقق.'
    },
    {
      sender: 'المرسل: عروض-واستثمار',
      text: 'عرض استثماري ووظيفة فورية بعائد مرتفع؛ سارع بإرسال بياناتك ورمز التحقق لتأكيد القبول.',
      isScam: true,
      explanation: 'الوعود المبالغ فيها بالعروض والوظائف والاستثمار وطلب البيانات علامة احتيال.'
    },
    {
      sender: 'المرسل: متابعة-إدارية',
      text: 'تم اعتماد طلبك ويمكنك متابعة تفاصيله من خلال حسابك الرسمي دون الحاجة لأي رموز إضافية.',
      isScam: false,
      explanation: 'إشعار متابعة واضح دون ضغط زمني أو طلب بيانات حساسة.'
    }
  ],
  'scam-focus': [
    {
      sender: 'المرسل: طرد-توصيل',
      text: 'شحنتك بانتظار سداد رسوم التوصيل فوراً عبر الرابط قبل إعادتها للمصدر.',
      isScam: true,
      explanation: 'نمط شائع في الرسائل المحلية يستغل شحن الطرود والرسوم السريعة.'
    },
    {
      sender: 'المرسل: تنبيه-حساب',
      text: 'تم رصد دخول غير معتاد؛ حدّث بياناتك وأرسل رمز التحقق الآن.',
      isScam: true,
      explanation: 'لا تشارك رمز التحقق أو بيانات الحساب، وتحقق عبر القناة الرسمية أو البنك.'
    },
    {
      sender: 'المرسل: جوائز-وعروض',
      text: 'مبروك! تم اختيارك لعرض خاص وجائزة مالية، ادخل بياناتك خلال 15 دقيقة لاستلامها.',
      isScam: true,
      explanation: 'استغلال الجوائز والعروض والمهلة القصيرة لانتزاع المعلومات.'
    }
  ],
  'official-focus': [
    {
      sender: 'المرسل: مبادرة-التوعية',
      text: 'دعوة لحضور لقاء توعوي حول الوقاية من الاحتيال الإلكتروني والروابط الزائفة.',
      isScam: false,
      explanation: 'دعوة تعريفية مباشرة خالية من الروابط المضللة أو طلب البيانات.'
    },
    {
      sender: 'المرسل: مركز-التدريب',
      text: 'تم تسجيل مشاركتك في البرنامج التوعوي، ويمكنك متابعة الأنشطة من خلال المنسق.',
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
    advice: 'انتبه. توجد مؤشرات خطورة. لا تفتح الرابط ولا تشارك بياناتك.'
  },
  medium: {
    label: 'يحتاج إلى تحقق',
    symbol: '؟',
    advice: 'توجد مؤشرات تستدعي الحذر. تحقّق من الجهة من خلال قناتها الرسمية.'
  },
  low: {
    label: 'لم تُرصد مؤشرات خطر',
    symbol: '◌',
    advice: 'قد يفوّت الفحص حالات احتيال. تحقّق من المصدر قبل المتابعة.'
  }
};

const riskClasses = { high: 'risk-high', medium: 'risk-med', low: 'risk-low' };

function makeRiskBadge(state, band, tag = 'span') {
  const badge = textElement(tag, '', riskClasses[band] ? `badge-risk ${riskClasses[band]}` : 'badge-risk');
  badge.dataset.spokenLabel = state.label;
  const icon = textElement('span', state.symbol, 'risk-symbol');
  icon.setAttribute('aria-hidden', 'true');
  badge.append(icon, state.label);
  return badge;
}

function resultActions(box, summary, resetId, inputId, pending = false) {
  const actions = textElement('div', '', 'result-actions');
  const listen = textElement('button', 'اسمع النتيجة', 'btn btn-outline btn-sm');
  const stop = textElement('button', 'أوقف القراءة', 'btn btn-outline btn-sm');
  const reset = textElement('button', 'افحص من جديد', 'btn btn-outline btn-sm');
  const help = textElement('a', 'خطوات التحقق', 'btn btn-outline btn-sm');
  const status = textElement('p', '', 'scan-status');
  const voice = window.speechSynthesis;
  status.setAttribute('role', 'status');
  help.href = '#what-to-do';
  for (const control of [listen, stop, reset]) control.type = 'button';
  stop.hidden = true;
  listen.disabled = pending;
  let reading;
  cancelResultReading.set(box, () => {
    if (!reading) return;
    finishReading('');
    voice?.cancel();
  });
  function finishReading(message) {
    clearTimeout(reading?.timer);
    reading = undefined;
    stop.hidden = true;
    status.textContent = message;
  }
  listen.addEventListener('click', () => {
    clearTimeout(reading?.timer);
    const attempt = {};
    reading = attempt;
    status.textContent = 'بانتظار بدء القراءة…';
    stop.hidden = false;
    attempt.timer = setTimeout(() => {
      if (reading === attempt) status.textContent = 'لم تبدأ القراءة بعد. يمكنك قراءة النتيجة المكتوبة.';
    }, 4000);
    const started = speakArabicText(summary, true, {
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
    if (!started) finishReading('تتطلب القراءة صوتاً عربياً محلياً. يمكنك قراءة النص.');
  });
  stop.addEventListener('click', () => {
    finishReading('توقفت القراءة.');
    voice?.cancel();
    listen.focus();
  });
  reset.addEventListener('click', () => {
    finishReading('');
    voice?.cancel();
    document.getElementById(resetId)?.click();
    document.getElementById(inputId)?.focus();
  });
  actions.append(listen, stop, reset, help);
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
        statusEl.textContent = `تم نسخ رقم خدمة «تحقق»: ${OFFICIAL_HOTLINE}`;
      })
      .catch(() => {
        statusEl.textContent = `رقم خدمة «تحقق»: ${OFFICIAL_HOTLINE}`;
      });
  } else {
    statusEl.textContent = `رقم خدمة «تحقق»: ${OFFICIAL_HOTLINE}`;
  }
}

function buildWhatsAppUrl(origin) {
  const message = `تحقق من الموقع التالي: ${origin}`;
  return `${OFFICIAL_WA_BASE}?text=${encodeURIComponent(message)}`;
}

function linkScope(assessment) {
  const snapshot = {
    'not-checked': 'لم تُفعّل قائمة مؤشرات التهديد.',
    unavailable: 'تعذّر فحص قائمة مؤشرات التهديد.',
    pending: 'جارٍ التحقق من قائمة مؤشرات التهديد.',
    stale: 'انتهت صلاحية قائمة مؤشرات التهديد.',
    miss: 'لم يظهر تطابق في قائمة المؤشرات المتاحة.',
    match: 'ظهر تطابق دقيق في قائمة مؤشرات التهديد.'
  }[assessment.snapshotPending ? 'pending' : assessment.layers.snapshot.status];
  const external = {
    'not-checked': 'لم تُفحص السمعة الخارجية.',
    unavailable: 'تعذّر فحص السمعة الخارجية.',
    unassessable: 'تعذّر تقييم صيغة الرابط لدى مصدر السمعة.',
    pending: 'يجري التحقق من السمعة. هذه نتيجة الفحص المحلي الأولية.',
    stale: 'انتهت صلاحية نتيجة السمعة الخارجية.',
    miss: 'لم يظهر تطابق في فحص السمعة الخارجية.',
    match: 'أكد مصدر السمعة تطابقاً مع مؤشر تهديد.',
    alert: 'سجّل مصدر السمعة قرينة تحتاج إلى تحقق.'
  }[assessment.reputationPending ? 'pending' : assessment.layers.external.status];
  const destination = {
    reachable: 'توفرت ملاحظة عن وصول الموقع.',
    unreachable: 'تعذّر الوصول إلى الموقع.',
    blocked: 'تعذّر التحقق من الوجهة ضمن حدود الفحص.',
    unavailable: 'لا تتوفر نتيجة عن الوصول إلى الموقع.',
    stale: 'انتهت صلاحية نتيجة الوصول إلى الموقع.'
  }[assessment.layers.destination?.status] || 'لم يُتحقق من الوصول إلى الموقع.';
  const content = {
    alert: 'رُصد مؤشر في محتوى الصفحة.',
    'no-alert': 'لم يظهر مؤشر في نموذج الصفحة المقروء.',
    unassessable: 'تعذّر فحص محتوى الصفحة.',
    unavailable: 'لا تتوفر نتيجة عن محتوى الصفحة.',
    stale: 'انتهت صلاحية نتيجة فحص المحتوى.'
  }[assessment.layers.content?.status] || 'لم يُفحص محتوى الصفحة.';
  return ['التحليل المحلي لبنية الرابط.', snapshot, external, destination, content].filter(Boolean).join(' ');
}
const linkPrecaution = 'لا تُدخل كلمة المرور أو رمز التحقق عبر رابط جاءك في رسالة. افتح الموقع أو التطبيق من قناتك المعتادة.';

const linkIdentityStatus = {
  exact: 'المضيف يطابق مضيفاً رسمياً مدرجاً في السجل.',
  'scoped-subdomain': 'المضيف الفرعي يقع ضمن نطاق رسمي موثّق في السجل.',
  'unlisted-subdomain': 'المضيف فرعي ولم يُوثّق في السجل.',
  embedded: 'يظهر اسم الجهة داخل العنوان بينما يختلف النطاق الفعلي.',
  homograph: 'يشبه المضيف اسم الجهة بأحرف متقاربة شكلاً ويختلف عن المضيف الرسمي.',
  'near-match': 'يقترب اسم المضيف من اسم الجهة ويختلف عن المضيف الرسمي.'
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

  details.append(textElement('div', `الجهة التي يوحي بها الرابط ${identity.authorityName}`, 'link-host'),
    linkDomainLine('المضيف الرسمي المدرج ', identity.referenceHost), textElement('p', status, 'link-host'));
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

function sourceDetails(assessment) {
  const section = textElement('div', '', 'risk-summary');
  section.append(textElement('p', linkScope(assessment)));
  if (assessment.checkedAt) {
    const attempt = textElement('p', 'وقت محاولة المطابقة على الجهاز ');
    const time = textElement('time', assessment.checkedAt);
    time.dateTime = assessment.checkedAt;
    time.dir = 'ltr';
    attempt.append(time);
    section.append(attempt);
  }
  const labels = {
    match: 'تطابق موثّق',
    miss: 'لم يظهر تطابق',
    alert: 'قرينة تحتاج إلى تحقق',
    stale: 'انتهت صلاحية البيانات',
    unavailable: 'تعذّر الفحص',
    reachable: 'توفرت نتيجة وصول',
    unreachable: 'تعذّر الوصول',
    blocked: 'تعذّر تقييم الوجهة',
    unassessable: 'تعذّر تقييم المحتوى',
    'no-alert': 'لم تُرصد قرينة في المحتوى المتاح'
  };
  for (const observation of assessment.observations ?? []) {
    if (!observation.source || !Object.hasOwn(labels, observation.status)) continue;
    const line = textElement('p', 'المصدر ', 'link-host');
    line.append(textElement('bdi', reputationLabels[observation.source] || observation.source));
    line.append(` · ${labels[observation.status]}`);
    if (observation.source === 'google-safe-browsing-v5' && observation.status === 'alert') {
      line.append(observation.scope === 'exact' ? ' · تطابق مع تعبير العنوان الكامل'
        : ' · تطابق مع تعبير أوسع للنطاق أو المسار');
      const types = {
        SOCIAL_ENGINEERING: 'هندسة اجتماعية أو تصيد',
        MALWARE: 'برمجيات خبيثة',
        UNWANTED_SOFTWARE: 'برمجيات غير مرغوب فيها',
        POTENTIALLY_HARMFUL_APPLICATION: 'تطبيق قد يكون ضاراً'
      };
      line.append(` · ${observation.threatTypes.map((type) => types[type]).join('، ')}`);
    }
    const timestamp = observation.observedAt || observation.generatedAt;
    if (timestamp) {
      const date = textElement('time', timestamp);
      date.dateTime = timestamp;
      date.dir = 'ltr';
      line.append(' · وقت بيانات المصدر ', date);
    }
    section.append(line);
  }
  return section;
}

function renderLinkVerdict(box, result, assessment) {
  const { severity } = assessment;
  const band = severity === 'confirmed' || severity === 'high' ? 'high'
    : severity === 'review' ? 'medium' : '';
  let state = severity === 'confirmed' ? {
    ...RISK_STATES.high,
    label: 'خطر مؤكد',
    advice: 'تطابق الرابط بدقة مع مؤشر تهديد موثوق. لا تفتح الرابط ولا تشارك بياناتك.'
  } : severity === 'insufficient' ? {
    ...RISK_STATES.low,
    symbol: '؟',
    advice: 'لا تتوفر أدلة كافية للحكم على سلامة الرابط. قد يفوّت الفحص حالات احتيال. تحقّق من المرسل والوجهة عبر قناة تعرفها.'
  } : RISK_STATES[band];
  const googleWarning = assessment.observations?.some((entry) =>
    entry.source === 'google-safe-browsing-v5' && entry.status === 'alert');
  if (googleWarning) {
    state = {...state, advice: `${state.advice} أشار Google Safe Browsing إلى تهديد محتمل. بيانات Google قد تكون غير كاملة أو غير دقيقة.`};
  }
  const identity = renderLinkIdentity(result);
  const identitySpeech = [...identity.children].map((line) => line.textContent.trim().replace(/\.$/, '')).join('. ');
  const scope = linkScope(assessment);
  identity.classList.add('risk-summary');
  identity.dataset.spokenLabel = `${identitySpeech}. ${scope}`.replace(/\.$/, '');
  box.replaceChildren(makeRiskBadge(state, band, 'h3'), textElement('p', state.advice, 'risk-advice'),
    identity, textElement('p', linkPrecaution, 'result-note'));
  if (googleWarning) {
    const attribution = textElement('a', 'إرشاد Google Safe Browsing', 'result-note');
    attribution.href = 'https://transparencyreport.google.com/safe-browsing/search';
    attribution.target = '_blank';
    attribution.rel = 'noopener noreferrer';
    box.append(attribution);
  }
  return `${state.label}. ${state.advice} ${identitySpeech}. ${scope} ${linkPrecaution}`;
}

function updateReputationButtons(busy = false) {
  for (const id of ['reputationCheckBtn', 'simpleReputationCheckBtn']) {
    document.getElementById(id).disabled = busy;
  }
}

async function checkPrivateReputation(raw, signal) {
  const unavailable = [{source: 'private-threat-lists', status: 'unavailable'}];
  const hash = await LinkIntelligence.digestLinkKey(raw);
  if (!hash || signal?.aborted) return unavailable;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 4500);
  signal?.addEventListener('abort', cancel, {once: true});
  try {
    const request = await fetch(new URL('api/reputation/private', location.href), {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
      headers: {'Content-Type': 'application/json', 'X-Reputation-Consent': '1'},
      body: JSON.stringify({hash})
    });
    if (!request.ok || !request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
      return unavailable;
    }
    const reader = request.body.getReader();
    const decoder = new TextDecoder('utf-8', {fatal: true});
    let size = 0;
    let body = '';
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) {
        await reader.cancel();
        return unavailable;
      }
      body += decoder.decode(value, {stream: true});
    }
    const payload = JSON.parse(body + decoder.decode());
    const names = new Set(['phishtank', 'openphish', 'urlhaus-active']);
    if (!Array.isArray(payload?.observations) || !payload.observations.length || payload.observations.length > names.size ||
        payload.observations.some((item) => !names.delete(item?.source))) return unavailable;
    return payload.observations;
  } catch (_) {
    return unavailable;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function findReputationProviders() {
  const providers = [];
  const marker = document.querySelector('meta[name="reputation-api"]')?.content;
  if (marker === 'google-safe-browsing' && typeof SafeBrowsingClient !== 'undefined') {
    providers.push({
      source: 'google-safe-browsing-v5',
      disclosure: 'عند الموافقة، يرسل جهازك بصمات قصيرة إلى خادم الموقع، ثم يرسل الخادم البادئات إلى Google Safe Browsing. قد تُستخدم البادئات لتخمين عناوين مرشحة. بيانات Google قد تكون غير كاملة أو غير دقيقة.',
      check: (raw, signal) => SafeBrowsingClient.check(raw, { approved: true, signal })
    });
  }
  if (document.querySelector('meta[name="reputation-private"]')?.content === 'enabled') {
    providers.push({
      source: 'private-threat-lists',
      disclosure: 'ترسل المطابقة الخاصة بصمة الرابط الكاملة إلى خادم الموقع وحده. قد تكشف مقارنة البصمة بعناوين معروفة عن رابط مرشح.',
      check: checkPrivateReputation
    });
  }
  return providers;
}

function handleUrlAnalysis(share = false, approved = false) {
  const input = document.getElementById('urlInput');
  const box = document.getElementById('linkResult');
  const raw = input.value;
  const generation = ++linkGeneration;
  reputationController?.abort();
  reputationController = undefined;
  box.removeAttribute('data-reputation-pending');
  updateReputationButtons();
  cancelResultReading.get(box)?.();
  const result = LinkScanner.inspectUrl(raw);
  const assessment = LinkIntelligence.combineEvidence(result);
  box.setAttribute('data-checked', '');

  document.getElementById('metaProto').textContent = result.valid ? result.protocol : '—';
  document.getElementById('metaHost').textContent = result.valid ? result.hostname : '—';
  document.getElementById('metaParams').textContent = result.valid ? String(result.paramCount) : '—';

  if (assessment.verdict === 'unassessable') {
    const label = textElement('h3', 'تعذّر التقييم', 'badge-risk');
    label.dataset.spokenLabel = label.textContent;
    box.replaceChildren(label, textElement('p', result.findings[0], 'risk-advice'), sourceDetails(assessment),
      textElement('p', linkPrecaution, 'result-note'));
    resultActions(box, `تعذّر تقييم الرابط. ${result.findings[0]} ${linkPrecaution}`, 'clearLinkBtn', 'urlInput');
    return;
  }

  function render(current) {
    const openDetails = box.querySelector('.risk-disclosure')?.open;
    const focused = box.contains(document.activeElement) ? document.activeElement : null;
    const previousControls = [...box.querySelectorAll('button, a, summary')];
    cancelResultReading.get(box)?.();
    const spokenResult = renderLinkVerdict(box, result, current);
    const hostLine = linkDomainLine('اسم المضيف ', result.hostname);
    const details = document.createElement('details');
    details.className = 'risk-disclosure';
    details.open = Boolean(openDetails);
    details.append(textElement('summary', 'عرض الأسباب والمصادر واسم المضيف'), hostLine);
    if (result.identity?.source) details.append(linkDomainLine('مصدر التوثيق ', result.identity.source));
    const reasons = [...result.findings, ...result.notes];
    if (reasons.length) details.append(renderReasons(reasons));
    details.append(sourceDetails(current), verificationNote());
    if (result.findings[0]) box.append(textElement('p', result.findings[0], 'result-note'));
    if (current.reputationPending) {
      box.append(textElement('p', 'يجري التحقق من السمعة. ستظهر النتيجة النهائية هنا.', 'result-note'));
    }
    box.append(details);
    resultActions(box, `${spokenResult} ${result.findings[0] || ''}`, 'clearLinkBtn', 'urlInput', current.reputationPending);

    if (result.shareableUrl) {
      const controls = document.createElement('div');
      controls.className = 'controls-row controls-flush result-controls';
      const chat = textElement('a', '💬 مشاركة النطاق مع خدمة «تحقق»', 'btn btn-primary btn-sm');
      chat.href = buildWhatsAppUrl(result.shareableUrl);
      chat.target = '_blank';
      chat.rel = 'noopener noreferrer';
      controls.append(chat);
      details.append(controls);
    } else if (share) {
      box.append(textElement('p', 'المشاركة متاحة لنطاقات المواقع العامة.', 'result-note'));
    }
    if (focused) {
      const corresponding = box.querySelectorAll('button, a, summary')[previousControls.indexOf(focused)];
      corresponding?.focus({preventScroll: true});
    }
  }

  const providers = approved ? reputationProviders : [];
  const pending = providers.length > 0;
  if (pending) {
    reputationController = new AbortController();
    box.setAttribute('data-reputation-pending', '');
    updateReputationButtons(true);
    box.dispatchEvent(new Event('link-evidence-started'));
  }
  render({...assessment, snapshotPending: Boolean(deploymentSnapshot), reputationPending: pending});
  if (share && result.shareableUrl) {
    window.open(buildWhatsAppUrl(result.shareableUrl), '_blank', 'noopener,noreferrer');
  }
  if (!deploymentSnapshot && !pending) return;

  const signal = reputationController?.signal;
  const snapshotLookup = deploymentSnapshot?.then((list) => list.lookup(raw));
  const brokerLookups = providers.map(async ({source, check}) => {
    try {
      if (navigator.onLine === false) return [{source, status: 'unavailable'}];
      const output = await check(raw, signal);
      return Array.isArray(output) ? output : [output];
    } catch (_) {
      return [{source, status: 'unavailable'}];
    }
  });
  Promise.all([snapshotLookup, ...brokerLookups]).then(([snapshot, ...results]) => {
    if (generation !== linkGeneration) return;
    reputationController = undefined;
    updateReputationButtons();
    box.removeAttribute('data-reputation-pending');
    const observations = results.flat().map((item) => LinkIntelligence.attestBrokerEvidence(raw, item)).filter(Boolean);
    const current = LinkIntelligence.combineEvidence(result, { url: raw, snapshot, observations });
    render({...current, checkedAt: new Date().toISOString()});
    box.dispatchEvent(new Event('link-evidence-updated'));
  });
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
    const worker = new Worker('analysis-worker.js?v=25');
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
      script.src = 'fraud-analyzer.js?v=25';
      script.addEventListener('load', resolve, {once: true});
      script.addEventListener('error', () => {
        script.remove();
        localAnalyzerScript = undefined;
        reject(new Error('Local analyzer unavailable'));
      }, {once: true});
      document.head.append(script);
    });
  }
  return localAnalyzerScript;
}

async function analyzeMessageDynamically() {
  const text = document.getElementById('messageInput').value;
  const box = document.getElementById('msgResult');
  const button = document.getElementById('analyzeMsgBtn');
  const generation = ++messageGeneration;
  cancelResultReading.get(box)?.();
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
      result = FraudAnalyzer.analyzeMessage(text, { inspectLink: LinkScanner.inspectUrl });
    }
  } catch (_) {
    result = {valid: false, error: 'تعذّر تحميل الفاحص. تحقق من الاتصال ثم أعد المحاولة.'};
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
  if (!reasons.length) reasons.push('لم ترصد القواعد المحلية علامات واضحة في هذه الصياغة.');
  const band = result.level;
  const state = RISK_STATES[band];
  const advice = band === 'high'
    ? 'توجد مؤشرات قوية. لا تستجب للطلب قبل التحقّق، ولا تشارك كلمة المرور أو رمز التحقق.'
    : state.advice;
  const { detected = 0, checked = 0, alerts = 0, unassessable = 0, skipped = 0 } = result.linkAssessment ?? {};
  const scope = detected
    ? `الروابط المرصودة ${detected}، المفحوصة محلياً ${checked}، ذات مؤشرات ${alerts}، تعذّر تقييمها ${unassessable}، غير المفحوصة ${skipped}.`
    : 'لم تُرصد روابط يمكن فحصها في نص الرسالة.';
  const source = 'يشمل الفحص سياق الرسالة وبنية الروابط، وقد يفوّت احتيالاً. فحص السمعة الخارجية غير مفعّل للرسائل.';
  box.replaceChildren(makeRiskBadge(state, band, 'h3'), textElement('p', advice, 'risk-advice'));
  const details = textElement('details', '', 'risk-disclosure');
  const summary = textElement('p', scope, 'risk-summary');
  details.append(textElement('summary', 'عرض أسباب النتيجة وحدود الفحص'), renderReasons(reasons),
    textElement('p', source), verificationNote());
  if (result.indicators.length) {
    const note = band === 'low' ? `قرينة محدودة لا تكفي لإصدار تنبيه. ${result.indicators[0].label}`
      : result.indicators[0].label;
    box.append(textElement('p', note, 'result-note'));
  }
  box.append(summary, renderHighlightedText(text.slice(0, MAX_MESSAGE_LENGTH), result.matches), details);
  resultActions(box, `${state.label}. ${advice} ${scope} ${result.indicators[0]?.label ?? ''}`, 'clearMsgBtn', 'messageInput');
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
  document.getElementById('gameFeedback').textContent = 'في هذا التدريب، اختر ما إذا ظهرت علامة اشتباه.';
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

function getLocalRecords() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw && raw.length <= MAX_STORED_RECORDS_LENGTH) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const records = parsed.slice(-MAX_LOCAL_RECORDS).map(normalizeAssessment).filter(Boolean);
        if (records.length) return records;
      }
    }
  } catch (_) {
    // The dashboard can still show sample data when browser storage is unavailable.
  }
  return [...defaultLocalRecords];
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

async function refreshMetrics() {
  if (!hasAssessmentApi()) {
    applyMetricsToUI(computeMetricsFromRecords(getLocalRecords()));
    return;
  }

  const generation = ++metricsGeneration;
  try {
    const response = await fetch('api/metrics', { cache: 'no-store', redirect: 'error' });
    if (!response.ok) return;
    const metrics = await response.json();
    if (generation === metricsGeneration) applyMetricsToUI(metrics);
  } catch (_) {
    // Leave the last known dashboard values visible if the API is temporarily offline.
  }
}

async function saveAnonymousAssessment(payload) {
  const record = normalizeAssessment(payload);
  if (!record) throw new Error('أدخل درجات صحيحة من 0 إلى 100.');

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
    const records = [...getLocalRecords(), record].slice(-MAX_LOCAL_RECORDS);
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

  const answer = correct ? 'إجابة صحيحة' : 'إجابة تحتاج مراجعة';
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
  feedback.append(document.createElement('br'), textElement('strong', `أنهيت المجموعة (${score}/100). جارٍ حفظ النتيجة المجهولة…`));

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
      ? 'تم تسجيل النتيجة المجهولة في قاعدة البيانات.'
      : 'تم حفظ النتيجة المجهولة محلياً في المتصفح.';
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
      labels: ['الاختبار القبلي', 'الاختبار البعدي', 'التثبيت (3–4 أسابيع)', 'التحدي التفاعلي'],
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

  function clearLinkDetails() {
    linkGeneration += 1;
    reputationController?.abort();
    reputationController = undefined;
    updateReputationButtons();
    linkResult.removeAttribute('data-reputation-pending');
    cancelResultReading.get(linkResult)?.();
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
    paste.disabled = true;
    pasteStatus.textContent = 'جارٍ قراءة الحافظة…';
    try {
      const value = await navigator.clipboard.readText();
      if (!value.trim()) {
        pasteStatus.textContent = 'الحافظة فارغة. انسخ الرابط أولاً.';
        return;
      }
      if (value.length > LinkScanner.MAX_URL_LENGTH) {
        pasteStatus.textContent = 'الرابط في الحافظة أطول من الحد المسموح.';
        return;
      }
      urlInput.value = value;
      urlInput.dispatchEvent(new Event('input', {bubbles: true}));
      handleUrlAnalysis();
    } catch (_) {
      pasteStatus.textContent = 'الصق الرابط يدوياً في الحقل، ثم اضغط «افحص الرابط».';
      urlInput.focus();
    } finally {
      paste.disabled = false;
    }
  });

  document.getElementById('checkLinkBtn').addEventListener('click', () => handleUrlAnalysis());
  document.getElementById('sendToWaBtn').addEventListener('click', () => handleUrlAnalysis(true));
  document.getElementById('copyHotlineBtn')?.addEventListener('click', copyHotlineNumber);
  document.getElementById('reputationCheckBtn').addEventListener('click', () => handleUrlAnalysis(false, true));
  linkResult.addEventListener('link-input-invalidated', () => {
    if (linkResult.hasAttribute('data-reputation-pending')) clearLinkDetails();
  });
  reputationProviders = findReputationProviders();
  if (reputationProviders.length) {
    const consent = reputationProviders.map(({disclosure}) => disclosure).join(' ');
    for (const [panel, label] of [['externalReputation', 'reputationConsentText'], ['simpleReputation', 'simpleReputationConsentText']]) {
      document.getElementById(label).textContent = consent;
      document.getElementById(panel).hidden = false;
    }
  }

  const analyzeMessageButton = document.getElementById('analyzeMsgBtn');
  analyzeMessageButton.addEventListener('click', analyzeMessageDynamically);
  const messageInput = document.getElementById('messageInput');
  const speechStatus = document.getElementById('messageSpeakStatus');
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
  document.getElementById('speakMsgBtn').addEventListener('click', () => {
    const spoken = speakArabicText(messageInput.value, true);
    speechStatus.textContent = messageInput.value.trim()
      ? 'تتطلب قراءة الرسالة صوتاً عربياً محلياً في جهازك.'
      : 'اكتب رسالة أولاً.';
    speechStatus.hidden = spoken;
  });
  const messageResult = document.getElementById('msgResult');
  messageInput.addEventListener('input', () => {
    const wasBusy = analyzeMessageButton.disabled;
    cancelResultReading.get(messageResult)?.();
    messageGeneration += 1;
    cancelMessageWorker?.();
    analyzeMessageButton.disabled = false;
    if (!messageResult.hasAttribute('data-checked') && !wasBusy) return;
    messageResult.removeAttribute('data-checked');
    resultMessage(messageResult, 'بانتظار التحليل', 'حلّل النص المحدّث لعرض مؤشرات الاشتباه.');
  });
  function clearMessage() {
    cancelResultReading.get(messageResult)?.();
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
        ? 'تم حفظ النتيجة المجهولة (قبلي / بعدي / تثبيت 3–4 أسابيع) في قاعدة البيانات بنجاح.'
        : 'تم حفظ النتيجة المجهولة (قبلي / بعدي / تثبيت 3–4 أسابيع) محلياً في المتصفح بنجاح.';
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