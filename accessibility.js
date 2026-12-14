(() => {
  const get = (id) => document.getElementById(id);
  const simpleInput = get('simpleScanInput');
  const simpleResult = get('simpleScanResult');
  const mainInput = get('urlInput');
  const mainResult = get('linkResult');
  const scanButton = get('checkLinkBtn');
  if (!simpleInput || !simpleResult || !mainInput || !mainResult || !scanButton) return;

  const resultPlaceholder = simpleResult.textContent;
  const pasteButton = get('accessiblePasteBtn');
  const pasteStatus = get('accessiblePasteStatus');
  const contrastButton = get('highContrastBtn');
  const voiceButton = get('voiceCommandBtn');
  const voiceStatus = get('voiceCommandStatus');
  const dictatedCommand = get('voiceCommandText');
  const runDictatedCommand = get('voiceCommandRunBtn');
  const readButton = get('readResultVoiceBtn');
  const repeatButton = get('repeatResultVoiceBtn');
  const stopButton = get('stopResultVoiceBtn');
  const speed = get('resultVoiceSpeed');
  const readTarget = get('readResultTarget');
  const seniorTools = get('accessibility-tools');
  let seniorTitle = get('accessibilityTitle');
  const textSize = get('seniorTextSize');
  const help = get('seniorHelp');
  const contrastKey = 'la_tankhade_high_contrast_v1';
  const resultVoiceStatus = get('resultVoiceStatus');
  const speech = window.speechSynthesis;
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const browserNotice = get('voiceBrowserNotice');
  const copySafariLink = get('copyVoiceSafariLink');
  const copySafariStatus = get('copyVoiceSafariStatus');
  const browserUA = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/i.test(browserUA);
  const standalone = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
  const inAppIOS = isIOS && !standalone && (
    /ChatGPT|FBAN|FBAV|Instagram|MicroMessenger|GSA\//i.test(browserUA)
    || !/Safari\/|CriOS\/|FxiOS\/|EdgiOS\//i.test(browserUA)
  );
  if (inAppIOS && browserNotice) browserNotice.hidden = false;
  copySafariLink?.addEventListener('click', async () => {
    const site = new URL('./', window.location.href).href;
    try {
      await navigator.clipboard.writeText(site);
      copySafariStatus.textContent = 'نُسخ الرابط. افتح Safari والصقه في شريط العنوان.';
    } catch (_) {
      copySafariStatus.textContent = 'افتح Safari واكتب عنوان الموقع: ' + site;
    }
  });
  const listenLabel = [...voiceButton.childNodes].map((node) => node.cloneNode(true));
  let listening;
  let listenTimer;
  let startTimer;
  let currentUtterance;
  let simpleNeedsScan = false;

  function showSeniorExperience(focusHeading) {
    const active = window.location.hash === '#accessibility-tools';
    const wasActive = document.documentElement.classList.contains('senior-experience');
    document.documentElement.classList.toggle('senior-experience', active);
    const headingTag = active ? 'h1' : 'h2';
    if (seniorTitle.localName !== headingTag) {
      const heading = document.createElement(headingTag);
      heading.id = seniorTitle.id;
      heading.className = seniorTitle.className;
      heading.tabIndex = -1;
      heading.textContent = seniorTitle.textContent;
      seniorTitle.replaceWith(heading);
      seniorTitle = heading;
    }
    if (active && focusHeading) seniorTitle.focus();
    if (wasActive && !active) {
      cancelListening('توقف الاستماع عند مغادرة الواجهة.');
      currentUtterance = undefined;
      speech?.cancel();
      const destination = get(window.location.hash.slice(1));
      if (destination) {
        if (!destination.hasAttribute('tabindex')) destination.tabIndex = -1;
        destination.focus({ preventScroll: true });
        destination.scrollIntoView({ block: 'start' });
      }
    }
  }

  showSeniorExperience(Boolean(window.location.hash));
  window.addEventListener('hashchange', () => showSeniorExperience(true));

  textSize?.addEventListener('change', () => {
    seniorTools.querySelector('.accessibility-tools').dataset.seniorTextSize = textSize.value;
  });

  function resultText(includeDetails = false) {
    const result = includeDetails && readTarget.value === 'message' ? get('msgResult') : mainResult;
    const inSeniorView = document.documentElement.classList.contains('senior-experience');
    if (!result.hasAttribute('data-checked') || (includeDetails && result === mainResult && inSeniorView && simpleNeedsScan)) return '';
    const text = [];
    for (const selector of ['.badge-risk', '.risk-summary', '.risk-advice']) {
      const item = result.querySelector(selector);
      const spoken = item?.dataset.spokenLabel || item?.textContent.trim();
      if (spoken) text.push(spoken);
    }
    if (!text.length) {
      const details = [...result.querySelectorAll('.reasons-list li')];
      return details.length ? details.map((item) => item.textContent.trim()).join('. ').slice(0, 2000)
        : result.textContent.trim().slice(0, 2000);
    }
    if (includeDetails) {
      for (const item of result.querySelectorAll('.reasons-list li')) {
        if (item.textContent.trim()) text.push(item.textContent.trim());
      }
    }
    return text.join('. ').slice(0, 2000);
  }

  function scan(text) {
    if (text.length > simpleInput.maxLength) {
      simpleResult.textContent = 'الرابط يتجاوز الحد المسموح للفحص.';
      return;
    }
    if (!text.trim()) {
      simpleResult.textContent = 'أدخل رابطاً أو الصقه أولاً.';
      return;
    }
    mainInput.value = text;
    mainInput.dispatchEvent(new Event('input', {bubbles: true}));
    scanButton.click();
    simpleNeedsScan = false;
    simpleResult.textContent = resultText() || resultPlaceholder;
  }

  function pasteManually() {
    pasteStatus.textContent = 'استخدم خيار اللصق في الحقل أو اختصار اللصق، ثم اختر «افحص الرابط».';
    simpleInput.focus();
  }

  pasteButton.addEventListener('click', async () => {
    if (!navigator.clipboard?.readText) {
      pasteManually();
      return;
    }
    pasteButton.disabled = true;
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        pasteStatus.textContent = 'الحافظة فارغة. انسخ رابطاً ثم أعد المحاولة.';
        return;
      }
      if (text.length > simpleInput.maxLength) {
        pasteStatus.textContent = 'النص في الحافظة أطول من الحد المسموح لفحص الرابط.';
        return;
      }
      simpleInput.value = text;
      pasteStatus.textContent = '';
      scan(text);
    } catch (_) {
      pasteManually();
    } finally {
      pasteButton.disabled = false;
    }
  });

  get('simpleScanBtn').addEventListener('click', () => scan(simpleInput.value));
  simpleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) scan(simpleInput.value);
  });
  simpleInput.addEventListener('input', () => {
    simpleNeedsScan = true;
    simpleResult.textContent = resultPlaceholder;
    pasteStatus.textContent = '';
  });

  function setContrast(enabled) {
    document.documentElement.classList.toggle('high-contrast', enabled);
    contrastButton.setAttribute('aria-pressed', String(enabled));
  }

  try {
    setContrast(localStorage.getItem(contrastKey) === '1');
  } catch (_) {
    // The switch is usable without persistent preference storage.
  }

  contrastButton.addEventListener('click', () => {
    const enabled = contrastButton.getAttribute('aria-pressed') !== 'true';
    setContrast(enabled);
    try {
      localStorage.setItem(contrastKey, enabled ? '1' : '0');
    } catch (_) {
      // Retain the current page preference.
    }
  });

  function speakResult() {
    const text = resultText(true);
    if (!text) {
      resultVoiceStatus.textContent = 'افحص الرابط أو حلّل الرسالة أولاً.';
      return;
    }
    const voice = speech?.getVoices().find((item) => item.localService && /^ar(?:-|_|$)/i.test(item.lang));
    if (!voice || typeof window.SpeechSynthesisUtterance !== 'function') {
      resultVoiceStatus.textContent = 'يتطلب نطق النتيجة صوتاً عربياً محلياً في جهازك.';
      return;
    }
    speech.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = Number(speed.value);
    utterance.onend = () => {
      if (currentUtterance === utterance) {
        currentUtterance = undefined;
        resultVoiceStatus.textContent = 'انتهت القراءة.';
      }
    };
    utterance.onerror = ({error}) => {
      if (currentUtterance === utterance && error !== 'canceled' && error !== 'interrupted') {
        currentUtterance = undefined;
        resultVoiceStatus.textContent = 'تعذّرت قراءة النتيجة على هذا الجهاز.';
      }
    };
    currentUtterance = utterance;
    speech.speak(utterance);
    resultVoiceStatus.textContent = 'يُقرأ ملخص النتيجة بصوت محلي.';
  }

  function stopSpeaking() {
    currentUtterance = undefined;
    speech?.cancel();
    resultVoiceStatus.textContent = 'توقفت القراءة.';
  }

  stopButton.disabled = !speech && !Recognition;
  stopButton.addEventListener('click', () => {
    cancelListening('توقف الاستماع.');
    stopSpeaking();
  });

  if (speech) {
    speech.getVoices();
    readButton.addEventListener('click', speakResult);
    repeatButton.addEventListener('click', speakResult);
  } else {
    [readButton, repeatButton, speed].forEach((control) => { control.disabled = true; });
    resultVoiceStatus.textContent = 'قراءة النتيجة غير متاحة في هذا المتصفح.';
  }

  function resetListening(session, message) {
    if (listening !== session) return false;
    listening = undefined;
    clearTimeout(listenTimer);
    clearTimeout(startTimer);
    voiceButton.replaceChildren(...listenLabel.map((node) => node.cloneNode(true)));
    voiceButton.setAttribute('aria-pressed', 'false');
    voiceStatus.textContent = message;
    return true;
  }

  function cancelListening(message) {
    const session = listening;
    if (session && resetListening(session, message)) session.abort();
  }

  // Keep voice intent recognition on-device and bound to a small set of safe actions.
  // Dictation may hear «ابحث الرابط» instead of «افحص الرابط» on iPhone.
  function classifyVoiceCommand(raw) {
    if (typeof raw !== 'string' || raw.length > 80) return '';
    const normalized = raw.normalize('NFKC')
      .replace(/[\u0610-\u061A\u0640\u064B-\u065F\u0670]/gu, '')
      .replace(/[أإآٱ]/gu, 'ا').replace(/ى/gu, 'ي')
      .replace(/[.,!?؟،؛:…]+/gu, ' ').replace(/\s+/gu, ' ').trim();
    const command = normalized
      .replace(/^(?:(?:ممكن|طيب|ياليت|يا ليت|لو سمحت|تكفى|تكفين|ابي|ابغى|ابغا|اريد|بغيت|بالله)\s+){1,3}/u, '')
      .replace(/\s+(?:لو سمحت|تكفى|تكفين|بالله|الحين|الان)$/u, '')
      .trim();
    // An ambiguous request to open a link must never be treated as permission to visit it.
    if (/^(?:افحص|افحصي|فحص|شيك|شيكي|ابحث|ابحثي|بحث|تحقق)(?:\s+لي)?(?:\s+(?:عن|على))?(?:\s+هذا)?\s+(?:ال)?(?:رابط|لينك|موقع)$/u.test(command)
      || /^(?:افحص|افحصي|فحص)$/u.test(command)) return 'scan';
    if (/^(?:اقرا|اقري|قول|قولي|اسمع|سمعني|اعد|عيد|وش|ايش)(?:\s+لي)?\s+(?:ال)?(?:نتيجة|نتيجه|فحص|قراءة|قراءه)$/u.test(command)
      || /^(?:اعد القراءة|اعد القراءه|عيد القراءة|عيد القراءه)$/u.test(command)) return 'read';
    if (/^(?:ساعدني|مساعدة|مساعده|احتاج مساعدة|احتاج مساعده)$/u.test(command)) return 'help';
    if (/^(?:اوقف|وقف|وقفي|اسكت)(?:\s+لي)?\s+(?:ال)?(?:صوت|قراءة|قراءه)$/u.test(command)) return 'stop';
    return '';
  }

  function runVoiceCommand(raw) {
    switch (classifyVoiceCommand(raw)) {
      case 'scan': {
        const link = simpleInput.value.trim() ? simpleInput.value : mainInput.value;
        if (!link.trim()) {
          simpleResult.textContent = 'ألصق الرابط أولاً، ثم قل «افحص الرابط».';
          return 'فهمت طلب فحص الرابط، لكن لم تضع رابطاً بعد. الصقه أولاً.';
        }
        scan(link);
        return 'نُفّذ أمر فحص الرابط.';
      }
      case 'read':
        speakResult();
        return 'نُفّذ أمر قراءة النتيجة.';
      case 'help':
        if (help) {
          help.open = true;
          help.querySelector('summary').focus();
        } else {
          window.location.hash = 'what-to-do';
        }
        return 'ظهرت خطوات المساعدة.';
      case 'stop':
        stopSpeaking();
        return 'نُفّذ أمر إيقاف القراءة.';
      default:
        return 'لم يُفهم الأمر. جرّب «افحص الرابط» أو «ابحث الرابط»، أو استخدم الأزرار.';
    }
  }

  function useDictatedCommand() {
    const command = dictatedCommand.value.trim();
    if (!command) {
      voiceStatus.textContent = 'اكتب أمراً أو استخدم زر الإملاء في لوحة المفاتيح، ثم اضغط «نفّذ الأمر المكتوب».';
      dictatedCommand.focus();
      return;
    }
    voiceStatus.textContent = runVoiceCommand(command);
  }

  runDictatedCommand?.addEventListener('click', useDictatedCommand);
  dictatedCommand?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) useDictatedCommand();
  });

  function listeningError(error) {
    switch (error) {
      case 'not-allowed':
      case 'service-not-allowed':
        return 'تعذّر السماح بخدمة الأوامر الصوتية. بعض متصفحات التطبيقات على الآيفون تمنعها حتى لو كان المايك مسموحاً. افتح الموقع مباشرة في Safari، أو استخدم الإملاء من لوحة المفاتيح.';
      case 'audio-capture':
        return 'تعذّر الوصول إلى الميكروفون. تحقق من إذن المايك، أو جرّب Safari، أو استخدم إملاء لوحة المفاتيح.';
      case 'network':
        return 'خدمة التعرّف على الكلام تحتاج اتصالاً بالإنترنت في هذا المتصفح. يمكنك تنفيذ الأمر المكتوب.';
      case 'language-not-supported':
        return 'اللغة العربية غير مدعومة للتعرّف الصوتي في هذا المتصفح. استخدم إملاء لوحة المفاتيح أو الأزرار.';
      case 'no-speech':
        return 'لم يُسمع كلام واضح. حاول مجدداً قريباً من الميكروفون أو استخدم الأمر المكتوب.';
      default:
        return 'تعذّر التعرف على الكلام في هذا المتصفح. جرّب فتح الموقع في Safari أو استخدم إملاء لوحة المفاتيح.';
    }
  }

  function startListening() {
    if (listening) {
      cancelListening('توقف الاستماع.');
      return;
    }
    let session;
    try {
      session = new Recognition();
      session.lang = 'ar-SA';
      session.continuous = false;
      session.interimResults = false;
      session.maxAlternatives = 3;
      session.onstart = () => {
        if (listening === session) {
          clearTimeout(startTimer);
          voiceStatus.textContent = 'الميكروفون يستمع الآن. قل «افحص الرابط» مثلاً.';
        }
      };
      session.onresult = (event) => {
        if (listening !== session) return;
        const result = event.results?.[event.resultIndex ?? 0];
        const alternatives = Array.from(result || [], (item) => item?.transcript)
          .filter((text) => typeof text === 'string' && text.trim());
        const transcript = alternatives.find((text) => classifyVoiceCommand(text))
          || alternatives[0] || '';
        dictatedCommand.value = transcript.slice(0, 80);
        const outcome = runVoiceCommand(transcript);
        const heard = transcript ? `سمعت «${transcript.slice(0, 80)}». ` : 'لم تُلتقط كلمات واضحة. ';
        resetListening(session, heard + outcome);
      };
      session.onerror = ({error}) => resetListening(session, listeningError(error));
      session.onend = () => resetListening(session, 'انتهى الاستماع دون أمر. جرّب مجدداً أو استخدم الإملاء من لوحة المفاتيح.');
      listening = session;
      voiceButton.textContent = 'أوقف الاستماع';
      voiceButton.setAttribute('aria-pressed', 'true');
      voiceStatus.textContent = 'يجري طلب تشغيل الميكروفون… وافق على إذن المتصفح إن ظهر.';
      listenTimer = setTimeout(() => cancelListening('لم يصل أمر صوتي خلال المهلة. على الآيفون افتح الموقع مباشرة في Safari، أو استخدم الإملاء من لوحة المفاتيح.'), 25_000);
      startTimer = setTimeout(() => {
        if (listening !== session) return;
        resetListening(session, 'خدمة التعرف الصوتي لم تبدأ. إذا كنت داخل ChatGPT أو متصفح تطبيق آخر على الآيفون، افتح الموقع في Safari مباشرة؛ لا يستطيع الموقع تجاوز قيود المتصفح.');
        try { session.abort(); } catch (_) { /* No active microphone session. */ }
      }, 11_000);
      session.start();
    } catch (_) {
      if (session && listening === session) resetListening(session, listeningError('start-failed'));
      else voiceStatus.textContent = listeningError('start-failed');
    }
  }

  if (Recognition) {
    if (inAppIOS) {
      voiceStatus.textContent = 'داخل متصفح التطبيقات على الآيفون قد لا تعمل خدمة التعرف الصوتي رغم ظهور زر المايك. لنتيجة أفضل افتح الموقع في Safari مباشرة.';
    }
    voiceButton.addEventListener('click', startListening);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) cancelListening('توقف الاستماع عند مغادرة الصفحة.');
    });
  } else {
    voiceButton.disabled = true;
    voiceStatus.textContent = 'خدمة التعرف على الكلام غير متوفرة في هذا المتصفح. على الآيفون افتح الموقع في Safari مباشرة، أو استخدم إملاء لوحة المفاتيح.';
  }

  window.addEventListener('pagehide', () => {
    cancelListening('توقف الاستماع.');
    speech?.cancel();
  });
})();
