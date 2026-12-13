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
  const listenLabel = [...voiceButton.childNodes].map((node) => node.cloneNode(true));
  let listening;
  let listenTimer;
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
    voiceButton.replaceChildren(...listenLabel.map((node) => node.cloneNode(true)));
    voiceStatus.textContent = message;
    return true;
  }

  function cancelListening(message) {
    const session = listening;
    if (session && resetListening(session, message)) session.abort();
  }

  function runVoiceCommand(raw) {
    const command = raw?.length <= 60
      ? raw.replace(/[\u0610-\u061A\u0640\u064B-\u065F\u0670]/gu, '')
        .replace(/[أإآٱ]/gu, 'ا').replace(/[.،?!؟]/gu, '').replace(/\s+/gu, ' ').trim()
      : '';
    switch (command) {
      case 'افحص الرابط':
      case 'فحص الرابط':
        scan(simpleInput.value.trim() ? simpleInput.value : mainInput.value);
        return 'نُفّذ أمر فحص الرابط.';
      case 'اقرا النتيجة':
      case 'اسمع النتيجة':
      case 'اعد القراءة':
        speakResult();
        return 'نُفّذ أمر قراءة النتيجة.';
      case 'ساعدني':
      case 'مساعدة':
        if (help) {
          help.open = true;
          help.querySelector('summary').focus();
        } else {
          window.location.hash = 'what-to-do';
        }
        return 'ظهرت خطوات المساعدة.';
      case 'اوقف الصوت':
      case 'اوقف القراءة':
      case 'وقف القراءة':
        stopSpeaking();
        return 'نُفّذ أمر إيقاف القراءة.';
      default:
        return 'لم يُفهم الأمر. جرّب «افحص الرابط» أو استخدم الأزرار.';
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
      session.maxAlternatives = 1;
      session.onresult = (event) => {
        if (listening !== session) return;
        const transcript = event.results[event.resultIndex]?.[0]?.transcript;
        resetListening(session, runVoiceCommand(transcript));
      };
      session.onerror = ({error}) => {
        const message = error === 'not-allowed' || error === 'service-not-allowed'
          ? 'لم يُسمح بالميكروفون. يمكنك استخدام الأزرار.'
          : 'تعذّر الاستماع. يمكنك استخدام الأزرار.';
        resetListening(session, message);
      };
      session.onend = () => resetListening(session, 'انتهى الاستماع.');
      listening = session;
      voiceButton.textContent = 'أوقف الاستماع';
      voiceStatus.textContent = 'الاستماع جارٍ. قل أمراً قصيراً.';
      listenTimer = setTimeout(() => cancelListening('انتهت مهلة الاستماع.'), 10_000);
      session.start();
    } catch (_) {
      if (session && listening === session) resetListening(session, 'تعذّر تشغيل الميكروفون.');
      else voiceStatus.textContent = 'تعذّر تشغيل الميكروفون.';
    }
  }

  if (Recognition) {
    voiceButton.addEventListener('click', startListening);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) cancelListening('توقف الاستماع عند مغادرة الصفحة.');
    });
  } else {
    voiceButton.disabled = true;
    voiceStatus.textContent = 'الأوامر الصوتية غير متاحة. يمكنك استخدام الأزرار.';
  }

  window.addEventListener('pagehide', () => {
    cancelListening('توقف الاستماع.');
    speech?.cancel();
  });
})();
