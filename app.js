const OFFICIAL_HOTLINE = '+966118136644';
const OFFICIAL_WA_BASE = 'https://wa.me/966118136644';
const LOCAL_STORAGE_KEY = 'la_tankhade_anon_records_v1';
const MAX_LOCAL_RECORDS = 250;
const MAX_STORED_RECORDS_LENGTH = 250_000;
const MAX_MESSAGE_LENGTH = 8000;
const SCORE_FIELDS = ['pre_score', 'post_score', 'retention_score', 'challenge_score'];
const MESSAGE_SIGNALS = [
  { pattern: /(عاجل|فوراً|خلال|إغلاق|تعليق|حظر|تهديد|آخر فرصة|سارع|دقيقة|ساعة)/gi,
    label: 'استعجال أو ضغط زمني', weight: 14, max: 30 },
  { pattern: /(رمز التحقق|otp|كلمة المرور|رقم البطاقة|cvv|pin|بياناتك|تحديث بيانات|الرقم السري)/gi,
    label: 'طلب بيانات حساسة أو رموز تحقق أو تحديث بيانات', weight: 20, max: 40 },
  { pattern: /(شحن|توصيل|طرد|رسوم|سداد|وظيفة|توظيف|استثمار|عائد|جائزة|ربحت|مكافأة|هدية|مجاني|خصم|عرض)/gi,
    label: 'مؤشرات شائعة في الرسائل والعروض مثل الشحن أو الرسوم أو الوظائف أو الجوائز', weight: 12, max: 28 },
  { pattern: /(https?:\/\/[^\s]+|www\.[^\s]+)/gi,
    label: 'وجود رابط داخل الرسالة. افحصه قبل فتحه.', weight: 15, max: 25, hideMatches: true }
];
const MESSAGE_HIGHLIGHTS = new RegExp(
  [MESSAGE_SIGNALS.at(-1), ...MESSAGE_SIGNALS.slice(0, -1)].map(({ pattern }) => pattern.source).join('|'),
  'gi'
);

const defaultLocalRecords = [
  { pre_score: 60, post_score: 75, retention_score: 74, challenge_score: 80, senior_mode: 0 },
  { pre_score: 55, post_score: 75, retention_score: 72, challenge_score: 80, senior_mode: 0 },
  { pre_score: 65, post_score: 80, retention_score: 78, challenge_score: 100, senior_mode: 1 },
  { pre_score: 60, post_score: 80, retention_score: 77, challenge_score: 80, senior_mode: 0 },
  { pre_score: 60, post_score: 75, retention_score: 73, challenge_score: 60, senior_mode: 1 }
];

let impactChart = null;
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

function renderRisk(box, score, label, summary) {
  const level = score >= 60 ? 'risk-high' : score >= 30 ? 'risk-med' : 'risk-low';
  const badge = textElement('span', label, `badge-risk ${level}`);
  const meter = document.createElement('progress');
  meter.className = `meter-bar ${level}`;
  meter.max = 100;
  meter.value = score;
  meter.setAttribute('aria-label', summary);
  box.replaceChildren(badge, textElement('div', summary, 'risk-summary'), meter);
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
  return document.body.classList.contains('senior-mode');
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
        statusEl.textContent = `تم نسخ الرقم الرسمي: ${OFFICIAL_HOTLINE}`;
      })
      .catch(() => {
        statusEl.textContent = `الرقم الرسمي: ${OFFICIAL_HOTLINE}`;
      });
  } else {
    statusEl.textContent = `الرقم الرسمي: ${OFFICIAL_HOTLINE}`;
  }
}

function buildWhatsAppUrl(origin) {
  const message = `تحقق من الموقع التالي: ${origin}`;
  return `${OFFICIAL_WA_BASE}?text=${encodeURIComponent(message)}`;
}

function handleUrlAnalysis(share = false) {
  const input = document.getElementById('urlInput');
  const box = document.getElementById('linkResult');
  const result = LinkScanner.inspectUrl(input.value);
  box.setAttribute('data-checked', '');

  document.getElementById('metaProto').textContent = result.valid ? result.protocol : '—';
  document.getElementById('metaHost').textContent = result.valid ? result.hostname : '—';
  document.getElementById('metaParams').textContent = result.valid ? String(result.paramCount) : '—';

  if (!result.valid) {
    resultMessage(box, 'تعذّر الفحص', result.findings[0]);
    return;
  }

  const label = result.riskScore >= 60
    ? 'مؤشرات اشتباه مرتفعة. تجنّب فتح الرابط'
    : result.riskScore >= 30
      ? 'مؤشرات اشتباه متوسطة. تحقّق أولاً'
      : 'مؤشرات اشتباه منخفضة. تحقّق من المصدر';
  renderRisk(box, result.riskScore, label, `درجة الاشتباه الإرشادية ${result.riskScore} من 100`);

  const hostLine = textElement('div', 'النطاق المضيف ', 'link-host');
  const host = textElement('bdi', result.hostname);
  host.dir = 'ltr';
  hostLine.append(host);
  box.append(hostLine, renderReasons([...result.findings, ...result.notes]), verificationNote());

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
  box.append(controls);
  if (share) window.open(waUrl, '_blank', 'noopener,noreferrer');
}

function renderHighlightedText(text) {
  const preview = textElement('div', '', 'highlighted-preview');
  let cursor = 0;

  for (const match of text.matchAll(MESSAGE_HIGHLIGHTS)) {
    preview.append(text.slice(cursor, match.index), textElement('mark', match[0], 'flag-hit'));
    cursor = match.index + match[0].length;
  }
  preview.append(text.slice(cursor));
  return preview;
}

function analyzeMessageDynamically() {
  const text = document.getElementById('messageInput').value.trim();
  const box = document.getElementById('msgResult');

  if (!text) {
    resultMessage(box, 'تنبيه', 'اكتب نص رسالة تجريبية أولاً.');
    return;
  }
  if (text.length > MAX_MESSAGE_LENGTH) {
    resultMessage(box, 'تنبيه', `أدخل رسالة بطول ${MAX_MESSAGE_LENGTH} حرفاً أو أقل.`);
    return;
  }

  let risk = 10;
  const reasons = [];

  for (const { pattern, label, weight, max, hideMatches } of MESSAGE_SIGNALS) {
    const matches = text.match(pattern);
    if (!matches) continue;
    risk += Math.min(max, matches.length * weight);
    reasons.push(hideMatches ? label : `${label} (${[...new Set(matches)].join('، ')}).`);
  }
  if (reasons.length === 0) {
    reasons.push('لم تُرصد مؤشرات شائعة في النص المدخل. تحقّق دائماً من الجهة المرسلة.');
  }

  risk = Math.min(96, risk);
  const label = risk >= 60
    ? 'مؤشرات اشتباه مرتفعة. تجنّب مشاركة بياناتك'
    : risk >= 30
      ? 'مؤشرات اشتباه متوسطة. تحقّق قبل الاستجابة'
      : 'مؤشرات اشتباه منخفضة. تحقّق من المصدر';
  renderRisk(box, risk, label, `درجة الاشتباه الإرشادية ${risk} من 100`);
  box.append(renderHighlightedText(text), renderReasons(reasons), verificationNote());
}

function speakArabicText(text, localOnly = false) {
  const clean = text.trim();
  if (!clean || clean.length > MAX_MESSAGE_LENGTH || !('speechSynthesis' in window)) return false;

  const voice = localOnly
    ? window.speechSynthesis.getVoices().find((item) => item.localService && /^ar(?:-|_|$)/i.test(item.lang))
    : undefined;
  if (localOnly && !voice) return false;

  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(clean);
  if (voice) utter.voice = voice;
  utter.lang = voice ? voice.lang : 'ar-SA';
  utter.rate = 0.95;
  window.speechSynthesis.speak(utter);
  return true;
}

function loadScenarioSet(mode) {
  challengeGeneration += 1;
  clearTimeout(challengeResetTimer);
  setChallengeSaving(false);
  activeScenarios = Object.hasOwn(scenarioPool, mode) ? scenarioPool[mode] : scenarioPool.mixed;
  roundIdx = 0;
  score = 0;
  renderScenario();
  document.getElementById('gameFeedback').textContent = 'حدد هل الرسالة احتيالية أم آمنة.';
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
  document.getElementById('statParticipants').textContent = m.total_participants;
  document.getElementById('heroBeneficiaries').textContent = `${m.total_participants}+`;
  document.getElementById('statPreScore').textContent = `${m.avg_pre}%`;
  document.getElementById('statPostScore').textContent = `${m.avg_post}%`;
  document.getElementById('statRetentionScore').textContent = `${m.avg_retention}%`;

  const gainText = `${m.relative_gain >= 0 ? '+' : ''}${m.relative_gain}%`;
  document.getElementById('heroGain').textContent = gainText;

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

  try {
    const response = await fetch('api/metrics', { cache: 'no-store', redirect: 'error' });
    if (!response.ok) return;
    applyMetricsToUI(await response.json());
  } catch (_) {
    // Leave the last known dashboard values visible if the API is temporarily offline.
  }
}

async function saveAnonymousAssessment(payload) {
  const record = normalizeAssessment(payload);
  if (!record) throw new Error('أدخل درجات صحيحة من 0 إلى 100.');

  if (hasAssessmentApi()) {
    let response;
    try {
      response = await fetch('api/assessments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        redirect: 'error',
        body: JSON.stringify(record)
      });
    } catch (_) {
      throw new Error('تعذّر الاتصال بخادم التقييم. تحقّق من الاتصال قبل إعادة المحاولة.');
    }
    if (response.status === 429) throw new Error('تكررت محاولات الحفظ. انتظر قليلاً ثم أعد المحاولة.');
    if (response.status !== 201) throw new Error('تعذّر حفظ النتيجة في خادم التقييم.');
    await refreshMetrics();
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

function initChart() {
  const canvas = document.getElementById('impactChart');
  if (!canvas || typeof Chart === 'undefined') return;
  const ctx = canvas.getContext('2d');
  impactChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: ['الاختبار القبلي', 'الاختبار البعدي', 'التثبيت (3–4 أسابيع)', 'التحدي التفاعلي'],
      datasets: [
        {
          label: 'متوسط الدرجات (%)',
          data: [60, 77, 75, 80],
          backgroundColor: ['#94a3b8', '#0f5c4c', '#0284c7', '#b48a3c'],
          borderRadius: 8
        }
      ]
    },
    options: {
      responsive: true,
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
}

document.addEventListener('DOMContentLoaded', () => {
  const seniorBtn = document.getElementById('seniorToggle');
  if (seniorBtn) {
    seniorBtn.addEventListener('click', toggleSeniorMode);
  }

  const urlInput = document.getElementById('urlInput');
  urlInput.addEventListener('input', () => {
    const box = document.getElementById('linkResult');
    if (!box.hasAttribute('data-checked')) return;
    box.removeAttribute('data-checked');
    for (const id of ['metaProto', 'metaHost', 'metaParams']) {
      document.getElementById(id).textContent = '—';
    }
    resultMessage(box, 'بانتظار الفحص', 'حلّل الرابط المحدّث لعرض مؤشرات الاشتباه.');
  });
  urlInput.addEventListener('paste', () => setTimeout(handleUrlAnalysis, 0));
  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') handleUrlAnalysis();
  });

  document.getElementById('checkLinkBtn').addEventListener('click', () => handleUrlAnalysis());
  document.getElementById('sendToWaBtn').addEventListener('click', () => handleUrlAnalysis(true));
  document.getElementById('copyHotlineBtn')?.addEventListener('click', copyHotlineNumber);

  document.getElementById('analyzeMsgBtn')?.addEventListener('click', analyzeMessageDynamically);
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
  document.getElementById('clearMsgBtn').addEventListener('click', () => {
    messageInput.value = '';
    speechStatus.hidden = true;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    resultMessage(document.getElementById('msgResult'), 'جاهز', 'اكتب رسالة لعرض مؤشرات الاشتباه وخطوات التحقق.');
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
  initChart();
  refreshMetrics();
});